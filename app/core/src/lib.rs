//! The part of Music Galaxy without a window. `docs/app.md` says what it does; the letters and numbers in the
//! comments here (M1, P5) are the ones used there. `app/contract/` holds an example of every answer.

pub mod agents;
pub mod albums;
pub mod claude;
pub mod downloads;
pub mod ids;
pub mod listen;
pub mod map;
mod memory;
pub mod musicbrainz;
pub mod portraits;
mod server;
pub mod songs;
pub mod speech;
pub mod store;
pub mod taste;

use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use engine_server::{file, Answer, Log, Question, Settings, Sounds, Source};
use hyper::body::Incoming;
use hyper::{Request, Response};
use playback_engine::{Song, Stream};
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, Semaphore};

use agents::Agents;
use albums::{Album, Group, Match, Sought, Wanted};
use claude::Desk;
use downloads::{Cellar, Downloads, Sound, Wish};
use map::{Ids, OnMap, Spot};
use memory::Memory;
use musicbrainz::Library;
pub use listen::Place;
pub use server::{Both, Patience, Server};
use songs::{plain, song_name, Catalogue, Songs, Track, Trouble, Who};
use speech::{Ears, Spoken};
use store::{Artist, Found, Kept, Shelf};
use taste::{Company, Taste};

/// Where the page finds the sound on its own server.
pub const SOUND: &str = "/sound";

/// So many artists are looked up at the same time.
const LOOKUPS: usize = 4;
/// As much of a download is fetched in one go.
const PIECE: u64 = 512 * 1024;
/// So many songs you listened to are remembered. That is weeks without a break.
const MOST_HEARD: usize = 5000;
/// Looking at an artist for less than this doesn't fetch their covers.
const PASSING: Duration = Duration::from_millis(400);
/// Songs, albums and covers are looked up again after this.
const FRESH: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// So long MusicBrainz may still name an album's songs once YouTube Music has.
const GRACE: Duration = Duration::from_millis(50);
/// So often it is asked for the first edition afterwards, when it is too busy to answer.
const TRIES: usize = 3;
/// So many albums of YouTube Music are remembered until the app ends.
const ALBUMS_THERE: usize = 500;

/// Why neither MusicBrainz nor YouTube Music named the songs. Only when both are out of reach it is the internet.
fn neither(first: Trouble, second: Trouble) -> Sorry {
    match (first, second) {
        (Trouble::Offline, Trouble::Offline) => Sorry::Offline,
        (Trouble::Nobody, _) => Sorry::Nobody,
        _ => Sorry::NotNow,
    }
}

/// Under which an artist's answers are kept.
fn who_key(who: &Who) -> String {
    [who.name.as_str(), who.albums.first().map_or("", String::as_str)].join("\n")
}

/// What YouTube Music said about an album.
#[derive(Clone)]
struct There {
    album: Album,
    /// MusicBrainz may still know its first edition
    unsure: bool,
}

fn album_key(wanted: &Wanted) -> String {
    [plain(&wanted.artist), wanted.title.to_lowercase(), wanted.year.map_or(String::new(), |year| year.to_string())].join("\n")
}

/// The name that YouTube gave a picture: a new picture has a new one. The small one is kept beside the large one.
fn face_name(address: &str, small: bool) -> Option<String> {
    let name = address.rsplit('/').next()?.split('=').next()?;
    is_face(name).then(|| if small { format!("{name}{SMALL}") } else { name.into() })
}

const SMALL: &str = "~small";

fn is_face(name: &str) -> bool {
    let name = name.strip_suffix(SMALL).unwrap_or(name);
    (1..=200).contains(&name.len()) && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// Everything the window can ask for.
pub struct Core<S, C, L> {
    sounds: Arc<Sounds<Both<S>>>,
    ears: Ears,
    cellar: Arc<Cellar>,
    wished: Notify,
    catalogue: C,
    library: L,
    lookups: Semaphore,
    address: String,
    secret: Arc<str>,
    shelf: Shelf,
    kept: Mutex<Kept>,
    changed: Notify,
    damaged: Mutex<Damaged>,
    known: Memory<Songs>,
    groups: Memory<Vec<Group>>,
    albums: Memory<Album>,
    /// What YouTube Music said about an album, until MusicBrainz names its first edition
    albums_there: Mutex<HashMap<String, There>>,
    /// Those whose first edition is still to be looked up
    first_editions: Mutex<VecDeque<Wanted>>,
    opened: Notify,
    matches: Memory<Match>,
    alike: Memory<Company>,
    corrections_shelf: Shelf,
    corrections: Mutex<HashMap<String, Correction>>,
    heard_shelf: Shelf,
    heard: Mutex<Vec<Heard>>,
    covers: PathBuf,
    /// Where the picture of an artist's channel is, by the same key as their songs. None where it isn't certain
    channels: Memory<Option<String>>,
    faces: PathBuf,
    desk: portraits::Desk,
    pub agents: Arc<Agents>,
    /// The artist whose albums were asked for last. Only theirs are still wanted
    looked_at: Mutex<String>,
}

/// The recording the user chose for a song, and those they turned down before.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Correction {
    track: Track,
    not: Vec<String>,
}

