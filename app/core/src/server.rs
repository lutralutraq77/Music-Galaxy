//! Plays what is on this computer. For the rest it asks the user's own engine server first and goes on alone when that doesn't work (A1 and A2 in docs/spec.md).

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use engine_server::{file, Question, Source};
use playback_engine::{Error, Route, Sameness, Stream, Substitute};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::downloads::Cellar;
use crate::lock;

/// Where the user's server is, and the key it knows this app by.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Server {
    pub address: String,
    pub key: String,
}

/// Without the key, so it can't end up in a message by accident.
impl std::fmt::Debug for Server {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Server").finish_non_exhaustive()
    }
}

impl Server {
    /// Whether this is the server at that address, however that is written.
    pub(crate) fn is_at(&self, address: &str) -> bool {
        let there = Server { address: address.into(), key: self.key.clone() }.tidy();
        there.is_some_and(|there| self.tidy().is_some_and(|here| here.address == there.address))
    }

    /// `http://192.168.1.5:7411/` without the end, or nothing if it isn't an address.
    pub fn tidy(&self) -> Option<Server> {
        let url = reqwest::Url::parse(self.address.trim()).ok()?;
        let plain = url.path() == "/" && url.query().is_none() && url.fragment().is_none() && url.username().is_empty() && url.password().is_none();
        let key = self.key.trim();
        let fits = plain && ["http", "https"].contains(&url.scheme()) && !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_graphic());
        fits.then(|| Server { address: url.as_str().trim_end_matches('/').into(), key: key.into() })
    }
}

/// How long things may take. The tests can't wait for minutes.
#[derive(Debug, Clone)]
pub struct Patience {
    /// For the server's answer to a song
    pub answer: Duration,
    /// For the next audio from the server
    pub audio: Duration,
    /// How long the server is left alone after it failed
    pub alone: Duration,
    /// For the speech model to say what it heard
    pub words: Duration,
}

impl Default for Patience {
    fn default() -> Patience {
        Patience { answer: Duration::from_secs(3), audio: Duration::from_secs(4), alone: Duration::from_secs(60), words: Duration::from_secs(15) }
    }
}

#[derive(Default)]
struct State {
    server: Option<Server>,
    alone_until: Option<Instant>,
    wrong_key: bool,
}

/// The songs that are here, the user's server, if there is one, and an engine of its own behind it.
pub struct Both<S> {
    here: Arc<Cellar>,
    own: S,
    http: reqwest::Client,
    patience: Patience,
    state: Mutex<State>,
}

/// Why the server gave no song.
enum No {
    /// It is off, can't reach YouTube or doesn't know the key: no use asking again soon
    Leave { wrong_key: bool },
    ThisSong,
}

impl<S: Source> Both<S> {
    pub(crate) fn new(own: S, here: Arc<Cellar>, patience: Patience) -> Result<Both<S>, reqwest::Error> {
        let http = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).connect_timeout(patience.answer).build()?;
        Ok(Both { here, own, http, patience, state: Mutex::default() })
    }

    /// Uses this server from now on, or none.
    pub fn set(&self, server: Option<Server>) {
        let mut state = lock(&self.state);
        if state.server != server {
            *state = State { server, ..State::default() };
        }
    }

    pub fn wrong_key(&self) -> bool {
        lock(&self.state).wrong_key
    }

    fn server(&self) -> Option<Server> {
        let state = lock(&self.state);
        state.server.clone().filter(|_| state.alone_until.is_none_or(|until| until <= Instant::now()))
    }

    async fn ask(&self, question: &Question) -> Option<(Stream, Option<Substitute>)> {
        let server = self.server()?;
        let answer = tokio::time::timeout(self.patience.answer, self.request(&server, question)).await;
        let (alone, wrong_key, found) = match answer.unwrap_or(Err(No::Leave { wrong_key: false })) {
            Ok(found) => (false, false, Some(found)),
            Err(No::ThisSong) => (false, false, None),
            Err(No::Leave { wrong_key }) => (true, wrong_key, None),
        };
        let mut state = lock(&self.state);
        // Another one may have been filled in meanwhile
        if state.server.as_ref() == Some(&server) {
            state.wrong_key = wrong_key;
            state.alone_until = alone.then(|| Instant::now() + self.patience.alone);
        }
        found
    }

    async fn request(&self, server: &Server, question: &Question) -> Result<(Stream, Option<Substitute>), No> {
        let leave = |_| No::Leave { wrong_key: false };
        let mut url = reqwest::Url::parse(&format!("{}/v1/songs/{}", server.address, question.video_id)).map_err(|_| No::ThisSong)?;
        if let Some(song) = &question.song {
            url.query_pairs_mut().append_pair("title", &song.title).append_pair("artist", &song.artist);
            if let Some(length) = song.duration_ms {
                url.query_pairs_mut().append_pair("durationMs", &length.to_string());
            }
        }
        let response = self.http.get(url).bearer_auth(&server.key).send().await.map_err(leave)?;
        let good = response.status().is_success();
        let answer: Value = response.json().await.map_err(leave)?;
        if good {
            return read_answer(&answer, server).ok_or(No::Leave { wrong_key: false });
        }
        Err(match answer["error"].as_str() {
            Some("NOT_ALLOWED") => No::Leave { wrong_key: true },
            Some("NETWORK") | None => No::Leave { wrong_key: false },
            Some(_) => No::ThisSong,
        })
    }

    fn is_from_server(&self, stream: &Stream) -> bool {
        // The own engine's addresses never have this path
        stream.url.contains("/v1/songs/") && stream.url.contains("?ticket=")
    }

    /// Reads from the server until it is done or breaks. Says how far it came.
    async fn read_server(&self, stream: &Stream, start: u64, end: u64, give: &mut (impl FnMut(Vec<u8>) + Send)) -> u64 {
        let mut at = start;
        let request = self.http.get(&stream.url).header("Range", format!("bytes={start}-{}", end - 1)).send();
        let Ok(Ok(mut response)) = tokio::time::timeout(self.patience.answer, request).await else { return at };
        if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return at;
        }
        while at < end {
            let Ok(Ok(Some(bytes))) = tokio::time::timeout(self.patience.audio, response.chunk()).await else { break };
            let bytes = &bytes[..bytes.len().min((end - at) as usize)];
            at += bytes.len() as u64;
            give(bytes.to_vec());
        }
        at
    }
}

