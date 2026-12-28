//! Plays a list of songs through three engines and compares them: plain RustyPipe, Timbre's own
//! engine if it's on this computer, and the combined one. See README.md.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use playback_engine::{Engine, Options, Route, Song, Stream};
use rustypipe::client::RustyPipe;
use rustypipe::param::StreamFilter;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

const HELP: &str = "song-test [options] SONGS

SONGS is a text file. Each line that ends in an 11-character YouTube id is a song. In the form
Artist - Title [Album] 244s id, the combined engine may play another upload of it.

  --timbre FOLDER  also test Timbre's own engine, from its source folder after scripts/setup-engine.sh
  --tokens ELECTRON  give Timbre's engine the tokens that the Timbre app makes for it, with this Electron program
  --engine NAME=PROGRAM|ARGUMENT|...  also test another engine, through one of the helpers in compare/; can be repeated
  --links-only     stop at the address, for a computer that can't reach YouTube's audio servers
  --whole          also download every song completely with the combined engine
  --each-route     also test every route of the combined engine by itself
  --ahead          also test the combined engine when it's told each song before its turn, as the next in line
  --no-rustypipe   leave plain RustyPipe out of the comparison
  --exact          only the very upload in the list, no other one
  --without ROUTE  leave this route out of the combined engine, as if YouTube had closed it; can be repeated
  --limit N        only the first N songs
  --save FILE      write a table with every result";

type Problem = Box<dyn std::error::Error + Send + Sync>;

#[derive(Default)]
struct Settings {
    songs: PathBuf,
    timbre: Option<PathBuf>,
    tokens: Option<PathBuf>,
    engines: Vec<(String, Vec<String>)>,
    links_only: bool,
    whole: bool,
    each_route: bool,
    exact: bool,
    ahead: bool,
    no_rustypipe: bool,
    without: Vec<Route>,
    limit: Option<usize>,
    save: Option<PathBuf>,
}

fn settings() -> Result<Settings, Problem> {
    let mut settings = Settings::default();
    let mut words = std::env::args().skip(1);
    let mut songs = None;
    while let Some(word) = words.next() {
        let mut value = || words.next().ok_or(format!("{word} needs a value"));
        match word.as_str() {
            "--timbre" => settings.timbre = Some(value()?.into()),
            "--tokens" => settings.tokens = Some(value()?.into()),
            "--engine" => {
                let engine = value()?;
                let (name, program) = engine.split_once('=').ok_or("--engine needs NAME=PROGRAM")?;
                settings.engines.push((name.into(), program.split('|').map(str::to_owned).collect()));
            }
            "--links-only" => settings.links_only = true,
            "--whole" => settings.whole = true,
            "--each-route" => settings.each_route = true,
            "--exact" => settings.exact = true,
            "--ahead" => settings.ahead = true,
            "--no-rustypipe" => settings.no_rustypipe = true,
            "--without" => {
                let name = value()?;
                settings.without.push(Route::from_name(&name).ok_or(format!("there is no route {name}"))?);
            }
            "--limit" => settings.limit = Some(value()?.parse()?),
            "--save" => settings.save = Some(value()?.into()),
            other if other.starts_with('-') => return Err(HELP.into()),
            other => songs = Some(other.into()),
        }
    }
    settings.songs = songs.ok_or(HELP)?;
    Ok(settings)
}

/// One of the engines being compared.
enum Player {
    RustyPipe(RustyPipe),
    Timbre(Box<Timbre>),
    Other(Box<Other>),
    Combined(Box<Engine>),
    /// The same, told each song before its turn
    Ahead(Box<Engine>),
}

/// What an engine made of one song.
struct Outcome {
    /// Until there was an address, or audio unless --links-only
    took: Duration,
    /// How it was found, or why not
    result: Result<String, String>,
    /// The time each route took, if there were several
    steps: String,
}

