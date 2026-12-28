//! Songs that are kept on this computer, to play without internet (feature 5). One is fetched after another.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use playback_engine::{Route, Stream};
use serde::{Deserialize, Serialize};

use crate::albums::Sought;
use crate::songs::{plain, Track};
use crate::store::{Found, Shelf};
use crate::{lock, song_key, Instead, Sorry};

/// A song to keep.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Wish {
    pub sought: Sought,
    /// Its recording, if the screens know it already
    pub track: Option<Track>,
}

/// What the screens show of the downloads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Downloads {
    pub songs: Vec<Download>,
    /// How much room the songs take that are here
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Download {
    #[serde(flatten)]
    pub sought: Sought,
    pub state: State,
    /// How much of it is here, from 0 to 1
    pub part: f32,
    /// Why it failed
    pub sorry: Option<Sorry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Waiting,
    Coming,
    Here,
    Failed,
}

/// One entry of the list, as it is kept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Entry {
    sought: Sought,
    pub track: Option<Track>,
    file: Option<Sound>,
    sorry: Option<Sorry>,
}

/// The sound of a song in the folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Sound {
    /// The upload it was asked for by
    pub asked: String,
    /// The upload it is
    pub video_id: String,
    pub itag: u32,
    pub size: u64,
    pub mime: String,
    pub duration_ms: Option<u32>,
    pub loudness: Option<f32>,
    pub instead: Option<Instead>,
}

impl Sound {
    pub fn stream(&self) -> Stream {
        Stream {
            video_id: self.video_id.clone(),
            // Nobody asks for these here
            route: Route::VisionPro,
            url: String::new(),
            user_agent: None,
            bitrate: 0,
            expires_at: None,
            attempts: Vec::new(),
            itag: self.itag,
            mime: self.mime.clone(),
            size: self.size,
            duration_ms: self.duration_ms,
            loudness_db: self.loudness,
        }
    }

    fn name(&self) -> String {
        format!("{}.{}-{}", self.video_id, self.itag, self.size)
    }

    /// The ID becomes the name of a file.
    pub fn is_safe(&self) -> bool {
        !self.video_id.is_empty() && self.video_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    }
}

pub(crate) struct Cellar {
    folder: PathBuf,
    shelf: Shelf,
    all: Mutex<All>,
}

#[derive(Default)]
struct All {
    entries: Vec<Entry>,
    /// The one being fetched, and how much of it is here
    coming: Option<(String, f32)>,
}

/// The same song on another album can be another recording.
fn key(sought: &Sought) -> String {
    format!("{}\n{}", song_key(&sought.artist, &sought.title), plain(&sought.album))
}

impl Cellar {
    pub fn open(folder: &Path) -> (Cellar, Found) {
        let shelf = Shelf::with_copies(folder, "downloads.json");
        let (mut entries, found): (Vec<Entry>, Found) = shelf.read();
        let folder = folder.join("downloads");
        for entry in &mut entries {
            // Whatever is gone is fetched again, and so is what failed
            entry.file.take_if(|file| fs::metadata(folder.join(file.name())).map(|about| about.len()).ok() != Some(file.size));
            entry.sorry = None;
        }
        (Cellar { folder, shelf, all: Mutex::new(All { entries, coming: None }) }, found)
    }

    pub fn list(&self) -> Downloads {
        let all = lock(&self.all);
        let show = |entry: &Entry| {
            let coming = all.coming.as_ref().filter(|(coming, _)| *coming == key(&entry.sought)).map(|(_, part)| *part);
            let (state, part) = match (&entry.file, coming) {
                (Some(_), _) => (State::Here, 1.0),
                (None, Some(part)) => (State::Coming, part),
                (None, None) => (if entry.sorry.is_some() { State::Failed } else { State::Waiting }, 0.0),
            };
            Download { sought: entry.sought.clone(), state, part, sorry: entry.sorry }
        };
        let mut files: Vec<&Sound> = all.entries.iter().filter_map(|entry| entry.file.as_ref()).collect();
        files.sort_by_key(|file| file.name());
        files.dedup_by_key(|file| file.name());
        Downloads { songs: all.entries.iter().map(show).collect(), bytes: files.iter().map(|file| file.size).sum() }
    }

    /// Changes the list, and keeps it only if that can be written.
    fn change(&self, change: impl FnOnce(&mut Vec<Entry>)) -> Result<(), Sorry> {
        let mut all = lock(&self.all);
        let mut entries = all.entries.clone();
        change(&mut entries);
        if entries != all.entries {
            self.shelf.write(&entries).map_err(|_| Sorry::NotSaved)?;
            let before = std::mem::replace(&mut all.entries, entries);
            // Two entries can share one file
            for file in before.into_iter().filter_map(|entry| entry.file) {
                if !all.entries.iter().any(|entry| entry.file.as_ref().is_some_and(|other| other.name() == file.name())) {
                    let _ = fs::remove_file(self.folder.join(file.name()));
                }
            }
        }
        Ok(())
    }

