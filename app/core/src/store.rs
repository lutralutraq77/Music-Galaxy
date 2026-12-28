//! Keeps what is yours in one folder on this computer (S1).

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Server;

/// What is kept. The first start gives the default, and the window fills in the mock-up's artists.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Kept {
    /// Nothing before the first start
    pub artists: Option<Vec<Artist>>,
    /// "dark" or "light". Otherwise as the computer has it
    pub look: Option<String>,
    pub server: Option<Server>,
    /// Where the speech model listens
    pub speech: Option<String>,
    /// When the map was made that the saved numbers are from
    pub map: Option<String>,
    /// Whether artists without a known genre are hidden
    pub uncharted_hidden: bool,
    /// Clusters and Favorites. Only the screens know what is in one, except its name
    pub clusters: Option<Vec<Value>>,
    /// The queue, and the songs to go back to. Only the screens know what is in it
    pub queue: Option<Value>,
    /// In percent, once somebody changed it
    pub volume: Option<u8>,
    /// Other switches, by name, once somebody changed them
    pub choices: BTreeMap<String, bool>,
}

impl Kept {
    /// This, with whatever differs between `before` and `after`.
    pub(crate) fn with_changes(&self, before: Kept, after: Kept) -> Kept {
        fn newer<T: PartialEq + Clone>(now: &T, before: T, after: T) -> T {
            if before == after { now.clone() } else { after }
        }
        let artists = match (&self.artists, before.artists, after.artists) {
            (Some(now), Some(before), Some(after)) => {
                let find = |list: &[Artist], one: &Artist| list.iter().find(|artist| artist.is(one)).cloned();
                let mut artists: Vec<Artist> = now.iter().filter(|artist| find(&after, artist).is_some() || find(&before, artist).is_none()).cloned().collect();
                for artist in &mut artists {
                    // Their album is learned later
                    if let Some(newer) = find(&after, artist).filter(|_| artist.album.is_empty()) {
                        *artist = newer;
                    }
                    // A new map gives new numbers, and maybe the ID
                    if let (Some(old), Some(new)) = (find(&before, artist), find(&after, artist)) {
                        artist.place = newer(&artist.place, old.place, new.place);
                        artist.mbid = newer(&artist.mbid, old.mbid, new.mbid).or(artist.mbid.take());
                    }
                }
                artists.extend(after.iter().filter(|artist| find(&before, artist).is_none() && find(now, artist).is_none()).cloned());
                Some(artists)
            }
            (now, before, after) => newer(now, before, after),
        };
        let clusters = match (&self.clusters, before.clusters, after.clusters) {
            (Some(now), Some(before), Some(after)) => {
                let find = |list: &[Value], one: &Value| list.iter().find(|cluster| cluster["name"] == one["name"]).cloned();
                let changed = |one: &Value| find(&after, one) != find(&before, one);
                // Deleted ones go, changed ones are replaced, and new ones come last
                let mut clusters: Vec<Value> = now.iter().filter_map(|cluster| if changed(cluster) { find(&after, cluster) } else { Some(cluster.clone()) }).collect();
                clusters.extend(after.iter().filter(|cluster| changed(cluster) && find(now, cluster).is_none()).cloned());
                Some(clusters)
            }
            (now, before, after) => newer(now, before, after),
        };
        let mut choices = self.choices.clone();
        choices.extend(after.choices.into_iter().filter(|(name, yes)| before.choices.get(name) != Some(yes)));
        Kept {
            artists,
            clusters,
            queue: newer(&self.queue, before.queue, after.queue),
            volume: newer(&self.volume, before.volume, after.volume),
            choices,
            look: newer(&self.look, before.look, after.look),
            server: newer(&self.server, before.server, after.server),
            speech: newer(&self.speech, before.speech, after.speech),
            map: newer(&self.map, before.map, after.map),
            uncharted_hidden: newer(&self.uncharted_hidden, before.uncharted_hidden, after.uncharted_hidden),
        }
    }
}

