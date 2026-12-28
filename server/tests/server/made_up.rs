//! A made-up engine, a server around it, and a very plain player.

use std::collections::HashMap;
use std::io::{self, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use engine_server::{serve, App, Keys, Log, Question, Settings, Source, Times};
use playback_engine::{Attempt, Error, Failure, Route, Sameness, Stream, Substitute};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Semaphore};
use tokio::task::JoinHandle;

/// Stands in the made-up engine's errors and addresses, and may never come out.
pub const IP: &str = "203.0.113.7";
pub const SIZE: u64 = 1_300_000;
/// Where the audio of "breaks" and "switches" stops working
pub const BREAK: u64 = 600_000;

pub const SONG: &str = "goodsong_-1";
pub const OTHER_SONG: &str = "goodsong_-2";
/// Ends in a gap where the made-up engine waits until it is let go
pub const SLOW: &str = "slowsong__1";
pub const REFUSED: &str = "refusedsong";
pub const REPLACEMENT: &str = "replacement";
pub const PLAIN: &str = "nolength__1";
pub const BREAKS: &str = "breaks____1";
pub const SWITCHES: &str = "switches__1";
pub const CRASHES: &str = "crashes___1";
pub const READ_CRASHES: &str = "readcrash_1";
pub const HUGE: &str = "hugesong__1";
/// Its address runs out in a minute
pub const SHORT_LIVED: &str = "shortlived1";

/// Every file starts as a WebM file does, or the engine takes it for something else.
pub fn byte(place: u64) -> u8 {
    match [0x1a, 0x45, 0xdf, 0xa3].get(place as usize) {
        Some(start) => *start,
        None => (place * 31 + place / 251) as u8,
    }
}

pub fn audio(from: u64, to: u64) -> Vec<u8> {
    (from..to).map(byte).collect()
}

/// What the song named by its id does is in its name.
#[derive(Default)]
pub struct Counts {
    pub finds: AtomicUsize,
    pub stopped: AtomicUsize,
    pub given: AtomicU64,
}

pub struct MadeUp {
    pub counts: Arc<Counts>,
    /// Slow searches need one of these to end
    pub go: Arc<Semaphore>,
    /// The songs that have broken off, which now only have another file
    broken: Mutex<HashMap<String, u64>>,
}

struct Stopped(Arc<Counts>);
impl Drop for Stopped {
    fn drop(&mut self) {
        self.0.stopped.fetch_add(1, Ordering::SeqCst);
    }
}

pub fn address(name: &str) -> String {
    format!("https://rr1.googlevideo.com/videoplayback?ip={IP}&route={name}")
}

fn failed(failure: Failure) -> Vec<Attempt> {
    vec![Attempt { route: Route::VisionPro, took: Duration::ZERO, failure: Some(failure) }]
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()
}

pub fn stream(id: &str) -> Stream {
    let plain = id == PLAIN;
    Stream {
        video_id: id.into(),
        route: Route::VisionPro,
        url: address("first"),
        user_agent: None,
        itag: 251,
        mime: "audio/webm; codecs=\"opus\"".into(),
        bitrate: 130_000,
        size: match id {
            "livestream1" => 0,
            HUGE => 1_000_000_000,
            _ => SIZE,
        },
        duration_ms: (!plain).then_some(200_000),
        loudness_db: (!plain).then_some(-3.5),
        expires_at: (id == SHORT_LIVED).then(|| now() + 60),
        attempts: failed(Failure::AudioRefused(address("refused"))),
    }
}

impl MadeUp {
    fn known(&self, id: &str) -> Stream {
        let mut stream = stream(id);
        if let Some(size) = self.broken.lock().unwrap().get(id) {
            stream.size = *size;
        }
        stream
    }

