//! A made-up YouTube, a made-up YouTube Music, a folder for one test, and a very plain player.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use engine_server::{Question, Source};
use galaxy_core::albums::{Group, Release, Song};
use galaxy_core::musicbrainz::Library;
use galaxy_core::songs::{Artist, Catalogue, Channel, Found, Page, Track, Trouble};
use galaxy_core::taste::Near;
use galaxy_core::{Core, Patience, Place};
use playback_engine::{Attempt, Error, Failure, Route, Sameness, Stream, Substitute};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// May never come out of the program.
pub const SECRET: &str = "ip=203.0.113.7";
pub const SIZE: u64 = 1_300_000;
pub const WINDOW: &str = "tauri://localhost";

pub fn byte(place: u64) -> u8 {
    (place * 31 + place / 251) as u8
}

pub fn audio(from: u64, to: u64) -> Vec<u8> {
    (from..to).map(byte).collect()
}

/// What a song does is in its id.
#[derive(Default)]
pub struct Counts {
    pub finds: AtomicUsize,
    pub read: AtomicUsize,
    /// Reading stops here once and for all, as when a server is switched off
    pub off: AtomicBool,
    /// Another file than usual, as when YouTube has made the song again
    pub other_file: AtomicBool,
}

#[derive(Clone, Default)]
pub struct YouTube(pub Arc<Counts>);

impl YouTube {
    fn stream(&self, id: &str) -> Stream {
        Stream {
            video_id: id.into(),
            route: Route::VisionPro,
            url: format!("https://rr1.googlevideo.com/videoplayback?{SECRET}"),
            user_agent: None,
            itag: 251,
            mime: "audio/webm; codecs=\"opus\"".into(),
            bitrate: 130_000,
            size: SIZE + self.0.other_file.load(Ordering::SeqCst) as u64,
            duration_ms: Some(200_500),
            loudness_db: Some(3.5),
            expires_at: None,
            attempts: Vec::new(),
        }
    }
}

fn failed(failure: Failure) -> Vec<Attempt> {
    vec![Attempt { route: Route::VisionPro, took: Duration::ZERO, failure: Some(failure) }]
}

impl Source for YouTube {
    async fn find(&self, question: &Question) -> Result<(Stream, Option<Substitute>), Error> {
        self.0.finds.fetch_add(1, Ordering::SeqCst);
        if question.video_id == "refusedsong" && question.song.is_some() {
            let other = Substitute { title: "Another one".into(), artist: "Somebody".into(), same: Sameness::Listener };
            return Ok((self.stream("othersong_1"), Some(other)));
        }
        Ok((self.find_file(&question.video_id, 0, 0).await?, None))
    }

    async fn find_file(&self, id: &str, _: u32, _: u64) -> Result<Stream, Error> {
        match id {
            "agelimit__1" => Err(Error::AgeRestricted(failed(Failure::AgeRestricted))),
            "gonesong__1" => Err(Error::Unavailable(failed(Failure::Unavailable(SECRET.into())))),
            "offline___1" => Err(Error::Offline(failed(Failure::Network(SECRET.into())))),
            "noroute___1" => Err(Error::NoRoute(failed(Failure::Blocked(SECRET.into())))),
            _ => Ok(self.stream(id)),
        }
    }

    async fn read(&self, stream: &mut Stream, start: u64, end: u64, mut give: impl FnMut(Vec<u8>) + Send) -> Result<(), Error> {
        for from in (start..end).step_by(100_000) {
            if stream.url.is_empty() || self.0.off.load(Ordering::SeqCst) {
                return Err(Error::NoRoute(Vec::new()));
            }
            let to = end.min(from + 100_000);
            self.0.read.fetch_add((to - from) as usize, Ordering::SeqCst);
            give(audio(from, to));
            tokio::task::yield_now().await;
        }
        Ok(())
    }
}

