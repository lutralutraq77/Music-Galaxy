use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use ring::rand::{SecureRandom, SystemRandom};
use ring::{digest, hmac};
use serde_json::{json, Value};

use crate::{lock, now_ms, Log};

/// One key, without the key itself.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub name: String,
    /// In milliseconds since 1970
    pub made: u64,
    fingerprint: String,
}

impl Entry {
    /// Tells keys apart, in tickets. Not the name: a new key may get the name of a removed one.
    fn id(&self) -> &str {
        &self.fingerprint[..16]
    }
}

/// The keys and the secret that signs tickets, in the data folder (R6).
pub struct Keys {
    folder: PathBuf,
    pub(crate) secret: hmac::Key,
    log: Log,
    /// The keys file as it was last read, and what it holds. `None` if it is damaged.
    known: Mutex<(Option<Vec<u8>>, Option<Vec<Entry>>)>,
}

impl Keys {
    pub fn open(folder: &Path, log: Log) -> Keys {
        let keys = Keys { folder: folder.into(), secret: secret(folder, &log), log, known: Mutex::new((None, Some(Vec::new()))) };
        if keys.look(|keys| keys.is_empty()) {
            keys.log.say("no key yet, so nobody gets in. Make one with: engine-server key add NAME");
        }
        keys
    }

    /// The id of a key that somebody shows.
    pub fn id_of(&self, key: &str) -> Option<String> {
        let fingerprint = fingerprint(key);
        self.look(|keys| keys.iter().find(|entry| entry.fingerprint == fingerprint).map(|entry| entry.id().to_owned()))
    }

    pub fn has(&self, id: &str) -> bool {
        self.look(|keys| keys.iter().any(|entry| entry.id() == id))
    }

    /// Reads the file every time, so that another program's change counts at once. It is tiny.
    fn look<T>(&self, find: impl Fn(&[Entry]) -> T) -> T {
        let mut known = lock(&self.known);
        let (text, keys) = match fs::read(self.folder.join(KEYS)) {
            Ok(text) if known.0.as_ref() == Some(&text) => return find(known.1.as_deref().unwrap_or_default()),
            Ok(text) => {
                let keys = parse(&text);
                (Some(text), keys)
            }
            Err(error) if error.kind() == ErrorKind::NotFound => (None, Some(Vec::new())),
            Err(_) => (None, None),
        };
        if keys.is_none() && known.1.is_some() {
            self.log.say("the file with the keys is damaged or can't be read, so nobody gets in");
        }
        *known = (text, keys);
        find(known.1.as_deref().unwrap_or_default())
    }
}

const KEYS: &str = "keys.json";
const SECRET: &str = "secret";

/// Makes a key and returns it. Nothing else ever shows it.
pub fn add(folder: &Path, name: &str) -> Result<String, String> {
    let fits = |letter: char| letter.is_alphanumeric() || " -_.".contains(letter);
    if name.trim() != name || !(1..=40).contains(&name.chars().count()) || !name.chars().all(fits) {
        return Err("a name has 1 to 40 letters, numbers, spaces, dots, dashes or underscores".into());
    }
    let key = to_hex(&random()?);
    change(folder, |keys| {
        if keys.iter().any(|entry| entry.name == name) {
            return Err(format!("there already is a key named \"{name}\""));
        }
        keys.push(Entry { name: name.into(), made: now_ms(), fingerprint: fingerprint(&key) });
        Ok(())
    })?;
    Ok(key)
}

pub fn remove(folder: &Path, name: &str) -> Result<(), String> {
    change(folder, |keys| match keys.iter().position(|entry| entry.name == name) {
        Some(place) => {
            keys.remove(place);
            Ok(())
        }
        None => Err(format!("there is no key named \"{}\"", name.escape_debug())),
    })
}

pub fn list(folder: &Path) -> Result<Vec<Entry>, String> {
    match fs::read(folder.join(KEYS)) {
        Ok(text) => parse(&text).ok_or_else(|| "the file with the keys is damaged".into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("the file with the keys can't be read: {}", error.kind())),
    }
}

/// A damaged file is left as it is, so that nothing in it gets lost.
fn change(folder: &Path, change: impl FnOnce(&mut Vec<Entry>) -> Result<(), String>) -> Result<(), String> {
    let trouble = |error: io::Error| format!("the keys can't be saved: {}", error.kind());
    // One change at a time, or the second would undo the first
    let gate = private(&folder.join("keys.lock")).map_err(trouble)?;
    gate.lock().map_err(trouble)?;
    let mut keys = list(folder)?;
    change(&mut keys)?;
    let keys: Vec<Value> = keys
        .iter()
        .map(|entry| json!({ "name": entry.name, "made": entry.made, "fingerprint": entry.fingerprint }))
        .collect();
    save(&folder.join(KEYS), format!("{:#}\n", json!({ "keys": keys })).as_bytes()).map_err(trouble)
}

fn parse(text: &[u8]) -> Option<Vec<Entry>> {
    let file: Value = serde_json::from_slice(text).ok()?;
    let entry = |entry: &Value| {
        let fingerprint = entry["fingerprint"].as_str().filter(|text| from_hex(text).is_some_and(|bytes| bytes.len() == 32))?;
        Some(Entry { name: entry["name"].as_str()?.into(), made: entry["made"].as_u64()?, fingerprint: fingerprint.into() })
    };
    file["keys"].as_array()?.iter().map(entry).collect()
}

/// Without a place to keep it, the secret lasts until the next start.
fn secret(folder: &Path, log: &Log) -> hmac::Key {
    let path = folder.join(SECRET);
    let known = fs::read_to_string(&path).ok().and_then(|text| from_hex(&text)).filter(|bytes| bytes.len() == 32);
    let bytes = known.unwrap_or_else(|| {
        let new = random().expect("the system gives random numbers");
        if path.exists() {
            log.say("the secret that signs tickets was damaged, so there is a new one. Apps have to ask for their song again");
        }
        if let Err(error) = save(&path, to_hex(&new).as_bytes()) {
            log.say(&format!("the data folder can't be written to: {}. Tickets only work until the next start", error.kind()));
        }
        new
    });
    hmac::Key::new(hmac::HMAC_SHA256, &bytes)
}

/// First beside it and then in its place, so there is never half a file.
fn save(path: &Path, text: &[u8]) -> io::Result<()> {
    let new = path.with_extension("new");
    let mut file = private(&new)?;
    file.write_all(text)?;
    file.sync_all()?;
    fs::rename(new, path)?;
    // Without this, a removed key could be back after a power cut
    #[cfg(unix)]
    File::open(path.parent().unwrap_or(path))?.sync_all()?;
    Ok(())
}

/// A file that only this program's user can read.
fn private(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

fn random() -> Result<Vec<u8>, String> {
    let mut bytes = vec![0; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "the system gives no random numbers")?;
    Ok(bytes)
}

/// A key is 32 random bytes, so nobody can guess it from this.
fn fingerprint(key: &str) -> String {
    to_hex(digest::digest(&digest::SHA256, key.as_bytes()).as_ref())
}

pub fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Only the way `to_hex` writes it, so each value has one spelling.
pub fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digit = |byte: u8| match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    };
    let pair = |pair: &[u8]| Some(digit(pair[0])? * 16 + digit(*pair.get(1)?)?);
    text.as_bytes().chunks(2).map(pair).collect()
}