    async fn look(&self, id: &str) -> Result<Stream, Error> {
        self.counts.finds.fetch_add(1, Ordering::SeqCst);
        let _stopped = Stopped(self.counts.clone());
        let text = || address("error");
        match id {
            _ if id.starts_with("slowsong") => self.go.acquire().await.unwrap().forget(),
            CRASHES => panic!("crashed at {}", text()),
            "agelimit__1" => return Err(Error::AgeRestricted(failed(Failure::AgeRestricted))),
            REFUSED | "gonesong__1" => return Err(Error::Unavailable(failed(Failure::Unavailable(text())))),
            "livestream2" => return Err(Error::NoRoute(failed(Failure::NoLiveAudio))),
            "noroute___1" => return Err(Error::NoRoute(failed(Failure::Blocked(text())))),
            "offline___1" => return Err(Error::Offline(failed(Failure::Network(text())))),
            _ => {}
        }
        Ok(self.known(id))
    }
}

impl Source for MadeUp {
    async fn find(&self, question: &Question) -> Result<(Stream, Option<Substitute>), Error> {
        if question.video_id == REFUSED && question.song.is_some() {
            let other = Substitute { title: "Go (Official)".into(), artist: "Somebody".into(), same: Sameness::OfficialVideo };
            return Ok((self.look(REPLACEMENT).await?, Some(other)));
        }
        Ok((self.look(&question.video_id).await?, None))
    }

    async fn find_file(&self, video_id: &str, _: u32, _: u64) -> Result<Stream, Error> {
        self.look(video_id).await
    }

    async fn read(&self, stream: &mut Stream, start: u64, end: u64, mut give: impl FnMut(Vec<u8>) + Send) -> Result<(), Error> {
        tokio::task::yield_now().await;
        if end > BREAK && stream.url == address("first") {
            match stream.video_id.as_str() {
                BREAKS => {
                    self.broken.lock().unwrap().insert(BREAKS.into(), SIZE + 1);
                    return Err(Error::OtherVersion(Box::new(self.known(BREAKS))));
                }
                SWITCHES => {
                    stream.url = address("second");
                    stream.route = Route::YoutubeCreate;
                }
                READ_CRASHES => panic!("crashed at {}", stream.url),
                _ => {}
            }
        }
        self.counts.given.fetch_add(end - start, Ordering::SeqCst);
        for from in (start..end).step_by(16_384) {
            give(audio(from, end.min(from + 16_384)));
        }
        Ok(())
    }
}

#[derive(Clone, Default)]
pub struct Written(Arc<Mutex<Vec<u8>>>);

