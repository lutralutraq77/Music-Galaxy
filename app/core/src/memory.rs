//! What was looked up before, so that nobody is asked twice.

use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::songs::Trouble;
use crate::store::{now, Shelf};
use crate::{lock, FRESH};

pub struct Memory<T: Serialize> {
    shelf: Shelf,
    all: Mutex<HashMap<String, Known<T>>>,
    /// So many answers are remembered. The oldest go first
    most: usize,
    /// Between two times it is written, when many answers come one after another
    pause: Duration,
    /// When that was, and whether there is something newer
    written: Mutex<(Option<Instant>, bool)>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Known<T> {
    /// In seconds since 1970
    since: u64,
    #[serde(alias = "songs")]
    answer: T,
}

/// What was still waiting to be written.
impl<T: Serialize> Drop for Memory<T> {
    fn drop(&mut self) {
        if lock(&self.written).1 {
            let _ = self.shelf.write(&*lock(&self.all));
        }
    }
}

impl<T: Clone + Serialize + DeserializeOwned> Memory<T> {
    pub fn open(folder: &Path, name: &str, most: usize) -> Memory<T> {
        Memory::unhurried(folder, name, most, Duration::ZERO)
    }

    /// Is written only so often, as its file is large. Losing the last few answers only costs asking again.
    pub fn unhurried(folder: &Path, name: &str, most: usize, pause: Duration) -> Memory<T> {
        let shelf = Shelf::new(folder, name);
        // If it is damaged, everything is simply looked up again
        let (all, _) = shelf.read();
        Memory { shelf, all: Mutex::new(all), most, pause, written: Mutex::default() }
    }

    /// The answer from before, or else a new one. If there is no new one, an old one is better than nothing.
    pub async fn or_ask(&self, key: &str, ask: impl Future<Output = Result<T, Trouble>>) -> Result<T, Trouble> {
        let before = match self.before(key) {
            Some((answer, true)) => return Ok(answer),
            other => other,
        };
        match (ask.await, before) {
            (Ok(answer), _) => {
                self.keep([(key.into(), answer.clone())]);
                Ok(answer)
            }
            (Err(_), Some((old, _))) => Ok(old),
            (Err(trouble), None) => Err(trouble),
        }
    }

    /// The answer from before, and whether it is fresh enough not to ask again.
    pub fn before(&self, key: &str) -> Option<(T, bool)> {
        lock(&self.all).get(key).map(|known| (known.answer.clone(), now().saturating_sub(known.since) < FRESH.as_secs()))
    }

    pub fn keep(&self, answers: impl IntoIterator<Item = (String, T)>) {
        let mut all = lock(&self.all);
        all.extend(answers.into_iter().map(|(key, answer)| (key, Known { since: now(), answer })));
        while all.len() > self.most {
            let oldest = all.iter().min_by_key(|(_, known)| known.since).map(|(key, _)| key.clone());
            let Some(oldest) = oldest else { break };
            all.remove(&oldest);
        }
        let mut written = lock(&self.written);
        written.1 = written.0.is_some_and(|last| last.elapsed() < self.pause);
        if written.1 {
            return;
        }
        written.0 = Some(Instant::now());
        // Only saves a question next time
        let _ = self.shelf.write(&*all);
    }
}
