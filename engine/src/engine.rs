//! The engine itself: tries the routes in turn and hands out audio that plays.

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::ops::Range;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustypipe::client::{ClientType, RustyPipe, RustyPipeQuery};
use rustypipe::model::TrackItem;
use rustypipe::error::{Error as PipeError, ExtractionError, UnavailabilityReason};

use crate::health::Health;
use crate::media::{self, Live, PIECE};
use crate::unscramble::Unscrambler;
use crate::youtube::{self, Address, App, Audio, Site};
use crate::substitute::{self, Candidate, Sameness, Song, Substitute};
use crate::Route;

/// Why one route didn't work.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// YouTube doubts this visitor, or had too many requests. It says nothing about the song.
    Blocked(String),
    AgeRestricted,
    /// YouTube says this song can't be played, in its own words.
    Unavailable(String),
    /// The song exists, but came without audio we can fetch.
    NoAudio,
    /// The route knows this live stream, but has no audio for it that we can read.
    NoLiveAudio,
    /// It has the song, but not the file that was playing.
    OtherFile,
    /// We got an address, but the audio didn't come.
    AudioRefused(String),
    /// YouTube answered in a way we don't understand, so it probably changed something.
    Changed(String),
    Network(String),
    TimedOut,
    /// It was still busy when the route after it had the song.
    Overtaken,
}

impl Failure {
    pub(crate) fn network(error: reqwest::Error) -> Failure {
        if error.is_timeout() {
            Failure::TimedOut
        } else {
            // Without the address, which holds the listener's own IP address
            Failure::Network(error.without_url().to_string())
        }
    }

    /// Is it the route's fault, rather than the song's or the connection's?
    pub(crate) fn blames_route(&self) -> bool {
        use Failure::*;
        !matches!(self, AgeRestricted | Unavailable(_) | Network(_) | NoLiveAudio | OtherFile)
    }

    /// Does YouTube say that it won't play this song here?
    fn blames_song(&self) -> bool {
        matches!(self, Failure::Unavailable(_) | Failure::AgeRestricted)
    }

    /// Could the same route work a moment later, with a new visitor? One that hung has used up its time.
    fn may_pass(&self) -> bool {
        matches!(self, Failure::Blocked(_) | Failure::Network(_))
    }

    /// Did no answer come at all?
    pub(crate) fn is_silence(&self) -> bool {
        matches!(self, Failure::TimedOut | Failure::Network(_))
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::Blocked(reason) => write!(f, "blocked: {reason}"),
            Failure::AgeRestricted => f.write_str("age-restricted"),
            Failure::Unavailable(reason) => write!(f, "unavailable: {reason}"),
            Failure::NoAudio => f.write_str("no audio"),
            Failure::NoLiveAudio => f.write_str("no live audio by this route"),
            Failure::OtherFile => f.write_str("only another version of the song"),
            Failure::AudioRefused(reason) => write!(f, "audio refused: {reason}"),
            Failure::Changed(reason) => write!(f, "changed: {reason}"),
            Failure::Network(reason) => write!(f, "network: {reason}"),
            Failure::TimedOut => f.write_str("timed out"),
            Failure::Overtaken => f.write_str("overtaken by the next route"),
        }
    }
}

/// One route tried for one song.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub route: Route,
    pub took: Duration,
    /// None when it worked
    pub failure: Option<Failure>,
}

/// Why a song can't be played by any route.
#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    InvalidId,
    AgeRestricted(Vec<Attempt>),
    /// Every route says so: the song is gone or not for this country.
    Unavailable(Vec<Attempt>),
    /// No connection to YouTube.
    Offline(Vec<Attempt>),
    /// The song may well exist, but no route gets it now.
    NoRoute(Vec<Attempt>),
    /// The audio broke off, and the other routes only have another version of the song.
    /// Ask for the song again and start that one from the beginning or the same second.
    BrokeOff,
    /// The audio broke off, and this is another version of the song, which plays. Its bytes don't
    /// fit the ones already played, so start it from the same second.
    OtherVersion(Box<Stream>),
}

impl Error {
    pub fn attempts(&self) -> &[Attempt] {
        match self {
            Error::AgeRestricted(a) | Error::Unavailable(a) | Error::Offline(a) | Error::NoRoute(a) => a,
            Error::InvalidId | Error::BrokeOff | Error::OtherVersion(_) => &[],
        }
    }

    fn from_attempts(attempts: Vec<Attempt>) -> Error {
        let all = |test: fn(&Failure) -> bool| {
            !attempts.is_empty() && attempts.iter().all(|attempt| attempt.failure.as_ref().is_some_and(test))
        };
        if attempts.iter().any(|attempt| attempt.failure == Some(Failure::AgeRestricted)) {
            Error::AgeRestricted(attempts)
        } else if is_lost_connection(&attempts) {
            Error::Offline(attempts)
        } else if all(|failure| matches!(failure, Failure::Unavailable(_))) {
            Error::Unavailable(attempts)
        } else {
            Error::NoRoute(attempts)
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Error::InvalidId => "this isn't a song's id",
            Error::AgeRestricted(_) => "YouTube wants proof of age for this song",
            Error::Unavailable(_) => "YouTube no longer offers this song here",
            Error::Offline(_) => "YouTube can't be reached",
            Error::NoRoute(_) => "none of the routes to YouTube works for this song right now",
            Error::BrokeOff => "the audio broke off",
            Error::OtherVersion(_) => "the audio broke off, and goes on in another version of the song",
        })?;
        for attempt in self.attempts() {
            if let Some(failure) = &attempt.failure {
                write!(f, "; {}: {failure}", attempt.route)?;
            }
        }
        Ok(())
    }
}

impl std::error::Error for Error {}

/// A song's audio, ready to fetch. The address holds the listener's IP address, so keep it out of logs.
#[derive(Debug, Clone, PartialEq)]
pub struct Stream {
    pub video_id: String,
    pub route: Route,
    pub url: String,
    /// The app name to send along when fetching, if the route wants one
    pub user_agent: Option<String>,
    /// YouTube's number for this kind and quality of file
    pub itag: u32,
    pub mime: String,
    pub bitrate: u32,
    /// In bytes. Zero for a live stream, see [`Stream::is_live`].
    pub size: u64,
    pub duration_ms: Option<u32>,
    /// How much louder than YouTube's normal level. Turn the volume down by this to even songs out.
    pub loudness_db: Option<f32>,
    /// When the address stops working, in seconds since 1970
    pub expires_at: Option<u64>,
    /// Every route tried, the one that worked last
    pub attempts: Vec<Attempt>,
}

/// A few seconds of a live stream: a small MP4 file with AAC audio.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub number: u64,
    pub bytes: Vec<u8>,
}

impl Stream {
    /// A live stream has no size and no end. Fetch it with [`Engine::read_live`]. A player that
    /// fetches `url` itself adds `&sq=` and a segment's number.
    pub fn is_live(&self) -> bool {
        self.size == 0
    }

    fn is_expired(&self) -> bool {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        self.expires_at.is_some_and(|end| end <= now)
    }

    /// Can a stream that was found earlier still be used, without these routes?
    fn still_does(&self, without: &[Route]) -> bool {
        !self.is_expired() && !without.contains(&self.route)
    }

    /// Takes over another route's address, or hands it to the player if its bytes don't fit.
    fn go_on_with(&mut self, next: Stream, failure: Failure) -> Result<(), Error> {
        self.carry_on_with(next.clone(), failure).map_err(|_| Error::OtherVersion(Box::new(next)))
    }

    /// Takes over another route's address halfway. Every route hands out the same files, so the same
    /// kind and size means the same bytes; anything else can't be joined on.
    fn carry_on_with(&mut self, mut next: Stream, failure: Failure) -> Result<(), Error> {
        if (self.itag, self.size) != (next.itag, next.size) {
            return Err(Error::BrokeOff);
        }
        // The route that worked until now is the one that broke
        let mut attempts = std::mem::take(&mut self.attempts);
        if let Some(last) = attempts.last_mut() {
            last.failure = Some(failure);
        }
        attempts.append(&mut next.attempts);
        next.attempts = attempts;
        *self = next;
        Ok(())
    }
}

/// A part of a song that is being read, see [`Engine::read_part`].
pub struct Part<'a> {
    engine: &'a Engine,
    stream: &'a mut Stream,
    /// The next byte to hand over
    at: u64,
    /// The first byte that isn't wanted any more
    end: u64,
    /// The answer that is coming in, and the first byte after it
    open: Option<(reqwest::Response, u64)>,
    /// So long YouTube may take over one answer, without the listener's own pauses
    pub(crate) most: Duration,
    /// How long it took over this one until now
    waited: Duration,
    /// Breaks since the last bytes came
    hiccups: u64,
    /// Has an answer taken too long, and has none been complete since?
    stalled: bool,
    renewed: bool,
}