    /// Puts these on the list. What failed before is tried again.
    pub fn add(&self, wishes: Vec<Wish>) -> Result<(), Sorry> {
        self.change(|entries| {
            for Wish { sought, track } in wishes {
                match entries.iter_mut().find(|entry| key(&entry.sought) == key(&sought)) {
                    Some(entry) => entry.sorry = None,
                    None => entries.push(Entry { sought, track, file: None, sorry: None }),
                }
            }
        })
    }

    pub fn remove(&self, songs: &[Sought]) -> Result<(), Sorry> {
        let gone: Vec<String> = songs.iter().map(key).collect();
        self.change(|entries| entries.retain(|entry| !gone.contains(&key(&entry.sought))))
    }

    /// Another recording belongs to this song from now on, so that one is fetched instead.
    pub fn replace(&self, artist: &str, title: &str, track: &Track) -> Result<(), Sorry> {
        self.change(|entries| {
            for entry in entries.iter_mut().filter(|entry| song_key(&entry.sought.artist, &entry.sought.title) == song_key(artist, title)) {
                *entry = Entry { sought: entry.sought.clone(), track: Some(track.clone()), file: None, sorry: None };
            }
        })
    }

    /// The next song to fetch.
    pub fn next(&self) -> Option<(Sought, Option<Track>)> {
        let all = lock(&self.all);
        all.entries.iter().find(|entry| entry.file.is_none() && entry.sorry.is_none()).map(|entry| (entry.sought.clone(), entry.track.clone()))
    }

    /// Says how far it is. False if nobody wants it any more.
    pub fn coming(&self, sought: &Sought, track: Option<&Track>, part: f32) -> bool {
        let mut all = lock(&self.all);
        let wanted = all.entries.iter().any(|entry| key(&entry.sought) == key(sought) && entry.track.as_ref() == track && entry.file.is_none());
        all.coming = wanted.then(|| (key(sought), part));
        wanted
    }

    /// All of it is here.
    pub fn done(&self, sought: &Sought, track: &Track, sound: Sound) -> Result<(), Sorry> {
        let kept = self.change(|entries| {
            if let Some(entry) = entries.iter_mut().find(|entry| key(&entry.sought) == key(sought)) {
                (entry.track, entry.file) = (Some(track.clone()), Some(sound.clone()));
            }
        });
        lock(&self.all).coming = None;
        // Taken off the list at the last moment, or the list can't be written
        if self.sound(|other| other.name() == sound.name()).is_none() {
            let _ = fs::remove_file(self.folder.join(sound.name()));
        }
        kept
    }

    /// It can't be fetched. It is tried again after the next start, or when it is asked for again.
    pub fn give_up(&self, sought: &Sought, sorry: Sorry) {
        let mut all = lock(&self.all);
        all.coming = None;
        if let Some(entry) = all.entries.iter_mut().find(|entry| key(&entry.sought) == key(sought)) {
            entry.sorry = Some(sorry);
        }
    }

    pub fn rest(&self) {
        lock(&self.all).coming = None;
    }

    /// The recording that is here for this song.
    pub fn track(&self, sought: &Sought) -> Option<Track> {
        let all = lock(&self.all);
        all.entries.iter().find(|entry| entry.file.is_some() && key(&entry.sought) == key(sought)).and_then(|entry| entry.track.clone())
    }

    /// Everything of an artist that is here.
    pub fn tracks_by(&self, artist: &str) -> Vec<Track> {
        let all = lock(&self.all);
        all.entries.iter().filter(|entry| entry.file.is_some() && plain(&entry.sought.artist) == plain(artist)).filter_map(|entry| entry.track.clone()).collect()
    }

    pub fn sound(&self, wanted: impl Fn(&Sound) -> bool) -> Option<Sound> {
        lock(&self.all).entries.iter().filter_map(|entry| entry.file.as_ref()).find(|file| wanted(file)).cloned()
    }

    /// Bytes of a song that is here.
    pub fn read(&self, stream: &Stream, start: u64, end: u64) -> io::Result<Vec<u8>> {
        let sound = self.sound(|file| (&file.video_id, file.itag, file.size) == (&stream.video_id, stream.itag, stream.size)).ok_or(io::ErrorKind::NotFound)?;
        let mut file = File::open(self.folder.join(sound.name()))?;
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![0; (end - start) as usize];
        file.read_exact(&mut bytes)?;
        Ok(bytes)
    }

    pub fn begin(&self) -> io::Result<Coming> {
        fs::create_dir_all(&self.folder)?;
        let path = self.folder.join("coming.part");
        Ok(Coming { file: Some(File::create(&path)?), path })
    }

    pub fn finish(&self, coming: Coming, sound: &Sound) -> io::Result<()> {
        let mut coming = coming;
        let file = coming.file.take().ok_or(io::ErrorKind::NotFound)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&coming.path, self.folder.join(sound.name()))
    }
}

/// A file that isn't whole yet. It goes if it never gets there.
pub(crate) struct Coming {
    file: Option<File>,
    path: PathBuf,
}

impl Coming {
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.as_mut().ok_or(io::ErrorKind::NotFound)?.write_all(bytes)
    }
}

impl Drop for Coming {
    fn drop(&mut self) {
        self.file = None;
        let _ = fs::remove_file(&self.path);
    }
}
