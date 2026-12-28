use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use playback_engine::{Error, Song, Stream, Substitute};
use tokio::sync::{watch, Semaphore};
use tokio::task::AbortHandle;

use crate::refusal::Word;
use crate::{lock, now_ms, Settings, Source};

/// Which song somebody wants. Equal questions share one search (R10).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Question {
    pub video_id: String,
    /// The song's name. Only with it, another upload will do.
    pub song: Option<Song>,
}

/// A song that plays.
#[derive(Debug, Clone)]
pub struct Found {
    pub stream: Stream,
    /// What it is, if it isn't the upload asked for
    pub substitute: Option<Substitute>,
}

/// One exact file, such as `251-3433514`.
pub fn file(stream: &Stream) -> String {
    format!("{}-{}", stream.itag, stream.size)
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Search {
    Song(Question),
    /// An upload, and the kind and size of the file that somebody is playing
    File(String, u32, u64),
}

type Outcome = Result<Found, Word>;

/// A search under way, or one whose answer is just being passed on.
struct Job {
    number: u64,
    waiting: usize,
    outcome: watch::Receiver<Option<Outcome>>,
    task: AbortHandle,
}

impl Job {
    fn is_over(&self) -> bool {
        // A crash leaves no outcome, but nobody is left to send one either
        self.outcome.borrow().is_some() || self.outcome.has_changed().is_err()
    }
}

#[derive(Default)]
struct State {
    jobs: HashMap<Search, Job>,
    last_number: u64,
    /// Songs found before, the oldest first
    songs: VecDeque<(Question, Found)>,
}

/// At most so many songs are kept
const KEPT: usize = 200;
/// An address isn't used any more this long before it runs out
const MARGIN_MS: u64 = 5 * 60 * 1000;

/// Searches for songs, a few at a time, and remembers what it found.
pub struct Finds<S> {
    source: Arc<S>,
    max_searches: usize,
    turns: Arc<Semaphore>,
    max_at_once: usize,
    state: Arc<Mutex<State>>,
}

impl<S: Source> Finds<S> {
    pub fn new(source: Arc<S>, settings: &Settings) -> Finds<S> {
        Finds {
            source,
            max_searches: settings.max_finds + settings.max_waiting,
            turns: Arc::new(Semaphore::new(settings.max_finds)),
            max_at_once: settings.max_finds,
            state: Arc::default(),
        }
    }

    /// How many searches are asking YouTube right now.
    pub fn count(&self) -> usize {
        self.max_at_once - self.turns.available_permits()
    }

    pub async fn song(&self, question: Question) -> Outcome {
        self.search(Search::Song(question)).await
    }

    pub async fn file(&self, video_id: &str, itag: u32, size: u64) -> Result<Stream, Word> {
        let stream = self.search(Search::File(video_id.into(), itag, size)).await?.stream;
        if (stream.itag, stream.size) == (itag, size) { Ok(stream) } else { Err(Word::FileChanged) }
    }

    async fn search(&self, search: Search) -> Outcome {
        let mut waiter = {
            let mut state = lock(&self.state);
            if let Some(found) = state.known(&search) {
                return Ok(found);
            }
            if !state.jobs.contains_key(&search) {
                if state.jobs.values().filter(|job| !job.is_over()).count() >= self.max_searches {
                    return Err(Word::Busy);
                }
                let job = self.start(search.clone(), &mut state.last_number);
                state.jobs.insert(search.clone(), job);
            }
            let job = state.jobs.get_mut(&search).expect("it is there or was just put there");
            job.waiting += 1;
            Waiter { state: self.state.clone(), number: job.number, outcome: job.outcome.clone(), search }
        };
        let outcome = waiter.outcome.wait_for(Option::is_some).await;
        // The search crashed (R14)
        outcome.map_or(Err(Word::NoPlayableStream), |outcome| outcome.clone().expect("it waited for one"))
    }

    fn start(&self, search: Search, last_number: &mut u64) -> Job {
        *last_number += 1;
        let (tell, outcome) = watch::channel(None);
        let (source, turns, state) = (self.source.clone(), self.turns.clone(), self.state.clone());
        let task = tokio::spawn(async move {
            let _turn = turns.acquire_owned().await;
            let (question, found) = match search {
                Search::Song(question) => {
                    let found = source.find(&question).await;
                    (question, found.map(|(stream, substitute)| Found { stream, substitute }))
                }
                Search::File(video_id, itag, size) => {
                    let found = source.find_file(&video_id, itag, size).await;
                    (Question { video_id, song: None }, found.map(|stream| Found { stream, substitute: None }))
                }
            };
            let outcome = match found {
                Ok(found) if found.stream.is_live() => Err(Word::Live),
                Ok(mut found) => {
                    // Only words about earlier failures
                    found.stream.attempts = Vec::new();
                    lock(&state).keep(question, found.clone());
                    Ok(found)
                }
                Err(error) => Err(Word::from(&error)),
            };
            let _ = tell.send(Some(outcome));
        });
        Job { number: *last_number, waiting: 0, outcome, task: task.abort_handle() }
    }

    /// The song goes on from another address, which is as good for the next listener.
    pub fn moved(&self, stream: &Stream) {
        lock(&self.state).replace(stream, stream);
    }

    /// Playing failed. Asking again must not give the same address again.
    pub fn broke(&self, stream: &Stream, error: &Error) {
        match error {
            Error::OtherVersion(other) => lock(&self.state).replace(stream, other),
            // The address may still be good
            Error::Offline(_) => {}
            _ => lock(&self.state).songs.retain(|(_, found)| !same_file(&found.stream, stream)),
        }
    }
}

fn same_file(one: &Stream, other: &Stream) -> bool {
    (&one.video_id, one.itag, one.size) == (&other.video_id, other.itag, other.size)
}

impl State {
    fn known(&mut self, search: &Search) -> Option<Found> {
        self.songs.retain(|(_, found)| found.stream.expires_at.is_none_or(|end| end * 1000 > now_ms() + MARGIN_MS));
        let songs = || self.songs.iter();
        match search {
            Search::File(id, itag, size) => {
                let fits = |stream: &Stream| (&stream.video_id, &stream.itag, &stream.size) == (id, itag, size);
                songs().find(|(_, found)| fits(&found.stream)).map(|(_, found)| found.clone())
            }
            Search::Song(question) => {
                let asked = songs().find(|(known, _)| known == question).map(|(_, found)| found.clone());
                // Or this very upload, found for a question put differently
                let same = || songs().find(|(_, found)| found.stream.video_id == question.video_id);
                asked.or_else(|| same().map(|(_, found)| Found { stream: found.stream.clone(), substitute: None }))
            }
        }
    }

    fn keep(&mut self, question: Question, found: Found) {
        self.songs.retain(|(known, _)| *known != question);
        if self.songs.len() >= KEPT {
            self.songs.pop_front();
        }
        self.songs.push_back((question, found));
    }

    fn replace(&mut self, old: &Stream, new: &Stream) {
        for (_, found) in &mut self.songs {
            if same_file(&found.stream, old) {
                found.stream = Stream { attempts: Vec::new(), ..new.clone() };
            }
        }
    }
}

/// Somebody who waits for a search. When the last one leaves, the search stops (R9).
struct Waiter {
    state: Arc<Mutex<State>>,
    search: Search,
    number: u64,
    outcome: watch::Receiver<Option<Outcome>>,
}

impl Drop for Waiter {
    fn drop(&mut self) {
        let mut state = lock(&self.state);
        let Some(job) = state.jobs.get_mut(&self.search).filter(|job| job.number == self.number) else { return };
        job.waiting -= 1;
        if job.waiting == 0 {
            job.task.abort();
            state.jobs.remove(&self.search);
        }
    }
}