impl Part<'_> {
    /// The next bytes, as many as there are; `None` at the end. When the audio is refused halfway,
    /// another route that has the same file goes on at the same byte.
    pub async fn next(&mut self) -> Result<Option<Vec<u8>>, Error> {
        while self.at < self.end {
            if self.open.is_none() {
                if let Some(bytes) = self.engine.take_beginning(&self.stream.url, self.at, self.end) {
                    self.at += bytes.len() as u64;
                    return Ok(Some(bytes));
                }
            }
            let started = Instant::now();
            let result = tokio::time::timeout(self.most.saturating_sub(self.waited), self.receive()).await;
            self.waited += started.elapsed();
            match result.unwrap_or(Err(Failure::TimedOut)) {
                Ok(bytes) => {
                    self.at += bytes.len() as u64;
                    (self.hiccups, self.renewed) = (0, false);
                    if self.open.is_none() {
                        self.waited = Duration::ZERO;
                    }
                    return Ok(Some(bytes));
                }
                Err(failure) => {
                    (self.open, self.waited) = (None, Duration::ZERO);
                    self.recover(failure, started.elapsed()).await?;
                }
            }
        }
        Ok(None)
    }

    async fn receive(&mut self) -> Result<Vec<u8>, Failure> {
        let (response, until) = match &mut self.open {
            Some(open) => open,
            closed => {
                let until = (self.at + PIECE).min(self.end);
                let (http, stream) = (self.engine.http(), &self.stream);
                let name = stream.user_agent.as_deref();
                let response = media::open(&http, &stream.url, name, self.at, until - 1, stream.size, Some(LISTENER)).await?;
                closed.insert((response, until))
            }
        };
        let bytes = response.chunk().await.map_err(Failure::network)?;
        let mut bytes: Vec<u8> = bytes.ok_or_else(|| Failure::AudioRefused("an incomplete piece".into()))?.into();
        bytes.truncate((*until - self.at) as usize);
        if self.at + bytes.len() as u64 == *until {
            (self.open, self.stalled) = (None, false);
        }
        Ok(bytes)
    }

    /// Gets ready for another try, or gives up.
    async fn recover(&mut self, failure: Failure, took: Duration) -> Result<(), Error> {
        match failure {
            // A short break in the connection isn't the route's fault
            Failure::Network(_) | Failure::TimedOut if self.hiccups < 2 && !(self.stalled && failure == Failure::TimedOut) => {
                // A second long wait would leave the player without sound
                self.stalled |= failure == Failure::TimedOut;
                self.hiccups += if failure == Failure::TimedOut { 2 } else { 1 };
                tokio::time::sleep(Duration::from_millis(300 * self.hiccups)).await;
                Ok(())
            }
            Failure::Network(_) => {
                Err(Error::Offline(vec![Attempt { route: self.stream.route, took, failure: Some(failure) }]))
            }
            failure => {
                self.engine.replace(self.stream, failure, &mut self.renewed).await?;
                (self.hiccups, self.stalled) = (0, false);
                Ok(())
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct Options {
    /// Which routes to use, in this order, but always the dependable ones first
    pub routes: Vec<Route>,
    /// Fetch a little audio before calling a route good. Without it, an address may turn out dead.
    pub check_audio: bool,
    /// The most time one route gets. The quick ones, which don't hold each other up, get twice as much,
    /// and those that read the player script four times.
    pub patience: Duration,
    /// The most time all routes together get for one song
    pub total_patience: Duration,
}

impl Default for Options {
    fn default() -> Options {
        Options {
            routes: Route::ALL.into(),
            check_audio: true,
            patience: Duration::from_secs(5),
            total_patience: Duration::from_secs(30),
        }
    }
}

/// A song to try a new visitor name with: "Never Gonna Give You Up", which has been there since 2009.
const KNOWN_SONG: &str = "dQw4w9WgXcQ";

/// So many live segments behind the newest one, against hitches in the connection. As in Timbre.
const RESERVE: u64 = 3;

/// So long an address needs no new look before the song starts.
const STILL_GOOD: Duration = Duration::from_secs(10 * 60);
/// The most time for one piece of audio.
const MOST: Duration = Duration::from_secs(30);
/// The same with the listener's pauses: a paused player takes nothing.
const LISTENER: Duration = Duration::from_secs(24 * 60 * 60);
/// So many songs can be ready at once.
const MOST_READY: usize = 5;

/// A song that was found before its turn.
pub(crate) struct Ready {
    stream: Stream,
    substitute: Option<Substitute>,
    since: Instant,
}

/// Empty while the search is still going on, or when it came to nothing.
pub(crate) type Place = Arc<tokio::sync::Mutex<Option<Ready>>>;

pub struct Engine {
    options: Options,
    site: Site,
    http: reqwest::Client,
    pipe: RustyPipe,
    /// New connections instead of those two, since YouTube blocked something
    fresh: Mutex<Option<(reqwest::Client, RustyPipe)>>,
    unscrambler: Unscrambler,
    health: Mutex<Health>,
    /// The name YouTube gave this visitor
    visitor: tokio::sync::Mutex<Option<String>>,
    /// Which upload played instead of a song that YouTube doesn't offer here, by the song's id
    substitutes: Mutex<HashMap<String, Candidate>>,
    /// Songs that were announced, the oldest first
    ready: Mutex<Vec<(String, Place)>>,
    /// Their first pieces of audio, by address
    beginnings: Mutex<Vec<(String, Vec<u8>)>>,
}

impl Engine {
    /// Keeps nothing on disk.
    pub fn new(options: Options) -> Result<Engine, Box<dyn std::error::Error + Send + Sync>> {
        Engine::at(Site::default(), options)
    }

    /// An engine for tests, with a made-up YouTube on this computer, such as `http://127.0.0.1:8000`.
    /// It gets every question that YouTube would: `/sw.js_data` for a visitor name,
    /// `/youtubei/v1/player` for a song, `/youtubei/v1/navigation/resolve_url` for where a song has moved
    /// to, and for the routes that unscramble also `/iframe_api` and the player script. The audio has to
    /// be on this computer too, at `/videoplayback` on any port. RustyPipe can't be sent there: its route
    /// and the search for other uploads find no connection, and never reach the real YouTube.
    #[cfg(any(test, feature = "made-up-youtube"))]
    pub fn with_youtube(options: Options, address: &str) -> Result<Engine, Box<dyn std::error::Error + Send + Sync>> {
        Engine::at(Site::made_up(address).ok_or("a made-up YouTube has to be at http://127.0.0.1")?, options)
    }

    fn at(site: Site, options: Options) -> Result<Engine, Box<dyn std::error::Error + Send + Sync>> {
        let (http, pipe) = connect(&site)?;
        Ok(Engine {
            options,
            site,
            http,
            pipe,
            fresh: Mutex::default(),
            unscrambler: Unscrambler::default(),
            health: Mutex::default(),
            visitor: tokio::sync::Mutex::default(),
            substitutes: Mutex::default(),
            ready: Mutex::default(),
            beginnings: Mutex::default(),
        })
    }

    /// RustyPipe itself, for searching songs, albums and artists. Always take it from here: on its
    /// own, RustyPipe 0.11.4 crashes (panics) when it asks for a visitor name without a connection.
    pub async fn rustypipe(&self) -> Result<RustyPipeQuery, Failure> {
        Ok(self.pipe().query().visitor_data(self.visitor().await?))
    }

    /// Gets ready in the background, so the first song starts sooner. Failing is harmless.
    pub async fn prepare(&self) {
        let quick: Vec<Route> = self.options.routes.iter().copied().filter(|route| route.is_dependable()).collect();
        let ready = accepted_by_one(&quick, |route| self.try_both_ends(route, KNOWN_SONG));
        let _ = tokio::time::timeout(self.options.patience, ready).await;
    }

    async fn try_both_ends(&self, route: Route, video_id: &str) -> Result<(), Failure> {
        let visitor = self.visitor().await?;
        let stream = self.try_route(route, video_id, None).await?;
        if !self.options.check_audio {
            return Ok(());
        }
        let check = media::check(&self.http(), &stream.url, stream.user_agent.as_deref(), stream.size).await;
        self.drop_if_blocked(&visitor, check).await
    }

    /// Finds audio for a song, by the 11 characters of its YouTube address.
    pub async fn stream(&self, video_id: &str) -> Result<Stream, Error> {
        self.stream_without(video_id, &[]).await
    }

    /// The same, without some of the routes: for a player that keeps its own list of failed ones.
    pub async fn stream_without(&self, video_id: &str, without: &[Route]) -> Result<Stream, Error> {
        self.find(video_id, None, self.deadline(), |route| !without.contains(&route)).await
    }

    /// Finds a song before its turn, with the first piece of its audio. [`Engine::stream_song`] and
    /// [`Engine::read`] then have them at once. If the song's turn comes sooner, `stream_song` waits for
    /// this search instead of starting its own. Call it for the next song while one plays. Dropping it
    /// stops the search, which does no harm.
    pub async fn expect(&self, song: &Song, without: &[Route]) -> Result<(), Error> {
        match self.find_ahead(song, without).await? {
            Some((stream, place)) if !stream.is_live() => self.fetch_beginning(stream, &place).await,
            Some(_) => Ok(()),
            None => match self.without_beginning(&song.video_id) {
                Some((stream, place)) => self.fetch_beginning(stream, &place).await,
                None => Ok(()),
            },
        }
    }

    /// A song that was found, but whose audio didn't come because the connection was lost.
    fn without_beginning(&self, video_id: &str) -> Option<(Stream, Place)> {
        let place = lock(&self.ready).iter().find(|(id, _)| id == video_id)?.1.clone();
        let stream = place.try_lock().ok()?.as_ref()?.stream.clone();
        let is_there = stream.is_live() || lock(&self.beginnings).iter().any(|(url, _)| *url == stream.url);
        (!is_there).then_some((stream, place))
    }

    async fn fetch_beginning(&self, mut stream: Stream, place: &Place) -> Result<(), Error> {
        let (video_id, route) = (stream.video_id.clone(), stream.route);
        let result = self.read(&mut stream, 0).await;
        let beginning = {
            let mut place = place.lock().await;
            // Without a connection the address may still be good later
            let refused = !self.health().order(&video_id, &[route], Instant::now()).contains(&route);
            if result.as_ref().is_err_and(|error| refused || !matches!(error, Error::Offline(_))) {
                *place = None;
            } else if let Some(ready) = place.as_mut() {
                // Another route may have taken over. Empty if the song's turn came in the meantime.
                ready.stream = stream.clone();
            }
            result?
        };
        let mut beginnings = lock(&self.beginnings);
        if beginnings.len() >= MOST_READY {
            beginnings.remove(0);
        }
        beginnings.push((stream.url, beginning));
        Ok(())
    }

    /// The same without the audio, for a player that fetches it itself. `None` if it was found already,
    /// or somebody else is looking.
    pub(crate) async fn find_ahead(&self, song: &Song, without: &[Route]) -> Result<Option<(Stream, Place)>, Error> {
        let place = Place::default();
        // Taken before anybody else can see it
        let mut empty = place.clone().try_lock_owned().expect("a new lock is free");
        {
            let mut ready = lock(&self.ready);
            let is_there = |place: &Place| {
                place.try_lock().map_or(true, |found| found.as_ref().is_some_and(|found| found.stream.still_does(without)))
            };
            if ready.iter().any(|(id, place)| *id == song.video_id && is_there(place)) {
                return Ok(None);
            }
            ready.retain(|(id, _)| *id != song.video_id);
            if ready.len() >= MOST_READY {
                ready.remove(0);
            }
            ready.push((song.video_id.clone(), place.clone()));
        }
        let (stream, substitute) = self.search_for_song(song, without, self.deadline()).await?;
        *empty = Some(Ready { stream: stream.clone(), substitute, since: Instant::now() });
        Ok(Some((stream, place)))
    }

    /// The song that was found before its turn, if its address still works.
    async fn take_ready(&self, video_id: &str, without: &[Route]) -> Option<(Stream, Option<Substitute>)> {
        let place = {
            let mut ready = lock(&self.ready);
            let at = ready.iter().position(|(id, _)| id == video_id)?;
            ready.remove(at).1
        };
        // Waits for a search that is still going on
        let Ready { stream, substitute, since } = place.lock().await.take()?;
        if !stream.still_does(without) {
            return None;
        }
        if since.elapsed() > STILL_GOOD {
            self.check_quickly(&stream.url, stream.user_agent.as_deref(), stream.size).await.ok()?;
        }
        Some((stream, substitute))
    }

    /// Finds audio for a song, or for another upload of it when YouTube doesn't offer this one here.
    /// `stream.video_id` is then the other one's, and [`Substitute`] says what it is.
    pub async fn stream_song(&self, song: &Song, without: &[Route]) -> Result<(Stream, Option<Substitute>), Error> {
        // Waiting for a search that was already going on counts too
        let deadline = self.deadline();
        match tokio::time::timeout_at(deadline.into(), self.take_ready(&song.video_id, without)).await {
            Ok(Some(found)) => Ok(found),
            _ => self.search_for_song(song, without, deadline).await,
        }
    }

    async fn search_for_song(
        &self,
        song: &Song,
        without: &[Route],
        deadline: Instant,
    ) -> Result<(Stream, Option<Substitute>), Error> {
        let known = self.substitutes().get(&song.video_id).cloned();
        if let Some((id, substitute)) = known {
            if let Ok(stream) = self.find(&id, None, deadline, |route| route.is_dependable() && !without.contains(&route)).await {
                return Ok((stream, Some(substitute)));
            }
            self.substitutes().remove(&song.video_id);
        }
        // The search starts at the first route that says no, while the other quick ones are still asked
        let refused = tokio::sync::Notify::new();
        let quick = |route: Route| route.is_dependable() && !without.contains(&route);
        let refusal = Mutex::new(None);
        let original = self.find_telling(&song.video_id, None, deadline, quick, |failure| {
            if failure.blames_song() {
                *lock(&refusal) = Some(failure.clone());
                refused.notify_one();
            }
        });
        let found = tokio::sync::Notify::new();
        let original = unless_found(original, &found, || {
            Error::from_attempts(vec![Attempt { route: Route::VisionPro, took: FOR_BETTER, failure: lock(&refusal).clone() }])
        });
        let other = async {
            refused.notified().await;
            // The slow routes come after this, and must have some time left
            let half = deadline.saturating_duration_since(Instant::now()) / 2;
            let deadline = Instant::now() + half;
            let (moved, other) = (self.find_moved(song, deadline, quick), self.find_other(song, deadline, quick));
            // On the heap: together these take more room than a stack may have, above all on Windows
            let result = moved_or_other(Box::pin(moved), Box::pin(other)).await;
            if matches!(result, Ok(Some(_))) {
                found.notify_one();
            }
            result.transpose()
        };
        let (error, unsure) = match original_or_other(original, other).await {
            Ok(stream) => return Ok((stream, None)),
            Err((_, Some(Ok((stream, substitute))))) => {
                let mut substitutes = self.substitutes();
                if substitutes.len() >= 1000 {
                    substitutes.clear();
                }
                substitutes.insert(song.video_id.clone(), (stream.video_id.clone(), substitute.clone()));
                return Ok((stream, Some(substitute)));
            }
            Err((error @ (Error::InvalidId | Error::Offline(_)), _)) => return Err(error),
            Err((error, other)) => (error, matches!(other, Some(Err(_)))),
        };
        let mut attempts = error.attempts().to_vec();
        let slow = |route: Route| !route.is_dependable() && !without.contains(&route);
        match self.find(&song.video_id, None, deadline, slow).await {
            Ok(mut stream) => {
                attempts.append(&mut stream.attempts);
                stream.attempts = attempts;
                Ok((stream, None))
            }
            Err(error) => {
                attempts.extend_from_slice(error.attempts());
                // There may well be another upload, so don't call the song gone
                Err(match Error::from_attempts(attempts) {
                    Error::Unavailable(attempts) if unsure => Error::NoRoute(attempts),
                    error => error,
                })
            }
        }
    }

    /// Asks YouTube Music where the song is now. That takes one short question, and it knows better than
    /// a search by name.
    async fn find_moved(&self, song: &Song, deadline: Instant, quick: impl Fn(Route) -> bool) -> Result<Option<(Stream, Substitute)>, Failure> {
        let ask = async {
            let visitor = self.visitor().await?;
            youtube::moved_to(&self.http(), &self.site, &song.video_id, &visitor).await
        };
        let id = tokio::time::timeout_at(deadline.into(), ask).await.unwrap_or(Err(Failure::TimedOut))?;
        let Some(id) = id else { return Ok(None) };
        let stream = self.find(&id, None, deadline, quick).await;
        let stream = stream.map_err(|error| error.attempts().iter().find_map(|attempt| attempt.failure.clone()).unwrap_or(Failure::TimedOut))?;
        let same = if has_length_of(song, stream.duration_ms) { Sameness::Moved } else { Sameness::OtherVersion };
        Ok(Some((stream, Substitute { title: song.title.clone(), artist: song.artist.clone(), same })))
    }

    /// Searches YouTube Music for another upload that plays. `None` if there is none, and an error if
    /// that isn't sure. YouTube's answers vary: at home, a first look came to nothing in 7 of 30 tries
    /// for one song. So a visitor who gets nothing is followed by a new one, which saved 6 of those.
    async fn find_other(&self, song: &Song, deadline: Instant, quick: impl Fn(Route) -> bool) -> Result<Option<(Stream, Substitute)>, Failure> {
        twice(
            || async {
                let left = deadline.saturating_duration_since(Instant::now());
                let candidates = tokio::time::timeout(left, self.search(song)).await.unwrap_or(Err(Failure::TimedOut))?;
                let mut trouble = None;
                for (id, substitute) in candidates.into_iter().take(6) {
                    match self.find(&id, None, deadline, &quick).await {
                        Ok(stream) => return Ok(Some((stream, substitute))),
                        Err(error) => trouble = trouble.or(error.attempts().iter().find_map(|attempt| attempt.failure.clone())),
                    }
                }
                trouble.map_or(Ok(None), Err)
            },
            || self.start_anew(),
        )
        .await
    }

    /// A new visitor name and new connections.
    async fn start_anew(&self) {
        *self.visitor.lock().await = None;
        self.connect_anew();
    }

    fn connect_anew(&self) {
        if let Ok(new) = connect(&self.site) {
            *self.fresh() = Some(new);
        }
    }

    async fn search(&self, song: &Song) -> Result<Vec<Candidate>, Failure> {
        look(song, |words| self.search_with(words)).await
    }

    async fn search_with(&self, words: String) -> (Vec<TrackItem>, Option<Failure>) {
        let (tracks, videos) = tokio::join!(self.search_for(&words, false), self.search_for(&words, true));
        let failure = tracks.as_ref().err().or(videos.as_ref().err()).cloned();
        (tracks.unwrap_or_default().into_iter().chain(videos.unwrap_or_default()).collect(), failure)
    }

    async fn search_for(&self, words: &str, videos: bool) -> Result<Vec<TrackItem>, Failure> {
        let mut failure = Failure::TimedOut;
        for _ in 0..3 {
            let visitor = self.visitor().await?;
            let query = self.pipe().query().visitor_data(&visitor);
            let search = async {
                if videos { query.music_search_videos(words).await } else { query.music_search_tracks(words).await }
            };
            let result = tokio::time::timeout(self.options.patience, search).await;
            let result = result.map_or(Err(Failure::TimedOut), |found| found.map_err(from_pipe));
            // RustyPipe has no word for every kind of refusal, so any trouble counts as one
            let result = result.map_err(|failure| if failure.is_silence() { failure } else { Failure::Blocked(failure.to_string()) });
            match self.drop_if_blocked(&visitor, result).await {
                Ok(found) => return Ok(found.items.items),
                Err(trouble) => failure = trouble,
            }
        }
        Err(failure)
    }

    fn substitutes(&self) -> std::sync::MutexGuard<'_, HashMap<String, Candidate>> {
        self.substitutes.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Finds audio for a song that broke off while playing. `itag` and `size` are those of the
    /// stream that broke. If the new stream has the same ones, go on at the same byte; if not, at
    /// the same second. A quick start with another version goes before a long search for the same.
    pub async fn resume(&self, video_id: &str, itag: u32, size: u64, without: &[Route]) -> Result<Stream, Error> {
        let quick = |route: Route| route.is_dependable() && !without.contains(&route);
        let deadline = self.deadline();
        match self.find(video_id, Some((itag, size)), deadline, quick).await {
            // No answer at all, so searching on would only take longer
            Err(error @ (Error::InvalidId | Error::Offline(_))) => Err(error),
            Err(_) => self.find(video_id, None, deadline, |route| !without.contains(&route)).await,
            found => found,
        }
    }

    /// When all routes together have had their time for a song.
    fn deadline(&self) -> Instant {
        Instant::now() + self.options.total_patience
    }

    async fn find(
        &self,
        video_id: &str,
        file: Option<(u32, u64)>,
        deadline: Instant,
        allowed: impl Fn(Route) -> bool,
    ) -> Result<Stream, Error> {
        self.find_telling(video_id, file, deadline, allowed, |_| {}).await
    }

    /// `file` is the kind and size of the one file that will do, if a song is already playing.
    /// `tell` hears of every route that fails, as soon as it does.
    async fn find_telling(
        &self,
        video_id: &str,
        file: Option<(u32, u64)>,
        deadline: Instant,
        allowed: impl Fn(Route) -> bool,
        tell: impl Fn(&Failure),
    ) -> Result<Stream, Error> {
        if !is_video_id(video_id) {
            return Err(Error::InvalidId);
        }
        let mut order = self.health().order(video_id, &self.options.routes, Instant::now());
        order.retain(|route| allowed(*route));
        let tell = &tell;
        let tried = &Mutex::new(Vec::new());
        let result = dependable_first(&order, |route| Box::pin(async move {
            let again = lock(tried).contains(&route);
            if again {
                // What went wrong may be the connection
                self.connect_anew();
            }
            lock(tried).push(route);
            let left = deadline.saturating_duration_since(Instant::now());
            let full = self.patience(route);
            let result = tokio::time::timeout(full.min(left), self.try_route(route, video_id, file)).await;
            let result = result.unwrap_or(Err(Failure::TimedOut));
            match &result {
                Ok(_) => self.health().worked(route),
                // It didn't get its full time
                Err(Failure::TimedOut) if left < full => {}
                // Counted already
                Err(Failure::TimedOut) if again => {}
                Err(failure) if failure.blames_route() => self.health().failed(route, Instant::now()),
                Err(_) => {}
            }
            if let Err(failure) = &result {
                tell(failure);
            }
            result
        }))
        .await;
        let (mut stream, attempts) = result.map_err(Error::from_attempts)?;
        // The same route may have worked at its second start
        let overtaken = |attempt: &&Attempt| attempt.failure == Some(Failure::Overtaken) && attempt.route != stream.route;
        for overtaken in attempts.iter().filter(overtaken) {
            self.health().failed(overtaken.route, Instant::now());
        }
        stream.attempts = attempts;
        Ok(stream)
    }

    /// Call this when a stream breaks while playing. Its route is left alone for this song for five minutes.
    pub fn reject(&self, stream: &Stream) {
        self.health().reject(&stream.video_id, stream.route, Instant::now());
    }

    /// Fetches the next piece of a song from byte `start` on; empty at the end.
    /// When the audio is refused halfway, it switches to another route that has the same file and
    /// carries on. `stream` then holds the new address. When there is only another version of the
    /// song, that comes as [`Error::OtherVersion`]. For live streams, use [`Engine::read_live`].
    pub async fn read(&self, stream: &mut Stream, start: u64) -> Result<Vec<u8>, Error> {
        if start >= stream.size {
            return Ok(Vec::new());
        }
        if start == 0 {
            if let Some(beginning) = self.take_beginning(&stream.url, 0, u64::MAX) {
                return Ok(beginning);
            }
        }
        let mut part = self.read_part(stream, start..start.saturating_add(PIECE));
        let mut piece = Vec::with_capacity((part.end - start) as usize);
        while let Some(bytes) = part.next().await? {
            piece.extend(bytes);
        }
        Ok(piece)
    }

    /// Reads any part of a song and hands it over as it arrives, so the start is there sooner than
    /// with [`Engine::read`], and never fetches more than was asked for. Otherwise it works the same.
    /// Nothing is fetched before the first [`Part::next`], and dropping it stops it.
    pub fn read_part<'a>(&'a self, stream: &'a mut Stream, bytes: Range<u64>) -> Part<'a> {
        let end = bytes.end.min(stream.size);
        Part { engine: self, stream, at: bytes.start, end, open: None, most: MOST, waited: Duration::ZERO, hiccups: 0, stalled: false, renewed: false }
    }

    /// What was fetched of a song before its turn, from byte `start` on and before byte `end`.
    fn take_beginning(&self, url: &str, start: u64, end: u64) -> Option<Vec<u8>> {
        let mut beginnings = lock(&self.beginnings);
        let at = beginnings.iter().position(|(known, _)| known == url)?;
        let length = beginnings[at].1.len();
        let (start, end) = (usize::try_from(start).ok()?, usize::try_from(end).map_or(length, |end| end.min(length)));
        if start >= end {
            return None;
        }
        // Players often ask for a few bytes first, and then for the song
        if end < length {
            return Some(beginnings[at].1[start..end].to_vec());
        }
        Some(beginnings.remove(at).1.split_off(start))
    }

    /// Puts another route's address in a stream whose audio was refused.
    /// An address that is too old says nothing about its route. That excuse counts only once, in
    /// case the computer's clock is wrong.
    async fn replace(&self, stream: &mut Stream, failure: Failure, renewed: &mut bool) -> Result<(), Error> {
        if failure.is_silence() {
            // It may be the listener's own connection. Then no route works, and this one isn't to blame.
            let next = self.resume(&stream.video_id, stream.itag, stream.size, &[stream.route]).await?;
            self.reject(stream);
            return stream.go_on_with(next, failure);
        }
        if stream.is_expired() && !*renewed {
            *renewed = true;
        } else {
            self.reject(stream);
        }
        let next = self.resume(&stream.video_id, stream.itag, stream.size, &[]).await?;
        stream.go_on_with(next, failure)
    }

    /// Fetches a segment of a live stream, waiting for it if it's still to come. Start with `None`,
    /// which begins a few segments back, as a reserve, and then ask for the number after the last
    /// one. The number that comes back can be higher, if the listener fell too far behind.
    /// `None` means that the broadcast is over.
    pub async fn read_live(&self, stream: &mut Stream, number: Option<u64>) -> Result<Option<Segment>, Error> {
        let (mut number, mut hiccups, mut early, mut refused, mut renewed) = (number, 0, 0, 0, false);
        loop {
            let started = Instant::now();
            let answer = media::live(&self.http(), &stream.url, stream.user_agent.as_deref(), number).await;
            let failure = match (answer, number) {
                (Ok(Live { status: status @ (401 | 403 | 410), .. }), _) => {
                    let failure = Failure::AudioRefused(format!("status {status}"));
                    refused += 1;
                    if refused > 3 {
                        let attempt = Attempt { route: stream.route, took: started.elapsed(), failure: Some(failure) };
                        return Err(Error::NoRoute(vec![attempt]));
                    }
                    self.replace(stream, failure, &mut renewed).await?;
                    continue;
                }
                (Ok(Live { status: 200, newest: Some(newest), .. }), None) => {
                    number = Some(newest.saturating_sub(RESERVE));
                    continue;
                }
                (Ok(Live { status: 200, bytes, .. }), Some(number)) if !bytes.is_empty() => {
                    return Ok(Some(Segment { number, bytes }));
                }
                // It doesn't exist yet. When none comes for long, the broadcast has ended.
                (Ok(Live { status, newest, .. }), Some(number)) if status == 204 || newest.is_some_and(|newest| number > newest) => {
                    early += 1;
                    if early == 8 {
                        return Ok(None);
                    }
                    if status != 204 {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                    }
                    continue;
                }
                // Longer ago than YouTube keeps
                (Ok(Live { status: 404, newest: Some(newest), .. }), Some(old)) if old < newest.saturating_sub(RESERVE) => {
                    number = Some(newest - RESERVE);
                    Failure::AudioRefused("status 404".into())
                }
                (Ok(Live { status, .. }), _) => Failure::AudioRefused(format!("status {status}")),
                (Err(failure), _) => failure,
            };
            hiccups += 1;
            if hiccups > 4 {
                let silent = failure.is_silence();
                let attempts = vec![Attempt { route: stream.route, took: started.elapsed(), failure: Some(failure) }];
                return Err(if silent { Error::Offline(attempts) } else { Error::NoRoute(attempts) });
            }
            tokio::time::sleep(Duration::from_millis(500 * hiccups)).await;
        }
    }

    /// Fetches a whole song. A live stream gives nothing, as it has no end.
    pub async fn download(&self, stream: &mut Stream) -> Result<Vec<u8>, Error> {
        let mut song = Vec::with_capacity(stream.size as usize);
        while (song.len() as u64) < stream.size {
            song.extend(self.read(stream, song.len() as u64).await?);
        }
        Ok(song)
    }

    /// Does this address really give audio? For comparing with other engines.
    pub async fn check(&self, url: &str, user_agent: Option<&str>, size: u64) -> Result<(), Failure> {
        media::check(&self.http(), url, user_agent, size).await
    }

    /// The same, but one end of the song is enough, as when this engine starts a song itself.
    pub async fn check_quickly(&self, url: &str, user_agent: Option<&str>, size: u64) -> Result<(), Failure> {
        media::check_quickly(&self.http(), url, user_agent, size).await
    }

    #[cfg(test)]
    pub(crate) fn limit_requests(&mut self, http: reqwest::Client) {
        self.http = http;
    }

    fn fresh(&self) -> std::sync::MutexGuard<'_, Option<(reqwest::Client, RustyPipe)>> {
        self.fresh.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn http(&self) -> reqwest::Client {
        self.fresh().as_ref().map_or_else(|| self.http.clone(), |(http, _)| http.clone())
    }

    fn pipe(&self) -> RustyPipe {
        self.fresh().as_ref().map_or_else(|| self.pipe.clone(), |(_, pipe)| pipe.clone())
    }

    fn health(&self) -> std::sync::MutexGuard<'_, Health> {
        self.health.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn patience(&self, route: Route) -> Duration {
        match route {
            // Reading a new player script takes some seconds
            Route::WebMusic | Route::SamsungTv => self.options.patience * 4,
            // They don't hold each other up. At home, on a very slow connection, two songs were given up
            // after five seconds that other engines got, one of them in 4.5.
            _ if route.is_dependable() => self.options.patience * 2,
            _ => self.options.patience,
        }
    }

    async fn visitor(&self) -> Result<String, Failure> {
        let mut visitor = self.visitor.lock().await;
        if let Some(name) = visitor.as_ref() {
            return Ok(name.clone());
        }
        let http = self.http();
        let name = media::again_if_slow(|| youtube::new_visitor(&http, &self.site));
        // The other routes wait for it too, and may have a better connection
        let name = tokio::time::timeout(self.options.patience, name).await.unwrap_or(Err(Failure::TimedOut))?;
        Ok(visitor.insert(name).clone())
    }

    /// After a refusal the next route gets a new visitor name, in case it's the name that YouTube doubts.
    async fn drop_if_blocked<T>(&self, name: &str, result: Result<T, Failure>) -> Result<T, Failure> {
        // Refused audio too: at home, one start got it for ten songs in a row and the next start for none
        if matches!(result, Err(Failure::Blocked(_) | Failure::AudioRefused(_))) {
            let mut visitor = self.visitor.lock().await;
            // Another song may have replaced it already
            if visitor.as_deref() == Some(name) {
                *visitor = None;
                // It can also be the connection: ten songs in a row were blocked, and the next start got them all
                if matches!(result, Err(Failure::Blocked(_))) {
                    if let Ok(new) = connect(&self.site) {
                        *self.fresh() = Some(new);
                    }
                }
            }
        }
        result
    }

    async fn try_route(&self, route: Route, video_id: &str, file: Option<(u32, u64)>) -> Result<Stream, Failure> {
        let visitor = self.visitor().await?;
        let (audio, user_agent) = match route {
            Route::VisionPro => (self.ask(&youtube::VISION_PRO, video_id, None).await?, None),
            Route::VisionProNew => (self.ask(&youtube::VISION_PRO_NEW, video_id, None).await?, None),
            Route::AndroidVr => (self.ask(&youtube::ANDROID_VR, video_id, None).await?, None),
            Route::YoutubeCreate => {
                let app = &youtube::YOUTUBE_CREATE;
                (self.ask(app, video_id, None).await?, Some(app.user_agent.to_owned()))
            }
            Route::SamsungTv => {
                let app = &youtube::SAMSUNG_TV;
                let date = self.unscrambler.prepare(&self.http(), &self.site).await?;
                (self.ask(app, video_id, Some(date)).await?, Some(app.user_agent.to_owned()))
            }
            Route::WebMusic => {
                let date = self.unscrambler.prepare(&self.http(), &self.site).await?;
                (self.ask(&youtube::WEB_MUSIC, video_id, Some(date)).await?, Some(youtube::BROWSER.to_owned()))
            }
            Route::RustyPipe => {
                // Its other routes first fetch and read YouTube's player script, which it no longer can
                let query = self.pipe().query().visitor_data(&visitor);
                let player = query.player_from_client(video_id, ClientType::Ios).await.map_err(from_pipe);
                let player = self.drop_if_blocked(&visitor, player).await?;
                let audio = player.audio_streams.into_iter().filter_map(from_pipe_audio).collect();
                (audio, Some(query.user_agent(ClientType::Ios).into_owned()))
            }
        };
        let answered = tokio::time::Instant::now();
        let audio = choose(audio, file)?;
        let url = self.unscrambler.address(&self.http(), &self.site, audio.address).await?;
        if !self.site.is_audio_server(&url) {
            return Err(Failure::Changed("the audio is on an unknown server".into()));
        }
        tokio::time::sleep_until(answered + audio.wait).await;
        if self.options.check_audio {
            let (http, name) = (self.http(), user_agent.as_deref());
            let check = if route.is_dependable() {
                media::check_quickly(&http, &url, name, audio.size).await
            } else {
                media::check(&http, &url, name, audio.size).await
            };
            self.drop_if_blocked(&visitor, check).await?;
        }
        Ok(Stream {
            video_id: video_id.into(),
            route,
            expires_at: youtube::expiry(&url),
            url,
            user_agent,
            itag: audio.itag,
            mime: audio.mime,
            bitrate: audio.bitrate,
            size: audio.size,
            duration_ms: audio.duration_ms,
            loudness_db: audio.loudness_db,
            attempts: Vec::new(),
        })
    }

    async fn ask(&self, app: &App, video_id: &str, date: Option<u32>) -> Result<Vec<Audio>, Failure> {
        let visitor = self.visitor().await?;
        let result = youtube::ask(&self.http(), &self.site, app, video_id, &visitor, date).await;
        self.drop_if_blocked(&visitor, result).await
    }
}

fn lock<T>(shared: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How long a song waits for something better, once there is an upload that would do.
const FOR_BETTER: Duration = Duration::from_secs(1);

/// Searches in several ways at once. If the first has the artist's own upload of the same recording,
/// the others aren't waited for. One search often misses it, and then there may be only a listener's
/// upload or another version.
async fn look<F>(song: &Song, ask: impl Fn(String) -> F) -> Result<Vec<Candidate>, Failure>
where
    F: Future<Output = (Vec<TrackItem>, Option<Failure>)>,
{
    let [first, second] = song.searches();
    let without_extras = (second != first).then(|| ask(second));
    let without_extras = async { match without_extras { Some(answer) => answer.await, None => Default::default() } };
    let others = async { tokio::join!(without_extras, ask(song.search_for_official())) };
    let first = ask(first);
    tokio::pin!(first, others);
    let (mut found, mut failure, early) = tokio::select! {
        biased;
        (found, failure) = &mut first => {
            let candidates = substitute::choose(song, found.clone());
            let best = candidates.first().map(|(_, substitute)| substitute.same);
            if best.is_some_and(|same| same <= Sameness::OfficialVideo) {
                return Ok(candidates);
            }
            let patience = if best.is_some() { FOR_BETTER } else { Duration::MAX };
            (found, failure, tokio::time::timeout(patience, others).await.ok())
        }
        answers = &mut others => {
            let candidates = substitute::choose(song, answers.0.0.iter().chain(&answers.1.0).cloned().collect());
            let best = candidates.first().map(|(_, substitute)| substitute.same);
            if best == Some(Sameness::Official) {
                return Ok(candidates);
            }
            let patience = if best.is_some() { FOR_BETTER } else { Duration::MAX };
            let (found, failure) = tokio::time::timeout(patience, first).await.unwrap_or_default();
            (found, failure, Some(answers))
        }
    };
    for (more, trouble) in early.map(<[_; 2]>::from).into_iter().flatten() {
        found.extend(more);
        failure = failure.or(trouble);
    }
    let candidates = substitute::choose(song, found);
    // What was found is enough, whatever went wrong besides
    failure.filter(|_| candidates.is_empty()).map_or(Ok(candidates), Err)
}

/// Within a few seconds. An unknown length proves nothing.
fn has_length_of(song: &Song, duration_ms: Option<u32>) -> bool {
    song.duration_ms.zip(duration_ms).is_some_and(|(wanted, found)| wanted.abs_diff(found) <= 4000)
}

/// Takes what is found first: where the song has moved to, or another upload of the artist's own. A
/// lesser one waits a little for the better, and is taken if that doesn't come.
async fn moved_or_other<T>(
    moved: impl Future<Output = Result<Option<(T, Substitute)>, Failure>>,
    other: impl Future<Output = Result<Option<(T, Substitute)>, Failure>>,
) -> Result<Option<(T, Substitute)>, Failure> {
    tokio::pin!(moved, other);
    let (moved, other) = tokio::select! {
        biased;
        moved = &mut moved => match moved {
            Ok(Some(found)) if found.1.same == Sameness::Moved => return Ok(Some(found)),
            moved => (moved, other.await),
        },
        other = &mut other => match other {
            Ok(Some(found)) if found.1.same <= Sameness::OfficialVideo => return Ok(Some(found)),
            Ok(Some(found)) => (tokio::time::timeout(FOR_BETTER, moved).await.unwrap_or(Ok(None)), Ok(Some(found))),
            other => (moved.await, other),
        },
    };
    match (moved, other) {
        (Ok(Some(found)), _) if found.1.same == Sameness::Moved => Ok(Some(found)),
        (_, Ok(Some(found))) | (Ok(Some(found)), _) => Ok(Some(found)),
        // It isn't sure that there is none
        (Err(failure), _) | (_, Err(failure)) => Err(failure),
        (Ok(None), Ok(None)) => Ok(None),
    }
}

/// Tries once more after `between` if there was nothing or it failed.
async fn twice<T, F, B>(attempt: impl Fn() -> F, between: impl FnOnce() -> B) -> Result<Option<T>, Failure>
where
    F: Future<Output = Result<Option<T>, Failure>>,
    B: Future<Output = ()>,
{
    let first = attempt().await;
    if matches!(first, Ok(Some(_))) {
        return first;
    }
    between().await;
    match attempt().await {
        // The first one did see something
        Ok(None) => first,
        second => second,
    }
}

/// Now and then YouTube refuses everything to a new visitor: the answer (status 400), or only the
/// audio. Better now than at the first song. But when a route refuses every visitor, it's the route.
async fn accepted_by_one<F: Future<Output = Result<(), Failure>>>(routes: &[Route], attempt: impl Fn(Route) -> F) {
    for route in routes {
        let result = while_blocked(|| attempt(*route)).await;
        if result.is_ok() || result.is_err_and(|failure| failure.is_silence()) {
            return;
        }
    }
}

/// Asks up to three times, as long as YouTube refuses this visitor the answer or the audio.
async fn while_blocked<T, F: Future<Output = Result<T, Failure>>>(ask: impl Fn() -> F) -> Result<T, Failure> {
    for _ in 0..2 {
        let result = ask().await;
        if !matches!(result, Err(Failure::Blocked(_) | Failure::AudioRefused(_))) {
            return result;
        }
    }
    ask().await
}

/// The engine's own connections and RustyPipe's.
fn connect(site: &Site) -> Result<(reqwest::Client, RustyPipe), Box<dyn std::error::Error + Send + Sync>> {
    // Songs last minutes, and a new connection costs a tenth of a second. One that died in the
    // computer's sleep doesn't hold a question up for long, because a slow one is asked again.
    let client = || {
        let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(5));
        let client = if site.is_made_up { client.no_proxy() } else { client };
        client.pool_idle_timeout(Duration::from_secs(200)).tcp_keepalive(Duration::from_secs(60))
    };
    // A slow connection may take long over a piece, but ten seconds of silence is a break
    let http = client().timeout(Duration::from_secs(30)).read_timeout(Duration::from_secs(10)).build()?;
    // RustyPipe only knows the real YouTube, which a test must not reach
    let pipe = if site.is_made_up { client().proxy(reqwest::Proxy::all(&site.www)?) } else { client() };
    Ok((http, RustyPipe::builder().no_storage().no_reporter().build_with_client(pipe)?))
}

/// Once YouTube has refused the song and another upload is ready, a route that hangs gets little time.
async fn unless_found<T>(
    original: impl Future<Output = Result<T, Error>>,
    found: &tokio::sync::Notify,
    refusal: impl FnOnce() -> Error,
) -> Result<T, Error> {
    let too_late = async {
        found.notified().await;
        tokio::time::sleep(FOR_BETTER).await;
    };
    tokio::select! {
        biased;
        result = original => result,
        () = too_late => Err(refusal()),
    }
}

/// Waits for the song itself, which goes before another upload even if that is found sooner. The other
/// one only counts when YouTube said no to the song.
async fn original_or_other<S, O>(
    original: impl Future<Output = Result<S, Error>>,
    other: impl Future<Output = Option<O>>,
) -> Result<S, (Error, Option<O>)> {
    tokio::pin!(original, other);
    let mut found = None;
    let error = loop {
        tokio::select! {
            biased;
            result = &mut original => match result {
                Ok(stream) => return Ok(stream),
                Err(error) => break error,
            },
            result = &mut other, if found.is_none() => found = Some(result),
        }
    };
    let refused = error.attempts().iter().filter_map(|attempt| attempt.failure.as_ref()).any(Failure::blames_song);
    if !refused || matches!(error, Error::Offline(_)) {
        return Err((error, None));
    }
    let found = match found {
        Some(found) => found,
        None => other.await,
    };
    Err((error, found))
}

/// Did no route get an answer? One that has no live audio anyway doesn't count.
fn is_lost_connection(attempts: &[Attempt]) -> bool {
    let mut failures = attempts.iter().map(|attempt| attempt.failure.as_ref()).filter(|f| *f != Some(&Failure::NoLiveAudio)).peekable();
    failures.peek().is_some() && failures.all(|failure| failure.is_some_and(Failure::is_silence))
}

/// The dependable routes get their second chance before the others get a first one. At home, trying the
/// others takes seconds and gives nothing.
async fn dependable_first<T, F: Future<Output = Result<T, Failure>>>(
    order: &[Route],
    attempt: impl Fn(Route) -> F,
) -> Result<(T, Vec<Attempt>), Vec<Attempt>> {
    let (dependable, others): (Vec<Route>, Vec<Route>) = order.iter().partition(|route| route.is_dependable());
    let mut before = match try_quick_routes(&dependable, LATE, &attempt).await {
        Ok(found) => return Ok(found),
        Err(attempts) => attempts,
    };
    if is_lost_connection(&before) {
        return Err(before);
    }
    match try_routes(&others, &attempt).await {
        Ok((found, attempts)) => {
            before.extend(attempts);
            Ok((found, before))
        }
        Err(attempts) => {
            before.extend(attempts);
            Err(before)
        }
    }
}

/// A quick route that takes longer than this gets company from the next one. Nine in ten songs start
/// within half of it. At home a route once hung for its full five seconds, and the next ones were
/// ready in a third of a second.
const LATE: Duration = Duration::from_millis(600);

/// Like [`try_routes`], but doesn't wait for a slow one: after `late` the next one starts too, and the
/// first that works is used. While all of them stay silent, the first starts once more next to them, in
/// case it's the connection that hangs.
async fn try_quick_routes<T, F: Future<Output = Result<T, Failure>>>(
    order: &[Route],
    late: Duration,
    attempt: impl Fn(Route) -> F,
) -> Result<(T, Vec<Attempt>), Vec<Attempt>> {
    let mut attempts: Vec<Attempt> = Vec::new();
    let mut round = order.to_vec();
    for turn in 0..2 {
        let first = attempts.len();
        let mut once_more = round.first().copied().filter(|_| turn == 0);
        let mut waiting = round.into_iter();
        let mut busy: Vec<(Route, Instant, Pin<Box<F>>)> = Vec::new();
        loop {
            let next = waiting.next().or_else(|| {
                let silent = attempts.iter().all(|attempt| attempt.failure.as_ref().is_some_and(Failure::is_silence));
                once_more.take().filter(|_| silent && !busy.is_empty())
            });
            let more = next.is_some();
            if let Some(route) = next {
                busy.push((route, Instant::now(), Box::pin(attempt(route))));
            } else if busy.is_empty() {
                break;
            }
            // The first that is done, in the order in which they started
            let done = std::future::poll_fn(|context| {
                let ready = busy.iter_mut().enumerate().find_map(|(at, (_, _, work))| match work.as_mut().poll(context) {
                    Poll::Ready(result) => Some((at, result)),
                    Poll::Pending => None,
                });
                ready.map_or(Poll::Pending, Poll::Ready)
            });
            let done = if more { tokio::time::timeout(late, done).await.ok() } else { Some(done.await) };
            let Some((at, result)) = done else { continue };
            let (route, started, _) = busy.remove(at);
            match result {
                Ok(found) => {
                    // Those after it were only company, and did nothing wrong
                    let overtaken = |(route, started, _): (Route, Instant, _)| Attempt { route, took: started.elapsed(), failure: Some(Failure::Overtaken) };
                    attempts.extend(busy.into_iter().take(at).map(overtaken));
                    attempts.push(Attempt { route, took: started.elapsed(), failure: None });
                    return Ok((found, attempts));
                }
                Err(failure) => attempts.push(Attempt { route, took: started.elapsed(), failure: Some(failure) }),
            }
        }
        let unlucky = |attempt: &&Attempt| attempt.failure.as_ref().is_some_and(Failure::may_pass);
        round = attempts[first..].iter().filter(unlucky).map(|attempt| attempt.route).collect();
    }
    Err(attempts)
}

/// Tries each route once, then once more those that may have had bad luck.
async fn try_routes<T, F: Future<Output = Result<T, Failure>>>(
    order: &[Route],
    attempt: impl Fn(Route) -> F,
) -> Result<(T, Vec<Attempt>), Vec<Attempt>> {
    let mut attempts: Vec<Attempt> = Vec::new();
    let mut round = order.to_vec();
    for _ in 0..2 {
        let first = attempts.len();
        for route in round {
            let started = Instant::now();
            let result = attempt(route).await;
            let took = started.elapsed();
            match result {
                Ok(found) => {
                    attempts.push(Attempt { route, took, failure: None });
                    return Ok((found, attempts));
                }
                Err(failure) => attempts.push(Attempt { route, took, failure: Some(failure) }),
            }
        }
        let unlucky = |attempt: &&Attempt| attempt.failure.as_ref().is_some_and(Failure::may_pass);
        round = attempts[first..].iter().filter(unlucky).map(|attempt| attempt.route).collect();
    }
    Err(attempts)
}

fn choose(mut audio: Vec<Audio>, file: Option<(u32, u64)>) -> Result<Audio, Failure> {
    let any = !audio.is_empty();
    if let Some(file) = file {
        audio.retain(|audio| (audio.itag, audio.size) == file);
    }
    youtube::best(audio).ok_or(if any { Failure::OtherFile } else { Failure::NoAudio })
}

fn is_video_id(id: &str) -> bool {
    id.len() == 11 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn from_pipe(error: PipeError) -> Failure {
    use UnavailabilityReason as Why;
    match error {
        PipeError::Extraction(ExtractionError::Unavailable { reason, msg }) => match reason {
            Why::AgeRestricted => Failure::AgeRestricted,
            Why::IpBan | Why::Captcha | Why::TryAgain | Why::VpnBan => Failure::Blocked(msg),
            Why::UnsupportedClient => Failure::Changed(msg),
            _ => Failure::Unavailable(msg),
        },
        PipeError::Extraction(ExtractionError::NotFound { msg, .. }) => Failure::Unavailable(msg.into()),
        PipeError::Http(reason) => Failure::Network(reason.into()),
        PipeError::HttpStatus(403 | 429, _) => Failure::Blocked("too many requests".into()),
        other => Failure::Changed(other.to_string()),
    }
}

fn from_pipe_audio(audio: rustypipe::model::AudioStream) -> Option<Audio> {
    if !audio.drm_systems.is_empty() {
        return None;
    }
    let flattened = audio.url.contains("drc%3D1") || audio.url.contains("drc=1");
    Some(Audio {
        original: audio.track.as_ref().is_none_or(|track| track.is_default) && !flattened,
        address: Address::Plain(audio.url),
        itag: audio.itag,
        mime: audio.mime,
        bitrate: audio.bitrate,
        channels: audio.channels,
        size: audio.size,
        duration_ms: audio.duration_ms,
        loudness_db: audio.loudness_db,
        wait: Duration::ZERO,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media::tests::{audio_server, live_server, song};
    use std::cell::RefCell;

    fn blocked() -> Failure {
        Failure::Blocked("not a bot".into())
    }

    /// Runs the routes with made-up results and returns what was tried.
    async fn run(results: impl Fn(Route, usize) -> Result<(), Failure>) -> (Result<(), Error>, Vec<Route>) {
        let tried = RefCell::new(Vec::new());
        let order = [Route::VisionPro, Route::RustyPipe, Route::AndroidVr];
        let result = try_routes(&order, |route| {
            let before = tried.borrow().iter().filter(|r| **r == route).count();
            tried.borrow_mut().push(route);
            std::future::ready(results(route, before))
        })
        .await;
        (result.map(|_| ()).map_err(Error::from_attempts), tried.into_inner())
    }

    #[tokio::test]
    async fn the_first_route_that_works_is_used() {
        let (result, tried) = run(|_, _| Ok(())).await;
        assert_eq!((result, tried), (Ok(()), vec![Route::VisionPro]));
    }

    #[tokio::test]
    async fn a_failing_route_is_followed_by_the_next() {
        for failure in [blocked(), Failure::AudioRefused("status 403".into()), Failure::Unavailable("gone".into())] {
            let (result, tried) =
                run(|route, _| if route == Route::VisionPro { Err(failure.clone()) } else { Ok(()) }).await;
            assert_eq!((result, tried), (Ok(()), vec![Route::VisionPro, Route::RustyPipe]));
        }
    }

    #[tokio::test]
    async fn a_slow_quick_route_gets_company_and_the_first_that_works_is_used() {
        let order = [Route::VisionPro, Route::VisionProNew, Route::YoutubeCreate];
        // How long each route takes, whether it works, and which one is used
        let slow = |times: [(u64, bool); 3]| async move {
            let result = try_quick_routes(&order, Duration::from_millis(60), |route| async move {
                let (ms, works) = times[order.iter().position(|other| *other == route).unwrap()];
                tokio::time::sleep(Duration::from_millis(ms)).await;
                if works { Ok(route) } else { Err(Failure::NoAudio) }
            });
            let (used, attempts) = result.await.unwrap();
            (used, attempts.into_iter().map(|attempt| (attempt.route, attempt.failure)).collect::<Vec<_>>())
        };
        let started = Instant::now();
        let refused = Some(Failure::NoAudio);
        let overtaken = || Some(Failure::Overtaken);
        // As it went at home: the first hangs, the second is refused and the third works
        let (used, attempts) = slow([(5000, true), (0, false), (10, true)]).await;
        assert_eq!(used, Route::YoutubeCreate);
        assert_eq!(attempts, [(Route::VisionProNew, refused), (Route::VisionPro, overtaken()), (Route::YoutubeCreate, None)]);
        assert!(started.elapsed() < Duration::from_secs(2));
        // The first may still win, and a quick one stays alone
        assert_eq!(slow([(120, true), (5000, true), (5000, true)]).await, (Route::VisionPro, vec![(Route::VisionPro, None)]));
        assert_eq!(slow([(0, true), (0, true), (0, true)]).await, (Route::VisionPro, vec![(Route::VisionPro, None)]));
    }

    #[tokio::test]
    async fn when_all_quick_routes_stay_silent_the_first_starts_once_more() {
        let order = [Route::VisionPro, Route::VisionProNew, Route::YoutubeCreate];
        let (started, tried) = (Instant::now(), &RefCell::new(Vec::new()));
        let result = try_quick_routes(&order, Duration::from_millis(30), |route| async move {
            let again = tried.borrow().contains(&route);
            tried.borrow_mut().push(route);
            if again {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
            Err(Failure::TimedOut)
        });
        assert_eq!(result.await.unwrap().1.len(), 4);
        assert_eq!(tried.borrow()[3..], [Route::VisionPro]);
        assert!(started.elapsed() < Duration::from_secs(2));
        // An answer means that the connection works
        let tried = &RefCell::new(0);
        let result: Result<((), _), _> = try_quick_routes(&order, Duration::from_millis(30), |route| async move {
            *tried.borrow_mut() += 1;
            Err(if route == Route::VisionPro { Failure::NoAudio } else { Failure::TimedOut })
        })
        .await;
        assert_eq!((result.unwrap_err().len(), *tried.borrow()), (3, 3));
    }

    #[tokio::test]
    async fn only_routes_with_bad_luck_get_a_second_chance() {
        let (result, tried) = run(|route, before| match (route, before) {
            (Route::RustyPipe, 0) => Err(blocked()),
            (Route::RustyPipe, _) => Ok(()),
            _ => Err(Failure::NoAudio),
        })
        .await;
        assert_eq!(result, Ok(()));
        assert_eq!(tried, [Route::VisionPro, Route::RustyPipe, Route::AndroidVr, Route::RustyPipe]);
    }

    #[tokio::test]
    async fn a_dependable_route_is_tried_again_before_the_others() {
        // As when both had a bad start, and one of them was failing already
        let order = [Route::VisionProNew, Route::RustyPipe, Route::WebMusic, Route::VisionPro];
        let tried = RefCell::new(Vec::new());
        let run = |works: fn(Route, bool) -> bool| {
            tried.borrow_mut().clear();
            let tried = &tried;
            dependable_first(&order, move |route| {
                let again = tried.borrow().contains(&route);
                tried.borrow_mut().push(route);
                std::future::ready(if works(route, again) { Ok(()) } else { Err(blocked()) })
            })
        };
        let (_, attempts) = run(|route, again| route == Route::VisionPro && again).await.unwrap();
        assert_eq!(*tried.borrow(), [Route::VisionProNew, Route::VisionPro, Route::VisionProNew, Route::VisionPro]);
        assert_eq!(attempts.len(), 4);
        let (_, attempts) = run(|route, _| route == Route::WebMusic).await.unwrap();
        assert_eq!(tried.borrow()[4..], [Route::RustyPipe, Route::WebMusic]);
        assert_eq!(attempts.len(), 6);
        assert_eq!(run(|_, _| false).await.unwrap_err().len(), 8);
    }

    #[tokio::test]
    async fn says_what_is_wrong_when_nothing_works() {
        let (result, tried) = run(|_, _| Err(Failure::Unavailable("gone".into()))).await;
        assert!(matches!(result, Err(Error::Unavailable(_))));
        assert_eq!(tried.len(), 3);
        let (result, tried) = run(|_, _| Err(Failure::Network("no connection".into()))).await;
        assert!(matches!(result, Err(Error::Offline(_))));
        assert_eq!(tried.len(), 6);
        // One blocked route is enough not to call the song gone
        let (result, _) =
            run(|route, _| Err(if route == Route::RustyPipe { blocked() } else { Failure::Unavailable("gone".into()) })).await;
        assert!(matches!(result, Err(Error::NoRoute(_))));
        let (result, _) =
            run(|route, _| Err(if route == Route::RustyPipe { Failure::AgeRestricted } else { blocked() })).await;
        assert!(matches!(result, Err(Error::AgeRestricted(_))));
    }

    /// An upload by Madness, or by somebody else, as the search gives it.
    fn upload(id: &str, title: &str, artist: &str, seconds: u32) -> TrackItem {
        let artists = serde_json::json!([{ "id": null, "name": artist }]);
        serde_json::from_value(serde_json::json!({
            "id": id, "name": title, "duration": seconds, "cover": [], "artists": artists, "artist_id": null,
            "album": null, "view_count": 1, "track_type": "video", "track_nr": null, "by_va": false,
        }))
        .unwrap()
    }

    fn our_house() -> Song {
        Song { video_id: "r0KzvXf-_Zw".into(), title: "Our House".into(), artist: "Madness".into(), duration_ms: Some(202_000) }
    }

    #[tokio::test]
    async fn looks_on_for_the_artists_own_upload() {
        let listener = || upload("listener123", "Madness - Our House", "A listener", 200);
        let own = || upload("yJf3ZShNtX4", "Madness - Our House (Official Audio)", "Madness", 203);
        let asked = std::cell::RefCell::new(Vec::new());
        let found = look(&our_house(), |words: String| {
            let official = words.ends_with("official audio");
            asked.borrow_mut().push(words);
            async move { (vec![if official { own() } else { listener() }], None) }
        })
        .await
        .unwrap();
        assert_eq!(found.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["yJf3ZShNtX4", "listener123"]);
        asked.borrow_mut().sort();
        assert_eq!(*asked.borrow(), ["Madness - Our House", "Our House Madness official audio"]);

        // When the first answer has it, that is enough
        let house = our_house();
        let first = look(&house, |words: String| async move {
            if words.ends_with("official audio") {
                std::future::pending::<()>().await;
            }
            (vec![own()], None)
        });
        assert_eq!(tokio::time::timeout(FOR_BETTER / 2, first).await.unwrap().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_listeners_upload_still_plays_when_the_second_search_fails_or_hangs() {
        for hangs in [false, true] {
            let start = Instant::now();
            let found = look(&our_house(), |words: String| async move {
                if !words.ends_with("official audio") {
                    return (vec![upload("listener123", "Madness - Our House", "A listener", 200)], None);
                }
                if hangs {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                }
                (Vec::new(), Some(Failure::TimedOut))
            })
            .await
            .unwrap();
            assert_eq!(found[0].0, "listener123");
            assert!(start.elapsed() <= FOR_BETTER * 3, "{:?}", start.elapsed());
        }
        let nothing = look(&our_house(), |_| async { (Vec::new(), Some(Failure::TimedOut)) }).await;
        assert!(matches!(nothing, Err(Failure::TimedOut)));
    }

    #[tokio::test]
    async fn another_upload_only_plays_when_the_song_is_refused() {
        let after = |milliseconds| tokio::time::sleep(Duration::from_millis(milliseconds));
        let error = |failure| {
            let attempt = Attempt { route: Route::VisionPro, took: Duration::ZERO, failure: Some(failure) };
            Error::from_attempts(vec![attempt])
        };
        let gone = || error(Failure::Unavailable("gone".into()));
        // The song itself goes first, even when the other one is there sooner
        let song = async { after(20).await; Ok("song") };
        assert_eq!(original_or_other(song, async { Some("other") }).await, Ok("song"));
        // The other one may come later or sooner than the refusal
        let slow = async { after(20).await; Some("other") };
        assert_eq!(original_or_other(async { Err::<&str, _>(gone()) }, slow).await, Err((gone(), Some("other"))));
        let refused = async { after(20).await; Err::<&str, _>(gone()) };
        assert_eq!(original_or_other(refused, async { Some("other") }).await, Err((gone(), Some("other"))));
        assert_eq!(original_or_other(async { Err::<&str, _>(gone()) }, async { None::<&str> }).await, Err((gone(), None)));
        // Nobody searches when the trouble isn't the song's, so there is nothing to wait for
        let never = std::future::pending::<Option<&str>>();
        assert_eq!(original_or_other(async { Err::<&str, _>(error(blocked())) }, never).await, Err((error(blocked()), None)));
    }

    #[tokio::test]
    async fn refuses_something_that_is_not_an_id() {
        let engine = Engine::new(Options::default()).unwrap();
        for wrong in ["", "short", "dQw4w9WgXcQ&", "dQw4w9WgXc/"] {
            assert_eq!(engine.stream(wrong).await, Err(Error::InvalidId));
        }
    }

    #[tokio::test]
    async fn a_blocked_visitor_is_replaced_but_a_newer_one_stays() {
        let engine = Engine::new(Options::default()).unwrap();
        *engine.visitor.lock().await = Some("first".into());
        assert_eq!(engine.drop_if_blocked("first", Err::<(), _>(Failure::NoAudio)).await, Err(Failure::NoAudio));
        assert_eq!(engine.visitor().await, Ok("first".into()));
        assert_eq!(engine.drop_if_blocked("older", Err::<(), _>(blocked())).await, Err(blocked()));
        assert_eq!(engine.visitor().await, Ok("first".into()));
        let _ = engine.drop_if_blocked("first", Err::<(), _>(blocked())).await;
        assert_eq!(*engine.visitor.lock().await, None);
    }

    #[tokio::test]
    async fn getting_ready_goes_on_until_a_visitor_is_accepted() {
        let asked = RefCell::new(0);
        let try_with = |results: &'static [bool]| {
            *asked.borrow_mut() = 0;
            let asked = &asked;
            while_blocked(move || {
                *asked.borrow_mut() += 1;
                std::future::ready(if results[*asked.borrow() - 1] { Ok(()) } else { Err(blocked()) })
            })
        };
        assert_eq!(try_with(&[false, true]).await, Ok(()));
        assert_eq!(*asked.borrow(), 2);
        assert_eq!(try_with(&[false, false, false, true]).await, Err(blocked()));
        assert_eq!(*asked.borrow(), 3);
    }

    #[tokio::test]
    async fn getting_ready_replaces_a_visitor_who_gets_no_audio() {
        let asked = RefCell::new(0);
        let refused = || Failure::AudioRefused("status 403".into());
        let result = while_blocked(|| {
            *asked.borrow_mut() += 1;
            std::future::ready(if *asked.borrow() == 1 { Err(refused()) } else { Ok(()) })
        });
        assert_eq!(result.await, Ok(()));
        assert_eq!(*asked.borrow(), 2);
    }

    #[tokio::test]
    async fn a_song_that_moved_goes_before_a_search_by_name() {
        use Sameness::*;
        type Found = Result<Option<(Sameness, Substitute)>, Failure>;
        async fn found(same: Sameness, after: u64) -> Found {
            tokio::time::sleep(Duration::from_millis(after)).await;
            Ok(Some((same, Substitute { title: String::new(), artist: String::new(), same })))
        }
        async fn say(answer: Found) -> Found {
            answer
        }
        let which = |result: Found| result.map(|found| found.map(|(same, _)| same));
        let trouble = || Err(Failure::TimedOut);
        // Neither holds the other up
        assert_eq!(which(moved_or_other(found(Moved, 0), std::future::pending()).await), Ok(Some(Moved)));
        assert_eq!(which(moved_or_other(std::future::pending(), found(Official, 0)).await), Ok(Some(Official)));
        // But a listener's upload waits a little for something better
        assert_eq!(which(moved_or_other(found(Moved, 30), found(Listener, 0)).await), Ok(Some(Moved)));
        assert_eq!(which(moved_or_other(std::future::pending(), found(Listener, 0)).await), Ok(Some(Listener)));
        // Another version only if there is nothing else
        assert_eq!(which(moved_or_other(found(OtherVersion, 0), found(Listener, 20)).await), Ok(Some(Listener)));
        assert_eq!(which(moved_or_other(found(OtherVersion, 0), say(Ok(None))).await), Ok(Some(OtherVersion)));
        assert_eq!(which(moved_or_other(found(Moved, 20), say(trouble())).await), Ok(Some(Moved)));
        // Trouble with either leaves it open whether there is one
        assert_eq!(which(moved_or_other(say(trouble()), say(Ok(None))).await), Err(Failure::TimedOut));
        assert_eq!(which(moved_or_other(say(Ok(None)), say(trouble())).await), Err(Failure::TimedOut));
        assert_eq!(which(moved_or_other(say(Ok(None)), say(Ok(None))).await), Ok(None));
    }

    #[tokio::test]
    async fn a_route_that_hangs_does_not_hold_up_another_upload_for_long() {
        let found = tokio::sync::Notify::new();
        let gone = || Error::Unavailable(Vec::new());
        found.notify_one();
        let result = unless_found(std::future::pending::<Result<(), Error>>(), &found, gone);
        assert_eq!(tokio::time::timeout(Duration::from_secs(3), result).await, Ok(Err(gone())));
        found.notify_one();
        let soon = async {
            tokio::time::sleep(Duration::from_millis(30)).await;
            Ok("the song itself")
        };
        assert_eq!(unless_found(soon, &found, gone).await, Ok("the song itself"));
    }

    #[test]
    fn a_song_that_moved_has_the_same_length() {
        assert!(has_length_of(&our_house(), Some(203_500)));
        assert!(!has_length_of(&our_house(), None));
        assert!(!has_length_of(&our_house(), Some(260_000)));
    }

    #[tokio::test]
    async fn another_upload_is_looked_for_twice() {
        let gone = || Failure::Unavailable("gone".into());
        let run = |results: [Result<Option<&'static str>, Failure>; 2]| async move {
            let (asked, renewed) = (RefCell::new(0), RefCell::new(0));
            let attempt = || {
                *asked.borrow_mut() += 1;
                std::future::ready(results[*asked.borrow() - 1].clone())
            };
            let result = twice(attempt, || async { *renewed.borrow_mut() += 1 }).await;
            (result, renewed.into_inner())
        };
        assert_eq!(run([Ok(Some("other")), Ok(None)]).await, (Ok(Some("other")), 0));
        assert_eq!(run([Err(gone()), Ok(Some("other"))]).await, (Ok(Some("other")), 1));
        assert_eq!(run([Ok(None), Ok(Some("other"))]).await, (Ok(Some("other")), 1));
        assert_eq!(run([Ok(None), Ok(None)]).await, (Ok(None), 1));
        // An upload was there, so it isn't sure that there is none
        assert_eq!(run([Err(gone()), Ok(None)]).await, (Err(gone()), 1));
    }

    #[tokio::test]
    async fn refused_audio_leads_to_a_new_visitor() {
        let engine = Engine::new(Options::default()).unwrap();
        *engine.visitor.lock().await = Some("first".into());
        let refused = Failure::AudioRefused("status 403".into());
        assert_eq!(engine.drop_if_blocked("first", Err::<(), _>(refused.clone())).await, Err(refused));
        assert_eq!(*engine.visitor.lock().await, None);
    }

    fn stream(url: String, size: usize) -> Stream {
        Stream {
            video_id: "abcdefghijk".into(),
            route: Route::VisionPro,
            url,
            user_agent: None,
            itag: 251,
            mime: "audio/webm".into(),
            bitrate: 130_000,
            size: size as u64,
            duration_ms: None,
            loudness_db: None,
            expires_at: None,
            attempts: Vec::new(),
        }
    }

    #[test]
    fn quick_routes_get_time_on_a_slow_connection() {
        let engine = Engine::new(Options::default()).unwrap();
        assert_eq!(engine.patience(Route::VisionPro), Duration::from_secs(10));
        assert_eq!(engine.patience(Route::RustyPipe), Duration::from_secs(5));
    }

    #[test]
    fn a_search_fits_on_a_small_stack() {
        let engine = Engine::new(Options::default()).unwrap();
        let house = our_house();
        for size in [size_of_val(&engine.stream_song(&house, &[])), size_of_val(&engine.expect(&house, &[])), size_of_val(&engine.prepare())] {
            assert!(size < 32 * 1024, "{size} bytes");
        }
    }

    #[tokio::test]
    async fn an_expected_song_is_there_at_once_and_only_once() {
        let engine = Engine::new(Options::default()).unwrap();
        let house = our_house();
        let ready = |stream: &Stream, since| {
            let place = Place::new(tokio::sync::Mutex::new(Some(Ready { stream: stream.clone(), substitute: None, since })));
            lock(&engine.ready).push((house.video_id.clone(), place));
        };
        let file = song(600_000);
        let found = stream(audio_server(file.clone(), file.len()).await, file.len());
        ready(&found, Instant::now());
        // It isn't looked for again
        assert!(matches!(engine.find_ahead(&house, &[]).await, Ok(None)));
        assert_eq!(engine.stream_song(&house, &[]).await, Ok((found.clone(), None)));
        assert_eq!(engine.take_ready(&house.video_id, &[]).await, None);

        // Not by a route that the player had trouble with, and not after its time
        ready(&found, Instant::now());
        assert_eq!(engine.take_ready(&house.video_id, &[Route::VisionPro]).await, None);
        ready(&Stream { expires_at: Some(5), ..found.clone() }, Instant::now());
        assert_eq!(engine.take_ready(&house.video_id, &[]).await, None);

        // After a while it is tried first
        let Some(long_ago) = Instant::now().checked_sub(STILL_GOOD * 2) else { return };
        ready(&found, long_ago);
        assert!(engine.take_ready(&house.video_id, &[]).await.is_some());
        let refused = stream(audio_server(file.clone(), 0).await, file.len());
        ready(&refused, long_ago);
        assert_eq!(engine.take_ready(&house.video_id, &[]).await, None);
    }

    #[tokio::test]
    async fn a_song_whose_turn_comes_early_waits_for_the_search_that_is_going_on() {
        let engine = Engine::new(Options::default()).unwrap();
        let (house, place) = (our_house(), Place::default());
        let mut searching = place.clone().try_lock_owned().unwrap();
        lock(&engine.ready).push((house.video_id.clone(), place));
        let search = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            *searching = Some(Ready { stream: stream("https://found".into(), 1000), substitute: None, since: Instant::now() });
            drop(searching);
        };
        let (found, ()) = tokio::join!(engine.take_ready(&house.video_id, &[]), search);
        assert_eq!(found.unwrap().0.url, "https://found");
    }

    #[tokio::test]
    async fn the_beginning_belongs_to_the_address_that_is_ready() {
        let engine = Engine::new(Options::default()).unwrap();
        let file = song(600_000);
        let good = stream(audio_server(file.clone(), file.len()).await, file.len());
        let ready = |stream: &Stream| Place::new(tokio::sync::Mutex::new(Some(Ready { stream: stream.clone(), substitute: None, since: Instant::now() })));
        // As when another route took over while it was fetched
        let place = ready(&stream("https://refused".into(), file.len()));
        engine.fetch_beginning(good.clone(), &place).await.unwrap();
        assert_eq!(place.lock().await.as_ref().unwrap().stream, good);
        assert_eq!(lock(&engine.beginnings)[0].0, good.url);
        // Nothing listens there: the listener's connection is lost, and may come back
        let lost = stream("http://127.0.0.1:9/videoplayback".into(), 1000);
        let place = ready(&lost);
        lock(&engine.ready).push(("abcdefghijk".into(), place.clone()));
        assert!(engine.fetch_beginning(lost.clone(), &place).await.is_err());
        assert!(place.lock().await.is_some());
        // Announced again, only the audio is fetched, until it's there
        assert_eq!(engine.without_beginning("abcdefghijk").unwrap().0, lost);
        lock(&engine.beginnings).push((lost.url, vec![1]));
        assert!(engine.without_beginning("abcdefghijk").is_none());
        // Refused, and there is no other route
        let engine = Engine::new(Options { routes: Vec::new(), ..Options::default() }).unwrap();
        let refused = stream(audio_server(file.clone(), 0).await, file.len());
        let place = ready(&refused);
        assert!(engine.fetch_beginning(refused, &place).await.is_err());
        assert!(place.lock().await.is_none());
    }

    #[test]
    fn a_stream_found_earlier_may_not_do_any_more() {
        let found = stream("https://found".into(), 1000);
        assert!(found.still_does(&[Route::YoutubeCreate]));
        assert!(!found.still_does(&[Route::VisionPro]));
        assert!(!Stream { expires_at: Some(5), ..found }.still_does(&[]));
    }

    #[tokio::test]
    async fn an_expected_song_that_is_too_old_is_looked_for_again() {
        let engine = Engine::new(Options { routes: Vec::new(), ..Options::default() }).unwrap();
        let old = Stream { expires_at: Some(5), ..stream("https://old".into(), 1000) };
        let place = Place::new(tokio::sync::Mutex::new(Some(Ready { stream: old, substitute: None, since: Instant::now() })));
        lock(&engine.ready).push((our_house().video_id, place));
        // There are no routes, so looking fails
        assert!(engine.find_ahead(&our_house(), &[]).await.is_err());
    }

    #[tokio::test]
    async fn waiting_for_a_search_counts_towards_the_songs_time() {
        let engine = Engine::new(Options { routes: Vec::new(), total_patience: Duration::from_millis(100), ..Options::default() }).unwrap();
        let place = Place::default();
        let _searching = place.clone().try_lock_owned().unwrap();
        lock(&engine.ready).push((our_house().video_id, place));
        let result = tokio::time::timeout(Duration::from_secs(3), engine.stream_song(&our_house(), &[])).await;
        assert!(result.expect("it gives up in time").is_err());
    }

    #[tokio::test]
    async fn getting_ready_goes_on_to_the_next_route_when_one_is_closed() {
        let tried = RefCell::new(Vec::new());
        let closed = |route| {
            tried.borrow_mut().push(route);
            std::future::ready(if route == Route::VisionPro { Err(blocked()) } else { Ok(()) })
        };
        accepted_by_one(&[Route::VisionPro, Route::YoutubeCreate, Route::SamsungTv], closed).await;
        assert_eq!(*tried.borrow(), [Route::VisionPro, Route::VisionPro, Route::VisionPro, Route::YoutubeCreate]);
    }

    #[tokio::test]
    async fn a_stalled_connection_does_not_ban_the_route_for_the_song() {
        let engine = Engine::new(Options { routes: vec![Route::VisionPro], ..Options::default() }).unwrap();
        let mut stream = stream("https://stalled".into(), 1000);
        assert!(engine.replace(&mut stream, Failure::TimedOut, &mut false).await.is_err());
        assert_eq!(engine.health().order("abcdefghijk", &[Route::VisionPro], Instant::now()), [Route::VisionPro]);
    }

    #[tokio::test]
    async fn a_search_that_hangs_does_not_hold_up_what_was_found() {
        let own = |seconds| upload("yJf3ZShNtX4", "Madness - Our House", "Madness", seconds);
        for (seconds, at_most) in [(203, 500), (208, 2500)] {
            let (started, house) = (Instant::now(), our_house());
            let found = look(&house, |words: String| async move {
                if !words.ends_with("official audio") {
                    std::future::pending::<()>().await;
                }
                (vec![own(seconds)], None)
            });
            let found = tokio::time::timeout(Duration::from_secs(5), found).await.expect("it doesn't wait");
            assert_eq!(found.unwrap().len(), 1);
            assert!(started.elapsed() < Duration::from_millis(at_most));
        }
    }

    #[tokio::test]
    async fn the_beginning_of_an_expected_song_is_already_there() {
        let engine = Engine::new(Options::default()).unwrap();
        // Nothing listens there
        let mut stream = stream("http://127.0.0.1:9/videoplayback".into(), 1000);
        lock(&engine.beginnings).push((stream.url.clone(), vec![1, 2, 3]));
        assert_eq!(engine.read(&mut stream, 0).await, Ok(vec![1, 2, 3]));
        assert!(engine.read(&mut stream, 3).await.is_err());
    }

    #[tokio::test]
    async fn downloads_a_whole_song_in_pieces() {
        let file = song(1_300_000);
        let engine = Engine::new(Options::default()).unwrap();
        let mut stream = stream(audio_server(file.clone(), file.len()).await, file.len());
        assert!(engine.download(&mut stream).await.unwrap() == file);
        assert_eq!(engine.read(&mut stream, file.len() as u64).await, Ok(Vec::new()));
    }

    #[tokio::test]
    async fn a_song_carries_on_by_another_route_only_with_the_same_file() {
        let refused = || Failure::AudioRefused("status 403".into());
        let tried = |route| Attempt { route, took: Duration::ZERO, failure: None };
        let mut first = stream("https://first".into(), 1000);
        first.attempts = vec![tried(Route::VisionPro)];
        let mut other = stream("https://second".into(), 1000);
        other.route = Route::RustyPipe;
        other.attempts = vec![tried(Route::RustyPipe)];

        let mut playing = first.clone();
        assert_eq!(playing.carry_on_with(other.clone(), refused()), Ok(()));
        assert_eq!((playing.url.as_str(), playing.route), ("https://second", Route::RustyPipe));
        assert_eq!(playing.attempts, [Attempt { failure: Some(refused()), ..tried(Route::VisionPro) }, tried(Route::RustyPipe)]);

        other.size = 999;
        let mut playing = first.clone();
        assert_eq!(playing.carry_on_with(other, refused()), Err(Error::BrokeOff));
        assert_eq!(playing, first);
    }

    #[test]
    fn a_playing_song_only_goes_on_with_the_very_same_file() {
        let version = |itag, mime: &str, size| Audio {
            address: Address::Plain(String::new()),
            itag,
            mime: mime.into(),
            bitrate: 130_000,
            channels: Some(2),
            size,
            duration_ms: None,
            loudness_db: None,
            original: true,
            wait: Duration::ZERO,
        };
        let both = || vec![version(140, "audio/mp4", 900), version(251, "audio/webm", 1000)];
        assert_eq!(choose(both(), None).unwrap().itag, 251);
        assert_eq!(choose(both(), Some((140, 900))).unwrap().itag, 140);
        assert_eq!(choose(both(), Some((251, 999))), Err(Failure::OtherFile));
        assert_eq!(choose(Vec::new(), Some((251, 1000))), Err(Failure::NoAudio));
        // The song's file says nothing about the route
        assert!(!Failure::OtherFile.blames_route());
    }

    #[tokio::test]
    async fn a_lost_connection_does_not_blame_the_route() {
        let engine = Engine::new(Options::default()).unwrap();
        // Nothing listens there
        let mut stream = stream("http://127.0.0.1:9/videoplayback".into(), 1000);
        assert!(matches!(engine.read(&mut stream, 0).await, Err(Error::Offline(_))));
        assert_eq!(engine.health().order("abcdefghijk", &Route::ALL, Instant::now()), Route::ALL);
    }

    #[test]
    fn another_version_is_handed_to_the_player_to_start_at_the_same_second() {
        let refused = || Failure::AudioRefused("status 403".into());
        let playing = stream("https://first".into(), 1000);
        let mut aac = stream("https://second".into(), 900);
        (aac.route, aac.itag) = (Route::YoutubeCreate, 140);
        let mut broken = playing.clone();
        assert_eq!(broken.go_on_with(aac.clone(), refused()), Err(Error::OtherVersion(Box::new(aac))));
        assert_eq!(broken, playing);
        let same = stream("https://second".into(), 1000);
        assert_eq!(broken.go_on_with(same, refused()), Ok(()));
        assert_eq!(broken.url, "https://second");
    }

    /// An engine for which YouTube accepts the connection and then says nothing.
    async fn hanging_engine(options: Options) -> Engine {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok(connection) = listener.accept().await {
                open.push(connection);
            }
        });
        let mut engine = Engine::new(options).unwrap();
        engine.http = reqwest::Client::builder().no_proxy().resolve("music.youtube.com", address).build().unwrap();
        engine
    }

    #[tokio::test]
    async fn when_no_quick_route_gets_an_answer_the_others_are_not_tried() {
        let engine = hanging_engine(Options { patience: Duration::from_millis(100), ..Options::default() }).await;
        let started = Instant::now();
        let error = engine.stream("abcdefghijk").await.unwrap_err();
        assert!(matches!(error, Error::Offline(_)), "{error}");
        let tried: Vec<Route> = error.attempts().iter().map(|attempt| attempt.route).collect();
        assert_eq!(tried, [Route::VisionPro, Route::VisionProNew, Route::YoutubeCreate]);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn all_routes_together_get_a_limited_time() {
        let options = Options { total_patience: Duration::from_millis(300), ..Options::default() };
        let engine = hanging_engine(options).await;
        let started = Instant::now();
        for _ in 0..3 {
            assert!(engine.stream("abcdefghijk").await.is_err());
        }
        assert!(started.elapsed() < Duration::from_secs(4));
        // They didn't get their full time, so it doesn't count against them
        assert_eq!(engine.health().order("abcdefghijk", &Route::ALL, Instant::now()), Route::ALL);
    }

    #[tokio::test]
    async fn a_quick_route_that_does_not_have_the_song_does_not_prolong_a_lost_connection() {
        let tried = RefCell::new(0);
        let result: Result<((), _), _> = dependable_first(&Route::ALL, |route| {
            *tried.borrow_mut() += 1;
            std::future::ready(Err(if route == Route::YoutubeCreate { Failure::NoLiveAudio } else { Failure::TimedOut }))
        })
        .await;
        assert!(matches!(Error::from_attempts(result.unwrap_err()), Error::Offline(_)));
        assert_eq!(*tried.borrow(), 3);
        // One slow answer among clear ones doesn't mean that the connection is lost
        let result: Result<((), _), _> = dependable_first(&Route::ALL, |route| {
            let slow = route == Route::VisionPro;
            std::future::ready(Err(if slow { Failure::TimedOut } else { Failure::Unavailable("gone".into()) }))
        })
        .await;
        assert_eq!(result.unwrap_err().len(), Route::ALL.len());
        // But a song that all of them say is gone may still be known to another route
        let result: Result<((), _), _> =
            dependable_first(&Route::ALL, |_| std::future::ready(Err(Failure::Unavailable("gone".into())))).await;
        assert_eq!(result.unwrap_err().len(), Route::ALL.len());
    }

    #[tokio::test]
    async fn an_old_address_is_an_excuse_only_once() {
        // Every address looks old, as when the computer's clock is wrong
        let engine = Engine::new(Options { routes: Vec::new(), ..Options::default() }).unwrap();
        let mut stream = stream("https://first".into(), 1000);
        stream.expires_at = Some(1);
        let (refused, mut renewed) = (Failure::AudioRefused("status 403".into()), false);
        let order = || engine.health().order("abcdefghijk", &[Route::VisionPro], Instant::now());
        let _ = engine.replace(&mut stream, refused.clone(), &mut renewed).await;
        assert_eq!(order(), [Route::VisionPro]);
        let _ = engine.replace(&mut stream, refused, &mut renewed).await;
        assert!(order().is_empty());
    }

    #[test]
    fn an_old_address_does_not_count_against_its_route() {
        let mut stream = stream("https://first".into(), 1000);
        assert!(!stream.is_expired());
        stream.expires_at = Some(1);
        assert!(stream.is_expired());
        stream.expires_at = Some(u64::MAX);
        assert!(!stream.is_expired());
    }

    #[tokio::test]
    async fn a_live_stream_is_read_segment_by_segment_until_it_ends() {
        // Segments 5 to 10 exist, and no more will come
        let mut live = stream(live_server(5, 10).await, 0);
        let engine = Engine::new(Options::default()).unwrap();
        assert!(live.is_live());
        assert_eq!(engine.check(&live.url, None, 0).await, Ok(()));
        let first = engine.read_live(&mut live, None).await.unwrap().unwrap();
        assert_eq!((first.number, first.bytes.last()), (7, Some(&7)));
        let next = engine.read_live(&mut live, Some(8)).await.unwrap().unwrap();
        assert_eq!((next.number, next.bytes.last()), (8, Some(&8)));
        // Paused for so long that YouTube threw it away: back to just behind the newest
        assert_eq!(engine.read_live(&mut live, Some(1)).await.unwrap().unwrap().number, 7);
        assert_eq!(engine.read_live(&mut live, Some(11)).await, Ok(None));
    }

    #[tokio::test]
    async fn a_song_that_breaks_off_rejects_its_route() {
        let file = song(1_300_000);
        // No other routes, so the switch itself must fail, after the first good piece
        let engine = Engine::new(Options { routes: vec![Route::VisionPro], ..Options::default() }).unwrap();
        let mut stream = stream(audio_server(file.clone(), 600_000).await, file.len());
        assert!(engine.read(&mut stream, 0).await.unwrap() == file[..PIECE as usize]);
        assert_eq!(engine.read(&mut stream, PIECE).await, Err(Error::NoRoute(Vec::new())));
        assert!(engine.health().order("abcdefghijk", &[Route::VisionPro], Instant::now()).is_empty());
    }
}
