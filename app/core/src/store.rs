//! Keeps what is yours in one folder on this computer.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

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
    /// Whether artists without a known genre are hidden
    pub uncharted_hidden: bool,
}

/// One of your artists. The map's own numbers change with every new map, so they aren't kept.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Artist {
    pub name: String,
    /// Their best-known album on the map, to tell them from others of the same name
    pub album: String,
    /// MusicBrainz's permanent ID, once it is certain
    pub mbid: Option<String>,
    /// Their number on the map they were kept from. Only a hint: it counts if the name there is the same
    pub place: Option<u32>,
}

/// One file of the folder.
pub struct Shelf {
    path: PathBuf,
}

impl Shelf {
    pub fn new(folder: &Path, name: &str) -> Shelf {
        Shelf { path: folder.join(name) }
    }

    /// Gives what is there, and whether it was damaged. A damaged file is put aside, never deleted.
    pub fn read<T: DeserializeOwned + Default>(&self) -> (T, bool) {
        let read = fs::read(&self.path).and_then(|bytes| serde_json::from_slice(&bytes).map_err(io::Error::from));
        match read {
            Ok(kept) => (kept, false),
            Err(error) if error.kind() == ErrorKind::NotFound => (T::default(), false),
            Err(_) => {
                let aside = (1..).map(|number| self.path.with_extension(format!("damaged-{number}"))).find(|path| !path.exists());
                let _ = aside.map(|aside| fs::rename(&self.path, aside));
                (T::default(), true)
            }
        }
    }

    /// Writes a new file first and then puts it in the old one's place, so there is never half a file.
    pub fn write(&self, value: &impl Serialize) -> io::Result<()> {
        self.write_bytes(&serde_json::to_vec_pretty(value)?)
    }

    pub fn write_bytes(&self, bytes: &[u8]) -> io::Result<()> {
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder)?;
        }
        let new = self.path.with_extension("new");
        let mut file = private(&new)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&new, &self.path)
    }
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
