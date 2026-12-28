//! What MusicBrainz knows: who released what, and which songs are on it. And the covers that belong to it.

use std::future::Future;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::albums::{as_late, Group, Release, Song};
use crate::songs::Trouble;

/// They ask for no more than one question a second.
const PAUSE: Duration = Duration::from_millis(1100);
/// So often a question is asked when MusicBrainz is too busy to answer.
const TRIES: usize = 4;
/// So many hundreds of albums or editions are read, at one question each.
const PAGES: usize = 4;
const SONGS: &str = "recordings+artist-credits";
/// A small front cover is about 20 KB. Anything far beyond that isn't one.
const LARGEST_COVER: usize = 2_000_000;

/// Where albums are looked up: MusicBrainz, or something made up in the tests.
pub trait Library: Send + Sync + 'static {
    /// Albums that carry this artist's name. With a title, only those that are called something like it.
    fn groups(&self, artist: &str, title: Option<&str>) -> impl Future<Output = Result<Vec<Group>, Trouble>> + Send;
    /// Every edition of an album, with its songs.
    fn releases(&self, group: &str) -> impl Future<Output = Result<Vec<Release>, Trouble>> + Send;
    /// A small picture of the front, if there is one.
    fn cover(&self, group: &str) -> impl Future<Output = Result<Vec<u8>, Trouble>> + Send;
}

pub struct MusicBrainz {
    http: reqwest::Client,
    asked: Mutex<Option<Instant>>,
    address: String,
}

impl MusicBrainz {
    pub fn new() -> Result<MusicBrainz, reqwest::Error> {
        // They ask every program for a name. This one says nothing about the user
        let http = reqwest::Client::builder().user_agent("personal-music-player/0.1").timeout(Duration::from_secs(15)).build()?;
        Ok(MusicBrainz { http, asked: Mutex::default(), address: "https://musicbrainz.org/ws/2/".into() })
    }

    async fn ask(&self, what: &str, terms: &[(&str, &str)]) -> Result<Value, Trouble> {
        let mut url = reqwest::Url::parse(&format!("{}{what}", self.address)).map_err(|_| Trouble::Broken)?;
        url.query_pairs_mut().extend_pairs(terms).append_pair("fmt", "json");
        for _ in 0..TRIES {
            {
                // Held while waiting, so that questions line up
                let mut asked = self.asked.lock().await;
                if let Some(last) = *asked {
                    tokio::time::sleep_until(last + PAUSE).await;
                }
                *asked = Some(Instant::now());
            }
            let answer = self.http.get(url.clone()).send().await.map_err(|error| if error.is_timeout() { Trouble::Broken } else { Trouble::Offline })?;
            // It is busy, or somebody else at this address asks too much
            if answer.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE {
                continue;
            }
            if !answer.status().is_success() {
                return Err(Trouble::Broken);
            }
            return answer.json().await.map_err(|_| Trouble::Broken);
        }
        Err(Trouble::Broken)
    }
}