/// One of your artists. The map's own numbers change with every new map, so the ID counts.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Artist {
    pub name: String,
    /// Their best-known album on the map, to tell them from others of the same name
    pub album: String,
    /// MusicBrainz's permanent ID, once it is certain
    pub mbid: Option<String>,
    /// Their number on the map they were last found on. Only a hint: it counts if the name there is the same
    pub place: Option<u32>,
}

impl Artist {
    fn is(&self, other: &Artist) -> bool {
        self.name == other.name && (self.album == other.album || self.album.is_empty() || other.album.is_empty())
    }
}

/// A copy of a file is kept for each of the last days it was changed, so many.
const COPIES: usize = 7;
/// Instead of a day, with the second after it: how it was before somebody went back.
const BEFORE: &str = "before-";

/// One file of the folder.
pub struct Shelf {
    path: PathBuf,
    /// Where its copies are, if there are any
    copies: Option<PathBuf>,
}

/// How a file was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    Whole,
    /// It was damaged or gone, and this is the copy of that day
    Copy(String),
    /// It was damaged, and there is no good copy
    Lost,
}

impl Shelf {
    /// For what can be looked up again.
    pub fn new(folder: &Path, name: &str) -> Shelf {
        Shelf { path: folder.join(name), copies: None }
    }

    /// For what is yours.
    pub fn with_copies(folder: &Path, name: &str) -> Shelf {
        Shelf { path: folder.join(name), copies: Some(folder.join("copies")) }
    }

    /// Gives what is there. A damaged file is put aside, never deleted, and the newest good copy takes its place.
    pub fn read<T: DeserializeOwned + Default>(&self) -> (T, Found) {
        let error = match read(&self.path) {
            Ok(kept) => return (kept, Found::Whole),
            Err(error) => error,
        };
        let gone = error.kind() == ErrorKind::NotFound;
        if !gone {
            let aside = (1..).map(|number| self.path.with_extension(format!("damaged-{number}"))).find(|path| !path.exists());
            let _ = aside.map(|aside| fs::rename(&self.path, aside));
        }
        for (day, copy) in self.copies().into_iter().rev() {
            if let Ok(kept) = read(&copy) {
                // If this fails, the copy is still there the next time
                let _ = fs::read(&copy).and_then(|bytes| replace(&self.path, &bytes));
                return (kept, Found::Copy(day));
            }
        }
        (T::default(), if gone { Found::Whole } else { Found::Lost })
    }

    /// What is there, if it is whole. Changes nothing.
    pub fn peek<T: DeserializeOwned>(&self) -> Option<T> {
        read(&self.path).ok()
    }

    pub fn write(&self, value: &impl Serialize) -> io::Result<()> {
        self.write_bytes(&serde_json::to_vec_pretty(value)?)
    }

    pub fn write_bytes(&self, bytes: &[u8]) -> io::Result<()> {
        replace(&self.path, bytes)?;
        if let Some(copy) = self.copy_of(&day(now())) {
            // The file itself is safe already, so a copy that can't be written is no reason to worry anybody
            let _ = replace(&copy, bytes);
            let copies = self.copies();
            for (_, old) in &copies[..copies.len().saturating_sub(COPIES)] {
                let _ = fs::remove_file(old);
            }
        }
        Ok(())
    }

    /// What one can go back to, the newest first: how it was before somebody went back, such as `before-1798454400`, and then the days.
    pub fn days(&self) -> Vec<String> {
        let now = fs::read(&self.path).ok();
        // Going back to what is there already would do nothing
        let differs = |path: &Path| fs::read(path).is_ok_and(|bytes| Some(&bytes) != now.as_ref());
        let (before, days): (Vec<_>, Vec<_>) = self.all_copies().into_iter().rev().partition(|(name, _)| name.starts_with(BEFORE));
        before.into_iter().chain(days).filter(|(_, path)| differs(path)).map(|(day, _)| day).collect()
    }

