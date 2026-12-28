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
        let before = lock(&self.all).get(key).cloned();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        if let Some(known) = before.as_ref().filter(|known| now.saturating_sub(known.since) < FRESH.as_secs()) {
            return Ok(known.answer.clone());
        }
        match (ask.await, before) {
            (Ok(answer), _) => {
                let mut all = lock(&self.all);
                all.insert(key.into(), Known { since: now, answer: answer.clone() });
                while all.len() > self.most {
                    let oldest = all.iter().min_by_key(|(_, known)| known.since).map(|(key, _)| key.clone());
                    let Some(oldest) = oldest else { break };
                    all.remove(&oldest);
                }
                // Only saves a question next time
                let _ = self.shelf.write(&*all);
                Ok(answer)
            }
            (Err(_), Some(known)) => Ok(known.answer),
            (Err(trouble), None) => Err(trouble),
        }
    }
}