impl Player {
    async fn play(&mut self, checker: &Engine, id: &str, song: Option<&Song>, settings: &Settings) -> Outcome {
        if let (Player::Ahead(engine), Some(song)) = (&*self, song) {
            // A failure shows when the song's turn comes
            let _ = engine.expect(song, &[]).await;
        }
        let started = Instant::now();
        let result = match self {
            Player::RustyPipe(pipe) => plain_rustypipe(pipe, checker, id, settings).await,
            Player::Timbre(timbre) => match timbre.play(checker, id, settings).await {
                Ok(found) => return other_end(checker, started.elapsed(), found).await,
                Err(error) => Err(error),
            },
            Player::Other(other) => match other.play(checker, id, settings).await {
                Ok(found) => return other_end(checker, started.elapsed(), found).await,
                Err(error) => Err(error),
            },
            Player::Combined(engine) | Player::Ahead(engine) => match combined(engine, id, song).await {
                Ok((stream, other)) => {
                    let took = started.elapsed();
                    let mut stream = stream;
                    let result = if stream.is_live() && !settings.links_only {
                        live(engine, &mut stream).await
                    } else if settings.whole {
                        engine.download(&mut stream).await.map(|_| ()).map_err(|error| error.to_string())
                    } else if settings.links_only {
                        Ok(())
                    } else {
                        // The engine starts as soon as one end of the song is there. Does the other come too?
                        let name = stream.user_agent.as_deref();
                        checker.check(&stream.url, name, stream.size).await.map_err(|failure| format!("only one end: {failure}"))
                    };
                    let tries = stream.attempts.len();
                    let steps = stream.attempts.iter().map(|attempt| {
                        let why = attempt.failure.as_ref().map_or("worked".into(), |failure| failure.to_string());
                        format!("{} {} ms {why}", attempt.route, attempt.took.as_millis())
                    });
                    let steps = steps.collect::<Vec<_>>().join("; ");
                    return Outcome { took, steps, result: result.map(|_| format!("{} (try {tries}){other}", stream.route)) };
                }
                Err(error) => Err(error.to_string()),
            },
        };
        Outcome { took: started.elapsed(), result, steps: String::new() }
    }
}

/// The time of the other engines stops at the first bytes from either end, like the combined engine's.
/// Does the other end come too?
async fn other_end(checker: &Engine, took: Duration, (how, address): (String, Option<Address>)) -> Outcome {
    let result = match address {
        Some((url, name, size)) => checker.check(&url, name.as_deref(), size).await,
        None => Ok(()),
    };
    let result = result.map(|_| how).map_err(|failure| format!("only one end: {failure}"));
    Outcome { took, result, steps: String::new() }
}

/// The audio, and which other upload it is, if it is one.
async fn combined(engine: &Engine, id: &str, song: Option<&Song>) -> Result<(Stream, String), playback_engine::Error> {
    let Some(song) = song else { return Ok((engine.stream(id).await?, String::new())) };
    let (stream, substitute) = engine.stream_song(song, &[]).await?;
    let other = substitute.map(|other| format!(", {} upload {}: {} - {}", other.same.name(), stream.video_id, other.artist, other.title));
    Ok((stream, other.unwrap_or_default()))
}

/// Reads the first segments of a live stream, as a listener would.
async fn live(engine: &Engine, stream: &mut Stream) -> Result<(), String> {
    let mut number = None;
    for _ in 0..3 {
        let segment = engine.read_live(stream, number).await.map_err(|error| error.to_string())?;
        number = Some(segment.ok_or("the broadcast is over")?.number + 1);
    }
    Ok(())
}

/// RustyPipe as its own instructions say to use it.
async fn plain_rustypipe(pipe: &RustyPipe, checker: &Engine, id: &str, settings: &Settings) -> Result<String, String> {
    let (query, song) = (pipe.query(), id.to_owned());
    let player = tokio::spawn(async move { query.player(song).await }).await;
    let player = player.map_err(|_| "RustyPipe crashed")?.map_err(|error| error.to_string())?;
    let audio = player.select_audio_stream(&StreamFilter::default()).ok_or("no audio")?;
    if !settings.links_only {
        let user_agent = pipe.query().user_agent(player.client_type).into_owned();
        checker.check(&audio.url, Some(&user_agent), audio.size).await.map_err(|failure| failure.to_string())?;
    }
    Ok(format!("{:?}", player.client_type))
}

/// Where a song's audio is, the app name to send along, and its size.
type Address = (String, Option<String>, u64);

/// Timbre's engine: a Java program that Timbre talks to in lines of JSON.
struct Timbre {
    _program: Child,
    questions: ChildStdin,
    answers: Lines<BufReader<ChildStdout>>,
    count: usize,
    tokens: Option<Tokens>,
}

/// Makes the tokens Timbre's engine asks for, in a hidden browser window as the Timbre app does.
struct Tokens {
    _program: Child,
    questions: ChildStdin,
    answers: Lines<BufReader<ChildStdout>>,
    made: usize,
    missed: usize,
}

impl Tokens {
    fn start(electron: &Path, timbre: &Path) -> Result<Tokens, Problem> {
        let mut program = Command::new(electron)
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/timbre-tokens.cjs"))
            .arg(timbre)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Electron isn't at {}: {error}", electron.display()))?;
        let questions = program.stdin.take().expect("asked for");
        let answers = BufReader::new(program.stdout.take().expect("asked for")).lines();
        Ok(Tokens { _program: program, questions, answers, made: 0, missed: 0 })
    }