    /// Gives what was kept on that day. What is there now is put aside, so this can be undone.
    pub fn go_back<T: DeserializeOwned>(&self, day: &str) -> io::Result<T> {
        let path = self.copy_of(day).filter(|_| self.days().iter().any(|one| one == day)).ok_or(ErrorKind::NotFound)?;
        let bytes = fs::read(path)?;
        let kept = serde_json::from_slice(&bytes)?;
        let free = (now()..).filter_map(|second| self.copy_of(&format!("{BEFORE}{second}"))).find(|path| !path.exists());
        if let Some(before) = free {
            replace(&before, &fs::read(&self.path)?)?;
        }
        replace(&self.path, &bytes)?;
        let before: Vec<_> = self.all_copies().into_iter().filter(|(name, _)| name.starts_with(BEFORE)).collect();
        for (_, old) in &before[..before.len().saturating_sub(COPIES)] {
            let _ = fs::remove_file(old);
        }
        Ok(kept)
    }

    fn copy_of(&self, day: &str) -> Option<PathBuf> {
        let name = self.path.file_stem()?.to_str()?;
        Some(self.copies.as_ref()?.join(format!("{name}.{day}.json")))
    }

    /// The days there is a copy of, the oldest first.
    fn copies(&self) -> Vec<(String, PathBuf)> {
        self.all_copies().into_iter().filter(|(day, _)| !day.starts_with(BEFORE)).collect()
    }

    /// Also those from before somebody went back.
    fn all_copies(&self) -> Vec<(String, PathBuf)> {
        let day = |path: &Path| Some(path.file_stem()?.to_str()?.rsplit_once('.')?.1.to_owned());
        let files = self.copies.iter().filter_map(|folder| fs::read_dir(folder).ok()).flatten().filter_map(|file| Some(file.ok()?.path()));
        let mut copies: Vec<(String, PathBuf)> = files.filter_map(|path| Some((day(&path)?, path))).filter(|(day, path)| self.copy_of(day).as_ref() == Some(path)).collect();
        copies.sort();
        copies
    }
}

fn read<T: DeserializeOwned>(path: &Path) -> io::Result<T> {
    fs::read(path).and_then(|bytes| serde_json::from_slice(&bytes).map_err(io::Error::from))
}

/// Writes a new file first and then puts it in the old one's place, so there is never half a file.
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let folder = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(folder)?;
    let new = path.with_extension("new");
    let mut file = private(&new)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(error) = written.and_then(|()| fs::rename(&new, path)) {
        // On a full disk, half a file would only take up room
        let _ = fs::remove_file(&new);
        return Err(error);
    }
    // So the new name is there after a power cut, too. Windows sees to that itself
    #[cfg(unix)]
    let _ = File::open(folder).and_then(|folder| folder.sync_all());
    Ok(())
}

/// Seconds since 1970.
pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// The date at that time, such as 2026-12-28, by Greenwich time.
fn day(seconds: u64) -> String {
    // Counted in years that begin in March, so that a leap day comes last
    let days = seconds / 86_400 + 719_468;
    let (era, left) = (days / 146_097, days % 146_097);
    let year = (left - left / 1460 + left / 36_524 - left / 146_096) / 365;
    let left = left - (365 * year + year / 4 - year / 100);
    let month = (5 * left + 2) / 153;
    let (date, month) = (left - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    format!("{:04}-{month:02}-{date:02}", era * 400 + year + u64::from(month <= 2))
}

/// A new file that only this user can read, as the server's key is in it.
fn private(path: &Path) -> io::Result<File> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::day;

    #[test]
    fn days_have_their_date() {
        for (seconds, date) in [(0, "1970-01-01"), (951_782_400, "2000-02-29"), (1_798_502_399, "2026-12-28"), (1_798_502_400, "2026-12-29"), (1_798_761_600, "2027-01-01")] {
            assert_eq!(day(seconds), date);
        }
    }
}
