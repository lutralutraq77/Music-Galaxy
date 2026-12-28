//! Finds an artist's best-known songs on YouTube Music, and says how sure it is that they are by this
//! artist and not by somebody of the same name (M1 in docs/app.md).

use std::future::Future;
use std::sync::Arc;

use playback_engine::Engine;
use rustypipe::model::{AlbumItem, ChannelItem, TrackItem, Verification};
use rustypipe::param::search_filter::{ItemType, SearchFilter};
use serde::{Deserialize, Serialize};

use crate::albums::{Group, Song};

/// So many songs of one artist are given.
const MOST: usize = 10;
/// So many artists of the same name are looked at.
const NAMESAKES: usize = 3;
/// So many of an artist's titles are searched for.
const TITLES: usize = 3;
/// So many songs are looked at for an artist's own channel.
const CHANNELS: usize = 2;
/// In letters.
const LONG_NAME: usize = 16;

/// Somebody on the map, with what the map knows about them.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct Who {
    pub name: String,
    /// Titles of their albums, EPs and singles. They tell two artists of the same name apart
    #[serde(default)]
    pub albums: Vec<String>,
    /// The map has somebody else of this name
    #[serde(default)]
    pub namesake: bool,
}

/// A song on YouTube Music.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub seconds: Option<u32>,
    /// Whose page it is on
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist_id: Option<String>,
}

/// An artist's songs, the best known first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Songs {
    pub songs: Vec<Track>,
    /// Whether it is certainly this artist
    pub sure: bool,
    /// Only what is on this computer, as there is no internet. It is worth asking again
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub part: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Trouble {
    /// YouTube Music has nobody by this name, or nothing by them
    Nobody,
    Offline,
    /// It answered with something that can't be read
    Broken,
}

/// Where songs are looked up: YouTube Music, or something made up in the tests.
pub trait Catalogue: Send + Sync + 'static {
    fn artists(&self, name: &str) -> impl Future<Output = Result<Vec<Artist>, Trouble>> + Send;
    fn page(&self, id: &str) -> impl Future<Output = Result<Page, Trouble>> + Send;
    /// Everything they released. Takes longer, and a page shows only the newest
    fn releases(&self, id: &str) -> impl Future<Output = Result<Vec<String>, Trouble>> + Send;
    fn tracks(&self, words: &str) -> impl Future<Output = Result<Vec<Track>, Trouble>> + Send;
    /// Albums that a search finds
    fn albums(&self, words: &str) -> impl Future<Output = Result<Vec<Group>, Trouble>> + Send;
    fn on_album(&self, id: &str) -> impl Future<Output = Result<Vec<Song>, Trouble>> + Send;
    /// Whose channel a video is on
    fn channel(&self, video: &str) -> impl Future<Output = Result<Channel, Trouble>> + Send;
    /// The channels on YouTube that a search for a name gives
    fn channels(&self, name: &str) -> impl Future<Output = Result<Vec<Found>, Trouble>> + Send;
    /// The channel that belongs to an artist's page. YouTube makes it itself
    fn topic(&self, artist: &str) -> impl Future<Output = Result<Channel, Trouble>> + Send;
}

/// A channel on YouTube.
#[derive(Debug, Clone, Default)]
pub struct Channel {
    pub name: String,
    /// Where its picture is
    pub picture: Option<String>,
}

/// A channel that a search gave.
#[derive(Debug, Clone)]
pub struct Found {
    pub id: String,
    pub channel: Channel,
    /// YouTube says that it belongs to a musician
    pub marked: bool,
}

#[derive(Debug, Clone)]
pub struct Artist {
    pub id: String,
    pub name: String,
}

/// An artist's own page.
#[derive(Debug, Clone, Default)]
pub struct Page {
    pub songs: Vec<Track>,
    pub albums: Vec<String>,
}

/// Lower case, without punctuation, what stands in brackets, and guests.
pub fn plain(text: &str) -> String {
    let low = text.to_lowercase();
    let (mut out, mut deep) = (String::new(), 0);
    for c in low.chars() {
        match c {
            '(' | '[' => deep += 1,
            ')' | ']' => deep -= 1,
            _ if deep > 0 => {}
            '&' => out.push_str(" and "),
            '\'' | '’' | '.' => {}
            c if c.is_alphanumeric() => out.push(bare_letter(c)),
            _ => out.push(' '),
        }
    }
    let words: Vec<&str> = out.split_whitespace().take_while(|word| !["feat", "ft"].contains(word)).collect();
    if words.is_empty() { low.trim().into() } else { words.join(" ") }
}

