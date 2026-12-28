//! Music Galaxy for a browser on the same computer: gives out the screens, and answers them as the window does.

use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::Arc;

use engine_server::{json_answer, Answer, Source};
use galaxy_core::agents::{Ask, DOOR};
use galaxy_core::albums::{Sought, Wanted};
use galaxy_core::claude::{self, DESK};
use galaxy_core::downloads::Wish;
use galaxy_core::listen::{body, from_here};
use galaxy_core::musicbrainz::Library;
use galaxy_core::songs::{Catalogue, Track, Who};
use galaxy_core::speech::Spoken;
use galaxy_core::store::{Artist, Kept};
use galaxy_core::{map, Core, Heard, Sorry, SOUND};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::rand::{SecureRandom, SystemRandom};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpListener;

/// The largest question: all clusters somebody can keep, as full as they can be, fit in it twice.
const LARGEST: usize = 4 * 1024 * 1024;

pub struct Site<S, C, L> {
    pub core: Core<S, C, L>,
    /// Holds `ui` and `map`
    pub files: PathBuf,
}

impl<S: Source, C: Catalogue, L: Library> Site<S, C, L> {
    /// Answers for as long as the program runs.
    pub async fn serve(self: Arc<Self>, listener: TcpListener) {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                continue;
            };
            let site = self.clone();
            tokio::spawn(async move {
                let service = service_fn(|request| {
                    let site = site.clone();
                    async move { Ok::<_, Infallible>(site.answer(request).await) }
                });
                // An error here is only a browser that hangs up
                let _ = http1::Builder::new().timer(TokioTimer::new()).serve_connection(TokioIo::new(stream), service).await;
            });
        }
    }

    async fn answer(&self, request: Request<Incoming>) -> Response<Answer> {
        let mut response = if from_here(&request) { self.give(request).await } else { status(StatusCode::FORBIDDEN) };
        let headers = response.headers_mut();
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        // No other page may show or load any of this
        headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
        response
    }

    async fn give(&self, request: Request<Incoming>) -> Response<Answer> {
        let path = request.uri().path().to_owned();
        if path == DOOR {
            return self.core.agents.answer(request).await;
        }
        if path == DESK {
            return self.core.agents.claude.answer(request).await;
        }
        if let Some(question) = path.strip_prefix("/api/") {
            return self.api(question, request).await;
        }
        if let Some(sound) = path.strip_prefix(SOUND).filter(|rest| rest.starts_with('/')) {
            return self.core.sound(sound, &request).await;
        }
        if !matches!(*request.method(), Method::GET | Method::HEAD) {
            return status(StatusCode::METHOD_NOT_ALLOWED);
        }
        if let Some(album) = path.strip_prefix("/map/cover/") {
            return match self.core.cover(album).await {
                Some((picture, kind)) => whole(picture, kind),
                None => status(StatusCode::NOT_FOUND),
            };
        }
        if let Some(name) = path.strip_prefix("/map/face/") {
            return match self.core.face_picture(name) {
                Some((picture, kind)) => {
                    let mut answer = whole(picture, kind);
                    // Another picture has another name, so a browser may keep this one
                    answer.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable"));
                    answer
                }
                None => status(StatusCode::NOT_FOUND),
            };
        }
        match path.as_str() {
            "/health" => status(StatusCode::OK),
            "/" | "/index.html" => self.page(request.uri().query() == Some("speed-test")).await,
            path => {
                let (folder, name) = path.strip_prefix("/map/").map_or(("ui", path), |name| ("map", name));
                let Some((file, kind)) = map::file(&self.files.join(folder), name) else { return status(StatusCode::NOT_FOUND) };
                match tokio::fs::read(file).await {
                    Ok(bytes) => {
                        let mut answer = whole(bytes, kind);
                        // The files of one version belong together, and this computer is near enough to ask again
                        answer.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                        answer
                    }
                    Err(_) => status(StatusCode::NOT_FOUND),
                }
            }
        }
    }

    /// The screens, together with what was kept.
    async fn page(&self, speed_test: bool) -> Response<Answer> {
        let mut random = [0; 16];
        let (Ok(page), Ok(())) = (tokio::fs::read_to_string(self.files.join("ui/index.html")).await, SystemRandom::new().fill(&mut random)) else {
            return status(StatusCode::INTERNAL_SERVER_ERROR);
        };
        let mark: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        let mut start = json!(self.core.start());
        start["speedTest"] = speed_test.into();
        // Other accounts on this computer can open the page too, and it has no use for the key
        if let Some(key) = start.pointer_mut("/kept/server/key") {
            *key = "".into();
        }
        // "</script>" in a name would end the script
        let start = start.to_string().replace('<', "\\u003c");
        let page = page.replace("<script>", &format!("<script nonce=\"{mark}\">"));
        let page = page.replacen("<head>", &format!("<head>\n<script nonce=\"{mark}\">window.START = {start}; window.MAP_AT = 'map/';</script>"), 1);
        let mut answer = whole(page.into_bytes(), "text/html; charset=utf-8");
        let rules = format!(
            "default-src 'none'; script-src 'self' 'nonce-{mark}'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        );
        answer.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_str(&rules).expect("plain letters"));
        answer.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        answer
    }

    async fn api(&self, question: &str, request: Request<Incoming>) -> Response<Answer> {
        #[derive(Deserialize)]
        struct Songs {
            who: Who,
        }
        #[derive(Deserialize)]
        struct Find {
            track: Track,
        }
        #[derive(Deserialize)]
        struct Albums {
            wanted: Vec<Wanted>,
        }
        #[derive(Deserialize)]
        struct Album {
            wanted: Wanted,
        }
        #[derive(Deserialize)]
        struct Matching {
            sought: Sought,
        }
        #[derive(Deserialize)]
        struct Correct {
            sought: Sought,
            wrong: Vec<String>,
        }
        #[derive(Deserialize)]
        struct Keep {
            /// What the page had before the change
            before: Kept,
            kept: Kept,
        }
        #[derive(Deserialize)]
        struct Download {
            songs: Vec<Wish>,
        }
        #[derive(Deserialize)]
        struct RemoveDownloads {
            songs: Vec<Sought>,
        }
        #[derive(Deserialize)]
        struct Listened {
            song: Heard,
        }
        #[derive(Deserialize)]
        struct Similar {
            who: Artist,
        }
        #[derive(Deserialize)]
        struct OnMap {
            made: String,
            who: Vec<Artist>,
        }
        #[derive(Deserialize)]
        struct Words {
            spoken: Spoken,
        }
        #[derive(Deserialize)]
        struct GoBack {
            day: String,
        }
        #[derive(Deserialize)]
        struct Agents {
            ask: Ask,
        }
        #[derive(Deserialize)]
        struct Claude {
            ask: claude::Ask,
        }
        if request.method() != Method::POST {
            return status(StatusCode::METHOD_NOT_ALLOWED);
        }
        // A browser always says which page asks. Only this one may
        let host = request.headers().get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or_default();
        if request.headers().get(header::ORIGIN).is_none_or(|origin| origin.as_bytes() != format!("http://{host}").as_bytes()) {
            return status(StatusCode::FORBIDDEN);
        }
        let Some(asked) = body(request.into_body(), LARGEST).await else { return status(StatusCode::PAYLOAD_TOO_LARGE) };
        match question {
            "songs" => match read::<Songs>(&asked) {
                Some(asked) => reply(self.core.songs(&asked.who).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "face" => match read::<Songs>(&asked) {
                Some(asked) => reply(self.core.face(&asked.who).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "portraits" => match read(&asked) {
                Some(view) => reply(Ok(self.core.portraits(view).await)),
                None => status(StatusCode::BAD_REQUEST),
            },
            "find" => match read::<Find>(&asked) {
                Some(asked) => reply(self.core.find(&asked.track).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "albums" => match read::<Albums>(&asked) {
                Some(asked) => reply(self.core.albums(&asked.wanted).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "album" => match read::<Album>(&asked) {
                Some(asked) => reply(self.core.album(&asked.wanted).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "matching" => match read::<Matching>(&asked) {
                Some(asked) => reply(self.core.matching(&asked.sought).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "correct" => match read::<Correct>(&asked) {
                Some(asked) => reply(self.core.correct(&asked.sought, &asked.wrong).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "keep" => match read::<Keep>(&asked) {
                Some(asked) => reply(self.core.keep_changes(asked.before, asked.kept)),
                None => status(StatusCode::BAD_REQUEST),
            },
            "download" => match read::<Download>(&asked) {
                Some(asked) => reply(self.core.download(asked.songs)),
                None => status(StatusCode::BAD_REQUEST),
            },
            "downloads" => reply(Ok(self.core.downloads())),
            "remove_downloads" => match read::<RemoveDownloads>(&asked) {
                Some(asked) => reply(self.core.remove_downloads(&asked.songs)),
                None => status(StatusCode::BAD_REQUEST),
            },
            "agents" => match read::<Agents>(&asked) {
                Some(asked) => reply(self.core.agents.ask(asked.ask).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "claude" => match read::<Claude>(&asked) {
                Some(asked) => reply(self.core.agents.claude.ask(asked.ask).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "alike" => match read::<Similar>(&asked) {
                Some(asked) => reply(self.core.alike(&asked.who).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "on_map" => match read::<OnMap>(&asked) {
                Some(asked) => reply(self.core.on_map(&self.files.join("map"), &asked.made, &asked.who).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "can_hear" => reply(Ok(self.core.can_hear().await)),
            "words" => match read::<Words>(&asked) {
                Some(asked) => reply(self.core.words(&asked.spoken).await),
                None => status(StatusCode::BAD_REQUEST),
            },
            "days" => reply(Ok(self.core.days())),
            "go_back" => match read::<GoBack>(&asked) {
                Some(asked) => reply(self.core.go_back(&asked.day)),
                None => status(StatusCode::BAD_REQUEST),
            },
            "heard" => match read::<Listened>(&asked) {
                Some(asked) => reply(self.core.heard(asked.song)),
                None => status(StatusCode::BAD_REQUEST),
            },
            _ => status(StatusCode::NOT_FOUND),
        }
    }
}

fn read<T: DeserializeOwned>(asked: &[u8]) -> Option<T> {
    serde_json::from_slice(asked).ok()
}

/// What goes wrong is one word, as in the window.
fn reply<T: Serialize>(answer: Result<T, Sorry>) -> Response<Answer> {
    match answer {
        Ok(answer) => json_answer(StatusCode::OK, &json!(answer)),
        Err(sorry) => json_answer(StatusCode::CONFLICT, &json!(sorry)),
    }
}

fn whole(bytes: Vec<u8>, kind: &'static str) -> Response<Answer> {
    let mut answer = Response::new(Answer::Text(Bytes::from(bytes)));
    answer.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    answer
}

fn status(code: StatusCode) -> Response<Answer> {
    json_answer(code, &Value::Null)
}
