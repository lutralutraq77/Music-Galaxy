//! The part of Music Galaxy without a window. `docs/app.md` says what it does; the letters and numbers in the
//! comments here (M1, P5) are the ones used there. `app/contract/` holds an example of every answer.

pub mod ids;
mod listen;
pub mod map;
mod server;
pub mod songs;
pub mod store;

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use engine_server::{file, Answer, Log, Question, Settings, Sounds, Source};
use hyper::body::Incoming;
use hyper::{Request, Response};
use playback_engine::Song;
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, Semaphore};

pub use listen::Place;
pub use server::{Both, Patience, Server};
use songs::{Catalogue, Songs, Track, Trouble, Who};
use store::{Kept, Shelf};

/// Where the page finds the sound on its own server.
pub const SOUND: &str = "/sound";

/// So many artists are looked up at the same time.
const LOOKUPS: usize = 4;
/// So many artists' songs are remembered, and for so long.
const REMEMBERED: usize = 2000;
const FRESH: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// Everything the window can ask for.
pub struct Core<S, C> {
    sounds: Arc<Sounds<Both<S>>>,
    catalogue: C,
    lookups: Semaphore,
    address: String,
    secret: Arc<str>,
    shelf: Shelf,
    kept: Mutex<Kept>,
    changed: Notify,
    damaged: AtomicBool,
    known_shelf: Shelf,
    known: Mutex<HashMap<String, Known>>,
}

/// An artist's songs as they were found, and when, in seconds since 1970.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Known {
    since: u64,
    songs: Songs,
}

/// What the window gets at the start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Start {
    pub kept: Kept,
    /// What was kept couldn't be read, and was put aside
    pub damaged: bool,
}

/// A song that is ready to play.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playable {
    /// Only for the window
    pub address: String,
    pub seconds: Option<f64>,
    /// How much louder than usual, in decibels
    pub loudness: Option<f32>,
    /// Set if another upload plays than the one asked for
    pub instead: Option<Instead>,
    /// The user's server refuses the key
    pub wrong_key: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Instead {
    pub title: String,
    pub artist: String,
    /// Whether it is certainly the same recording
    pub same: bool,
}

/// Why something didn't work, in one word that the window puts into a sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sorry {
    Nobody,
    Offline,
    AgeRestricted,
    Unavailable,
    /// It may work later
    NotNow,
    NotSaved,
    /// A server's address or key that can't be right
    NotAnAddress,
}

impl From<Trouble> for Sorry {
    fn from(trouble: Trouble) -> Sorry {
        match trouble {
            Trouble::Nobody => Sorry::Nobody,
            Trouble::Offline => Sorry::Offline,
            Trouble::Broken => Sorry::NotNow,
        }
    }
}

impl From<engine_server::Word> for Sorry {
    fn from(word: engine_server::Word) -> Sorry {
        use engine_server::Word;
        match word {
            Word::Network => Sorry::Offline,
            Word::AgeRestricted => Sorry::AgeRestricted,
            Word::Unavailable | Word::Live | Word::Invalid => Sorry::Unavailable,
            _ => Sorry::NotNow,
        }
    }
}

impl<S: Source, C: Catalogue> Core<S, C> {
    /// `folder` is where things are kept. It is made when needed.
    pub async fn new(engine: S, catalogue: C, folder: &Path, patience: Patience, place: Place) -> io::Result<Core<S, C>> {
        let shelf = Shelf::new(folder, "yours.json");
        let (kept, damaged): (Kept, bool) = shelf.read();
        let known_shelf = Shelf::new(folder, "songs.json");
        let (known, _) = known_shelf.read();
        let source = Both::new(engine, patience).map_err(io::Error::other)?;
        source.set(kept.server.as_ref().and_then(Server::tidy));
        // One window listens. The rest is for songs found ahead and for seeking, while the old request ends
        let sounds = Arc::new(Sounds::new(source, &Settings::default(), Log::new(io::sink())));
        let secret = listen::secret()?;
        let address = match place {
            Place::Window => listen::listen(sounds.clone(), secret.clone()).await?,
            Place::Page => format!("{SOUND}/{secret}"),
        };
        Ok(Core { sounds, catalogue, lookups: Semaphore::new(LOOKUPS), address, secret, shelf, kept: Mutex::new(kept), changed: Notify::new(), damaged: damaged.into(), known_shelf, known: Mutex::new(known) })
    }

    /// Hands over a song to the page. `path` is what comes after `SOUND`.
    pub async fn sound(&self, path: &str, request: &Request<Incoming>) -> Response<Answer> {
        listen::hand_over(&self.sounds, &self.secret, path, request).await
    }

    pub fn start(&self) -> Start {
        Start { kept: lock(&self.kept).clone(), damaged: self.damaged.load(Relaxed) }
    }

    /// Keeps this instead of what was kept before.
    pub fn keep(&self, kept: Kept) -> Result<(), Sorry> {
        self.keep_as(|_| kept)
    }

