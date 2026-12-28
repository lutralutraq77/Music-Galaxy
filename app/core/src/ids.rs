//! Your artists' permanent MusicBrainz IDs (M4), so they are found again on every later map.

use crate::musicbrainz::Library;
use crate::songs::{plain, Trouble};

/// The artist's ID, if exactly one of this name released this album.
pub async fn of(library: &impl Library, name: &str, album: &str) -> Result<Option<String>, Trouble> {
    if album.is_empty() {
        return Ok(None);
    }
    let (name, title) = (plain(name), plain(album));
    let credited = library.groups(&name, Some(album)).await?.into_iter().filter(|group| plain(&group.title) == title).flat_map(|group| group.by);
    let mut ids: Vec<String> = credited.filter(|(other, _)| plain(other) == name).map(|(_, id)| id).collect();
    ids.sort();
    ids.dedup();
    Ok(Some(ids).filter(|ids| ids.len() == 1).and_then(|mut ids| ids.pop()))
}
