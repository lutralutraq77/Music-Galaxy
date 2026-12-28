//! The galaxy's map, some 460 files that come with the app. The window asks for them at an address of their own.

use std::path::{Path, PathBuf};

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
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" => "image/jpeg",
        _ => return None,
    };
    Some((path, kind))
}
