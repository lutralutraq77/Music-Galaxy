//! An artist's albums and the songs on them (M2), and which recording belongs to a song (M1).

use serde::{Deserialize, Serialize};

use crate::musicbrainz::Library;
use crate::songs::{is_by, is_version, plain, song_name, Catalogue, Track, Trouble};

/// An album as MusicBrainz has it, whatever its edition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub title: String,
    pub year: Option<u32>,
    /// Everybody credited, with their IDs
    pub by: Vec<(String, String)>,
}

/// One edition of an album.
#[derive(Debug, Clone, Default)]
pub struct Release {
    /// "1995", "1995-06" or "1995-06-07"
    pub date: String,
    pub songs: Vec<Song>,
}

/// A song on an album.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Song {
    pub title: String,
    /// As printed on the album, with guests. Empty if it says nothing else
    pub artist: String,
    pub seconds: Option<u32>,
}

/// The album somebody opens, as the map has it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Wanted {
    pub artist: String,
    pub title: String,
    pub year: Option<u32>,
}

/// An album with its songs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Album {
    /// MusicBrainz's permanent ID, which its cover also goes by. Empty if the songs come from YouTube Music
    pub mbid: String,
    pub songs: Vec<Song>,
}

/// The song to look for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sought {
    pub artist: String,
    pub title: String,
    pub album: String,
    pub seconds: Option<u32>,
}

/// The recording that belongs to a song.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Match {
    pub track: Track,
    /// Artist, title and length agree, or the user chose it
    pub sure: bool,
}

/// The one of these with this title by this artist, the closest in years if there are more.
pub fn pick<'a>(groups: &'a [Group], artist: &str, title: &str, year: Option<u32>) -> Option<&'a Group> {
    let artist = plain(artist);
    let theirs = groups.iter().filter(|group| group.by.iter().any(|(name, _)| plain(name) == artist));
    let same = theirs.filter(|group| plain(&group.title) == plain(title));
    // "Weezer (Blue Album)" and "Weezer (Green Album)" differ only in the brackets
    same.min_by_key(|group| (group.title.to_lowercase() != title.to_lowercase(), group.year.zip(year).map_or(1000, |(one, other)| one.abs_diff(other))))
}

/// The songs of an album: those of its first edition, as later ones often have extras.
pub async fn open(library: &impl Library, wanted: &Wanted) -> Result<Album, Trouble> {
    let groups = library.groups(&wanted.artist, &[wanted.title.as_str()]).await?;
    let group = pick(&groups, &wanted.artist, &wanted.title, wanted.year).ok_or(Trouble::Nobody)?;
    let editions = library.releases(&group.id).await?;
    let first = editions.into_iter().filter(|edition| !edition.songs.is_empty()).min_by_key(|edition| as_late(&edition.date)).ok_or(Trouble::Nobody)?;
    Ok(Album { mbid: group.id.clone(), songs: first.songs })
}

/// The same from YouTube Music, which doesn't say what the first edition was.
pub async fn open_there(catalogue: &impl Catalogue, wanted: &Wanted) -> Result<Album, Trouble> {
    let found = catalogue.albums(&format!("{} {}", wanted.artist, wanted.title)).await?;
    let album = pick(&found, &wanted.artist, &wanted.title, wanted.year).ok_or(Trouble::Nobody)?;
    let songs = catalogue.on_album(&album.id).await?;
    if songs.is_empty() { Err(Trouble::Nobody) } else { Ok(Album { mbid: String::new(), songs }) }
}

/// "1995" comes before "1995-06", but says less: it is as late as that year can be.
pub(crate) fn as_late(date: &str) -> String {
    if date.is_empty() { "~".into() } else { format!("{date:~<10}") }
}

/// How well a recording fits. Nothing if it is another song or by somebody else.
/// `nearest`: it was among the first that YouTube found.
fn judge(track: &Track, sought: &Sought, nearest: bool) -> Option<(u32, bool)> {
    // "Hyper-Ballad" is "Hyperballad"
    let name = |title: &str| song_name(title).replace(' ', "");
    if !is_by(track, &plain(&sought.artist)) {
        return None;
    }
    let same_album = track.album.as_deref().is_some_and(|album| song_name(album) == song_name(&sought.album));
    let off = track.seconds.zip(sought.seconds).map(|(one, other)| one.abs_diff(other));
    if name(&track.title) != name(&sought.title) {
        // "夢灯籠" may stand there as "Dream lantern", and "Follow Follow" as "Mr. Follow Follow". Only the length
        // shows it, so it is never certain
        let latin = |title: &str| title.chars().filter(|c| c.is_alphabetic()).all(|c| c < '\u{250}');
        let renamed = same_album || latin(&track.title) != latin(&sought.title);
        return off.filter(|off| *off <= 1 && renamed && nearest && !is_version(&track.title)).map(|off| (off + 2000, false));
    }
    let version = is_version(&track.title) != is_version(&sought.title);
    // Without a length on either side, only the album can tell
    let sure = !version && off.map_or(same_album, |off| off <= if same_album { 15 } else { 5 });
    Some((off.unwrap_or(30).min(300) + if same_album { 0 } else { 20 } + if version { 1000 } else { 0 }, sure))
}

/// Every recording that may be this song, the best first, without those that the user turned down.
pub async fn recordings(catalogue: &impl Catalogue, sought: &Sought, not: &[String]) -> Result<Vec<Match>, Trouble> {
    let mut all: Vec<(u32, Match)> = Vec::new();
    let mut trouble = None;
    for words in [format!("{} {}", sought.artist, sought.title), format!("{} {} {}", sought.artist, sought.title, sought.album)] {
        let tracks = match catalogue.tracks(&words).await {
            Ok(tracks) => tracks,
            Err(Trouble::Nobody) => continue,
            Err(other) => {
                trouble = Some(other);
                continue;
            }
        };
        for (place, track) in tracks.into_iter().enumerate() {
            let Some((off, sure)) = judge(&track, sought, place < 4) else { continue };
            if !not.contains(&track.video_id) && !all.iter().any(|(_, other)| other.track.video_id == track.video_id) {
                all.push((off, Match { track, sure }));
            }
        }
        if all.iter().any(|(_, found)| found.sure) {
            break;
        }
    }
    if let Some(trouble) = trouble.filter(|_| all.is_empty()) {
        return Err(trouble);
    }
    all.sort_by_key(|(off, found)| (!found.sure, *off));
    Ok(all.into_iter().map(|(_, found)| found).collect())
}

/// The type of a picture by its first bytes. Nothing else is shown.
pub fn kind_of_picture(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        _ => None,
    }
}