/// The answer to Q1 as the engine would have given it.
fn read_answer(answer: &Value, server: &Server) -> Option<(Stream, Option<Substitute>)> {
    let text = |name: &str| answer[name].as_str().map(String::from);
    let path = text("audio").filter(|path| path.starts_with("/v1/songs/") && path.contains("?ticket="))?;
    let (itag, size) = answer["file"].as_str()?.split_once('-')?;
    let stream = Stream {
        video_id: text("videoId")?,
        route: text("route").and_then(|name| Route::from_name(&name)).unwrap_or(Route::VisionPro),
        url: format!("{}{path}", server.address),
        user_agent: None,
        itag: itag.parse().ok()?,
        mime: text("mimeType")?,
        // Nobody asks for it here
        bitrate: 0,
        size: size.parse().ok().filter(|size| *size > 0)?,
        duration_ms: answer["durationMs"].as_u64().map(|length| length as u32),
        loudness_db: answer["loudnessDb"].as_f64().map(|loudness| loudness as f32),
        expires_at: answer["ticketExpires"].as_u64().map(|time| time / 1000),
        attempts: Vec::new(),
    };
    let instead = &answer["substitute"];
    let substitute = instead.is_object().then(|| Substitute {
        title: instead["title"].as_str().unwrap_or_default().into(),
        artist: instead["artist"].as_str().unwrap_or_default().into(),
        same: SAMENESS.into_iter().find(|same| Some(same.name()) == instead["same"].as_str()).unwrap_or(Sameness::OtherVersion),
    });
    Some((stream, substitute))
}

const SAMENESS: [Sameness; 5] = [Sameness::Moved, Sameness::Official, Sameness::OfficialVideo, Sameness::Listener, Sameness::OtherVersion];

impl<S: Source> Source for Both<S> {
    async fn find(&self, question: &Question) -> Result<(Stream, Option<Substitute>), Error> {
        match self.ask(question).await {
            Some(found) => Ok(found),
            None => self.own.find(question).await,
        }
    }

    async fn find_file(&self, video_id: &str, itag: u32, size: u64) -> Result<Stream, Error> {
        if let Some(sound) = self.here.sound(|sound| (sound.video_id.as_str(), sound.itag, sound.size) == (video_id, itag, size)) {
            return Ok(sound.stream());
        }
        let question = Question { video_id: video_id.into(), song: None };
        match self.ask(&question).await {
            Some((stream, _)) if file(&stream) == format!("{itag}-{size}") => Ok(stream),
            _ => self.own.find_file(video_id, itag, size).await,
        }
    }

    async fn read(&self, stream: &mut Stream, start: u64, end: u64, mut give: impl FnMut(Vec<u8>) + Send) -> Result<(), Error> {
        if let Ok(bytes) = self.here.read(stream, start, end) {
            give(bytes);
            return Ok(());
        }
        if stream.url.is_empty() {
            // It was here until it was removed
            let found = self.find_file(&stream.video_id, stream.itag, stream.size).await?;
            if file(&found) != file(stream) {
                return Err(Error::BrokeOff);
            }
            *stream = found;
        }
        let mut at = start;
        if self.is_from_server(stream) {
            at = self.read_server(stream, start, end, &mut give).await;
            if at == end {
                return Ok(());
            }
            // The server is gone, or its ticket no longer works. The own engine goes on with the same file
            let found = self.own.find_file(&stream.video_id, stream.itag, stream.size).await?;
            if file(&found) != file(stream) {
                return Err(Error::BrokeOff);
            }
            *stream = found;
        }
        self.own.read(stream, at, end, give).await
    }
}