/// What the window gets at the start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Start {
    pub kept: Kept,
    #[serde(flatten)]
    pub damaged: Damaged,
    /// Whether other agents may come in
    pub agents: bool,
    pub taste: Taste,
}

/// What was damaged and put aside.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Damaged {
    /// Your artists, queue and choices
    pub damaged: bool,
    /// The day of the copy that took their place, such as 2026-12-28, if there was a good one
    pub copy: Option<String>,
    /// Your corrections, your downloads or what you listened to, without a good copy
    pub part: bool,
}

impl Damaged {
    fn from(yours: Found, others: &[Found]) -> Damaged {
        Damaged { damaged: yours != Found::Whole, part: others.contains(&Found::Lost), copy: if let Found::Copy(day) = yours { Some(day) } else { None } }
    }
}

/// A song that was listened to, for the picks (L3). It never leaves this computer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Heard {
    pub artist: String,
    /// The artist's permanent ID, once it is certain
    pub mbid: Option<String>,
    pub title: String,
    /// How long it played
    pub seconds: f64,
    /// Whether it played to its end
    pub ended: bool,
    /// Whether you left it for another one. A song that broke off or that you went back from isn't skipped
    #[serde(default)]
    pub skipped: bool,
    /// When it stopped, in seconds since 1970. Filled in here
    #[serde(default)]
    pub at: u64,
}

/// A song that is ready to play.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playable {
    /// Only for the window
    pub address: String,
    /// The upload that plays
    pub video_id: String,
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

impl<S: Source, C: Catalogue, L: Library> Core<S, C, L> {
    /// `folder` is where things are kept. It is made when needed.
    pub async fn new(engine: S, catalogue: C, library: L, folder: &Path, patience: Patience, place: Place) -> io::Result<Core<S, C, L>> {
        let shelf = Shelf::with_copies(folder, "yours.json");
        let (kept, one): (Kept, Found) = shelf.read();
        let corrections_shelf = Shelf::with_copies(folder, "corrections.json");
        let (corrections, two) = corrections_shelf.read();
        let heard_shelf = Shelf::with_copies(folder, "heard.json");
        let (heard, three) = heard_shelf.read();
        let (cellar, four) = Cellar::open(folder);
        let cellar = Arc::new(cellar);
        let ears = Ears::new(patience.words).map_err(io::Error::other)?;
        let source = Both::new(engine, cellar.clone(), patience).map_err(io::Error::other)?;
        source.set(kept.server.as_ref().and_then(Server::tidy));
        // One window listens. The rest is for songs found ahead and for seeking, while the old request ends
        let sounds = Arc::new(Sounds::new(source, &Settings::default(), Log::new(io::sink())));
        let secret = listen::secret()?;
        let address = match place {
            Place::Window => listen::listen(sounds.clone(), secret.clone()).await?,
            Place::Page => format!("{SOUND}/{secret}"),
        };
        let agents = Arc::new(Agents::new(folder, Desk::new()?));
        agents.claude.switch(may_ask(&kept));
        Ok(Core {
            ears,
            sounds,
            cellar,
            wished: Notify::new(),
            catalogue,
            library,
            lookups: Semaphore::new(LOOKUPS),
            address,
            secret,
            shelf,
            kept: Mutex::new(kept),
            changed: Notify::new(),
            damaged: Mutex::new(Damaged::from(one, &[two, three, four])),
            known: Memory::open(folder, "songs.json", 2000),
            groups: Memory::open(folder, "groups.json", 5000),
            albums: Memory::open(folder, "albums.json", 1000),
            albums_there: Mutex::default(),
            first_editions: Mutex::default(),
            opened: Notify::new(),
            matches: Memory::open(folder, "matches.json", 2000),
            alike: Memory::open(folder, "alike.json", 300),
            corrections_shelf,
            corrections: Mutex::new(corrections),
            heard_shelf,
            heard: Mutex::new(heard),
            covers: folder.join("covers"),
            channels: Memory::unhurried(folder, "channels.json", 10_000, Duration::from_secs(5)),
            faces: folder.join("faces"),
            desk: portraits::Desk::default(),
            agents,
            looked_at: Mutex::default(),
        })
    }

