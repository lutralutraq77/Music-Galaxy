use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use hyper::body::{Body, Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use playback_engine::{Route, Song};
use serde_json::{json, Value};

use crate::audio::Answer;
use crate::connection::Line;
use crate::finds::{file, Found, Question};
use crate::refusal::{Refusal, Word};
use crate::sounds::Reply;
use crate::{now_ms, ticket, Keys, Log, Settings, Sounds, Source, Times};

/// Everything the server knows while it runs.
pub struct App<S> {
    pub(crate) sounds: Arc<Sounds<S>>,
    pub(crate) keys: Keys,
    pub(crate) log: Log,
    pub(crate) times: Times,
    settings: Settings,
    up_since: u64,
    found: AtomicU64,
    replaced: AtomicU64,
    errors: [AtomicU64; Word::ALL.len()],
}

/// What the log says about a request, apart from its answer.
#[derive(Default)]
pub(crate) struct Note {
    request: &'static str,
    song: Option<String>,
    pub(crate) route: Option<Route>,
}

impl<S: Source> App<S> {
    pub fn new(source: S, keys: Keys, settings: Settings, times: Times, log: Log) -> App<S> {
        App {
            sounds: Arc::new(Sounds::new(source, &settings, log.clone())),
            keys,
            log,
            times,
            settings,
            up_since: now_ms(),
            found: AtomicU64::new(0),
            replaced: AtomicU64::new(0),
            errors: Default::default(),
        }
    }

    pub(crate) async fn answer(&self, line: &Line, request: Request<Incoming>) -> Response<Answer> {
        let started = Instant::now();
        let mut note = Note::default();
        let (response, word) = match self.route(line, &request, &mut note).await {
            Ok(response) => (response, None),
            Err(refusal) => (refuse(&refusal), if let Refusal::Word(word) = refusal { Some(word) } else { None }),
        };
        if let Some(word) = word {
            self.errors[word as usize].fetch_add(1, Ordering::Relaxed);
        }
        // Docker asks every so often, which would fill the log
        if note.request != "health" {
            let mut text = format!("{} {}", note.request, response.status().as_u16());
            let route = note.route.map(Route::name);
            let song = note.song.as_deref().filter(|_| self.settings.debug);
            for extra in [word.map(Word::name), route, song].into_iter().flatten() {
                text = format!("{text} {extra}");
            }
            self.log.say(&format!("{text} {} ms", started.elapsed().as_millis()));
        }
        response
    }

    async fn route(&self, line: &Line, request: &Request<Incoming>, note: &mut Note) -> Reply {
        let path: Vec<&str> = request.uri().path().split('/').skip(1).collect();
        if path == ["health"] {
            note.request = "health";
            only_get(request)?;
            return Ok(json_answer(StatusCode::OK, &json!({ "ok": true })));
        }
        if let ["v1", "songs", id, "audio", file] = path[..] {
            note.request = "audio";
            return self.audio(line, request, note, id, file).await;
        }
        note.request = "other";
        let key = self.key(request.headers()).ok_or(Word::NotAllowed)?;
        line.belongs_to(&key);
        match path[..] {
            ["v1", "status"] => {
                note.request = "status";
                only_get(request)?;
                parameters(request.uri().query(), &[])?;
                Ok(json_answer(StatusCode::OK, &self.status()))
            }
            ["v1", "songs", id] => {
                note.request = "song";
                only_get(request)?;
                let question = question(id, request.uri().query())?;
                note.song = Some(question.video_id.clone());
                let found = self.sounds.find(question).await?;
                note.route = Some(found.stream.route);
                self.found.fetch_add(1, Ordering::Relaxed);
                self.replaced.fetch_add(found.substitute.is_some().into(), Ordering::Relaxed);
                Ok(json_answer(StatusCode::OK, &self.describe(&found, &key)))
            }
            _ => Err(Refusal::NotFound),
        }
    }

    /// The id of the key in the request's header.
    fn key(&self, headers: &HeaderMap) -> Option<String> {
        let (scheme, key) = headers.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
        if !scheme.eq_ignore_ascii_case("bearer") {
            return None;
        }
        self.keys.id_of(key.trim())
    }

    fn describe(&self, Found { stream, substitute }: &Found, key: &str) -> Value {
        let file = file(stream);
        let ends = now_ms() / 1000 + self.times.ticket.as_secs();
        let ticket = ticket::make(&self.keys.secret, &stream.video_id, &file, key, ends);
        let mut answer = json!({
            "videoId": stream.video_id,
            "file": file,
            "mimeType": stream.mime,
            "contentLength": stream.size,
            "durationMs": stream.duration_ms,
            "loudnessDb": stream.loudness_db,
            "audio": format!("/v1/songs/{}/audio/{file}?ticket={ticket}", stream.video_id),
            "ticketExpires": ends * 1000,
        });
        if let Some(other) = substitute {
            answer["substitute"] = json!({ "title": other.title, "artist": other.artist, "same": other.same.name() });
        }
        answer
    }

    fn status(&self) -> Value {
        let count = |count: &AtomicU64| count.load(Ordering::Relaxed);
        let errors = Word::ALL.iter().map(|word| (word.name().to_owned(), count(&self.errors[*word as usize]).into()));
        json!({
            "version": env!("CARGO_PKG_VERSION"),
            "upSince": self.up_since,
            "memoryBytes": memory(),
            "finds": self.sounds.finds.count(),
            "listeners": self.settings.max_listeners - self.sounds.room(),
            "found": count(&self.found),
            "replaced": count(&self.replaced),
            "errors": errors.collect::<serde_json::Map<_, _>>(),
        })
    }

    async fn audio(&self, line: &Line, request: &Request<Incoming>, note: &mut Note, id: &str, file: &str) -> Reply {
        let parameters = parameters(request.uri().query(), &["ticket"]);
        let ticket = parameters.as_ref().ok().and_then(|found| found[0].as_deref()).ok_or(Word::NotAllowed)?;
        let (key, ends) = ticket::read(&self.keys.secret, id, file, ticket).ok_or(Word::NotAllowed)?;
        if !self.keys.has(key) {
            return Err(Word::NotAllowed.into());
        }
        if ends <= now_ms() / 1000 {
            return Err(Word::TicketExpired.into());
        }
        line.belongs_to(key);
        note.song = Some(id.into());
        let whole = match *request.method() {
            Method::GET => true,
            Method::HEAD => false,
            _ => return Err(Refusal::Method("GET, HEAD")),
        };
        self.sounds.answer(request, whole, id, file, note).await
    }
}

fn only_get(request: &Request<Incoming>) -> Result<(), Refusal> {
    if request.method() != Method::GET {
        return Err(Refusal::Method("GET"));
    }
    no_body(request)
}

/// Nothing here takes a body, and waiting for one could take forever.
pub(crate) fn no_body(request: &Request<Incoming>) -> Result<(), Refusal> {
    if request.body().is_end_stream() { Ok(()) } else { Err(Word::Invalid.into()) }
}

fn question(id: &str, query: Option<&str>) -> Result<Question, Word> {
    let known = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_';
    if id.len() != 11 || !id.bytes().all(known) {
        return Err(Word::Invalid);
    }
    let [title, artist, length] = &parameters(query, &["title", "artist", "durationMs"])?[..] else { return Err(Word::Invalid) };
    let duration_ms = match length {
        None => None,
        Some(length) if length.bytes().all(|byte| byte.is_ascii_digit()) => Some(length.parse().map_err(|_| Word::Invalid)?),
        Some(_) => return Err(Word::Invalid),
    };
    let song = match (title, artist) {
        (Some(title), Some(artist)) => {
            let fits = |name: &str| !name.trim().is_empty() && name.chars().count() <= 300 && !name.contains(char::is_control);
            if !fits(title) || !fits(artist) || duration_ms == Some(0) {
                return Err(Word::Invalid);
            }
            Some(Song { video_id: id.into(), title: title.clone(), artist: artist.clone(), duration_ms })
        }
        // The length only helps to choose another upload
        (None, None) => None,
        _ => return Err(Word::Invalid),
    };
    Ok(Question { video_id: id.into(), song })
}

/// The values of these parameters, in the same order. Any other parameter, or one given twice, is wrong.
pub fn parameters(query: Option<&str>, names: &[&str]) -> Result<Vec<Option<String>>, Word> {
    let mut values = vec![None; names.len()];
    for pair in query.unwrap_or_default().split('&').filter(|pair| !pair.is_empty()) {
        let (name, value) = pair.split_once('=').ok_or(Word::Invalid)?;
        let place = names.iter().position(|known| *known == name).ok_or(Word::Invalid)?;
        if values[place].replace(decode(value).ok_or(Word::Invalid)?).is_some() {
            return Err(Word::Invalid);
        }
    }
    Ok(values)
}

/// `Se%C3%B1or+X` is "Señor X".
fn decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        bytes.push(match byte {
            b'+' => b' ',
            b'%' => {
                let mut digit = || char::from(rest.next()?).to_digit(16);
                (digit()? * 16 + digit()?) as u8
            }
            other => other,
        });
    }
    String::from_utf8(bytes).ok()
}