    /// Keeps only what this page changed, as another page may have changed the rest: `before` is what the page
    /// had, and `kept` what it has now.
    pub fn keep_changes(&self, before: Kept, kept: Kept) -> Result<(), Sorry> {
        self.keep_as(|now| now.with_changes(before, kept))
    }

    fn keep_as(&self, change: impl FnOnce(&Kept) -> Kept) -> Result<(), Sorry> {
        let mut now = lock(&self.kept);
        let mut kept = change(&now);
        if let Some(server) = &kept.server {
            kept.server = Some(server.tidy().ok_or(Sorry::NotAnAddress)?);
        }
        // The window may not know yet which IDs were found
        for artist in kept.artists.iter_mut().flatten().filter(|artist| artist.mbid.is_none()) {
            let before = now.artists.iter().flatten().find(|before| before.name == artist.name && before.album == artist.album);
            artist.mbid = before.and_then(|before| before.mbid.clone());
        }
        self.sounds.source().set(kept.server.clone());
        *now = kept;
        self.changed.notify_one();
        // While the lock is held, so two changes can't be written the wrong way around
        self.shelf.write(&*now).map_err(|_| Sorry::NotSaved)?;
        // From here on there is something to read again
        self.damaged.store(false, Relaxed);
        Ok(())
    }

    /// Looks up the IDs of your artists for as long as the app runs, one after another with `pause` between
    /// them. Whoever isn't certain keeps only a name, and is tried again after the next start.
    pub async fn identify(&self, register: impl ids::Register, pause: Duration) {
        let mut tried = HashSet::new();
        loop {
            let next = lock(&self.kept).artists.iter().flatten().find(|artist| artist.mbid.is_none() && !tried.contains(&(artist.name.clone(), artist.album.clone()))).cloned();
            let Some(artist) = next else {
                self.changed.notified().await;
                continue;
            };
            let found = ids::of(&register, &artist.name, &artist.album).await;
            if let Ok(Some(id)) = &found {
                let mut kept = lock(&self.kept);
                for same in kept.artists.iter_mut().flatten().filter(|same| same.name == artist.name && same.album == artist.album) {
                    same.mbid = Some(id.clone());
                }
                // Only saves a question next time
                let _ = self.shelf.write(&*kept);
            }
            if found.is_err() {
                // Without internet there is no hurry
                tokio::time::sleep(pause * 60).await;
            } else {
                tried.insert((artist.name, artist.album));
            }
            tokio::time::sleep(pause).await;
        }
    }

    /// An artist's best-known songs (M1).
    pub async fn songs(&self, who: &Who) -> Result<Songs, Sorry> {
        let key = [who.name.as_str(), who.albums.first().map_or("", String::as_str)].join("\n");
        let before = lock(&self.known).get(&key).cloned();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        if let Some(known) = before.as_ref().filter(|known| now.saturating_sub(known.since) < FRESH.as_secs()) {
            return Ok(known.songs.clone());
        }
        let Ok(_place) = self.lookups.acquire().await else { return Err(Sorry::NotNow) };
        match (songs::of(&self.catalogue, who).await, before) {
            (Ok(songs), _) => {
                let mut all = lock(&self.known);
                all.insert(key, Known { since: now, songs: songs.clone() });
                if all.len() > REMEMBERED {
                    let oldest = all.iter().min_by_key(|(_, known)| known.since).map(|(key, _)| key.clone());
                    oldest.map(|key| all.remove(&key));
                }
                // Only saves a question next time
                let _ = self.known_shelf.write(&*all);
                Ok(songs)
            }
            // Old is better than nothing
            (Err(_), Some(known)) => Ok(known.songs),
            (Err(trouble), None) => Err(trouble.into()),
        }
    }

    /// Finds the sound of a song, also ahead of its turn: it is remembered until then (P7).
    pub async fn find(&self, track: &Track) -> Result<Playable, Sorry> {
        let song = Song {
            video_id: track.video_id.clone(),
            title: track.title.clone(),
            artist: track.artist.clone(),
            duration_ms: track.seconds.map(|seconds| seconds * 1000),
        };
        let found = self.sounds.find(Question { video_id: track.video_id.clone(), song: Some(song) }).await?;
        if found.stream.is_live() {
            return Err(Sorry::Unavailable);
        }
        Ok(Playable {
            address: format!("{}/{}/{}", self.address, found.stream.video_id, file(&found.stream)),
            seconds: found.stream.duration_ms.map(|length| f64::from(length) / 1000.0),
            loudness: found.stream.loudness_db,
            instead: found.substitute.map(|other| Instead {
                same: matches!(other.same, playback_engine::Sameness::Moved | playback_engine::Sameness::Official),
                title: other.title,
                artist: other.artist,
            }),
            wrong_key: self.sounds.source().wrong_key(),
        })
    }
}

/// These hold only plain values, so a crash while one was locked leaves nothing half done.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