    /// Hands over a song to the page. `path` is what comes after `SOUND`.
    pub async fn sound(&self, path: &str, request: &Request<Incoming>) -> Response<Answer> {
        listen::hand_over(&self.sounds, &self.secret, path, request).await
    }

    pub fn start(&self) -> Start {
        Start { kept: lock(&self.kept).clone(), damaged: lock(&self.damaged).clone(), agents: self.agents.is_on(), taste: taste::taste(&lock(&self.heard), store::now()) }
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

    /// Remembers that a song was listened to. Gives what your listening says now.
    pub fn heard(&self, song: Heard) -> Result<Taste, Sorry> {
        let mut heard = lock(&self.heard);
        heard.push(Heard { at: store::now(), ..song });
        let over = heard.len().saturating_sub(MOST_HEARD);
        heard.drain(..over);
        self.heard_shelf.write(&*heard).map_err(|_| Sorry::NotSaved)?;
        Ok(taste::taste(&heard, store::now()))
    }

    fn keep_as(&self, change: impl FnOnce(&Kept) -> Kept) -> Result<(), Sorry> {
        let mut now = lock(&self.kept);
        let mut kept = change(&now);
        if let Some(server) = &mut kept.server {
            // The page isn't told the key. Without a new one the old one stays, but never for another address
            if server.key.is_empty() {
                let same = now.server.as_ref().filter(|before| before.is_at(&server.address));
                server.key = same.map_or(String::new(), |before| before.key.clone());
            }
            kept.server = Some(server.tidy().ok_or(Sorry::NotAnAddress)?);
        }
        if let Some(speech) = &mut kept.speech {
            *speech = speech::tidy(speech).ok_or(Sorry::NotAnAddress)?;
        }
        // The window may not know yet which IDs were found
        for artist in kept.artists.iter_mut().flatten().filter(|artist| artist.mbid.is_none()) {
            let before = now.artists.iter().flatten().find(|before| before.name == artist.name && before.album == artist.album);
            artist.mbid = before.and_then(|before| before.mbid.clone());
        }
        self.sounds.source().set(kept.server.clone());
        self.agents.claude.switch(may_ask(&kept));
        *now = kept;
        self.changed.notify_one();
        // While the lock is held, so two changes can't be written the wrong way around
        self.shelf.write(&*now).map_err(|_| Sorry::NotSaved)?;
        // From here on there is something to read again
        *lock(&self.damaged) = Damaged::default();
        Ok(())
    }

    /// Whether there is a speech model that answers. Without one there is no microphone (V1).
    pub async fn can_hear(&self) -> bool {
        let speech = lock(&self.kept).speech.clone();
        match speech {
            Some(address) => self.ears.ready(&address).await,
            None => false,
        }
    }

    /// What you said, in words. Nobody but the speech model gets the sound.
    pub async fn words(&self, spoken: &Spoken) -> Result<String, Sorry> {
        let speech = lock(&self.kept).speech.clone().ok_or(Sorry::NotNow)?;
        self.ears.words(&speech, spoken).await
    }

    /// The days one can go back to (X9).
    pub fn days(&self) -> Vec<String> {
        let _kept = lock(&self.kept);
        self.shelf.days()
    }

    /// Your artists, queue and choices as they were on that day. The page has to start again after this.
    pub fn go_back(&self, day: &str) -> Result<(), Sorry> {
        let mut now = lock(&self.kept);
        *now = self.shelf.go_back(day).map_err(|_| Sorry::NotSaved)?;
        self.sounds.source().set(now.server.as_ref().and_then(Server::tidy));
        self.agents.claude.switch(may_ask(&now));
        self.changed.notify_one();
        Ok(())
    }

    /// What MusicBrainz is asked in the background for as long as the app runs, with `pause` after each: the IDs of your
    /// artists, and the first editions of albums that YouTube Music was quicker to open.
    pub async fn identify(&self, pause: Duration) {
        tokio::join!(self.identify_artists(pause), self.find_first_editions(pause));
    }

    fn look_for_first_edition(&self, wanted: &Wanted) {
        let mut waiting = lock(&self.first_editions);
        if !waiting.contains(wanted) {
            waiting.push_back(wanted.clone());
            self.opened.notify_one();
        }
    }

    async fn find_first_editions(&self, pause: Duration) {
        loop {
            let next = lock(&self.first_editions).pop_front();
            let Some(wanted) = next else {
                self.opened.notified().await;
                continue;
            };
            let key = album_key(&wanted);
            for _ in 0..TRIES {
                match self.albums.or_ask(&key, albums::open(&self.library, &wanted)).await {
                    Ok(_) => break,
                    Err(Trouble::Nobody) => {
                        if let Some(there) = lock(&self.albums_there).get_mut(&key) {
                            there.unsure = false;
                        }
                        break;
                    }
                    // Later again, when the album is opened once more
                    Err(_) => tokio::time::sleep(pause * 20).await,
                }
            }
            tokio::time::sleep(pause).await;
        }
    }

    /// One after another. Whoever isn't certain keeps only a name, and is tried again after the next start.
    async fn identify_artists(&self, pause: Duration) {
        let mut tried = HashSet::new();
        loop {
            let next = lock(&self.kept).artists.iter().flatten().find(|artist| artist.mbid.is_none() && !tried.contains(&(artist.name.clone(), artist.album.clone()))).cloned();
            let Some(artist) = next else {
                self.changed.notified().await;
                continue;
            };
            let found = ids::of(&self.library, &artist.name, &artist.album).await;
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

    /// Who of these is where on the map in `folder`, and their permanent IDs (M4). `made` says which map the page has. A
    /// number that is given counts. Without one, the ID says who it is, and without that the name and an album of theirs.
    pub async fn on_map(&self, folder: &Path, made: &str, who: &[Artist]) -> Result<OnMap, Sorry> {
        let Some(mut ids) = Ids::open(folder, made) else { return Ok(OnMap::default()) };
        let mut spots = Vec::new();
        for artist in who {
            let mbid = match (artist.place, &artist.mbid) {
                (Some(place), _) => ids.at(place).ok(),
                (None, Some(id)) => Some(id.clone()),
                (None, None) => ids::of(&self.library, &artist.name, &artist.album).await?,
            };
            spots.push(Spot { mbid, place: artist.place });
        }
        tokio::task::spawn_blocking(move || {
            let lost: Vec<&str> = spots.iter().filter(|spot| spot.place.is_none()).filter_map(|spot| spot.mbid.as_deref()).collect();
            let places = ids.places(&lost)?;
            for spot in spots.iter_mut().filter(|spot| spot.place.is_none()) {
                spot.place = spot.mbid.as_ref().and_then(|id| places.get(id).copied());
            }
            Ok(OnMap { ids: true, who: spots })
        })
        .await
        .map_err(io::Error::other)
        .and_then(|found| found)
        .map_err(|_: io::Error| Sorry::NotNow)
    }

    /// An artist's best-known songs (M1).
    pub async fn songs(&self, who: &Who) -> Result<Songs, Sorry> {
        let key = who_key(who);
        let asked = self.known.or_ask(&key, async {
            let Ok(_place) = self.lookups.acquire().await else { return Err(Trouble::Broken) };
            songs::of(&self.catalogue, who).await
        });
        match asked.await {
            // At least what is here
            Err(Trouble::Offline) => Some(self.cellar.tracks_by(&who.name)).filter(|songs| !songs.is_empty()).map(|songs| Songs { songs, sure: true, part: true }).ok_or(Sorry::Offline),
            answer => Ok(answer?),
        }
    }

    /// Who is heard by the same people (L2). Nobody where it isn't certain who the artist is.
    pub async fn alike(&self, who: &Artist) -> Result<Company, Sorry> {
        let known = who.mbid.clone().or_else(|| lock(&self.kept).artists.iter().flatten().find(|artist| artist.name == who.name && artist.album == who.album).and_then(|artist| artist.mbid.clone()));
        let key = known.clone().unwrap_or_else(|| [who.name.as_str(), who.album.as_str()].join("\n"));
        let asked = self.alike.or_ask(&key, async {
            let id = match known {
                Some(id) => Some(id),
                None => ids::of(&self.library, &who.name, &who.album).await?,
            };
            let near = match &id {
                Some(id) => taste::alike(self.library.near(id).await?),
                None => Vec::new(),
            };
            Ok(Company { mbid: id, near })
        });
        Ok(asked.await?)
    }

    /// The permanent IDs of these albums, for their covers. Nothing where it isn't certain. A question about an
    /// artist nobody looks at any more is dropped (M2).
    pub async fn albums(&self, wanted: &[Wanted]) -> Result<Vec<Option<String>>, Sorry> {
        let Some(first) = wanted.first() else { return Ok(Vec::new()) };
        let artist = plain(&first.artist);
        lock(&self.looked_at).clone_from(&artist);
        let key = |title: &str| [artist.as_str(), &title.to_lowercase()].join("\n");
        let missing: Vec<&str> = wanted.iter().map(|wanted| wanted.title.as_str()).filter(|title| !self.groups.before(&key(title)).is_some_and(|(_, fresh)| fresh)).collect();
        if !missing.is_empty() {
            // Whoever only passes by doesn't cost a question
            tokio::time::sleep(PASSING).await;
            if *lock(&self.looked_at) != artist {
                return Err(Sorry::NotNow);
            }
            match self.library.groups(&first.artist, &missing).await {
                Ok(found) => self.groups.keep(missing.iter().map(|title| {
                    let same = |group: &&Group| plain(&group.title) == plain(title);
                    (key(title), found.iter().filter(same).cloned().collect())
                })),
                // Old answers are better than none
                Err(trouble) if missing.iter().any(|title| self.groups.before(&key(title)).is_none()) => return Err(trouble.into()),
                Err(_) => {}
            }
        }
        let pick = |wanted: &Wanted| self.groups.before(&key(&wanted.title)).and_then(|(groups, _)| albums::pick(&groups, &wanted.artist, &wanted.title, wanted.year).map(|group| group.id.clone()));
        Ok(wanted.iter().map(pick).collect())
    }

    /// The songs of an album (M2). MusicBrainz knows the first edition, but it can take seconds or not answer at all. So
    /// YouTube Music is asked at the same time, and whoever answers first counts. MusicBrainz's answer is the one that is
    /// kept. When YouTube Music was quicker, it is looked up afterwards, for the next time.
    pub async fn album(&self, wanted: &Wanted) -> Result<Album, Sorry> {
        let key = album_key(wanted);
        let before = self.albums.before(&key);
        if let Some(there) = lock(&self.albums_there).get(&key).filter(|_| before.is_none()).cloned() {
            if there.unsure {
                self.look_for_first_edition(wanted);
            }
            return Ok(there.album);
        }
        let mut first = pin!(self.albums.or_ask(&key, albums::open(&self.library, wanted)));
        let mut second = pin!(albums::open_there(&self.catalogue, wanted));
        let (there, first_edition) = tokio::select! {
            biased;
            album = &mut first => match album {
                Ok(album) => return Ok(album),
                Err(trouble) => (second.await.map_err(|other| neither(trouble, other))?, trouble != Trouble::Nobody),
            },
            album = &mut second => match album {
                Ok(album) => match tokio::time::timeout(GRACE, first).await {
                    Ok(Ok(album)) => return Ok(album),
                    answer => (album, answer != Ok(Err(Trouble::Nobody))),
                },
                Err(other) => return first.await.map_err(|trouble| neither(trouble, other)),
            },
        };
        {
            let mut known = lock(&self.albums_there);
            if known.len() >= ALBUMS_THERE {
                known.clear();
            }
            known.insert(key.clone(), There { album: there.clone(), unsure: first_edition });
        }
        if first_edition {
            self.look_for_first_edition(wanted);
        }
        // What MusicBrainz said long ago is still its first edition
        Ok(before.map_or(there, |(before, _)| before))
    }

    /// The recording that belongs to a song (M1). The user's own choice always wins.
    pub async fn matching(&self, sought: &Sought) -> Result<Match, Sorry> {
        if let Some(track) = self.corrected(&sought.artist, &sought.title) {
            return Ok(Match { track, sure: true });
        }
        if let Some(track) = self.cellar.track(sought) {
            return Ok(Match { track, sure: true });
        }
        let length = sought.seconds.map_or(String::new(), |seconds| seconds.to_string());
        let key = [song_key(&sought.artist, &sought.title), plain(&sought.album), length].join("\n");
        let best = self.matches.or_ask(&key, async { albums::recordings(&self.catalogue, sought, &[]).await?.into_iter().next().ok_or(Trouble::Nobody) });
        Ok(best.await?)
    }

    /// The user says that this recording is wrong. The next best one is played from now on, also after a restart (X7).
    pub async fn correct(&self, sought: &Sought, wrong: &[String]) -> Result<Match, Sorry> {
        let key = song_key(&sought.artist, &sought.title);
        // Among their best-known songs it still has its old ID, though the user's last choice is what plays
        let mut not = lock(&self.corrections).get(&key).map_or(Vec::new(), |before| [before.not.clone(), vec![before.track.video_id.clone()]].concat());
        not.extend(wrong.iter().cloned());
        not.sort();
        not.dedup();
        let track = albums::recordings(&self.catalogue, sought, &not).await?.into_iter().next().ok_or(Sorry::Nobody)?.track;
        let mut corrections = lock(&self.corrections);
        let mut with_this = corrections.clone();
        with_this.insert(key, Correction { track: track.clone(), not });
        self.corrections_shelf.write(&with_this).map_err(|_| Sorry::NotSaved)?;
        *corrections = with_this;
        drop(corrections);
        // A download that can't be exchanged now is still the wrong song, but the right one plays with internet
        let _ = self.cellar.replace(&sought.artist, &sought.title, &track);
        self.wished.notify_one();
        Ok(Match { track, sure: true })
    }

    fn corrected(&self, artist: &str, title: &str) -> Option<Track> {
        let corrections = lock(&self.corrections);
        // YouTube may name guests beside the artist
        [artist].into_iter().chain(artist.split(", ")).find_map(|artist| corrections.get(&song_key(artist, title))).map(|correction| correction.track.clone())
    }

    /// An album's cover and what kind of picture it is (M3). It is kept once it was fetched.
    pub async fn cover(&self, mbid: &str) -> Option<(Vec<u8>, &'static str)> {
        if !musicbrainz::is_id(mbid) {
            return None;
        }
        let path = self.covers.join(mbid);
        if let Ok(bytes) = std::fs::read(&path) {
            let old = || std::fs::metadata(&path).and_then(|about| about.modified()).is_ok_and(|then| SystemTime::now().duration_since(then).is_ok_and(|age| age > FRESH));
            // An empty file stands for an album without a cover. It may get one
            if !bytes.is_empty() || !old() {
                return albums::kind_of_picture(&bytes).map(|kind| (bytes, kind));
            }
        }
        let bytes = match self.library.cover(mbid).await {
            Ok(bytes) => bytes,
            Err(Trouble::Nobody) => Vec::new(),
            Err(_) => return None,
        };
        // Only saves a question next time
        let _ = Shelf::new(&self.covers, mbid).write_bytes(&bytes);
        albums::kind_of_picture(&bytes).map(|kind| (bytes, kind))
    }

    /// The picture that `face` named, and what kind it is.
    pub fn face_picture(&self, name: &str) -> Option<(Vec<u8>, &'static str)> {
        let bytes = is_face(name).then(|| std::fs::read(self.faces.join(name)).ok())??;
        albums::kind_of_picture(&bytes).map(|kind| (bytes, kind))
    }

    /// Finds the sound of a song, also ahead of its turn: it is remembered until then (P7).
    pub async fn find(&self, track: &Track) -> Result<Playable, Sorry> {
        let track = &self.corrected(&track.artist, &track.title).unwrap_or_else(|| track.clone());
        if let Some(sound) = self.cellar.sound(|sound| sound.asked == track.video_id) {
            return Ok(self.playable(&sound.stream(), sound.instead));
        }
        let (stream, instead) = self.search(track).await?;
        Ok(self.playable(&stream, instead))
    }

    async fn search(&self, track: &Track) -> Result<(Stream, Option<Instead>), Sorry> {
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
        let instead = found.substitute.map(|other| Instead {
            same: matches!(other.same, playback_engine::Sameness::Moved | playback_engine::Sameness::Official),
            title: other.title,
            artist: other.artist,
        });
        Ok((found.stream, instead))
    }

    fn playable(&self, stream: &Stream, instead: Option<Instead>) -> Playable {
        Playable {
            address: format!("{}/{}/{}", self.address, stream.video_id, file(stream)),
            video_id: stream.video_id.clone(),
            seconds: stream.duration_ms.map(|length| f64::from(length) / 1000.0),
            loudness: stream.loudness_db,
            instead,
            wrong_key: self.sounds.source().wrong_key(),
        }
    }

    /// Keeps these songs on this computer, one after another (X10).
    pub fn download(&self, songs: Vec<Wish>) -> Result<Downloads, Sorry> {
        self.cellar.add(songs)?;
        self.wished.notify_one();
        Ok(self.cellar.list())
    }

    pub fn downloads(&self) -> Downloads {
        self.cellar.list()
    }

    pub fn remove_downloads(&self, songs: &[Sought]) -> Result<Downloads, Sorry> {
        self.cellar.remove(songs)?;
        Ok(self.cellar.list())
    }

    /// Fetches what was asked for, for as long as the app runs, with `pause` after each song. Without internet it
    /// waits for `offline` and tries again.
    pub async fn fetch(&self, pause: Duration, offline: Duration) {
        loop {
            let Some((sought, track)) = self.cellar.next() else {
                self.wished.notified().await;
                continue;
            };
            let result = self.fetch_one(&sought, track.as_ref()).await;
            match result {
                Ok(()) => tokio::time::sleep(pause).await,
                Err(Sorry::Offline) => {
                    self.cellar.rest();
                    tokio::time::sleep(offline).await;
                }
                Err(sorry) => {
                    self.cellar.give_up(&sought, sorry);
                    tokio::time::sleep(pause).await;
                }
            }
        }
    }

    async fn fetch_one(&self, sought: &Sought, known: Option<&Track>) -> Result<(), Sorry> {
        self.cellar.coming(sought, known, 0.0);
        let track = match (self.corrected(&sought.artist, &sought.title), known) {
            (Some(track), _) => track,
            (None, Some(track)) => track.clone(),
            (None, None) => self.matching(sought).await?.track,
        };
        // It can be here already, as part of another album
        if let Some(sound) = self.cellar.sound(|sound| sound.asked == track.video_id) {
            return if self.cellar.coming(sought, known, 1.0) { self.cellar.done(sought, &track, sound) } else { Ok(()) };
        }
        let (mut stream, instead) = self.search(&track).await?;
        let sound = Sound {
            asked: track.video_id.clone(),
            video_id: stream.video_id.clone(),
            itag: stream.itag,
            size: stream.size,
            mime: stream.mime.clone(),
            duration_ms: stream.duration_ms,
            loudness: stream.loudness_db,
            instead,
        };
        if !sound.is_safe() {
            return Err(Sorry::NotNow);
        }
        let mut coming = self.cellar.begin().map_err(|_| Sorry::NotSaved)?;
        let mut at = 0;
        while at < sound.size {
            if !self.cellar.coming(sought, known, at as f32 / sound.size as f32) {
                return Ok(());
            }
            let end = sound.size.min(at + PIECE);
            let mut written = Ok(());
            let read = self.sounds.source().read(&mut stream, at, end, |bytes| {
                at += bytes.len() as u64;
                if written.is_ok() {
                    written = coming.write(&bytes);
                }
            });
            read.await.map_err(|error| Sorry::from(engine_server::Word::from(&error)))?;
            written.map_err(|_| Sorry::NotSaved)?;
            if at != end {
                return Err(Sorry::NotNow);
            }
        }
        if !self.cellar.coming(sought, known, 1.0) {
            return Ok(());
        }
        self.cellar.finish(coming, &sound).map_err(|_| Sorry::NotSaved)?;
        self.cellar.done(sought, &track, sound)
    }
}

/// Whether what you type freely may go to Claude. Not before you said so.
fn may_ask(kept: &Kept) -> bool {
    kept.choices.get(claude::CHOICE) == Some(&true)
}

fn song_key(artist: &str, title: &str) -> String {
    // The live one is another song than the one from the studio
    [plain(artist), if songs::is_version(title) { title.to_lowercase() } else { song_name(title) }].join("\n")
}

/// These hold only plain values, so a crash while one was locked leaves nothing half done.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