    async fn send(&mut self, question: &Value) -> Result<(), String> {
        self.questions.write_all(format!("{question}\n").as_bytes()).await.map_err(|_| "the token maker stopped".into())
    }

    /// Null when it can't make one, which Timbre's engine understands.
    async fn make(&mut self, question: &Value) -> Result<Value, String> {
        self.send(question).await?;
        let answer = async {
            while let Ok(Some(line)) = self.answers.next_line().await {
                // Electron may print lines of its own, and an earlier answer may come late
                let answer: Value = serde_json::from_str(&line).unwrap_or_default();
                if answer["id"] == question["id"] {
                    return Ok(answer["made"].clone());
                }
            }
            Err("the token maker stopped")
        };
        let made = tokio::time::timeout(Duration::from_secs(15), answer).await.unwrap_or(Ok(Value::Null))?;
        if made.is_null() { self.missed += 1 } else { self.made += 1 }
        Ok(made)
    }
}

impl Drop for Timbre {
    fn drop(&mut self) {
        if let Some(Tokens { made, missed, .. }) = &self.tokens {
            eprintln!("\rTimbre was given {made} tokens; {missed} could not be made");
        }
    }
}

impl Timbre {
    async fn start(folder: &Path, electron: Option<&Path>) -> Result<Timbre, Problem> {
        let mut program = Command::new(folder.join(".runtime/java/bin/java"))
            .args(["-Xmx512m", "-cp"])
            .arg(folder.join("engine/build/install/lib/*"))
            .arg("MainKt")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Timbre's engine isn't in {}: {error}", folder.display()))?;
        let questions = program.stdin.take().expect("asked for");
        let answers = BufReader::new(program.stdout.take().expect("asked for")).lines();
        let tokens = electron.map(|electron| Tokens::start(electron, folder)).transpose()?;
        let mut timbre = Timbre { _program: program, questions, answers, count: 0, tokens };
        // As Timbre does when it starts
        let _ = timbre.ask(json!({ "type": "prepare" })).await;
        Ok(timbre)
    }

    async fn ask(&mut self, mut question: Value) -> Result<Value, String> {
        self.count += 1;
        let id = self.count.to_string();
        question["id"] = json!(id);
        self.send(&question).await?;
        loop {
            let line = tokio::time::timeout(Duration::from_secs(125), self.answers.next_line());
            let line = line.await.map_err(|_| "no answer")?.map_err(|error| error.to_string())?.ok_or("it stopped")?;
            let answer: Value = serde_json::from_str(&line).map_err(|error| error.to_string())?;
            match answer["type"].as_str() {
                Some("token") => {
                    let value = match &mut self.tokens {
                        Some(tokens) => tokens.make(&answer).await?,
                        None => Value::Null,
                    };
                    self.send(&json!({ "type": "tokenResult", "id": answer["id"], "value": value })).await?;
                }
                Some("invalidateTokens") => {
                    if let Some(tokens) = &mut self.tokens {
                        tokens.send(&answer).await?;
                    }
                }
                Some("result") if answer["id"] == json!(id) => {
                    return match answer["error"].as_str() {
                        Some(error) => Err(error.into()),
                        None => Ok(answer["value"].clone()),
                    };
                }
                _ => {}
            }
        }
    }

    async fn send(&mut self, message: &Value) -> Result<(), String> {
        self.questions.write_all(format!("{message}\n").as_bytes()).await.map_err(|error| error.to_string())
    }

    /// Like Timbre, tries up to three more times without the routes whose audio was refused.
    async fn play(&mut self, checker: &Engine, id: &str, settings: &Settings) -> Result<(String, Option<Address>), String> {
        let mut excluded: Vec<Value> = Vec::new();
        loop {
            let question = json!({ "type": "extract", "videoId": id, "refresh": !excluded.is_empty(), "excludedClients": excluded });
            let found = self.ask(question).await?;
            let profile = found["profile"].as_str().unwrap_or("?").to_owned();
            if settings.links_only {
                return Ok((profile, None));
            }
            // Live streams have none
            let size = found["contentLength"].as_u64().unwrap_or(0);
            let (url, name) = (found["url"].as_str().ok_or("no address")?, found["headers"]["User-Agent"].as_str());
            match checker.check_quickly(url, name, size).await {
                Ok(()) => return Ok((profile, Some((url.into(), name.map(str::to_owned), size)))),
                Err(failure) if excluded.len() >= 3 => return Err(failure.to_string()),
                Err(_) => excluded.push(json!(profile)),
            }
        }
    }
}

