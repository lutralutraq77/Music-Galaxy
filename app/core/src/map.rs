//! The files that come with the app: the galaxy's map, some 460 files, and the screens.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Where saved artists are on this map (M4).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OnMap {
    /// Whether the map came with everybody's IDs. Older ones didn't, and then nothing is known
    pub ids: bool,
    /// One for each artist that was asked for
    pub who: Vec<Spot>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spot {
    pub mbid: Option<String>,
    /// Their number on this map
    pub place: Option<u32>,
}

/// The file for an address such as `/2/index.js`, and its type. Nothing outside the folder has one.
pub fn file(folder: &Path, address: &str) -> Option<(PathBuf, &'static str)> {
    let mut path = folder.to_path_buf();
    for part in address.trim_start_matches('/').split('/') {
        if part.is_empty() || part.starts_with('.') || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
            return None;
        }
        path.push(part);
    }
    let kind = match path.extension()?.to_str()? {
        "js" => "text/javascript",
        "css" => "text/css",
        "html" => "text/html; charset=utf-8",
        "woff2" => "font/woff2",
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        _ => return None,
    };
    Some((path, kind))
}

/// The IDs of everybody on the map, 16 bytes each, in the order of their numbers. The first 16 bytes say when the map was made.
pub(crate) struct Ids(File);

const SIZE: usize = 16;

impl Ids {
    /// Nothing if the map has none, or if they are from another map than the page has.
    pub(crate) fn open(folder: &Path, made: &str) -> Option<Ids> {
        let mut file = File::open(folder.join("2/ids.bin")).ok()?;
        let mut from = [0; SIZE];
        file.read_exact(&mut from).ok()?;
        (from == made.as_bytes()).then_some(Ids(file))
    }

    pub(crate) fn at(&mut self, place: u32) -> io::Result<String> {
        let mut id = [0; SIZE];
        self.0.seek(SeekFrom::Start((u64::from(place) + 1) * SIZE as u64))?;
        self.0.read_exact(&mut id)?;
        Ok(written(u128::from_be_bytes(id)))
    }

    /// The number of each of these IDs that is on the map.
    pub(crate) fn places(&mut self, ids: &[&str]) -> io::Result<HashMap<String, u32>> {
        let wanted: HashMap<u128, &str> = ids.iter().filter_map(|id| Some((read(id)?, *id))).collect();
        let mut found = HashMap::new();
        if wanted.is_empty() {
            return Ok(found);
        }
        self.0.seek(SeekFrom::Start(SIZE as u64))?;
        let (mut piece, mut place) = (vec![0; SIZE * 65_536], 0);
        loop {
            let size = self.0.by_ref().take(piece.len() as u64).read(&mut piece)?;
            // A read may end in the middle of an ID
            let rest = (SIZE - size % SIZE) % SIZE;
            self.0.read_exact(&mut piece[size..size + rest])?;
            for id in piece[..size + rest].chunks_exact(SIZE) {
                if let Some(id) = wanted.get(&u128::from_be_bytes(id.try_into().unwrap_or_default())) {
                    found.insert(id.to_string(), place);
                }
                place += 1;
            }
            if size == 0 || found.len() == wanted.len() {
                return Ok(found);
            }
        }
    }
}

fn read(id: &str) -> Option<u128> {
    u128::from_str_radix(&id.replace('-', ""), 16).ok().filter(|_| id.len() == 36)
}

fn written(id: u128) -> String {
    let all = format!("{id:032x}");
    [&all[..8], &all[8..12], &all[12..16], &all[16..20], &all[20..]].join("-")
}