/// "Motörhead" and "Motorhead" are the same name.
fn bare_letter(c: char) -> char {
    const FROM: &str = "àáâãäåāăąçćčďđèéêëēėęěğìíîïīįıłñńňòóôõöøōőřśşšșťțùúûüūůűųýÿźżž";
    const TO: &str = "aaaaaaaaacccddeeeeeeeegiiiiiiilnnnoooooooorssssttuuuuuuuuyyzzz";
    FROM.chars().position(|from| from == c).and_then(|place| TO.chars().nth(place)).unwrap_or(c)
}

/// "Song - Remastered 2011" is the same song.
pub fn song_name(title: &str) -> String {
    let low = title.to_lowercase();
    plain(low.rfind(" - ").filter(|cut| low[*cut..].contains("remaster")).map_or(low.as_str(), |cut| &low[..cut]))
}

/// Another version of a song. Nobody means those by "their best-known song".
pub fn is_version(title: &str) -> bool {
    const WORDS: &[&str] = &[
        "live", "remix", "acoustic", "cover", "karaoke", "instrumental", "sped", "slowed", "demo", "tribute", "commentary",
        "nightcore", "reprise", "interlude", "medley", "mix", "edit",
    ];
    let low = title.to_lowercase();
    // Only in what is added to the title: "Live Forever" is a song
    let added = low.find(['(', '[']).or_else(|| low.find(" - ")).map_or("", |cut| &low[cut..]);
    added.split(|c: char| !c.is_alphanumeric()).any(|word| WORDS.contains(&word))
}

/// The artist's songs as they are given: each once, other versions last.
fn best(tracks: Vec<Track>) -> Vec<Track> {
    let (versions, mut songs): (Vec<Track>, Vec<Track>) = tracks.into_iter().partition(|track| is_version(&track.title));
    songs.extend(versions);
    let mut names = Vec::new();
    songs.retain(|track| {
        let name = song_name(&track.title);
        let new = !names.contains(&name);
        names.push(name);
        new
    });
    songs.truncate(MOST);
    songs
}

/// "Simon & Garfunkel" may stand there as two artists.
pub fn is_by(track: &Track, name: &str) -> bool {
    plain(&track.artist) == name || track.artist.split(", ").any(|artist| plain(artist) == name)
}

/// How many of the titles the map knows for this artist are on the page.
fn in_common(known: &[String], page: &Page) -> usize {
    let theirs: Vec<String> =
        page.albums.iter().map(String::as_str).chain(page.songs.iter().flat_map(|track| [Some(track.title.as_str()), track.album.as_deref()]).flatten()).map(plain).collect();
    known.iter().filter(|title| theirs.contains(title)).count()
}

/// One page that isn't there says nothing about the others.
pub fn there<T: Default>(answer: Result<T, Trouble>) -> Result<T, Trouble> {
    match answer {
        Err(Trouble::Nobody) => Ok(T::default()),
        other => other,
    }
}

/// Looks up an artist's best-known songs.
pub async fn of(catalogue: &impl Catalogue, who: &Who) -> Result<Songs, Trouble> {
    among(catalogue, who, catalogue.artists(&who.name).await?).await
}

/// The same, when a search has already shown who goes by such a name.
pub async fn among(catalogue: &impl Catalogue, who: &Who, artists: Vec<Artist>) -> Result<Songs, Trouble> {
    let name = plain(&who.name);
    let mut known: Vec<String> = who.albums.iter().map(|title| plain(title)).filter(|title| *title != name).collect();
    known.sort();
    known.dedup();
    let namesakes: Vec<Artist> = artists.into_iter().filter(|artist| plain(&artist.name) == name).take(NAMESAKES).collect();
    let alone = namesakes.len() == 1;
    let mut pages = Vec::new();
    for artist in namesakes {
        let mut page = there(catalogue.page(&artist.id).await)?;
        page.songs.retain(|track| is_by(track, &name));
        if page.songs.is_empty() {
            continue;
        }
        if in_common(&known, &page) > 0 {
            return Ok(Songs { songs: best(page.songs), sure: true, part: false });
        }
        pages.push((artist.id, page));
    }
    if !known.is_empty() {
        for (id, page) in &mut pages {
            page.albums = there(catalogue.releases(id).await)?;
            if in_common(&known, page) > 0 {
                return Ok(Songs { songs: best(std::mem::take(&mut page.songs)), sure: true, part: false });
            }
        }
        if let Some(songs) = by_title(catalogue, who, &name, &known).await? {
            return Ok(Songs { songs: best(songs), sure: true, part: false });
        }
    }
    if let Some((_, page)) = pages.into_iter().next() {
        // Hardly two have a name this long. With nothing to compare, it is enough that nobody else has it
        let sure = alone && (known.is_empty() || name.chars().count() >= LONG_NAME);
        return Ok(Songs { songs: best(page.songs), sure, part: false });
    }
    let songs = best(catalogue.tracks(&who.name).await?.into_iter().filter(|track| is_by(track, &name)).collect());
    if songs.is_empty() { Err(Trouble::Nobody) } else { Ok(Songs { songs, sure: false, part: false }) }
}