/// Another engine, through a helper that takes `{"id":1,"videoId":"..."}` and answers with an address
/// or an error, one line each. It says `{"ready":true}` first.
struct Other {
    _program: Child,
    questions: ChildStdin,
    answers: Lines<BufReader<ChildStdout>>,
    count: u64,
}

impl Other {
    async fn start(name: &str, program: &[String]) -> Result<Other, Problem> {
        let mut program = Command::new(&program[0])
            .args(&program[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("{name} doesn't start: {error}"))?;
        let questions = program.stdin.take().expect("asked for");
        let answers = BufReader::new(program.stdout.take().expect("asked for")).lines();
        let mut other = Other { _program: program, questions, answers, count: 0 };
        let ready = other.answer().await.map_err(|error| format!("{name} doesn't start: {error}"))?;
        if ready["ready"] != true {
            return Err(format!("{name} doesn't start: {ready}").into());
        }
        Ok(other)
    }

    async fn answer(&mut self) -> Result<Value, String> {
        let line = tokio::time::timeout(Duration::from_secs(60), self.answers.next_line()).await;
        let line = line.map_err(|_| "no answer")?.map_err(|error| error.to_string())?.ok_or("it stopped")?;
        serde_json::from_str(&line).map_err(|error| error.to_string())
    }

    /// Like Timbre's engine, one that can leave routes out gets another chance when its audio is refused.
    async fn play(&mut self, checker: &Engine, id: &str, settings: &Settings) -> Result<(String, Option<Address>), String> {
        let mut without: Vec<Value> = Vec::new();
        loop {
            self.count += 1;
            let question = json!({ "id": self.count, "videoId": id, "without": without });
            self.questions.write_all(format!("{question}\n").as_bytes()).await.map_err(|_| "it stopped")?;
            // An answer that came too late may still be waiting
            let found = loop {
                let answer = self.answer().await?;
                if answer["id"] == self.count {
                    break answer;
                }
            };
            if let Some(error) = found["error"].as_str() {
                return Err(error.into());
            }
            let how = found["how"].as_str().unwrap_or("found").to_owned();
            if settings.links_only {
                return Ok((how, None));
            }
            let (url, name) = (found["url"].as_str().ok_or("no address")?, found["userAgent"].as_str());
            let size = found["size"].as_u64().unwrap_or(0);
            match checker.check_quickly(url, name, size).await {
                Ok(()) => return Ok((how, Some((url.into(), name.map(str::to_owned), size)))),
                Err(failure) if found["how"].is_null() || without.len() >= 3 => return Err(failure.to_string()),
                Err(_) => without.push(json!(how)),
            }
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Problem> {
    let settings = settings()?;
    let text = std::fs::read_to_string(&settings.songs)?;
    let songs: Vec<(&str, &str)> = text.lines().filter_map(song).take(settings.limit.unwrap_or(usize::MAX)).collect();
    if songs.is_empty() {
        return Err("there are no songs in that file".into());
    }

    // Fetches the other engines' audio, so all are judged alike. Each has its own: with a shared one, an
    // engine profits from the connection that was opened for the one before it.
    let new_checkers = |players: &[(String, Player)]| players.iter().map(|_| Engine::new(Options::default())).collect::<Result<Vec<_>, _>>();
    let mut players = start(&settings).await?;
    let mut checkers = new_checkers(&players)?;
    let mut others = String::new();
    let mut table = "engine\tworked\tmilliseconds\thow or why not\tsong\troutes\n".to_owned();
    let mut outcomes: Vec<Vec<Outcome>> = players.iter().map(|_| Vec::new()).collect();
    for (number, (id, line)) in songs.iter().enumerate() {
        if number > 0 && number % SONGS_PER_START == 0 {
            players = match start(&settings).await {
                Ok(players) => players,
                Err(error) => {
                    eprintln!("\rstopped after {number} songs: {error}");
                    break;
                }
            };
            checkers = new_checkers(&players)?;
        }
        eprint!("\rsong {} of {}", number + 1, songs.len());
        // Take turns going first, so no engine profits from the others' work
        for turn in 0..players.len() {
            let which = (number + turn) % players.len();
            let (name, player) = &mut players[which];
            // A route by itself shows what that route can do
            let named = if settings.exact || !name.starts_with("combined") { None } else { details(line) };
            let outcome = player.play(&checkers[which], id, named.as_ref(), &settings).await;
            if let Ok((_, other)) = outcome.result.as_ref().map(|how| how.split_once(", ").unwrap_or((how, ""))) {
                if !other.is_empty() {
                    others += &format!("{line}\n    {} ms, {other}\n", outcome.took.as_millis());
                }
            }
            let (worked, how) = match &outcome.result {
                Ok(how) => ("yes", how),
                Err(why) => ("no", why),
            };
            table += &format!("{name}\t{worked}\t{}\t{how}\t{}\t{}\n", outcome.took.as_millis(), line.replace('\t', " "), outcome.steps);
            outcomes[which].push(outcome);
        }
        if let Some(file) = &settings.save {
            std::fs::write(file, &table)?;
        }
    }

    println!("\r{} songs, {}\n", outcomes[0].len(), if settings.links_only { "addresses only: no audio was fetched" } else { "audio fetched from the start and the end of each" });
    println!("{:<20} {:>6} {:>10} {:>12}  how", "engine", "worked", "typical ms", "slow 10% ms");
    for ((name, _), outcomes) in players.iter().zip(&outcomes) {
        let mut times: Vec<u128> = outcomes.iter().filter(|o| o.result.is_ok()).map(|o| o.took.as_millis()).collect();
        times.sort_unstable();
        let at = |part: usize| times.get((times.len() * part / 100).min(times.len().saturating_sub(1))).copied().unwrap_or(0);
        let mut ways: HashMap<&str, usize> = HashMap::new();
        for how in outcomes.iter().filter_map(|o| o.result.as_ref().ok()) {
            // Without the other upload's id and name
            *ways.entry(how.split(" upload ").next().unwrap_or(how)).or_default() += 1;
        }
        let mut ways: Vec<_> = ways.into_iter().collect();
        ways.sort_by_key(|(how, count)| (std::cmp::Reverse(*count), *how));
        let ways: Vec<String> = ways.iter().map(|(how, count)| format!("{count} {how}")).collect();
        println!("{name:<20} {:>6} {:>10} {:>12}  {}", times.len(), at(50), at(90), ways.join(", "));
    }
    if !others.is_empty() {
        println!("\nPlayed from another upload, by name and length:\n{others}");
    }
    Ok(())
}

/// Songs before every engine is started afresh. An engine keeps its connection, and from a shared
/// address, such as a cloud computer's, YouTube can refuse one connection for every song. With a
/// single start, luck would decide.
const SONGS_PER_START: usize = 10;

async fn start(settings: &Settings) -> Result<Vec<(String, Player)>, Problem> {
    let engine = |routes: Vec<Route>| Engine::new(Options { routes, check_audio: !settings.links_only, ..Options::default() });
    let pipe = RustyPipe::builder().no_storage().no_reporter().build()?;
    // On its own task, because RustyPipe crashes (panics) here when YouTube doesn't answer
    let query = pipe.query();
    let _ = tokio::spawn(async move { query.get_visitor_data(false).await }).await;
    let mut players = Vec::new();
    if !settings.no_rustypipe {
        players.push(("RustyPipe".to_owned(), Player::RustyPipe(pipe)));
    }
    if let Some(folder) = &settings.timbre {
        players.push(("Timbre".into(), Player::Timbre(Timbre::start(folder, settings.tokens.as_deref()).await?.into())));
    }
    for (name, program) in &settings.engines {
        players.push((name.clone(), Player::Other(Other::start(name, program).await?.into())));
    }
    let combined = engine(Route::ALL.into_iter().filter(|route| !settings.without.contains(route)).collect())?;
    combined.prepare().await;
    players.push(("combined".into(), Player::Combined(combined.into())));
    if settings.ahead {
        let ahead = engine(Route::ALL.into_iter().filter(|route| !settings.without.contains(route)).collect())?;
        ahead.prepare().await;
        players.push(("combined, told ahead".into(), Player::Ahead(ahead.into())));
    }
    if settings.each_route {
        for route in Route::ALL {
            let alone = engine(vec![route])?;
            alone.prepare().await;
            players.push((format!("only {route}"), Player::Combined(alone.into())));
        }
    }
    Ok(players)
}

/// The id and the whole line, if the line ends in an id.
fn song(line: &str) -> Option<(&str, &str)> {
    let id = line.split_whitespace().last()?;
    let valid = id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    valid.then_some((id, line))
}

/// Name and length, from a line like "Artist - Title [Album] 244s id".
fn details(line: &str) -> Option<Song> {
    let (rest, id) = line.trim_end().rsplit_once(' ')?;
    let (rest, length) = rest.rsplit_once(' ')?;
    let seconds: u32 = length.strip_suffix('s')?.parse().ok()?;
    let (artist, title) = rest.rsplit_once(" [")?.0.split_once(" - ")?;
    Some(Song { video_id: id.into(), title: title.into(), artist: artist.into(), duration_ms: Some(seconds * 1000) })
}
