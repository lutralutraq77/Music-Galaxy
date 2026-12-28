//! Unscrambles the addresses that YouTube's website gets.
//!
//! The website's player script holds two functions, one for the signature (`s`) and one for the
//! speed code (`n`), hidden among three megabytes that change every few days. The solver of the
//! yt-dlp project (`js/`, see its licences there) finds them. It runs in QuickJS, a small
//! JavaScript engine that RustyPipe brings along, with no access to files or the internet.

use std::sync::mpsc;
use std::time::{Duration, Instant};

use regex::Regex;
use rquickjs::context::EvalOptions;
use rquickjs::{CatchResultExt, Context, Runtime};
use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex};
use url::form_urlencoded;
use url::Url;

use crate::engine::Failure;
use crate::youtube::{Address, BROWSER, Site};

/// How long a player script is used before asking whether there is a new one, as in Timbre.
const REFRESH: Duration = Duration::from_secs(30 * 60);
/// Reading a new script takes seconds. Much longer means the solver is stuck.
const GIVE_UP: Duration = Duration::from_secs(25);
const MEGABYTE: usize = 1024 * 1024;

const LIBRARY: &str = include_str!("../js/solver.lib.min.js");
const SOLVER: &str = include_str!("../js/solver.core.min.js");
/// What the solver and the player script expect from a browser
const BROWSER_STUBS: &str = r#"
globalThis.window = globalThis.self = globalThis;
globalThis.document = Object.create(null);
globalThis.navigator = Object.create(null);
globalThis.XMLHttpRequest = { prototype: {} };
globalThis.location = { hash: "", host: "www.youtube.com", hostname: "www.youtube.com", href: "https://www.youtube.com/watch?v=x",
  origin: "https://www.youtube.com", password: "", pathname: "/watch", port: "", protocol: "https:", search: "?v=x", username: "" };
globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));
globalThis.require = name => (lib.lib ?? lib)[name];
// The solver writes the script back out by adding to one text thousands of times. In QuickJS that
// takes minutes, because every addition copies the text. Collecting the bits takes seconds.
const writer = require("astring"), write = writer.generate;
writer.generate = (tree, options) => {
  const bits = [];
  write(tree, { ...options, output: { write: bit => { bits.push(bit); } } });
  return bits.join("");
};
"#;
const START: &str = r#"
globalThis.ready = null;
globalThis.solve = (player, requests) => {
  const input = JSON.parse(requests);
  const result = jsc.default(player == null
    ? { type: "preprocessed", preprocessed_player: ready, requests: input }
    : { type: "player", player, requests: input, output_preprocessed: true });
  if (result.preprocessed_player) ready = result.preprocessed_player;
  return JSON.stringify(result.responses);
};
"#;

/// YouTube's current player script.
struct Script {
    id: String,
    /// The day number YouTube wants to hear, so it scrambles for this script
    date: u32,
}

#[derive(Default)]
pub(crate) struct Unscrambler {
    state: Mutex<Option<State>>,
}

struct State {
    script: Script,
    checked: Instant,
    solver: Solver,
}

impl Unscrambler {
    /// Makes sure the current player script is loaded, and returns its date.
    pub async fn prepare(&self, http: &reqwest::Client, site: &Site) -> Result<u32, Failure> {
        Ok(current(&mut *self.state.lock().await, http, site).await?.script.date)
    }

    /// Turns an address as YouTube gave it into one that plays.
    pub async fn address(&self, http: &reqwest::Client, site: &Site, address: Address) -> Result<String, Failure> {
        let puzzle = Puzzle::read(address)?;
        if puzzle.signature.is_none() && puzzle.speed.is_none() {
            return Ok(puzzle.url.into());
        }
        // Held until the end, so another song can't take the solver away in between
        let mut state = self.state.lock().await;
        let answers = current(&mut state, http, site).await?.solver.solve(puzzle.questions()).await;
        let address = answers.and_then(|answers| puzzle.finish(&answers));
        if address.is_err() {
            // Start afresh next time, perhaps with a newer script
            *state = None;
        }
        address
    }
}

/// The current player script and its solver, fetched when there is none yet or a newer one.
async fn current<'a>(state: &'a mut Option<State>, http: &reqwest::Client, site: &Site) -> Result<&'a State, Failure> {
    let fresh = state.as_ref().is_some_and(|state| state.checked.elapsed() < REFRESH);
    if !fresh {
        let id = script_id(&text(http, &format!("{}/iframe_api", site.www)).await?)
            .ok_or_else(|| Failure::Changed("the player script's name wasn't found".into()))?;
        match state {
            Some(state) if state.script.id == id => state.checked = Instant::now(),
            _ => {
                let address = format!("{}/s/player/{id}/player_ias.vflset/en_US/base.js", site.www);
                let code = text(http, &address).await?;
                let date =
                    script_date(&code).ok_or_else(|| Failure::Changed("the player script's date wasn't found".into()))?;
                *state = Some(State { script: Script { id, date }, checked: Instant::now(), solver: Solver::start(code) });
            }
        }
    }
    Ok(state.as_ref().expect("filled just now"))
}

