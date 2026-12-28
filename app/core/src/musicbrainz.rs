//! What MusicBrainz knows: who released what, and which songs are on it. The covers that belong to it. And from
//! ListenBrainz, by the same people, who is heard together.

use std::future::Future;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::Mutex;
use tokio::time::Instant;

use crate::albums::{as_late, Group, Release, Song};
use crate::songs::Trouble;
use crate::taste::Near;

/// They ask for no more than one question a second.
const PAUSE: Duration = Duration::from_millis(1100);
/// So often a question is asked when MusicBrainz is too busy to answer.
const TRIES: usize = 4;
/// So often when nothing comes back at all, which takes longer to notice.
const CALLS: usize = 2;
/// So many hundreds of editions are read, at one question each.
const PAGES: usize = 4;
/// How ListenBrainz works out who is alike, the way that `spike/likeness` tried.
const ALIKE: &str = "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";
const SONGS: &str = "recordings+artist-credits";
/// A small front cover is about 20 KB, and an artist's picture about 60 KB. Anything far beyond that isn't one.
const LARGEST_PICTURE: usize = 2_000_000;

/// Where albums are looked up: MusicBrainz, or something made up in the tests.
pub trait Library: Send + Sync + 'static {
    /// Albums that carry this artist's name and are called something like one of these.
    fn groups(&self, artist: &str, titles: &[&str]) -> impl Future<Output = Result<Vec<Group>, Trouble>> + Send;
    /// Every edition of an album, with its songs.
    fn releases(&self, group: &str) -> impl Future<Output = Result<Vec<Release>, Trouble>> + Send;
    /// A small picture of the front, if there is one.
    fn cover(&self, group: &str) -> impl Future<Output = Result<Vec<u8>, Trouble>> + Send;
    /// The picture of a channel on YouTube, so many pixels wide.
    fn face(&self, address: &str, wide: u32) -> impl Future<Output = Result<Vec<u8>, Trouble>> + Send;
    /// Who is heard by the same people as this artist.
    fn near(&self, artist: &str) -> impl Future<Output = Result<Vec<Near>, Trouble>> + Send;
}

pub struct MusicBrainz {
    http: reqwest::Client,
    asked: Mutex<Option<Instant>>,
    address: String,
    listeners: String,
    covers: String,
    /// Asked one at a time, too
    asked_listeners: Mutex<Option<Instant>>,
}

impl MusicBrainz {
    pub fn new() -> Result<MusicBrainz, reqwest::Error> {
        // They ask every program for a name. This one says nothing about the user
        let http = reqwest::Client::builder().user_agent("personal-music-player/0.1").timeout(Duration::from_secs(15)).build()?;
        Ok(MusicBrainz { http, asked: Mutex::default(), address: "https://musicbrainz.org/ws/2/".into(), listeners: "https://labs.api.listenbrainz.org/similar-artists/json".into(), covers: "https://coverartarchive.org/release-group/".into(), asked_listeners: Mutex::default() })
    }

    async fn ask(&self, what: &str, terms: &[(&str, &str)]) -> Result<Value, Trouble> {
        let mut url = reqwest::Url::parse(&format!("{}{what}", self.address)).map_err(|_| Trouble::Broken)?;
        url.query_pairs_mut().extend_pairs(terms).append_pair("fmt", "json");
        self.fetch(url, &self.asked).await
    }

