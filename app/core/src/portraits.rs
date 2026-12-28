//! The pictures of the many artists in the galaxy (M5): several at a time, whoever is in view first.
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio::time::{timeout, Instant};

use crate::musicbrainz::Library;
use crate::songs::{self, Artist, Catalogue, Quick, Trouble, Who};
use crate::store::Shelf;
use crate::{face_name, lock, who_key, Core, Sorry, Source};

/// So many artists are looked up at once.
pub const HANDS: usize = 32;
/// Of those, so many also look up who isn't in view yet.
const AHEAD: usize = 8;
/// So long a question waits for something new before it is answered anyway.
const PATIENCE: Duration = Duration::from_millis(250);
/// Pictures that come right after each other are told of together.
const TOGETHER: Duration = Duration::from_millis(30);
/// Without an answer from YouTube nobody is asked for so long, as the music needs it more.
const REST: Duration = Duration::from_secs(60);
/// So many bad answers in a row mean that it isn't about one artist.
const BAD: u32 = 5;
/// So many first looks are remembered.
const MOST_LOOKS: usize = 5000;

/// The closest first.
#[derive(Debug, Default, Deserialize)]
pub struct InView {
    pub who: Vec<Who>,
    /// Who may come into view next
    #[serde(default)]
    pub ahead: Vec<Who>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Portraits {
    /// For each of `who` and then of `ahead`. None: not known yet
    pub faces: Vec<Option<Portrait>>,
    /// YouTube doesn't answer. Ask again later
    pub rest: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Portrait {
    /// For `face_picture`. None: they have none, or it isn't certain which
    pub name: Option<String>,
    /// False: there may be a better one in a moment
    pub sure: bool,
}

#[derive(Default)]
pub struct Desk {
    state: Mutex<State>,
    /// One picture is written at a time
    shelf: Mutex<()>,
    work: Notify,
    news: Notify,
}

#[derive(Default)]
struct State {
    wanted: Vec<Who>,
    ahead: Vec<Who>,
    busy: HashSet<String>,
    /// Whose first look was not enough, with who goes by that name
    looked: HashMap<String, Vec<Artist>>,
    /// Where a picture for the time being is
    early: HashMap<String, String>,
    /// Who couldn't be looked up, until when
    failed: HashMap<String, Instant>,
    bad: u32,
    resting: Option<Instant>,
}

enum Job {
    First(Who),
    Second(Who, Vec<Artist>),
}

impl State {
    fn rests(&self) -> bool {
        self.resting.is_some_and(|until| Instant::now() < until)
    }

    /// Everyone in view gets a first look before anyone gets a second, and those without any picture come first.
    fn next(&mut self, ahead: bool) -> Option<Job> {
        if self.rests() {
            return None;
        }
        let free = |who: &&Who| !self.busy.contains(&who_key(who)) && !self.failed.contains_key(&who_key(who));
        let new = |who: &&Who| free(who) && !self.looked.contains_key(&who_key(who));
        let bare = |who: &&Who| free(who) && !self.early.contains_key(&who_key(who));
        let later = || self.ahead.iter().filter(|_| ahead);
        let wanted = || self.wanted.iter();
        let who = wanted().find(new).or_else(|| wanted().find(bare)).or_else(|| wanted().find(free)).or_else(|| later().find(new))?.clone();
        let key = who_key(&who);
        let job = match self.looked.get(&key) {
            Some(artists) => Job::Second(who, artists.clone()),
            None => Job::First(who),
        };
        self.busy.insert(key);
        Some(job)
    }
}

impl<S: Source, C: Catalogue, L: Library> Core<S, C, L> {
    /// The pictures of who is in view, as far as they are known. The others are looked up by `draw_portraits`,
    /// and only as long as they are asked for.
    pub async fn portraits(&self, view: InView) -> Portraits {
        let news = self.desk.news.notified();
        let mut news = std::pin::pin!(news);
        news.as_mut().enable();
        let first = self.known_portraits(&view);
        let missing = |list: &[Who], faces: &[Option<Portrait>]| -> Vec<Who> {
            list.iter().zip(faces).filter(|(_, face)| !face.as_ref().is_some_and(|face| face.sure)).map(|(who, _)| who.clone()).collect()
        };
        {
            let mut state = lock(&self.desk.state);
            let now = Instant::now();
            state.failed.retain(|_, until| now < *until);
            (state.wanted, state.ahead) = (missing(&view.who, &first), missing(&view.ahead, &first[view.who.len()..]));
        }
        self.desk.work.notify_waiters();
        let rest = lock(&self.desk.state).rests();
        if rest || first.iter().flatten().any(|face| face.sure) {
            return Portraits { faces: first, rest };
        }
        if timeout(PATIENCE, news).await.is_ok() {
            tokio::time::sleep(TOGETHER).await;
        }
        Portraits { faces: self.known_portraits(&view), rest: lock(&self.desk.state).rests() }
    }

    fn known_portraits(&self, view: &InView) -> Vec<Option<Portrait>> {
        let on_shelf = |address: &str| face_name(address, true).filter(|name| self.faces.join(name).is_file());
        view.who
            .iter()
            .chain(&view.ahead)
            .map(|who| {
                let key = who_key(who);
                match self.channels.before(&key) {
                    Some((None, true)) => return Some(Portrait { name: None, sure: true }),
                    Some((Some(address), fresh)) => {
                        if let Some(name) = on_shelf(&address) {
                            return Some(Portrait { name: Some(name), sure: fresh });
                        }
                    }
                    _ => {}
                }
                let early = lock(&self.desk.state).early.get(&key).and_then(|address| on_shelf(address));
                early.map(|name| Portrait { name: Some(name), sure: false })
            })
            .collect()
    }

    /// Looks up who is asked for in `portraits`, for as long as the app runs. Start it `HANDS` times, with 0 to 31.
    pub async fn draw_portraits(&self, hand: usize) {
        loop {
            let work = self.desk.work.notified();
            let mut work = std::pin::pin!(work);
            work.as_mut().enable();
            let Some(job) = lock(&self.desk.state).next(hand < AHEAD) else {
                work.await;
                continue;
            };
            let (Job::First(who) | Job::Second(who, _)) = &job;
            let key = who_key(who);
            let done = self.draw(job, &key).await;
            {
                let mut state = lock(&self.desk.state);
                state.busy.remove(&key);
                match done {
                    Ok(more) => {
                        state.bad = 0;
                        if !more {
                            state.looked.remove(&key);
                            state.early.remove(&key);
                            let State { wanted, ahead, .. } = &mut *state;
                            [wanted, ahead].into_iter().for_each(|list| list.retain(|who| who_key(who) != key));
                        }
                    }
                    Err(trouble) => {
                        state.bad += 1;
                        if trouble == Trouble::Offline || state.bad >= BAD {
                            state.resting = Some(Instant::now() + REST);
                            state.bad = 0;
                        } else {
                            state.failed.insert(key, Instant::now() + REST);
                        }
                    }
                }
            }
            self.desk.news.notify_waiters();
            // Their second look may be the next thing to do
            self.desk.work.notify_waiters();
        }
    }

    /// Gives whether they need a second look.
    async fn draw(&self, job: Job, key: &str) -> Result<bool, Trouble> {
        let address = match (self.channels.before(key), job) {
            // Only the small picture is missing
            (Some((Some(address), true)), _) => Some(address),
            (_, Job::First(ref who)) => {
                let channels = async {
                    // Without these the second look is still open
                    let channels = self.catalogue.channels(&who.name).await.unwrap_or_default();
                    // Shown before the other answer is there
                    self.show_early(key, songs::marked(who, &channels)).await;
                    channels
                };
                let (artists, channels) = tokio::join!(self.catalogue.artists(&who.name), channels);
                match songs::quick_face(who, songs::there(artists)?, &channels) {
                    Quick::Sure(address) => Some(address),
                    Quick::Maybe(artists, early) => {
                        self.show_early(key, early).await;
                        let mut state = lock(&self.desk.state);
                        if state.looked.len() >= MOST_LOOKS {
                            state.looked.clear();
                            state.early.clear();
                        }
                        state.looked.insert(key.into(), artists);
                        return Ok(true);
                    }
                }
            }
            (_, Job::Second(who, artists)) => self.thorough_face(&who, artists).await?,
        };
        if let Some(address) = &address {
            if self.fetch_face(address, true).await?.is_none() {
                // It is gone from there
                self.channels.keep([(key.into(), None)]);
                return Ok(false);
            }
        }
        self.channels.keep([(key.into(), address)]);
        Ok(false)
    }

    async fn show_early(&self, key: &str, address: Option<String>) {
        let Some(address) = address else { return };
        if self.fetch_face(&address, true).await.is_ok_and(|name| name.is_some()) {
            lock(&self.desk.state).early.insert(key.into(), address);
            self.desk.news.notify_waiters();
        }
    }

    async fn thorough_face(&self, who: &Who, artists: Vec<Artist>) -> Result<Option<String>, Trouble> {
        match songs::among(&self.catalogue, who, artists).await {
            Ok(songs) if songs.sure => songs::face(&self.catalogue, &who.name, &songs.songs).await,
            Ok(_) | Err(Trouble::Nobody) => Ok(None),
            Err(trouble) => Err(trouble),
        }
    }

    /// Puts a picture on the shelf, if it isn't there yet. Gives its name, or None when there is none.
    pub(crate) async fn fetch_face(&self, address: &str, small: bool) -> Result<Option<String>, Trouble> {
        let Some(name) = face_name(address, small) else { return Ok(None) };
        if !self.faces.join(&name).is_file() {
            match self.library.face(address, if small { 96 } else { 512 }).await {
                Ok(bytes) => {
                    // Two artists can have the same channel
                    let _one = lock(&self.desk.shelf);
                    if !self.faces.join(&name).is_file() {
                        Shelf::new(&self.faces, &name).write_bytes(&bytes).map_err(|_| Trouble::Broken)?;
                    }
                }
                Err(Trouble::Nobody) => return Ok(None),
                Err(trouble) => return Err(trouble),
            }
        }
        Ok(Some(name))
    }

    /// The name of the picture that an artist has on YouTube, for `face_picture`. Nothing where it isn't certain
    /// who the artist is, or which channel is theirs.
    pub async fn face(&self, who: &Who) -> Result<Option<String>, Sorry> {
        let key = who_key(who);
        let found = self.channels.or_ask(&key, async {
            let (artists, channels) = tokio::join!(self.catalogue.artists(&who.name), self.catalogue.channels(&who.name));
            if let Quick::Sure(address) = songs::quick_face(who, songs::there(artists)?, &channels.unwrap_or_default()) {
                return Ok(Some(address));
            }
            let songs = match self.known.before(&key) {
                // An older version didn't keep whose page a song is on, which can be needed here
                Some((songs, true)) if songs.songs.iter().any(|song| song.artist_id.is_some()) => Ok(songs),
                None => self.songs(who).await,
                _ => songs::of(&self.catalogue, who).await.map_err(Sorry::from),
            };
            match songs {
                Ok(songs) if songs.part => Err(Trouble::Offline),
                Ok(songs) if songs.sure => songs::face(&self.catalogue, &who.name, &songs.songs).await,
                Ok(_) | Err(Sorry::Nobody) => Ok(None),
                Err(Sorry::Offline) => Err(Trouble::Offline),
                Err(_) => Err(Trouble::Broken),
            }
        });
        let Some(address) = found.await? else { return Ok(None) };
        Ok(self.fetch_face(&address, false).await?)
    }
}

/// Runs all `HANDS`, on `start`, which begins one and doesn't wait for it.
pub fn all_hands<F: Future<Output = ()>>(work: impl Fn(usize) -> F, start: impl Fn(F)) {
    (0..HANDS).for_each(|hand| start(work(hand)));
}