/// Artists by id, with their pages.
#[derive(Clone, Default)]
pub struct Music {
    pub artists: Vec<(&'static str, &'static str, Page)>,
    pub releases: HashMap<&'static str, Vec<String>>,
    pub tracks: Vec<Track>,
    /// With the songs on them
    pub albums: Vec<(Group, Vec<Song>)>,
    /// By the video, whose channel it is on and that one's picture
    pub channels: HashMap<&'static str, (&'static str, &'static str)>,
    /// What a search for channels gives: id, name, picture, and whether it has the mark for artists
    pub found: Vec<(&'static str, &'static str, &'static str, bool)>,
    pub offline: Arc<AtomicBool>,
    /// How many milliseconds the next search for a recording takes
    pub slow: Arc<AtomicU64>,
    pub asked: Arc<Mutex<Vec<String>>>,
}

pub fn track(title: &str, artist: &str, album: &str) -> Track {
    Track { video_id: format!("{title:_<11.11}"), title: title.into(), artist: artist.into(), album: Some(album.into()).filter(|album: &String| !album.is_empty()), seconds: Some(200), artist_id: None }
}

pub fn page(songs: &[Track], albums: &[&str]) -> Page {
    Page { songs: songs.to_vec(), albums: albums.iter().map(|title| title.to_string()).collect() }
}

impl Music {
    fn ask(&self, what: String) -> Result<(), Trouble> {
        self.asked.lock().unwrap().push(what);
        if self.offline.load(Ordering::SeqCst) { Err(Trouble::Offline) } else { Ok(()) }
    }
}

impl Catalogue for Music {
    async fn artists(&self, name: &str) -> Result<Vec<Artist>, Trouble> {
        self.ask(format!("artists {name}"))?;
        // YouTube also gives people who are only alike
        Ok(self.artists.iter().map(|(id, name, _)| Artist { id: id.to_string(), name: name.to_string() }).collect())
    }

    async fn page(&self, id: &str) -> Result<Page, Trouble> {
        self.ask(format!("page {id}"))?;
        if id == "gone" {
            return Err(Trouble::Nobody);
        }
        self.artists.iter().find(|artist| artist.0 == id).map(|artist| artist.2.clone()).ok_or(Trouble::Nobody)
    }

    async fn releases(&self, id: &str) -> Result<Vec<String>, Trouble> {
        self.ask(format!("releases {id}"))?;
        Ok(self.releases.get(id).cloned().unwrap_or_default())
    }

    async fn tracks(&self, words: &str) -> Result<Vec<Track>, Trouble> {
        self.ask(format!("tracks {words}"))?;
        tokio::time::sleep(Duration::from_millis(self.slow.swap(0, Ordering::SeqCst))).await;
        Ok(self.tracks.clone())
    }

    async fn albums(&self, words: &str) -> Result<Vec<Group>, Trouble> {
        self.ask(format!("albums {words}"))?;
        Ok(self.albums.iter().map(|(album, _)| album.clone()).collect())
    }

    async fn on_album(&self, id: &str) -> Result<Vec<Song>, Trouble> {
        self.ask(format!("on {id}"))?;
        self.albums.iter().find(|(album, _)| album.id == id).map(|(_, songs)| songs.clone()).ok_or(Trouble::Nobody)
    }

    async fn channels(&self, name: &str) -> Result<Vec<Found>, Trouble> {
        self.ask(format!("channels {name}"))?;
        Ok(self.found.iter().map(|(id, name, picture, marked)| Found { id: id.to_string(), channel: Channel { name: name.to_string(), picture: Some(picture.to_string()) }, marked: *marked }).collect())
    }

    async fn topic(&self, artist: &str) -> Result<Channel, Trouble> {
        self.channel(artist).await
    }

    async fn channel(&self, video: &str) -> Result<Channel, Trouble> {
        self.ask(format!("channel {video}"))?;
        self.channels.get(video).map(|(name, picture)| Channel { name: name.to_string(), picture: Some(picture.to_string()) }).ok_or(Trouble::Nobody)
    }
}

/// MusicBrainz and the covers. Editions and covers go by the album's ID.
#[derive(Clone, Default)]
pub struct Shop {
    pub groups: Vec<Group>,
    pub releases: HashMap<String, Vec<Release>>,
    pub covers: HashMap<String, Vec<u8>>,
    /// By their address
    pub faces: HashMap<&'static str, Vec<u8>>,
    /// By the artist's ID
    pub near: HashMap<String, Vec<Near>>,
    pub offline: Arc<AtomicBool>,
    /// Pictures give a bad answer
    pub broken: bool,
    /// It answers only after a minute
    pub slow: bool,
    pub asked: Arc<Mutex<Vec<String>>>,
}

impl Shop {
    fn ask(&self, what: String) -> Result<(), Trouble> {
        self.asked.lock().unwrap().push(what);
        if self.offline.load(Ordering::SeqCst) { Err(Trouble::Offline) } else { Ok(()) }
    }

