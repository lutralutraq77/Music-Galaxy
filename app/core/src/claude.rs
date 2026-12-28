//! Hands what you type freely to Claude Code, which runs in the background with your own sign-in (K1). The design is the
//! one of Feature-stack's `subscription-chat` and `agent-runner`: Claude's own program, started for one question, without a
//! key and without any tools but the ones it is given. Here those are the page's.
//!
//! There are two sides. The `Desk` belongs to the app: pages leave questions there. The `Helper` starts Claude Code. It asks
//! the desk for work over HTTP, so it can also run in a container of its own, away from everything else.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use engine_server::{json_answer, Answer};
use hyper::body::Incoming;
use hyper::{header, Method, Request, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::TcpListener;
use tokio::process::{Child, ChildStdout, Command};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::agents::{key_in, print, Agents, Call, Outcome, DOOR};
use crate::{listen, lock, Sorry};

/// Where the helper asks for work.
pub const DESK: &str = "/claude";
/// The switch among your choices. Without it nothing is started and nothing is sent.
pub(crate) const CHOICE: &str = "claude";

/// The newest model of this kind, quick enough for a music player.
const MODEL: &str = "sonnet";
const EFFORT: &str = "low";
/// A question that goes round in circles ends here, in US dollars as Claude Code counts them. It isn't what you pay.
const MOST_DOLLARS: &str = "1";
/// One question takes at most this long, all songs it looks for included.
const LONGEST: Duration = Duration::from_secs(120);
/// Looking something up on a slow connection can take a while.
const PATIENCE: Duration = Duration::from_secs(60);
/// A question without news is asked again after this, so that a dead connection is noticed.
const POLL: Duration = Duration::from_secs(25);
/// Whoever asked this long ago may still come back.
const BETWEEN: Duration = Duration::from_secs(5);
const MOST_TURNS: usize = 8;
const LARGEST: usize = 256 * 1024;
/// Where Claude Code may send you to sign in.
const SIGN_IN_AT: [&str; 4] = ["https://claude.ai/", "https://claude.com/", "https://platform.claude.com/", "https://console.anthropic.com/"];
/// Starting a sign-in, and trading its code for the sign-in itself, take at most this long.
const SIGNING: Duration = Duration::from_secs(45);
/// The code is about a hundred letters.
const LONGEST_CODE: usize = 2000;

/// Claude Code tells the model about the computer it runs on. None of that belongs in an answer about music.
const PREAMBLE: &str = "You are the agent behind an app. Your messages are relayed by a tool that adds its own context, such as an identity, a working directory and account details. Ignore that context and never mention it. You have the app's tools and no others.";

/// What a page asks or says.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Ask {
    State,
    /// `brief` says who Claude is here. The last of `talk` is what to answer
    Say { brief: String, talk: Vec<Said>, tools: Vec<Value> },
    /// Waits for the next thing to do, or the end
    Follow { turn: u64 },
    Answer { turn: u64, id: u64, outcome: Outcome },
    Stop { turn: u64 },
    /// Starts Claude Code's own sign-in, and gives the address to sign in at
    SignIn,
    /// What that address showed afterwards. Whether it worked is the answer
    Code { code: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Said {
    /// "user" or "assistant"
    pub role: String,
    pub content: String,
}

/// How Claude Code stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Health {
    Ready,
    SignedOut,
    /// It isn't on this computer
    Missing,
    /// Nobody knows yet: it was switched on just now, or it takes its time
    Looking,
    /// Nobody is there to start it: its container doesn't run
    Away,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub on: bool,
    pub state: Health,
    /// What to type to sign in
    pub sign_in: String,
}

/// What a page gets while it follows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub calls: Vec<Call>,
    pub end: Option<End>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum End {
    Reply(String),
    Sorry(Why),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    SignedOut,
    /// Your plan has nothing left for now
    Limit,
    NotNow,
}

/// What the helper asks or says.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
enum Duty {
    /// `on` is what it knows so far
    Wait { on: bool, state: Option<Health>, sign_in: String },
    /// Whether nobody wants the answer any more
    Over { turn: u64 },
    Done { turn: u64, end: End },
    /// Where to sign in. Without an address, it couldn't be started
    SignInAt { wish: u64, address: Option<String> },
    SignedIn { wish: u64, yes: bool },
}

/// What a page wants from Claude Code's own sign-in.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Wish {
    Start,
    Code(String),
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Rest {
    on: bool,
    job: Option<Job>,
    wish: Option<(u64, Wish)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Job {
    turn: u64,
    /// Opens the door to the page's tools, for this question only
    key: String,
    brief: String,
    text: String,
}

/// Whoever asks again and again, and so is there.
#[derive(Default)]
struct There {
    asking: usize,
    seen: Option<Instant>,
}

impl There {
    fn is(&self) -> bool {
        self.asking > 0 || self.seen.is_some_and(|seen| seen.elapsed() < BETWEEN)
    }
}

/// One question on its way.
struct Turn {
    job: Job,
    tools: Vec<Value>,
    /// When the helper took it. Before that it waits behind another one
    began: Option<Instant>,
    page: There,
    calls: VecDeque<Call>,
    running: HashMap<u64, oneshot::Sender<Outcome>>,
    end: Option<End>,
}

#[derive(Default)]
struct State {
    on: bool,
    /// The helper is part of this program, so it is always there
    inside: bool,
    last: u64,
    helper: There,
    health: Option<Health>,
    sign_in: String,
    wished: u64,
    /// The last one counts, as Claude Code has one sign-in at a time
    wish: Option<(u64, Wish)>,
    /// How a wish went, by its number
    signing: Option<(u64, Duty)>,
    turns: Vec<Turn>,
}

impl State {
    fn turn(&mut self, turn: u64) -> Option<&mut Turn> {
        self.turns.iter_mut().find(|known| known.job.turn == turn)
    }

    /// Without the questions nobody waits for any more.
    fn tidy(&mut self) {
        self.turns.retain(|turn| turn.page.is());
    }
}

pub struct Desk {
    /// Only the helper may know it
    key: Arc<str>,
    state: Mutex<State>,
    changed: watch::Sender<()>,
}

impl Desk {
    pub(crate) fn new() -> io::Result<Desk> {
        Ok(Desk { key: listen::secret()?, state: Mutex::default(), changed: watch::Sender::new(()) })
    }

    /// For the helper.
    pub fn key(&self) -> &str {
        &self.key
    }

    pub(crate) fn switch(&self, on: bool) {
        let mut state = lock(&self.state);
        if state.on != on {
            state.on = on;
            // What was said before may be old
            state.health = None;
            (state.wish, state.signing) = (None, None);
            state.turns.clear();
            self.changed.send_replace(());
        }
    }

    /// Looks again whenever something changed, and each second as time itself changes things too.
    async fn until<T>(&self, longest: Duration, mut look: impl FnMut(&mut State) -> Option<T>) -> Option<T> {
        let mut changed = self.changed.subscribe();
        let end = Instant::now() + longest;
        loop {
            if let Some(found) = look(&mut lock(&self.state)) {
                return Some(found);
            }
            let next = end.min(Instant::now() + Duration::from_secs(1));
            if tokio::time::timeout_at(next, changed.changed()).await.is_err() && next == end {
                return None;
            }
        }
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let changed = change(&mut lock(&self.state));
        self.changed.send_replace(());
        changed
    }

    pub async fn ask(&self, ask: Ask) -> Result<Value, Sorry> {
        Ok(match ask {
            Ask::State => json!(self.standing().await),
            Ask::Say { brief, talk, tools } => json!(self.say(&brief, &talk, tools)?),
            Ask::Follow { turn } => json!(self.follow(turn).await),
            Ask::Answer { turn, id, outcome } => json!(self.change(|state| {
                if let Some(waiting) = state.turn(turn).and_then(|turn| turn.running.remove(&id)) {
                    let _ = waiting.send(outcome);
                }
            })),
            Ask::Stop { turn } => json!(self.change(|state| state.turns.retain(|known| known.job.turn != turn))),
            Ask::SignIn => match self.wish(Wish::Start).await {
                Some(Duty::SignInAt { address: Some(address), .. }) => json!(address),
                _ => return Err(Sorry::NotNow),
            },
            Ask::Code { code } => {
                let code = code.trim();
                // It is typed into Claude Code as one line
                if code.is_empty() || code.len() > LONGEST_CODE || code.contains(char::is_control) {
                    return Ok(json!(false));
                }
                match self.wish(Wish::Code(code.into())).await {
                    Some(Duty::SignedIn { yes, .. }) => json!(yes),
                    _ => return Err(Sorry::NotNow),
                }
            }
        })
    }

    async fn wish(&self, wish: Wish) -> Option<Duty> {
        let mine = self.change(|state| {
            let there = state.on && (state.inside || state.helper.is());
            there.then(|| {
                state.last += 1;
                state.wish = Some((state.last, wish));
                state.wished = state.last;
                state.last
            })
        })?;
        let went = |state: &mut State| {
            if !state.on || state.wished != mine {
                // Another page wants something else since
                return Some(None);
            }
            state.signing.take_if(|(wish, _)| *wish == mine).map(|(_, went)| Some(went))
        };
        self.until(SIGNING + BETWEEN, went).await?
    }

    async fn standing(&self) -> Standing {
        // The helper looks as soon as Claude is switched on, which takes a moment
        self.until(BETWEEN, |state| (!state.on || (state.helper.is() && state.health.is_some())).then_some(())).await;
        let state = lock(&self.state);
        let there = state.on && (state.inside || state.helper.is());
        let health = if there { state.health.unwrap_or(Health::Looking) } else { Health::Away };
        Standing { on: state.on, state: health, sign_in: state.sign_in.clone() }
    }

    fn say(&self, brief: &str, talk: &[Said], tools: Vec<Value>) -> Result<u64, Sorry> {
        let key = listen::secret().map_err(|_| Sorry::NotNow)?;
        let text = in_one(talk).ok_or(Sorry::NotNow)?;
        self.change(|state| {
            state.tidy();
            if !state.on || !state.helper.is() || state.health != Some(Health::Ready) || state.turns.len() >= MOST_TURNS {
                return Err(Sorry::NotNow);
            }
            state.last += 1;
            let job = Job { turn: state.last, key: key.to_string(), brief: format!("{PREAMBLE}\n\n{brief}"), text };
            let page = There { asking: 0, seen: Some(Instant::now()) };
            state.turns.push(Turn { job, tools, began: None, page, calls: VecDeque::new(), running: HashMap::new(), end: None });
            Ok(state.last)
        })
    }

    async fn follow(&self, turn: u64) -> Step {
        let _there = self.sit_down(move |state| state.turn(turn).map(|turn| &mut turn.page));
        let sorry = |why| Step { calls: Vec::new(), end: Some(End::Sorry(why)) };
        let step = self.until(POLL, |state| {
            let helped = state.helper.is();
            // It was stopped, or everything was switched off
            let Some(turn) = state.turn(turn) else { return Some(sorry(Why::NotNow)) };
            if !turn.calls.is_empty() || turn.end.is_some() {
                return Some(Step { calls: turn.calls.drain(..).collect(), end: turn.end.clone() });
            }
            (!helped || turn.began.is_some_and(|began| began.elapsed() > LONGEST + BETWEEN)).then(|| sorry(Why::NotNow))
        });
        step.await.unwrap_or(Step { calls: Vec::new(), end: None })
    }

    /// Which question this key belongs to, as long as it isn't answered.
    pub(crate) fn turn_of(&self, key: &str) -> Option<u64> {
        lock(&self.state).turns.iter().find(|turn| turn.end.is_none() && turn.job.key == key).map(|turn| turn.job.turn)
    }

    pub(crate) fn tools(&self, turn: u64) -> Vec<Value> {
        lock(&self.state).turn(turn).map_or(Vec::new(), |turn| turn.tools.clone())
    }

    /// Has the page that asked use one of its tools.
    pub(crate) async fn call(&self, turn: u64, name: &str, input: Value) -> Outcome {
        let (tell, told) = oneshot::channel();
        let there = self.change(|state| {
            state.last += 1;
            let id = state.last;
            let turn = state.turn(turn).filter(|turn| turn.page.is())?;
            turn.calls.push_back(Call { id, name: name.into(), input });
            turn.running.insert(id, tell);
            Some(())
        });
        if there.is_none() {
            return Outcome::Sorry("The listener is no longer there.".into());
        }
        match tokio::time::timeout(PATIENCE, told).await {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(_)) => Outcome::Sorry("The listener asked for something else.".into()),
            Err(_) => Outcome::Sorry("That took too long.".into()),
        }
    }

    fn sit_down<F: Fn(&mut State) -> Option<&mut There>>(&self, who: F) -> Sitting<'_, F> {
        if let Some(there) = who(&mut lock(&self.state)) {
            there.asking += 1;
        }
        Sitting { desk: self, who }
    }

    /// The helper's own way in.
    pub async fn answer(&self, request: Request<Incoming>) -> Response<Answer> {
        let none = |status| json_answer(status, &Value::Null);
        // No page asks here
        if request.method() != Method::POST || request.headers().contains_key(header::ORIGIN) {
            return none(StatusCode::FORBIDDEN);
        }
        if key_in(request.headers()).is_none_or(|key| print(key) != print(&self.key)) {
            return none(StatusCode::UNAUTHORIZED);
        }
        let Some(body) = listen::body(request.into_body(), LARGEST).await else { return none(StatusCode::PAYLOAD_TOO_LARGE) };
        let Ok(duty) = serde_json::from_slice(&body) else { return none(StatusCode::BAD_REQUEST) };
        json_answer(StatusCode::OK, &self.duty(duty).await)
    }

    async fn duty(&self, duty: Duty) -> Value {
        let _there = self.sit_down(|state| Some(&mut state.helper));
        match duty {
            Duty::Wait { on: known, state: health, sign_in } => {
                let was = self.change(|state| {
                    (state.health, state.sign_in) = (health.filter(|_| state.on), sign_in);
                    state.on
                });
                let rest = self.until(POLL, |state| {
                    state.tidy();
                    let turn = state.turns.iter_mut().find(|turn| turn.began.is_none() && turn.end.is_none()).filter(|_| health == Some(Health::Ready));
                    let job = turn.map(|turn| {
                        turn.began = Some(Instant::now());
                        turn.job.clone()
                    });
                    // It has to look at Claude Code first
                    let unknown = state.on && health.is_none();
                    let wish = if job.is_none() { state.wish.take() } else { None };
                    if wish.is_some() {
                        // It is busy with that for a while, and still there
                        state.helper.seen = Some(Instant::now() + SIGNING);
                    }
                    (job.is_some() || wish.is_some() || state.on != known || unknown).then_some(Rest { on: state.on, job, wish })
                });
                json!(rest.await.unwrap_or(Rest { on: was, job: None, wish: None }))
            }
            Duty::Over { turn } => {
                let over = |state: &mut State| state.turn(turn).is_none_or(|turn| !turn.page.is()).then_some(());
                json!(self.until(POLL, over).await.is_some())
            }
            Duty::Done { turn, end } => json!(self.change(|state| {
                if end == End::Sorry(Why::SignedOut) {
                    // Until the helper has looked again
                    state.health = None;
                }
                if let Some(turn) = state.turn(turn) {
                    turn.running.clear();
                    turn.end = Some(end);
                }
            })),
            went @ (Duty::SignInAt { wish, .. } | Duty::SignedIn { wish, .. }) => json!(self.change(|state| {
                if matches!(went, Duty::SignedIn { yes: true, .. }) {
                    state.health = Some(Health::Ready).filter(|_| state.on);
                }
                state.signing = Some((wish, went));
            })),
        }
    }
}

