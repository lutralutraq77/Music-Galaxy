//! What was looked up before, so that nobody is asked twice.

use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::songs::Trouble;
use crate::store::Shelf;
use crate::{lock, FRESH};

pub struct Memory<T> {
    shelf: Shelf,
    all: Mutex<HashMap<String, Known<T>>>,
    /// So many answers are remembered. The oldest go first
    most: usize,
}

#[derive(Clone, Serialize, Deserialize)]
struct Known<T> {
    /// In seconds since 1970
    since: u64,
    #[serde(alias = "songs")]
    answer: T,
}

impl<T: Clone + Serialize + DeserializeOwned> Memory<T> {
    pub fn open(folder: &Path, name: &str, most: usize) -> Memory<T> {
        let shelf = Shelf::new(folder, name);
        // If it is damaged, everything is simply looked up again
        let (all, _) = shelf.read();
        Memory { shelf, all: Mutex::new(all), most }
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
        // Only saves a question next time
        let _ = self.shelf.write(&*all);
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}