    pub fn questions(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

impl Library for Shop {
    async fn groups(&self, artist: &str, titles: &[&str]) -> Result<Vec<Group>, Trouble> {
        self.ask(format!("groups {artist} {titles:?}"))?;
        if self.slow {
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
        // Like MusicBrainz, only what was asked for
        Ok(self.groups.iter().filter(|group| titles.iter().any(|title| group.title.to_lowercase().contains(&title.to_lowercase()))).cloned().collect())
    }

    async fn releases(&self, group: &str) -> Result<Vec<Release>, Trouble> {
        self.ask(format!("releases {group}"))?;
        Ok(self.releases.get(group).cloned().unwrap_or_default())
    }

    async fn cover(&self, group: &str) -> Result<Vec<u8>, Trouble> {
        self.ask(format!("cover {group}"))?;
        self.covers.get(group).cloned().ok_or(Trouble::Nobody)
    }

    async fn face(&self, address: &str, wide: u32) -> Result<Vec<u8>, Trouble> {
        self.ask(format!("face {address} {wide}"))?;
        if self.broken {
            return Err(Trouble::Broken);
        }
        self.faces.get(address).cloned().ok_or(Trouble::Nobody)
    }

    async fn near(&self, artist: &str) -> Result<Vec<Near>, Trouble> {
        self.ask(format!("near {artist}"))?;
        Ok(self.near.get(artist).cloned().unwrap_or_default())
    }
}

/// An album ID that differs only in its last digit.
pub fn id(number: u8) -> String {
    format!("a74b1b7f-71a5-4011-9441-d0b5e412271{number}")
}

pub fn group(number: u8, title: &str, artist: &str, year: u32) -> Group {
    Group { id: id(number), title: title.into(), year: Some(year), by: vec![(artist.into(), format!("{artist}-id"))] }
}

/// A folder that is gone after the test.
pub struct Folder(pub PathBuf);

impl Folder {
    pub fn new() -> Folder {
        static NUMBER: AtomicUsize = AtomicUsize::new(0);
        let name = format!("galaxy-core-{}-{}", std::process::id(), NUMBER.fetch_add(1, Ordering::SeqCst));
        Folder(std::env::temp_dir().join(name))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn quick() -> Patience {
    Patience { answer: Duration::from_millis(400), audio: Duration::from_millis(400), alone: Duration::from_millis(600), words: Duration::from_millis(400) }
}

pub type App = Core<YouTube, Music, Shop>;

pub async fn core(youtube: &YouTube, music: &Music, folder: &Path) -> App {
    with_shop(youtube, music, &Shop::default(), folder).await
}

pub async fn with_shop(youtube: &YouTube, music: &Music, shop: &Shop, folder: &Path) -> App {
    Core::new(youtube.clone(), music.clone(), shop.clone(), folder, quick(), Place::Window).await.unwrap()
}

/// An answer as a player gets it.
pub struct Got {
    pub status: u16,
    pub head: String,
    pub body: Vec<u8>,
}

impl Got {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().find_map(|line| line.split_once(": ").filter(|(found, _)| found.eq_ignore_ascii_case(name)).map(|(_, value)| value))
    }
}

/// Sends a request and reads until the other side closes.
pub async fn get(address: &str, headers: &[(&str, &str)]) -> Got {
    request("GET", address, headers).await
}

pub async fn request(method: &str, address: &str, headers: &[(&str, &str)]) -> Got {
    send(method, address, headers, b"").await
}

/// A `Host` among the headers takes the place of the address's own.
pub async fn send(method: &str, address: &str, headers: &[(&str, &str)], body: &[u8]) -> Got {
    let (host, path) = address.strip_prefix("http://").unwrap().split_once('/').unwrap_or((address.strip_prefix("http://").unwrap(), ""));
    let mut stream = TcpStream::connect(host).await.unwrap();
    let named = headers.iter().find(|(name, _)| *name == "Host").map_or(host, |(_, value)| value);
    let headers: String = headers.iter().filter(|(name, _)| *name != "Host").map(|(name, value)| format!("{name}: {value}\r\n")).collect();
    stream.write_all(format!("{method} /{path} HTTP/1.1\r\nHost: {named}\r\nConnection: close\r\n{headers}\r\n").as_bytes()).await.unwrap();
    // It may refuse a large question before all of it was sent
    let _ = stream.write_all(body).await;
    let mut all = Vec::new();
    let _ = stream.read_to_end(&mut all).await;
    let cut = all.windows(4).position(|four| four == b"\r\n\r\n").expect("no whole answer");
    let head = String::from_utf8(all[..cut].to_vec()).unwrap();
    Got { status: head[9..12].parse().unwrap(), head, body: all[cut + 4..].to_vec() }
}
