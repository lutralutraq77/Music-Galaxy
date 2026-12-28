//! Your artists' permanent MusicBrainz IDs (M4), so they are found again on every later map.

use std::future::Future;
use std::time::Duration;

use serde_json::Value;

use crate::songs::{plain, Trouble};

/// Where IDs are looked up: MusicBrainz, or something made up in the tests.
pub trait Register: Send + Sync + 'static {
    /// The names and IDs of artists who released something with this title.
    fn released(&self, artist: &str, title: &str) -> impl Future<Output = Result<Vec<(String, String)>, Trouble>> + Send;
}

/// The artist's ID, if exactly one of this name released this album.
pub async fn of(register: &impl Register, name: &str, album: &str) -> Result<Option<String>, Trouble> {
    if album.is_empty() {
        return Ok(None);
    }
    let name = plain(name);
    let mut ids: Vec<String> = register.released(&name, album).await?.into_iter().filter(|(other, _)| plain(other) == name).map(|(_, id)| id).collect();
    ids.sort();
    ids.dedup();
    Ok(Some(ids).filter(|ids| ids.len() == 1).and_then(|mut ids| ids.pop()))
}

pub struct MusicBrainz {
    http: reqwest::Client,
}

impl MusicBrainz {
    pub fn new() -> Result<MusicBrainz, reqwest::Error> {
        // They ask every program for a name. This one says nothing about the user
        let http = reqwest::Client::builder().user_agent("personal-music-player/0.1").timeout(Duration::from_secs(15)).build()?;
        Ok(MusicBrainz { http })
    }
}

/// A text for a search, where quotes and backslashes mean something.
fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

impl Register for MusicBrainz {
    async fn released(&self, artist: &str, title: &str) -> Result<Vec<(String, String)>, Trouble> {
        let query = format!("artistname:{} AND releasegroup:{}", quoted(artist), quoted(title));
        let mut url = reqwest::Url::parse("https://musicbrainz.org/ws/2/release-group").map_err(|_| Trouble::Broken)?;
        url.query_pairs_mut().append_pair("query", &query).append_pair("fmt", "json").append_pair("limit", "25");
        let answer = self.http.get(url).send().await.map_err(|_| Trouble::Offline)?;
        if !answer.status().is_success() {
            return Err(Trouble::Broken);
        }
        Ok(credited(&answer.json().await.map_err(|_| Trouble::Broken)?, title))
    }
}

/// Everybody credited for an album of exactly this title.
fn credited(answer: &Value, title: &str) -> Vec<(String, String)> {
    let groups = answer["release-groups"].as_array().into_iter().flatten().filter(|group| group["title"].as_str().is_some_and(|other| plain(other) == plain(title)));
    let credits = groups.flat_map(|group| group["artist-credit"].as_array().into_iter().flatten());
    credits.filter_map(|credit| Some((credit["artist"]["name"].as_str()?.into(), credit["artist"]["id"].as_str()?.into()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_of_musicbrainz_is_read() {
        let group = |title: &str, name: &str, id: &str| serde_json::json!({ "title": title, "artist-credit": [{ "name": name, "artist": { "id": id, "name": name } }] });
        let answer = serde_json::json!({ "release-groups": [group("Post", "Björk", "1"), group("Post Live", "Björk", "2"), {}] });
        assert_eq!(credited(&answer, "post"), [("Björk".into(), "1".into())]);
        assert!(credited(&serde_json::json!({ "error": "busy" }), "post").is_empty());
        assert_eq!(quoted(r#"a "b" \"#), r#""a \"b\" \\""#);
    }
}