pub fn json_answer(status: StatusCode, value: &Value) -> Response<Answer> {
    let mut answer = Response::new(Answer::Text(value.to_string().into()));
    *answer.status_mut() = status;
    let headers = answer.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    answer
}

pub fn refuse(refusal: &Refusal) -> Response<Answer> {
    let empty = |status| {
        let mut answer = Response::new(Answer::Text(Bytes::new()));
        *answer.status_mut() = status;
        answer
    };
    let (mut answer, extra) = match refusal {
        Refusal::Word(word) => {
            let (name, status, message) = word.describe();
            let status = StatusCode::from_u16(status).expect("these are HTTP's numbers");
            let extra = match status {
                StatusCode::UNAUTHORIZED => Some((header::WWW_AUTHENTICATE, "Bearer".into())),
                StatusCode::TOO_MANY_REQUESTS => Some((header::RETRY_AFTER, "5".into())),
                _ => None,
            };
            (json_answer(status, &json!({ "error": name, "message": message })), extra)
        }
        Refusal::NotFound => (empty(StatusCode::NOT_FOUND), None),
        Refusal::Method(allowed) => (empty(StatusCode::METHOD_NOT_ALLOWED), Some((header::ALLOW, allowed.to_string()))),
        Refusal::NoSuchPart(size) => (empty(StatusCode::RANGE_NOT_SATISFIABLE), Some((header::CONTENT_RANGE, format!("bytes */{size}")))),
    };
    if let Some((name, value)) = extra {
        answer.headers_mut().insert(name, value.parse().expect("it holds only plain letters"));
    }
    answer
}