/// A text for a search, where quotes and backslashes mean something.
fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Whether this can stand in an address without changing where it leads.
pub fn is_id(text: &str) -> bool {
    text.len() == 36 && text.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

impl Library for MusicBrainz {
    async fn groups(&self, artist: &str, title: Option<&str>) -> Result<Vec<Group>, Trouble> {
        let mut query = format!("artistname:{}", quoted(artist));
        if let Some(title) = title {
            query += &format!(" AND releasegroup:{}", quoted(title));
        }
        let mut all = Vec::new();
        for page in 0..PAGES {
            let answer = self.ask("release-group", &[("query", &query), ("limit", "100"), ("offset", &(page * 100).to_string())]).await?;
            all.extend(groups(&answer));
            if title.is_some() || answer["count"].as_u64().unwrap_or_default() <= (page as u64 + 1) * 100 {
                break;
            }
        }
        Ok(all)
    }

    async fn releases(&self, group: &str) -> Result<Vec<Release>, Trouble> {
        if !is_id(group) {
            return Err(Trouble::Nobody);
        }
        let answer = self.ask("release", &[("release-group", group), ("inc", SONGS), ("status", "official"), ("limit", "25")]).await?;
        let mut all = releases(&answer);
        // A famous album has hundreds. Then a list without songs says which was first
        let (count, first) = (answer["release-count"].as_u64().unwrap_or_default(), all.iter().map(|edition| as_late(&edition.date)).min());
        if count > list(&answer["releases"]).count() as u64 {
            let mut dated: Vec<(String, String)> = Vec::new();
            for page in 0..PAGES {
                let more = self.ask("release", &[("release-group", group), ("status", "official"), ("limit", "100"), ("offset", &(page * 100).to_string())]).await?;
                dated.extend(list(&more["releases"]).map(|edition| (as_late(&text(&edition["date"])), text(&edition["id"]))));
                if count <= (page as u64 + 1) * 100 {
                    break;
                }
            }
            if let Some((_, id)) = dated.into_iter().filter(|(_, id)| is_id(id)).min().filter(|(date, _)| first.is_none_or(|first| *date < first)) {
                let edition = self.ask(&format!("release/{id}"), &[("inc", SONGS)]).await?;
                all.extend(releases(&serde_json::json!({ "releases": [edition] })));
            }
        }
        Ok(all)
    }

    async fn cover(&self, group: &str) -> Result<Vec<u8>, Trouble> {
        if !is_id(group) {
            return Err(Trouble::Nobody);
        }
        let answer = self.http.get(format!("https://coverartarchive.org/release-group/{group}/front-250")).send().await.map_err(|_| Trouble::Offline)?;
        match answer.status() {
            status if status.is_success() => {}
            reqwest::StatusCode::NOT_FOUND => return Err(Trouble::Nobody),
            _ => return Err(Trouble::Broken),
        }
        if answer.content_length().is_some_and(|size| size > LARGEST_COVER as u64) {
            return Err(Trouble::Nobody);
        }
        let bytes = answer.bytes().await.map_err(|_| Trouble::Offline)?;
        if bytes.len() > LARGEST_COVER || crate::albums::kind_of_picture(&bytes).is_none() { Err(Trouble::Nobody) } else { Ok(bytes.to_vec()) }
    }
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().into()
}

fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn groups(answer: &Value) -> Vec<Group> {
    let group = |group: &Value| Group {
        id: text(&group["id"]),
        title: text(&group["title"]),
        year: group["first-release-date"].as_str().and_then(|date| date.get(..4)?.parse().ok()),
        by: list(&group["artist-credit"]).map(|credit| (text(&credit["artist"]["name"]), text(&credit["artist"]["id"]))).collect(),
    };
    list(&answer["release-groups"]).map(group).filter(|group| is_id(&group.id)).collect()
}

fn releases(answer: &Value) -> Vec<Release> {
    let song = |track: &Value| Song {
        title: text(&track["title"]),
        // As printed on the album: "A feat. B"
        artist: list(&track["artist-credit"]).map(|credit| text(&credit["name"]) + credit["joinphrase"].as_str().unwrap_or_default()).collect(),
        seconds: track["length"].as_u64().or(track["recording"]["length"].as_u64()).map(|length| (length as f64 / 1000.0).round() as u32),
    };
    let release = |release: &Value| {
        let media = list(&release["media"]).filter(|medium| !text(&medium["format"]).contains("DVD") && !text(&medium["format"]).contains("Blu-ray"));
        Release { date: text(&release["date"]), songs: media.flat_map(|medium| list(&medium["tracks"])).map(song).filter(|song| !song.title.is_empty()).collect() }
    };
    list(&answer["releases"]).map(release).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "a74b1b7f-71a5-4011-9441-d0b5e4122711";

    #[test]
    fn answers_of_musicbrainz_are_read() {
        let answer = json!({ "release-groups": [
            { "id": ID, "title": "Post", "first-release-date": "1995-06-07", "artist-credit": [{ "name": "Björk", "artist": { "id": "b", "name": "Björk" } }] },
            { "id": "../secret", "title": "Wrong" }, {},
        ] });
        assert_eq!(groups(&answer), [Group { id: ID.into(), title: "Post".into(), year: Some(1995), by: vec![("Björk".into(), "b".into())] }]);
        assert!(groups(&json!({ "error": "busy" })).is_empty());
        let answer = json!({ "releases": [{ "date": "1995", "media": [
            { "format": "CD", "tracks": [
                { "title": "Army of Me", "length": 234_600, "artist-credit": [{ "name": "Björk", "joinphrase": " feat. " }, { "name": "Someone" }] },
                { "title": "Hyperballad", "length": null, "recording": { "length": 321_000 } },
                { "title": "Untimed" },
            ] },
            { "format": "DVD-Video", "tracks": [{ "title": "A film" }] },
        ] }, {}] });
        let read = releases(&answer);
        assert_eq!(read[0].songs.iter().map(|song| (song.title.as_str(), song.artist.as_str(), song.seconds)).collect::<Vec<_>>(), [("Army of Me", "Björk feat. Someone", Some(235)), ("Hyperballad", "", Some(321)), ("Untimed", "", None)]);
        assert!(read[1].songs.is_empty());
        assert_eq!(quoted(r#"a "b" \"#), r#""a \"b\" \\""#);
    }

    /// Answers one request with each of these.
    async fn answers(all: Vec<&'static str>) -> MusicBrainz {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move {
            for answer in all {
                let (mut stream, _) = listener.accept().await.unwrap();
                let _ = stream.read(&mut [0; 2000]).await;
                stream.write_all(format!("HTTP/1.1 {answer}").as_bytes()).await.unwrap();
            }
        });
        MusicBrainz { address, ..MusicBrainz::new().unwrap() }
    }

    #[tokio::test]
    async fn a_busy_musicbrainz_is_asked_again_but_not_for_ever() {
        const BUSY: &str = "503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        const NONE: &str = "200 OK\r\nContent-Length: 21\r\nConnection: close\r\n\r\n{\"release-groups\":[]}";
        let start = Instant::now();
        assert_eq!(answers(vec![BUSY, NONE]).await.groups("Poppy", None).await, Ok(vec![]));
        assert!(start.elapsed() >= PAUSE, "without a pause");
        assert_eq!(answers(vec![BUSY; TRIES]).await.groups("Poppy", None).await, Err(Trouble::Broken));
    }

    #[tokio::test]
    async fn the_first_of_many_editions_is_found() {
        fn json(text: &str) -> &'static str {
            format!("200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len()).leak()
        }
        let edition = |date: &str, title: &str| json!({ "id": ID, "date": date, "media": [{ "tracks": [{ "title": title }] }] });
        let some = json!({ "release-count": 2, "releases": [edition("2009", "A bonus")] });
        let dates = json!({ "releases": [{ "id": ID, "date": "2009" }, { "id": ID, "date": "1997-05-21" }] });
        let shop = answers(vec![json(&some.to_string()), json(&dates.to_string()), json(&edition("1997-05-21", "Airbag").to_string())]).await;
        let all = shop.releases(ID).await.unwrap();
        assert_eq!(all.iter().map(|edition| (edition.date.as_str(), edition.songs[0].title.as_str())).collect::<Vec<_>>(), [("2009", "A bonus"), ("1997-05-21", "Airbag")]);
    }

    #[test]
    fn only_an_id_gets_into_an_address() {
        assert!(is_id(ID));
        for wrong in ["", "..", "a74b1b7f-71a5-4011-9441-d0b5e412271/", "a74b1b7f-71a5-4011-9441-d0b5e41227111"] {
            assert!(!is_id(wrong), "{wrong}");
        }
    }
}