async fn text(http: &reqwest::Client, address: &str) -> Result<String, Failure> {
    let response = http.get(address).header("User-Agent", BROWSER).send().await.map_err(Failure::network)?;
    if !response.status().is_success() {
        return Err(Failure::Changed(format!("the player script answered with status {}", response.status().as_u16())));
    }
    response.text().await.map_err(Failure::network)
}

fn script_id(page: &str) -> Option<String> {
    let page = page.replace("\\/", "/");
    Some(Regex::new("/s/player/([a-zA-Z0-9_-]+)/").unwrap().captures(&page)?[1].into())
}

fn script_date(code: &str) -> Option<u32> {
    Regex::new(r"(?:signatureTimestamp|sts)\s*:\s*([0-9]{5})").unwrap().captures(code)?[1].parse().ok()
}

/// An address with its scrambled parts.
#[derive(Debug, PartialEq)]
struct Puzzle {
    url: Url,
    /// Scrambled signature, and the name it goes under in the address
    signature: Option<(String, String)>,
    speed: Option<String>,
}

impl Puzzle {
    fn read(address: Address) -> Result<Puzzle, Failure> {
        let broken = || Failure::Changed("an address could not be read".into());
        let (url, signature) = match address {
            Address::Plain(url) => (url, None),
            Address::Scrambled(cipher) => {
                let part = |name: &str| {
                    form_urlencoded::parse(cipher.as_bytes()).find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
                };
                let name = part("sp").unwrap_or_else(|| "signature".into());
                (part("url").ok_or_else(broken)?, Some((part("s").ok_or_else(broken)?, name)))
            }
        };
        let url = Url::parse(&url).map_err(|_| broken())?;
        let speed = url.query_pairs().find(|(key, _)| key == "n").map(|(_, value)| value.into_owned());
        Ok(Puzzle { url, signature, speed })
    }

    fn questions(&self) -> Value {
        let mut questions = Vec::new();
        if let Some((signature, _)) = &self.signature {
            questions.push(json!({ "type": "sig", "challenges": [signature] }));
        }
        if let Some(speed) = &self.speed {
            questions.push(json!({ "type": "n", "challenges": [speed] }));
        }
        questions.into()
    }

    fn finish(self, answers: &Value) -> Result<String, Failure> {
        let mut answers = answers.as_array().into_iter().flatten();
        let mut answer = |question: &str| {
            let solved = answers.next().and_then(|answer| answer["data"][question].as_str());
            solved
                .filter(|solved| !solved.is_empty() && *solved != question)
                .map(str::to_owned)
                .ok_or_else(|| Failure::Changed("an address could not be unscrambled".into()))
        };
        let signature = self.signature.map(|(scrambled, name)| Ok::<_, Failure>((name, answer(&scrambled)?))).transpose()?;
        let speed = self.speed.map(|scrambled| answer(&scrambled)).transpose()?;

        let mut url = self.url;
        let kept: Vec<(String, String)> = url
            .query_pairs()
            .map(|(key, value)| match &speed {
                Some(speed) if key == "n" => ("n".into(), speed.clone()),
                _ => (key.into_owned(), value.into_owned()),
            })
            .collect();
        url.query_pairs_mut().clear().extend_pairs(kept).extend_pairs(signature);
        Ok(url.into())
    }
}

type Reply = oneshot::Sender<Result<Value, Failure>>;

/// The solver on a thread of its own, because it needs a deep stack and would hold up everything else.
struct Solver {
    questions: mpsc::Sender<(Value, Reply)>,
}

impl Solver {
    fn start(player: String) -> Solver {
        let (questions, inbox) = mpsc::channel::<(Value, Reply)>();
        std::thread::Builder::new()
            .name("unscrambler".into())
            .stack_size(20 * MEGABYTE)
            .spawn(move || {
                let mut player = Some(player);
                let mut machine = None;
                while let Ok((question, reply)) = inbox.recv() {
                    let answer = match &mut machine {
                        Some(machine) => Ok(machine),
                        none => Machine::new().map(|new| none.insert(new)),
                    }
                    .and_then(|machine| machine.solve(player.clone(), &question));
                    if answer.is_ok() {
                        player = None;
                    }
                    // Nobody listening any more is fine
                    let _ = reply.send(answer);
                }
            })
            .expect("a thread can be started");
        Solver { questions }
    }

    async fn solve(&self, questions: Value) -> Result<Value, Failure> {
        let stopped = || Failure::Changed("the solver stopped".into());
        let (reply, answer) = oneshot::channel();
        self.questions.send((questions, reply)).map_err(|_| stopped())?;
        answer.await.map_err(|_| stopped())?
    }
}

/// QuickJS with the solver loaded.
struct Machine {
    context: Context,
    runtime: Runtime,
}