/// What Linux says the program uses. Zero elsewhere.
fn memory() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let line = status.lines().find_map(|line| line.strip_prefix("VmRSS:"));
    line.and_then(|line| line.split_whitespace().next()?.parse::<u64>().ok()).unwrap_or(0) * 1024
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "abc-_fghijk";

    #[test]
    fn reads_a_question() {
        let song = |duration_ms| Song { video_id: ID.into(), title: "Señor & X".into(), artist: "A+B".into(), duration_ms };
        let asked = |query| question(ID, Some(query)).unwrap().song;
        assert_eq!(asked("title=Se%C3%B1or+%26%20X&artist=A%2BB"), Some(song(None)));
        assert_eq!(asked("durationMs=1000&artist=A%2bB&title=Se%c3%b1or%20%26+X"), Some(song(Some(1000))));
        assert_eq!(question(ID, None), question(ID, Some("durationMs=1000")));
    }

    #[test]
    fn refuses_a_question_put_wrongly() {
        for id in ["", "abcdefghij", "abcdefghijkl", "abcdefghij.", "abcdefghi%6A", "abcdefghié"] {
            assert_eq!(question(id, None), Err(Word::Invalid), "{id}");
        }
        for query in [
            "title=a", "artist=a", "title=&artist=a", "title=a&artist=+", "title=a&artist=b&title=c", "titel=a", "title",
            "title=%&artist=a", "title=%zz&artist=a", "title=%ff&artist=a", "title=%00&artist=a", "durationMs=-1",
            "durationMs=1.5", "durationMs=", "durationMs=99999999999", "title=a&artist=b&durationMs=0",
        ] {
            assert_eq!(question(ID, Some(query)), Err(Word::Invalid), "{query}");
        }
        assert!(question(ID, Some(&format!("title={}&artist=a", "a".repeat(301)))).is_err());
    }
}