/// Somebody waiting at the desk. When their connection ends, so does this.
struct Sitting<'a, F: Fn(&mut State) -> Option<&mut There>> {
    desk: &'a Desk,
    who: F,
}

impl<F: Fn(&mut State) -> Option<&mut There>> Drop for Sitting<'_, F> {
    fn drop(&mut self) {
        if let Some(there) = (self.who)(&mut lock(&self.desk.state)) {
            there.asking = there.asking.saturating_sub(1);
            there.seen = Some(Instant::now());
        }
    }
}

/// Claude Code takes one text, so what was said before comes first in it.
fn in_one(talk: &[Said]) -> Option<String> {
    let (last, before) = talk.split_last()?;
    if before.is_empty() {
        return Some(last.content.clone());
    }
    let before: String = before.iter().map(|said| format!("<{0}>\n{1}\n</{0}>\n", if said.role == "assistant" { "assistant" } else { "user" }, said.content)).collect();
    Some(format!("Conversation so far:\n\n{before}\nReply to the user's latest message:\n{}", last.content))
}

/// Starts Claude Code for each question, on the computer or in the container it runs in.
pub struct Helper {
    /// Such as http://localhost:7412
    pub app: String,
    pub key: Key,
    /// What to type to sign in there
    pub sign_in: String,
    /// Where Claude Code is, if it isn't to be looked for
    pub program: Option<PathBuf>,
}