impl Written {
    pub fn text(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

impl Write for Written {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// An empty folder of its own for each test.
pub fn folder() -> PathBuf {
    static NUMBER: AtomicUsize = AtomicUsize::new(0);
    let number = NUMBER.fetch_add(1, Ordering::SeqCst);
    let folder = std::env::temp_dir().join(format!("engine-server-{}-{number}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

/// Runs one of the commands on this folder and gives what it showed.
pub fn command(folder: &std::path::Path, arguments: &[&str]) -> Result<String, String> {
    let mut shown = Vec::new();
    engine_server::command(arguments, |_| None, folder, 1, &mut shown)?;
    Ok(String::from_utf8(shown).unwrap().trim_end().into())
}

/// Fast enough for tests.
pub fn times() -> Times {
    Times {
        request: Duration::from_millis(500),
        idle: Duration::from_millis(600),
        look: Duration::from_millis(50),
        goodbye: Duration::from_millis(700),
        ..Times::default()
    }
}

pub struct Server<S: Source = MadeUp> {
    pub app: Arc<App<S>>,
    pub at: SocketAddr,
    pub folder: PathBuf,
    pub key: String,
    pub log: Written,
    pub counts: Arc<Counts>,
    pub go: Arc<Semaphore>,
    pub stop: Option<oneshot::Sender<()>>,
    pub running: JoinHandle<()>,
}

impl<S: Source> Drop for Server<S> {
    fn drop(&mut self) {
        self.running.abort();
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

pub async fn start() -> Server {
    start_with(Settings::default(), times()).await
}

pub async fn start_with(settings: Settings, times: Times) -> Server {
    let folder = folder();
    let key = command(&folder, &["key", "add", "phone"]).unwrap();
    start_in(folder, key, settings, times).await
}

pub async fn start_in(folder: PathBuf, key: String, settings: Settings, times: Times) -> Server {
    let (counts, go) = (Arc::<Counts>::default(), Arc::new(Semaphore::new(0)));
    let source = MadeUp { counts: counts.clone(), go: go.clone(), broken: Mutex::default() };
    let mut server = start_around(source, folder, key, settings, times).await;
    // These two belong to the made-up engine
    (server.counts, server.go) = (counts, go);
    server
}

pub async fn start_around<S: Source>(source: S, folder: PathBuf, key: String, settings: Settings, times: Times) -> Server<S> {
    let log = Written::default();
    let keys = Keys::open(&folder, Log::new(log.clone()));
    let app = Arc::new(App::new(source, keys, settings, times, Log::new(log.clone())));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    let served = app.clone();
    let running = tokio::spawn(async move {
        serve(served, listener, async {
            let _ = stopped.await;
        })
        .await
    });
    Server { app, at, folder, key, log, counts: Arc::default(), go: Arc::new(Semaphore::new(0)), stop: Some(stop), running }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub fn error(&self) -> (u16, String) {
        (self.status, self.json()["error"].as_str().unwrap_or_default().into())
    }

    /// Did as much arrive as was promised?
    pub fn is_complete(&self) -> bool {
        self.headers["content-length"] == self.body.len().to_string()
    }
}

impl<S: Source> Server<S> {
    pub async fn connect(&self) -> TcpStream {
        TcpStream::connect(self.at).await.unwrap()
    }

    /// Sends a request and leaves the connection open.
    pub async fn send(&self, method: &str, path: &str, headers: &[(&str, &str)]) -> TcpStream {
        let mut connection = self.connect().await;
        let mut text = format!("{method} {path} HTTP/1.1\r\nHost: server\r\nConnection: close\r\n");
        for (name, value) in headers {
            text += &format!("{name}: {value}\r\n");
        }
        connection.write_all(format!("{text}\r\n").as_bytes()).await.unwrap();
        connection
    }

    pub async fn ask(&self, method: &str, path: &str, headers: &[(&str, &str)]) -> Reply {
        hear(self.send(method, path, headers).await).await
    }

    pub async fn get(&self, path: &str) -> Reply {
        self.ask("GET", path, &[("Authorization", &format!("Bearer {}", self.key))]).await
    }

    /// Asks for a song and gives the path of its audio.
    pub async fn find(&self, id: &str) -> String {
        let reply = self.get(&format!("/v1/songs/{id}")).await;
        assert_eq!(reply.status, 200, "{:?}", reply.json());
        reply.json()["audio"].as_str().unwrap().into()
    }

    pub async fn listen(&self, path: &str, range: &str) -> Reply {
        self.ask("GET", path, &[("Range", range)]).await
    }

    pub async fn status(&self) -> Value {
        self.get("/v1/status").await.json()
    }
}

pub fn read_reply(all: &[u8]) -> Reply {
    let end = all.windows(4).position(|four| four == b"\r\n\r\n").unwrap_or_else(|| panic!("no answer: {all:?}"));
    let head = String::from_utf8(all[..end].to_vec()).unwrap();
    let mut lines = head.lines();
    let status = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let headers = lines.filter_map(|line| line.split_once(": ")).map(|(name, value)| (name.to_lowercase(), value.into())).collect();
    Reply { status, headers, body: all[end + 4..].to_vec() }
}

pub async fn hear(mut connection: TcpStream) -> Reply {
    let mut all = Vec::new();
    // A connection that is cut off gives an error after what came through
    let heard = tokio::time::timeout(Duration::from_secs(10), connection.read_to_end(&mut all)).await;
    let _ = heard.expect("the server closes the connection");
    read_reply(&all)
}

/// Waits until this is so, but not forever.
pub async fn until(what: &str, is_so: impl Fn() -> bool) {
    for _ in 0..1000 {
        if is_so() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("it never happened: {what}");
}