    async fn fetch(&self, url: reqwest::Url, asked: &Mutex<Option<Instant>>) -> Result<Value, Trouble> {
        let mut silent = 0;
        for _ in 0..TRIES {
            {
                // Held while waiting, so that questions line up
                let mut asked = asked.lock().await;
                if let Some(last) = *asked {
                    tokio::time::sleep_until(last + PAUSE).await;
                }
                *asked = Some(Instant::now());
            }
            let answer = match self.http.get(url.clone()).send().await {
                Ok(answer) => answer,
                Err(error) => {
                    silent += 1;
                    if silent < CALLS {
                        continue;
                    }
                    return Err(if error.is_timeout() { Trouble::Broken } else { Trouble::Offline });
                }
            };
            // It is busy, or somebody else at this address asks too much
            if [reqwest::StatusCode::SERVICE_UNAVAILABLE, reqwest::StatusCode::TOO_MANY_REQUESTS].contains(&answer.status()) {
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

/// An answer in another form than expected is no answer, rather than nobody.
fn near(answer: &Value, artist: &str) -> Result<Vec<Near>, Trouble> {
    let one = |near: &Value| Some(Near { name: near["name"].as_str()?.into(), mbid: near["artist_mbid"].as_str()?.into(), score: near["score"].as_f64()? });
    let all: Vec<Near> = list(answer).filter_map(one).collect();
    if !answer.is_array() || (all.is_empty() && list(answer).count() > 0) {
        return Err(Trouble::Broken);
    }
    Ok(all.into_iter().filter(|near| near.mbid != artist && is_id(&near.mbid)).collect())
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
    async fn near(&self, artist: &str) -> Result<Vec<Near>, Trouble> {
        if !is_id(artist) {
            return Err(Trouble::Nobody);
        }
        let url = reqwest::Url::parse_with_params(&self.listeners, [("artist_mbids", artist), ("algorithm", ALIKE)]).map_err(|_| Trouble::Broken)?;
        near(&self.fetch(url, &self.asked_listeners).await?, artist)
    }

    async fn groups(&self, artist: &str, titles: &[&str]) -> Result<Vec<Group>, Trouble> {
        // By title: some artists have hundreds of live records, and the one looked for would be far down
        let titles: Vec<String> = titles.iter().map(|title| quoted(title)).collect();
        let query = format!("artistname:{} AND releasegroup:({})", quoted(artist), titles.join(" OR "));
        Ok(groups(&self.ask("release-group", &[("query", &query), ("limit", "100")]).await?))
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
        self.picture(&format!("{}{group}/front-250", self.covers)).await
    }

    async fn face(&self, address: &str, wide: u32) -> Result<Vec<u8>, Trouble> {
        self.picture(&face_address(address, wide).ok_or(Trouble::Nobody)?).await
    }
}

/// YouTube makes its pictures in any size, and as JPEG when asked. Nothing else is fetched.
fn face_address(address: &str, wide: u32) -> Option<String> {
    let url = reqwest::Url::parse(address).ok()?;
    let from_youtube = url.host_str().is_some_and(|host| host.ends_with(".googleusercontent.com") || host.ends_with(".ggpht.com"));
    (url.scheme() == "https" && from_youtube).then(|| format!("{}=s{wide}-c-k-c0x00ffffff-no-rj", address.split('=').next().unwrap_or_default()))
}

impl MusicBrainz {
    async fn picture(&self, address: &str) -> Result<Vec<u8>, Trouble> {
        let picture = || self.http.get(address).send();
        let answer = match picture().await {
            Ok(answer) => answer,
            Err(_) => picture().await.map_err(|_| Trouble::Offline)?,
        };
        match answer.status() {
            status if status.is_success() => {}
            reqwest::StatusCode::NOT_FOUND => return Err(Trouble::Nobody),
            _ => return Err(Trouble::Broken),
        }
        if answer.content_length().is_some_and(|size| size > LARGEST_PICTURE as u64) {
            return Err(Trouble::Nobody);
        }
        let bytes = answer.bytes().await.map_err(|_| Trouble::Offline)?;
        if bytes.len() > LARGEST_PICTURE || crate::albums::kind_of_picture(&bytes).is_none() { Err(Trouble::Nobody) } else { Ok(bytes.to_vec()) }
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
        MusicBrainz { covers: address.clone(), address, ..MusicBrainz::new().unwrap() }
    }

    #[tokio::test]
    async fn a_busy_musicbrainz_is_asked_again_but_not_for_ever() {
        const BUSY: &str = "503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        const NONE: &str = "200 OK\r\nContent-Length: 21\r\nConnection: close\r\n\r\n{\"release-groups\":[]}";
        let start = Instant::now();
        assert_eq!(answers(vec![BUSY, NONE]).await.groups("Poppy", &["Flux"]).await, Ok(vec![]));
        assert!(start.elapsed() >= PAUSE, "without a pause");
        assert_eq!(answers(vec![BUSY; TRIES]).await.groups("Poppy", &["Flux"]).await, Err(Trouble::Broken));
    }

    #[tokio::test]
    async fn a_connection_that_breaks_is_tried_once_more() {
        const NONE: &str = "200 OK\r\nContent-Length: 21\r\nConnection: close\r\n\r\n{\"release-groups\":[]}";
        const PICTURE: &str = "200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nGIF8";
        // Not an answer: the connection ends in the middle of its first line
        const BROKEN: &str = "";
        assert_eq!(answers(vec![BROKEN, NONE]).await.groups("Poppy", &["Flux"]).await, Ok(vec![]));
        assert_eq!(answers(vec![BROKEN, BROKEN, NONE]).await.groups("Poppy", &["Flux"]).await, Err(Trouble::Offline));
        // It got through to the second answer, which is no picture the app shows
        assert_eq!(answers(vec![BROKEN, PICTURE]).await.cover(ID).await, Err(Trouble::Nobody));
        assert_eq!(answers(vec![BROKEN, BROKEN, PICTURE]).await.cover(ID).await, Err(Trouble::Offline));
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
    fn a_strange_answer_isnt_taken_for_nobody() {
        let one = json!({ "artist_mbid": ID, "name": "Muse", "score": 12 });
        assert_eq!(near(&json!([one]), "").unwrap()[0].name, "Muse");
        assert_eq!(near(&json!([]), ""), Ok(vec![]));
        for strange in [json!({ "error": "busy" }), json!([{ "artist": "Muse" }])] {
            assert_eq!(near(&strange, ""), Err(Trouble::Broken));
        }
    }

    #[test]
    fn only_a_picture_from_youtube_is_fetched() {
        let large = Some("https://yt3.ggpht.com/ytc/AIdro_k-1=s512-c-k-c0x00ffffff-no-rj".into());
        assert_eq!(face_address("https://yt3.ggpht.com/ytc/AIdro_k-1=s176-c-k-c0x00ffffff-no-rj", 512), large);
        assert_eq!(face_address("https://yt3.ggpht.com/ytc/AIdro_k-1", 512), large);
        for other in ["http://yt3.ggpht.com/a=s1", "https://ggpht.com.example.org/a=s1", "https://example.org/a.ggpht.com", "file:///a"] {
            assert_eq!(face_address(other, 96), None, "{other}");
        }
    }

    #[test]
    fn only_an_id_gets_into_an_address() {
        assert!(is_id(ID));
        for wrong in ["", "..", "a74b1b7f-71a5-4011-9441-d0b5e412271/", "a74b1b7f-71a5-4011-9441-d0b5e41227111"] {
            assert!(!is_id(wrong), "{wrong}");
        }
    }
}