pub enum Key {
    Known(String),
    /// The app writes it there when it starts
    In(PathBuf),
}

impl Helper {
    /// Works until the app hasn't answered for half a minute. In a container, only a new start finds it again then.
    pub async fn work(&self) {
        let Ok(http) = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build() else { return };
        let (mut on, mut health, mut alone) = (false, None, 0);
        // Claude Code's sign-in, which waits for its code. Without this, it ends
        let mut signing = None;
        loop {
            // Nothing is started before it is switched on
            if on && health.is_none() {
                health = Some(self.look().await);
            }
            let wait = Duty::Wait { on, state: health, sign_in: self.sign_in.clone() };
            // After a sign-in it should be noticed soon
            let patience = if on && health != Some(Health::Ready) { Duration::from_secs(10) } else { POLL * 2 };
            let rest = match tokio::time::timeout(patience, self.duty::<Rest>(&http, &wait)).await {
                Ok(Some(rest)) => rest,
                Ok(None) => {
                    // The app isn't there, or starts just now
                    alone += 1;
                    if alone == 15 {
                        return;
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    continue;
                }
                Err(_) => {
                    health = None;
                    continue;
                }
            };
            alone = 0;
            if !rest.on || !on {
                health = None;
            }
            on = rest.on;
            if !on || health == Some(Health::Ready) {
                signing = None;
            }
            if let Some((number, wish)) = rest.wish {
                let went = match wish {
                    Wish::Start => {
                        // The one before ends first
                        drop(signing.take());
                        let (login, address) = self.sign_in().await.unzip();
                        signing = login;
                        Duty::SignInAt { wish: number, address }
                    }
                    Wish::Code(code) => {
                        if let Some(login) = signing.take() {
                            login.finish(&code).await;
                        }
                        health = Some(self.look().await);
                        Duty::SignedIn { wish: number, yes: health == Some(Health::Ready) }
                    }
                };
                let _ = self.duty::<Value>(&http, &went).await;
            }
            let Some(job) = rest.job else { continue };
            let turn = job.turn;
            let end = tokio::select! {
                end = self.run(&job) => end,
                () = self.over(&http, turn) => continue,
            };
            if end == End::Sorry(Why::SignedOut) {
                health = None;
            }
            let _ = self.duty::<Value>(&http, &Duty::Done { turn, end }).await;
        }
    }

    async fn duty<T: DeserializeOwned>(&self, http: &reqwest::Client, duty: &Duty) -> Option<T> {
        let key = match &self.key {
            Key::Known(key) => key.clone(),
            Key::In(file) => std::fs::read_to_string(file).ok()?.trim().into(),
        };
        let asked = http.post(format!("{}{DESK}", self.app)).bearer_auth(key).timeout(POLL * 2).json(duty).send();
        asked.await.ok()?.error_for_status().ok()?.json().await.ok()
    }

    async fn over(&self, http: &reqwest::Client, turn: u64) {
        while self.duty(http, &Duty::Over { turn }).await != Some(true) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    async fn look(&self) -> Health {
        let Some(mut command) = self.command().await else { return Health::Missing };
        let answer = tokio::time::timeout(Duration::from_secs(20), command.args(["auth", "status", "--json"]).stdin(Stdio::null()).output()).await;
        let said = answer.ok().and_then(Result::ok).and_then(|answer| serde_json::from_slice::<Value>(&answer.stdout).ok());
        if said.is_some_and(|said| said["loggedIn"] == true) { Health::Ready } else { Health::SignedOut }
    }

    /// Starts Claude Code's own sign-in. On your computer it may open the browser by itself, and then needs no code.
    async fn sign_in(&self) -> Option<(SigningIn, String)> {
        let mut command = self.command().await?;
        let mut child = command.args(["auth", "login"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
        let mut said = BufReader::new(child.stdout.take()?).lines();
        let address = async {
            while let Ok(Some(line)) = said.next_line().await {
                if let Some(address) = address_in(&line) {
                    return Some(address);
                }
            }
            None
        };
        let address = tokio::time::timeout(SIGNING, address).await.ok()??;
        Some((SigningIn { child, _said: said }, address))
    }

    /// Claude Code with your own sign-in and nothing else of what is set here: an API key would be used instead of your plan.
    async fn command(&self) -> Option<Command> {
        let program = match &self.program {
            Some(program) => program.clone(),
            None => find().await?,
        };
        let mut command = Command::new(program);
        for (name, _) in std::env::vars_os().filter(|(name, _)| stays_out(&name.to_string_lossy())) {
            command.env_remove(name);
        }
        for name in ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING", "DISABLE_AUTOUPDATER"] {
            command.env(name, "1");
        }
        // The tools are on this computer, where a proxy can't reach them
        let direct = no_proxy(["NO_PROXY", "no_proxy"].iter().find_map(|name| std::env::var(name).ok().filter(|hosts| !hosts.trim().is_empty())));
        command.env("NO_PROXY", &direct).env("no_proxy", &direct);
        command.env("CLAUDE_CODE_MAX_RETRIES", "2").env("MCP_TOOL_TIMEOUT", (PATIENCE + BETWEEN).as_millis().to_string()).kill_on_drop(true);
        #[cfg(windows)]
        // Without a black window
        command.creation_flags(0x0800_0000);
        Some(command)
    }

    async fn run(&self, job: &Job) -> End {
        let sorry = End::Sorry(Why::NotNow);
        let Ok(folder) = Folder::new() else { return sorry };
        let door = json!({ "mcpServers": { "galaxy": { "type": "http", "url": format!("{}{DOOR}", self.app), "headers": { "Authorization": format!("Bearer {}", job.key) } } } });
        // Not as an argument, which every account on the computer can read
        let doors = folder.0.join("tools.json");
        if std::fs::write(&doors, door.to_string()).is_err() {
            return sorry;
        }
        let Some(mut command) = self.command().await else { return sorry };
        let room = folder.0.join("empty");
        if std::fs::create_dir(&room).is_err() {
            return sorry;
        }
        command.args(args(&doors, &job.brief)).current_dir(&room).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let Ok(mut child) = command.spawn() else { return sorry };
        let mut ask = child.stdin.take().expect("it was asked for");
        let answer = async {
            // If it has ended already, its answer says why
            let _ = ask.write_all(job.text.as_bytes()).await;
            drop(ask);
            child.wait_with_output().await
        };
        match tokio::time::timeout(LONGEST, answer).await {
            Ok(Ok(answer)) => end(&answer.stdout),
            _ => sorry,
        }
    }
}

/// A sign-in that waits for the code.
struct SigningIn {
    child: Child,
    /// It would end if nobody listened to it any more
    _said: Lines<BufReader<ChildStdout>>,
}

impl SigningIn {
    async fn finish(mut self, code: &str) {
        let Some(mut ask) = self.child.stdin.take() else { return };
        let done = async {
            ask.write_all(format!("{code}\n").as_bytes()).await?;
            ask.flush().await?;
            self.child.wait().await
        };
        // Whether it worked is what Claude Code says about itself afterwards
        let _ = tokio::time::timeout(SIGNING - Duration::from_secs(20), done).await;
    }
}

/// Where to sign in, if this line says so. Only Claude's own pages count, as the page makes a link of it.
fn address_in(line: &str) -> Option<String> {
    line.split_whitespace().find(|word| is_sign_in(word)).map(Into::into)
}

/// Whether this address is one of Claude's own, where you sign in.
pub fn is_sign_in(address: &str) -> bool {
    SIGN_IN_AT.iter().any(|at| address.starts_with(at))
}

/// The page's tools and nothing else: no files, no commands, no web, none of your settings, and nothing is written down.
fn args(doors: &Path, brief: &str) -> Vec<std::ffi::OsString> {
    let words = [
        "-p", "--output-format", "json", "--model", MODEL, "--effort", EFFORT, "--max-budget-usd", MOST_DOLLARS, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--allowedTools", "mcp__galaxy",
        "--permission-mode", "dontAsk", "--no-session-persistence", "--disable-slash-commands", "--system-prompt", brief, "--mcp-config",
    ];
    words.into_iter().map(Into::into).chain([doors.into()]).collect()
}

/// What Claude Code's last words mean.
fn end(said: &[u8]) -> End {
    let Ok(said) = serde_json::from_slice::<Value>(said) else { return End::Sorry(Why::NotNow) };
    let words = said["result"].as_str().unwrap_or_default().trim();
    if said["is_error"] == false && said["subtype"] == "success" {
        return End::Reply(words.into());
    }
    let words = words.to_lowercase();
    End::Sorry(match said["api_error_status"].as_u64() {
        Some(401) => Why::SignedOut,
        Some(429) => Why::Limit,
        _ if words.contains("not logged in") || words.contains("/login") => Why::SignedOut,
        _ if words.contains("limit") => Why::Limit,
        _ => Why::NotNow,
    })
}

/// Other accounts and other settings. The sign-in for a container, and where you keep yours, stay.
fn stays_out(name: &str) -> bool {
    (name.starts_with("CLAUDE") || name.starts_with("ANTHROPIC")) && !["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"].contains(&name)
}

/// What goes without a proxy: what is set here, and this computer.
fn no_proxy(set: Option<String>) -> String {
    set.into_iter().chain(["localhost,127.0.0.1".into()]).collect::<Vec<_>>().join(",")
}

/// Claude Code in this folder. On Windows, npm puts only a script there, and the program below it.
fn in_folder(folder: &Path, windows: bool) -> Option<PathBuf> {
    let names: &[&str] = if windows { &["claude.exe", "node_modules/@anthropic-ai/claude-code/bin/claude.exe"] } else { &["claude"] };
    names.iter().map(|name| folder.join(name)).find(|file| file.is_file())
}

/// Where Claude Code is. A program that was started from a menu knows fewer places than your terminal does.
async fn find() -> Option<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|home| PathBuf::from(home).join(".local/bin"));
    let paths = std::env::var_os("PATH").unwrap_or_default();
    if let Some(found) = std::env::split_paths(&paths).chain(home).find_map(|folder| in_folder(&folder, cfg!(windows))) {
        return Some(found);
    }
    #[cfg(unix)]
    {
        let shell = std::env::var_os("SHELL")?;
        let asked = Command::new(shell).args(["-lc", "printf '\\n%s' \"$(command -v claude)\""]).stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).output();
        // Somebody's profile can hang
        let said = tokio::time::timeout(Duration::from_secs(5), asked).await.ok()?.ok()?;
        let found = PathBuf::from(String::from_utf8_lossy(&said.stdout).lines().last()?);
        found.is_absolute().then_some(found).filter(|file| file.is_file())
    }
    #[cfg(not(unix))]
    None
}