impl Machine {
    fn new() -> Result<Machine, Failure> {
        let failed = |error: rquickjs::Error| Failure::Changed(format!("the solver didn't start: {error}"));
        let runtime = Runtime::new().map_err(failed)?;
        runtime.set_max_stack_size(16 * MEGABYTE);
        runtime.set_memory_limit(768 * MEGABYTE);
        // Cleaning up more often makes reading a script much slower
        runtime.set_gc_threshold(256 * MEGABYTE);
        let context = Context::full(&runtime).map_err(failed)?;
        let machine = Machine { context, runtime };
        for code in [LIBRARY, BROWSER_STUBS, SOLVER, START] {
            machine.run(|ctx| {
                let mut options = EvalOptions::default();
                options.strict = false;
                ctx.eval_with_options::<(), _>(code, options)
            })?;
        }
        Ok(machine)
    }

    /// Calls bring the player script until one succeeds; after that the solver has what it needs from it.
    fn solve(&self, player: Option<String>, questions: &Value) -> Result<Value, Failure> {
        let answers: String = self.run(|ctx| {
            let solve: rquickjs::Function = ctx.globals().get("solve")?;
            solve.call((player, questions.to_string()))
        })?;
        serde_json::from_str(&answers).map_err(|e| Failure::Changed(e.to_string()))
    }

    fn run<T>(&self, job: impl FnOnce(&rquickjs::Ctx<'_>) -> rquickjs::Result<T>) -> Result<T, Failure> {
        let started = Instant::now();
        self.runtime.set_interrupt_handler(Some(Box::new(move || started.elapsed() > GIVE_UP)));
        self.context.with(|ctx| {
            job(&ctx).catch(&ctx).map_err(|error| {
                let what: String = error.to_string().chars().take(200).collect();
                Failure::Changed(format!("the solver failed: {what}"))
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CIPHER: &str = "s=ab%3Dcd&sp=sig&url=https%3A%2F%2Fx.googlevideo.com%2Fvideoplayback%3Fexpire%3D5%26n%3Dslow%26mime%3Daudio%252Fwebm";

    #[test]
    fn puts_the_solved_parts_back_into_the_address() {
        let puzzle = Puzzle::read(Address::Scrambled(CIPHER.into())).unwrap();
        assert_eq!(
            puzzle.questions(),
            json!([{ "type": "sig", "challenges": ["ab=cd"] }, { "type": "n", "challenges": ["slow"] }])
        );
        let answers = json!([{ "type": "result", "data": { "ab=cd": "dc=ba" } }, { "type": "result", "data": { "slow": "fast" } }]);
        assert_eq!(
            puzzle.finish(&answers).unwrap(),
            "https://x.googlevideo.com/videoplayback?expire=5&n=fast&mime=audio%2Fwebm&sig=dc%3Dba"
        );
    }

    #[test]
    fn an_unsolved_part_is_a_failure_and_not_a_broken_address() {
        for second in [json!({ "type": "error", "error": "no" }), json!({ "type": "result", "data": { "slow": "slow" } })] {
            let puzzle = Puzzle::read(Address::Scrambled(CIPHER.into())).unwrap();
            let answers = json!([{ "type": "result", "data": { "ab=cd": "dc=ba" } }, second]);
            assert!(matches!(puzzle.finish(&answers), Err(Failure::Changed(_))));
        }
    }

    #[test]
    fn a_plain_address_asks_nothing() {
        let puzzle = Puzzle::read(Address::Plain("https://x.googlevideo.com/videoplayback?expire=5".into())).unwrap();
        assert_eq!((puzzle.signature, puzzle.speed), (None, None));
    }

    #[test]
    fn finds_the_script_and_its_date() {
        assert_eq!(script_id(r#"'https:\/\/www.youtube.com\/s\/player\/e03ac44d\/www-widgetapi.js'"#), Some("e03ac44d".into()));
        assert_eq!(script_date("a={signatureTimestamp:20802,b:1}"), Some(20_802));
        assert_eq!(script_date("nothing"), None);
    }

    #[tokio::test]
    async fn a_script_is_kept_until_it_has_been_read() {
        let solver = Solver::start("this is not JavaScript".into());
        for _ in 0..2 {
            // Without the script, the second answer would be a list of errors instead
            let answer = solver.solve(json!([{ "type": "n", "challenges": ["slow"] }])).await;
            assert!(matches!(answer, Err(Failure::Changed(_))), "{answer:?}");
        }
    }

    #[tokio::test]
    async fn the_solver_loads_and_reports_a_script_it_cannot_read() {
        let solver = Solver::start("var _yt_player={};(function(g){})(_yt_player);".into());
        let answer = solver.solve(json!([{ "type": "n", "challenges": ["slow"] }])).await;
        // Either answer is fine, as long as the solver itself ran and didn't make something up
        match answer {
            Ok(answers) => assert_eq!(answers[0]["type"], "error"),
            Err(Failure::Changed(reason)) => assert!(!reason.contains("didn't start") && !reason.contains("is not"), "{reason}"),
            Err(other) => panic!("{other:?}"),
        }
    }
}
