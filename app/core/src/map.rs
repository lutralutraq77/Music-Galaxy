//! The files that come with the app: the galaxy's map, some 460 files, and the screens.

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