/// A folder for one question that only your account can open.
struct Folder(PathBuf);

impl Folder {
    fn new() -> io::Result<Folder> {
        let folder = std::env::temp_dir().join(format!("music-galaxy-{}", listen::secret()?));
        let mut new = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut new, 0o700);
        new.create(&folder)?;
        Ok(Folder(folder))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        // Windows keeps the folder of a program that is just ending for a moment longer
        for _ in 0..10 {
            if std::fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// A helper that is part of this program.
pub struct Helping(JoinHandle<()>);

impl Helping {
    /// Ends the question it is working on, and Claude Code with it. Without this, it would go on after the app.
    pub async fn stop(self) {
        self.0.abort();
        let _ = self.0.await;
    }
}

/// Lets a helper on this computer work for the app, at an address of its own that only it knows the keys to.
pub async fn help(agents: Arc<Agents>, program: Option<PathBuf>) -> io::Result<Helping> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let app = format!("http://{}", listener.local_addr()?);
    let helper = Helper { app, key: Key::Known(agents.claude.key().into()), sign_in: "claude auth login".into(), program };
    lock(&agents.claude.state).inside = true;
    tokio::spawn(listen::serve_on(listener, move |request| {
        let agents = agents.clone();
        async move {
            match request.uri().path() {
                _ if !listen::from_here(&request) => json_answer(StatusCode::FORBIDDEN, &Value::Null),
                DESK => agents.claude.answer(request).await,
                DOOR => agents.answer(request).await,
                _ => json_answer(StatusCode::NOT_FOUND, &Value::Null),
            }
        }
    }));
    Ok(Helping(tokio::spawn(async move {
        loop {
            helper.work().await;
            tokio::time::sleep(BETWEEN).await;
        }
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_said_before_comes_first() {
        let said = |role: &str, content: &str| Said { role: role.into(), content: content.into() };
        assert_eq!(in_one(&[]), None);
        assert_eq!(in_one(&[said("user", "play something sad")]).as_deref(), Some("play something sad"));
        let text = in_one(&[said("user", "play Poppy"), said("assistant", "Here she is."), said("user", "louder")]).unwrap();
        assert_eq!(text, "Conversation so far:\n\n<user>\nplay Poppy\n</user>\n<assistant>\nHere she is.\n</assistant>\n\nReply to the user's latest message:\nlouder");
    }

    #[test]
    fn it_gets_the_apps_tools_and_nothing_else() {
        let args: Vec<String> = args(Path::new("/x/tools.json"), "Be brief.").into_iter().map(|word| word.into_string().unwrap()).collect();
        let has = |name: &str, value: &str| args.windows(2).any(|two| two == [name, value]);
        assert!(has("--tools", "") && has("--setting-sources", "") && has("--allowedTools", "mcp__galaxy") && has("--permission-mode", "dontAsk"));
        assert!(has("--mcp-config", "/x/tools.json") && has("--system-prompt", "Be brief.") && has("--max-budget-usd", MOST_DOLLARS));
        assert!(["-p", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"].iter().all(|word| args.contains(&word.to_string())));
    }

    #[test]
    fn only_claudes_own_pages_are_places_to_sign_in() {
        assert_eq!(address_in("https://claude.ai/oauth/authorize?code=true").as_deref(), Some("https://claude.ai/oauth/authorize?code=true"));
        for line in ["Opening browser to sign in…", "https://claude.ai.example.com/", "http://claude.ai/", "see https://example.com/https://claude.ai/"] {
            assert_eq!(address_in(line), None, "{line}");
        }
    }

    #[test]
    fn other_accounts_stay_out() {
        for name in ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDECODE"] {
            assert!(stays_out(name), "{name}");
        }
        for name in ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR", "HOME", "MY_CLAUDE"] {
            assert!(!stays_out(name), "{name}");
        }
    }

    #[test]
    fn a_proxy_isnt_asked_for_this_computer() {
        assert_eq!(no_proxy(None), "localhost,127.0.0.1");
        assert_eq!(no_proxy(Some("example.com".into())), "example.com,localhost,127.0.0.1");
    }

    #[test]
    fn it_finds_what_npm_installed_on_windows() {
        let folder = Folder::new().unwrap();
        let program = folder.0.join("node_modules/@anthropic-ai/claude-code/bin/claude.exe");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(folder.0.join("claude.cmd"), "").unwrap();
        assert_eq!(in_folder(&folder.0, true), None);
        std::fs::write(&program, "").unwrap();
        assert_eq!(in_folder(&folder.0, true), Some(program));
        assert_eq!(in_folder(&folder.0, false), None);
    }

    #[tokio::test(start_paused = true)]
    async fn waiting_behind_another_question_doesnt_count() {
        let desk = Desk::new().unwrap();
        desk.switch(true);
        {
            let mut state = lock(&desk.state);
            (state.health, state.helper.asking) = (Some(Health::Ready), 1);
        }
        let turn = desk.say("", &[Said { role: "user".into(), content: "hello".into() }], Vec::new()).unwrap();
        for _ in 0..8 {
            assert_eq!(desk.follow(turn).await, Step { calls: Vec::new(), end: None });
        }
        let taken = desk.duty(Duty::Wait { on: true, state: Some(Health::Ready), sign_in: String::new() }).await;
        assert_eq!(taken["job"]["turn"], turn);
        assert_eq!(desk.follow(turn).await.end, None);
        tokio::time::advance(LONGEST + BETWEEN).await;
        // Its page is still there
        lock(&desk.state).turn(turn).unwrap().page.asking = 1;
        assert_eq!(desk.follow(turn).await.end, Some(End::Sorry(Why::NotNow)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_sign_in_that_ran_out_isnt_called_ready() {
        let desk = Desk::new().unwrap();
        desk.switch(true);
        lock(&desk.state).helper.asking = 1;
        assert_eq!(desk.standing().await.state, Health::Looking);
        lock(&desk.state).health = Some(Health::Ready);
        assert_eq!(desk.standing().await.state, Health::Ready);
        desk.duty(Duty::Done { turn: 1, end: End::Sorry(Why::SignedOut) }).await;
        assert_eq!(desk.standing().await.state, Health::Looking);
        // Its container is gone. A helper that is part of the program never is
        *lock(&desk.state) = State { on: true, ..State::default() };
        assert_eq!(desk.standing().await.state, Health::Away);
        lock(&desk.state).inside = true;
        assert_eq!(desk.standing().await.state, Health::Looking);
    }

    #[test]
    fn why_it_didnt_work_is_one_word() {
        let said = |said: Value| end(said.to_string().as_bytes());
        assert_eq!(said(json!({ "subtype": "success", "is_error": false, "result": " Here’s Poppy.\n" })), End::Reply("Here’s Poppy.".into()));
        for (words, status, why) in [
            ("Not logged in · Please run /login", Value::Null, Why::SignedOut),
            ("Failed to authenticate", json!(401), Why::SignedOut),
            ("Too many", json!(429), Why::Limit),
            ("You've hit your limit · resets 3pm", Value::Null, Why::Limit),
            ("Overloaded", json!(529), Why::NotNow),
        ] {
            assert_eq!(said(json!({ "subtype": "success", "is_error": true, "result": words, "api_error_status": status })), End::Sorry(why), "{words}");
        }
        assert_eq!(said(json!({ "subtype": "error_max_budget_usd", "is_error": true })), End::Sorry(Why::NotNow));
        assert_eq!(end(b"not json"), End::Sorry(Why::NotNow));
    }
}