/// What a first look at an artist's picture gives.
pub enum Quick {
    /// Where their picture is
    Sure(String),
    /// Who goes by that name on YouTube Music, and the picture that YouTube itself gave them, if it was seen
    Maybe(Vec<Artist>, Option<String>),
}

/// Two searches for a name are enough for many: when YouTube Music has one artist of that name, and YouTube one channel
/// of that name with the mark that it only gives to artists.
pub fn quick_face(who: &Who, artists: Vec<Artist>, channels: &[Found]) -> Quick {
    let plain_name = plain(&who.name);
    let mut namesakes = artists.iter().filter(|artist| plain(&artist.name) == plain_name);
    let (Some(one), None) = (namesakes.next(), namesakes.next()) else { return Quick::Maybe(artists, None) };
    if who.namesake {
        // The search may only know the other one. Their albums tell
        return Quick::Maybe(artists, None);
    }
    if let Some(picture) = marked(who, channels) {
        return Quick::Sure(picture);
    }
    let early = channels.iter().find(|found| found.id == one.id && is_channel_of(&found.channel.name, &plain_name)).and_then(|found| found.channel.picture.clone());
    Quick::Maybe(artists, early)
}

/// The picture of the only channel of that name with the mark. Hardly ever somebody else's, but that can happen.
pub fn marked(who: &Who, channels: &[Found]) -> Option<String> {
    if who.namesake {
        return None;
    }
    let name = plain(&who.name);
    let mut marked = channels.iter().filter(|found| found.marked && is_channel_of(&found.channel.name, &name));
    marked.next().filter(|_| marked.next().is_none())?.channel.picture.clone()
}

/// The picture of an artist's own channel on YouTube, by their best-known songs. A song with somebody else can be on
/// the other's channel, so two are tried. When a label has their songs, it is the channel that YouTube made for them.
pub async fn face(catalogue: &impl Catalogue, name: &str, songs: &[Track]) -> Result<Option<String>, Trouble> {
    let name = plain(name);
    for song in songs.iter().take(CHANNELS) {
        let channel = there(catalogue.channel(&song.video_id).await)?;
        if is_channel_of(&channel.name, &name) {
            return Ok(channel.picture);
        }
    }
    let Some(page) = songs.iter().filter(|song| is_by(song, &name)).find_map(|song| song.artist_id.as_deref()) else { return Ok(None) };
    let channel = there(catalogue.topic(page).await)?;
    Ok(channel.picture.filter(|_| is_channel_of(&channel.name, &name)))
}

/// "Slowdive Official", "NirvanaVEVO" and "Death - Topic", which YouTube makes itself, are theirs too.
fn is_channel_of(channel: &str, name: &str) -> bool {
    let mut channel = plain(channel);
    if channel == name {
        return true;
    }
    while let Some(shorter) = ["topic", "official", "channel", "music", "band", "vevo"].iter().find_map(|word| channel.strip_suffix(word)) {
        channel = shorter.trim_end().into();
        if channel == name {
            return true;
        }
    }
    false
}

/// Looks for the titles the map knows. This also finds artists whose name is spelled another way there,
/// such as in another alphabet.
async fn by_title(catalogue: &impl Catalogue, who: &Who, name: &str, known: &[String]) -> Result<Option<Vec<Track>>, Trouble> {
    let mut seen = Vec::new();
    for title in who.albums.iter().filter(|title| known.contains(&plain(title))).take(TITLES) {
        let found = there(catalogue.tracks(&format!("{} {title}", who.name)).await)?;
        let fits = |track: &&Track| [Some(&track.title), track.album.as_ref()].into_iter().flatten().any(|text| plain(text) == plain(title));
        let theirs: Vec<Track> = found.iter().filter(|track| is_by(track, name)).cloned().collect();
        if theirs.iter().any(|track| fits(&track)) {
            return Ok(Some(theirs));
        }
        let Some(id) = found.iter().find(fits).and_then(|track| track.artist_id.clone()) else { continue };
        if seen.contains(&id) {
            continue;
        }
        // Somebody else can have an album of the same title, but hardly two
        let mut page = there(catalogue.page(&id).await)?;
        page.albums = there(catalogue.releases(&id).await)?;
        if in_common(known, &page) > 1 {
            return Ok(Some(page.songs).filter(|songs| !songs.is_empty()));
        }
        seen.push(id);
    }
    Ok(None)
}

/// YouTube Music itself, through the engine.
impl Catalogue for Arc<Engine> {
    async fn artists(&self, name: &str) -> Result<Vec<Artist>, Trouble> {
        let found = ask(self).await?.music_search_artists(name).await.map_err(trouble)?;
        Ok(found.items.items.into_iter().map(|artist| Artist { id: artist.id, name: artist.name }).collect())
    }

    async fn page(&self, id: &str) -> Result<Page, Trouble> {
        let page = ask(self).await?.music_artist(id, false).await.map_err(trouble)?;
        Ok(Page { songs: page.tracks.into_iter().map(track).collect(), albums: page.albums.into_iter().map(|album: AlbumItem| album.name).collect() })
    }

    async fn releases(&self, id: &str) -> Result<Vec<String>, Trouble> {
        let albums = ask(self).await?.music_artist_albums(id, None, None).await.map_err(trouble)?;
        Ok(albums.into_iter().map(|album| album.name).collect())
    }

    async fn tracks(&self, words: &str) -> Result<Vec<Track>, Trouble> {
        let found = ask(self).await?.music_search_tracks(words).await.map_err(trouble)?;
        Ok(found.items.items.into_iter().map(track).collect())
    }

    async fn albums(&self, words: &str) -> Result<Vec<Group>, Trouble> {
        let found = ask(self).await?.music_search_albums(words).await.map_err(trouble)?;
        let by = |album: &AlbumItem| album.artists.iter().map(|artist| (artist.name.clone(), artist.id.clone().unwrap_or_default())).collect();
        Ok(found.items.items.into_iter().map(|album| Group { by: by(&album), id: album.id, title: album.name, year: album.year.map(u32::from) }).collect())
    }

    async fn on_album(&self, id: &str) -> Result<Vec<Song>, Trouble> {
        let album = ask(self).await?.music_album(id).await.map_err(trouble)?;
        Ok(album.tracks.into_iter().map(track).map(|track| Song { title: track.title, artist: track.artist, seconds: track.seconds }).collect())
    }

    async fn channel(&self, video: &str) -> Result<Channel, Trouble> {
        let channel = ask(self).await?.video_details(video).await.map_err(trouble)?.channel;
        Ok(Channel { name: channel.name, picture: largest(channel.avatar) })
    }

    async fn channels(&self, name: &str) -> Result<Vec<Found>, Trouble> {
        let only = SearchFilter::new().item_type(ItemType::Channel);
        let found = ask(self).await?.search_filter::<ChannelItem, _>(name, &only).await.map_err(trouble)?;
        let channel = |item: ChannelItem| Found { id: item.id, marked: item.verification == Verification::Artist, channel: Channel { name: item.name, picture: largest(item.avatar) } };
        Ok(found.items.items.into_iter().map(channel).collect())
    }

    async fn topic(&self, artist: &str) -> Result<Channel, Trouble> {
        let channel = ask(self).await?.channel_videos(artist).await.map_err(trouble)?;
        Ok(Channel { name: channel.name, picture: largest(channel.avatar) })
    }
}

fn largest(pictures: Vec<rustypipe::model::Thumbnail>) -> Option<String> {
    pictures.into_iter().max_by_key(|picture| picture.width).map(|picture| picture.url)
}

async fn ask(engine: &Engine) -> Result<rustypipe::client::RustyPipeQuery, Trouble> {
    engine.rustypipe().await.map_err(|_| Trouble::Offline)
}

fn track(item: TrackItem) -> Track {
    Track {
        video_id: item.id,
        title: item.name,
        artist: item.artists.into_iter().map(|artist| artist.name).collect::<Vec<_>>().join(", "),
        album: item.album.map(|album| album.name),
        seconds: item.duration,
        artist_id: item.artist_id,
    }
}

fn trouble(error: rustypipe::error::Error) -> Trouble {
    use rustypipe::error::{Error, ExtractionError};
    match error {
        Error::Extraction(ExtractionError::NotFound { .. }) => Trouble::Nobody,
        // Only this means that nothing was reached. An answer such as "too many requests" isn't being offline
        Error::Http(_) => Trouble::Offline,
        _ => Trouble::Broken,
    }
}
