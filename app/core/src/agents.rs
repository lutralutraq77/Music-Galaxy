//! The door that other agents come in through (A3): an MCP server on this computer. It hands each request to the
//! open page, as the tools are there, and gives back what the page answers.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use engine_server::{json_answer, Answer};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::sync::{oneshot, watch, Notify};
use tokio::time::Instant;

use crate::claude::Desk;
use crate::store::{now, Shelf};
use crate::{listen, lock, Sorry};

/// Where the door is, on the page's own server or on the window's own port.
pub const DOOR: &str = "/mcp";
/// The largest request. A tool is asked for with a few words.
const LARGEST: usize = 256 * 1024;
const MOST_KEYS: usize = 20;
/// The page asks again after this, so that a dead connection is noticed.
const POLL: Duration = Duration::from_secs(25);
/// A page that asked this long ago may still come back.
const BETWEEN: Duration = Duration::from_secs(5);
/// Looking something up on a slow connection can take a while.
const PATIENCE: Duration = Duration::from_secs(60);

/// The version without a handshake: every request says all there is to know.
const NEWEST: &str = "2026-07-28";
/// With a handshake, the newest first.
const OLDER: [&str; 2] = ["2025-11-25", "2025-06-18"];
const VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";

const PARSE: i32 = -32700;
const NOT_A_REQUEST: i32 = -32600;
const NO_SUCH_METHOD: i32 = -32601;
const WRONG_INPUT: i32 = -32602;
const HEADERS_DIFFER: i32 = -32020;
const OTHER_VERSION: i32 = -32022;

const ABOUT: &str = "Music Galaxy is a music player around a map of artists. These tools do what a person can do in it, and the person sees and hears it happen. Act only on what they ask for. whats_playing and whats_on_screen say how things stand and change nothing.";
const CLOSED: &str = "Music Galaxy isn’t open. Ask the listener to open it, and try again.";

/// What is kept: whether the door is open, for whom, and the tools the page offered last.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    on: bool,
    keys: Vec<Key>,
    tools: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Key {
    name: String,
    /// The key's fingerprint. The key itself is shown once and not kept
    print: String,
    /// In seconds since 1970
    made: u64,
}

struct Held {
    kept: Kept,
    /// It couldn't be written, so the file is older than this
    ahead: bool,
}

/// What the settings show.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Door {
    pub on: bool,
    /// Another program has the window's port, so nobody can come in
    pub taken: bool,
    pub keys: Vec<Guest>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Guest {
    pub name: String,
    pub made: u64,
}

/// A key that was just made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NewKey {
    pub key: String,
    pub door: Door,
}

/// A tool that an agent wants used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Call {
    pub id: u64,
    pub name: String,
    pub input: Value,
}

/// What a page gets when it asks for work.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Work {
    pub on: bool,
    pub calls: Vec<Call>,
}

/// How it went: what the tool gave, or why not in plain words.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Done(Value),
    Sorry(String),
}

/// What the page asks or says, in one place for the window and the web.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Ask {
    Door,
    Switch { on: bool },
    Key { name: String },
    Remove { name: String },
    /// `tools` only the first time
    Work { page: String, tools: Option<Vec<Value>> },
    /// This page plays now, so what agents ask for goes there
    Front { page: String },
    Answer { id: u64, outcome: Outcome },
}

/// One open page.
struct Page {
    name: String,
    /// The one used last has the highest
    order: u64,
    asking: usize,
    seen: Instant,
    calls: VecDeque<Call>,
    bell: Arc<Notify>,
}

impl Page {
    fn is_open(&self) -> bool {
        self.asking > 0 || self.seen.elapsed() < BETWEEN
    }
}

#[derive(Default)]
struct State {
    last: u64,
    pages: Vec<Page>,
    running: HashMap<u64, oneshot::Sender<Outcome>>,
}

pub struct Agents {
    shelf: Shelf,
    kept: Mutex<Held>,
    state: Mutex<State>,
    on: watch::Sender<bool>,
    port: watch::Sender<Port>,
    /// Claude in the app comes in here too, with a key for one question
    pub claude: Desk,
}

/// The window's own port. The page has none.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Port {
    None,
    Shut,
    Open,
    Taken,
}

impl Agents {
    /// A damaged file means a closed door and no keys.
    pub(crate) fn new(folder: &Path, claude: Desk) -> Agents {
        let shelf = Shelf::new(folder, "agents.json");
        let kept: Kept = shelf.read().0;
        Agents { claude, on: watch::Sender::new(kept.on), port: watch::Sender::new(Port::None), kept: Mutex::new(Held { kept, ahead: false }), state: Mutex::default(), shelf }
    }

    pub fn is_on(&self) -> bool {
        self.look(|kept| kept.on)
    }

    /// The app may be open twice. A key taken back in one window must not work in the other, so the file counts.
    fn look<T>(&self, look: impl FnOnce(&Kept) -> T) -> T {
        let mut held = lock(&self.kept);
        self.refresh(&mut held);
        look(&held.kept)
    }

    fn refresh(&self, held: &mut Held) {
        if let Some(kept) = self.shelf.peek().filter(|_| !held.ahead) {
            held.kept = kept;
        }
    }

    pub async fn ask(&self, ask: Ask) -> Result<Value, Sorry> {
        Ok(match ask {
            Ask::Door => json!(self.door()),
            Ask::Switch { on } => {
                self.switch(on)?;
                if on {
                    self.port_opens().await;
                }
                json!(self.door())
            }
            Ask::Key { name } => json!(self.new_key(&name)?),
            Ask::Remove { name } => json!(self.remove_key(&name)?),
            Ask::Work { page, tools } => json!(self.attend(&page, tools).await),
            Ask::Front { page } => json!(self.front(&page)),
            Ask::Answer { id, outcome } => json!(self.answered(id, outcome)),
        })
    }

    fn door(&self) -> Door {
        let kept = self.look(Kept::clone);
        Door { on: kept.on, taken: kept.on && *self.port.borrow() == Port::Taken, keys: kept.keys.iter().map(|key| Guest { name: key.name.clone(), made: key.made }).collect() }
    }

    /// Whoever switched agents on wants to know whether they can come in.
    async fn port_opens(&self) {
        let mut port = self.port.subscribe();
        let _ = tokio::time::timeout(Duration::from_secs(1), port.wait_for(|port| *port != Port::Shut)).await;
    }

    fn switch(&self, on: bool) -> Result<(), Sorry> {
        // Closing works also when it can't be saved
        let kept = self.change(!on, |kept| kept.on = on);
        let on = self.is_on();
        self.on.send_replace(on);
        if !on {
            let mut state = lock(&self.state);
            state.running.clear();
            for page in &mut state.pages {
                page.calls.clear();
                page.bell.notify_one();
            }
        }
        kept
    }

    fn new_key(&self, name: &str) -> Result<NewKey, Sorry> {
        let name: String = name.trim().chars().filter(|letter| !letter.is_control()).take(40).collect();
        let name = if name.is_empty() { "Agent".into() } else { name };
        let key = format!("mg_{}", listen::secret().map_err(|_| Sorry::NotNow)?);
        if self.look(|kept| kept.keys.len()) >= MOST_KEYS {
            return Err(Sorry::NotNow);
        }
        self.change(false, |kept| {
            let taken = |name: &str| kept.keys.iter().any(|key| key.name == name);
            let free = std::iter::once(name.clone()).chain((2..).map(|number| format!("{name} {number}"))).find(|name| !taken(name));
            kept.keys.push(Key { name: free.expect("numbers don't run out"), print: print(&key), made: now() });
        })?;
        Ok(NewKey { key, door: self.door() })
    }

    fn remove_key(&self, name: &str) -> Result<Door, Sorry> {
        // It must not work any more, also when that can't be saved
        self.change(true, |kept| kept.keys.retain(|key| key.name != name)).map(|()| self.door())
    }

    /// `anyway`: it counts until the app is closed, also when it can't be saved.
    fn change(&self, anyway: bool, change: impl FnOnce(&mut Kept)) -> Result<(), Sorry> {
        let mut held = lock(&self.kept);
        self.refresh(&mut held);
        let mut new = held.kept.clone();
        change(&mut new);
        if new == held.kept && !held.ahead {
            return Ok(());
        }
        let written = self.shelf.write(&new).is_ok();
        if written || anyway {
            *held = Held { kept: new, ahead: !written };
        }
        if written { Ok(()) } else { Err(Sorry::NotSaved) }
    }

    /// What a page is to do next. Waits a while if there is nothing. `tools` is what it can do.
    async fn attend(&self, name: &str, tools: Option<Vec<Value>>) -> Work {
        if let Some(tools) = tools.filter(|tools| !tools.is_empty()) {
            // The same after a restart, so an agent gets the list also when no page is open
            let _ = self.change(true, |kept| kept.tools = tools);
        }
        let (bell, _asking) = self.sit_down(name);
        let end = Instant::now() + POLL;
        loop {
            let on = self.is_on();
            let calls: Vec<Call> = lock(&self.state).pages.iter_mut().filter(|page| page.name == name).flat_map(|page| page.calls.drain(..)).collect();
            if !on || !calls.is_empty() || tokio::time::timeout_at(end, bell.notified()).await.is_err() {
                return Work { on, calls };
            }
        }
    }

    fn sit_down(&self, name: &str) -> (Arc<Notify>, Asking<'_>) {
        let mut state = lock(&self.state);
        state.pages.retain(Page::is_open);
        if !state.pages.iter().any(|page| page.name == name) {
            state.last += 1;
            let order = state.last;
            state.pages.push(Page { name: name.into(), order, asking: 0, seen: Instant::now(), calls: VecDeque::new(), bell: Arc::default() });
        }
        let page = state.pages.iter_mut().find(|page| page.name == name).expect("it was just put there");
        page.asking += 1;
        (page.bell.clone(), Asking { agents: self, name: name.into() })
    }

    fn front(&self, name: &str) {
        // It may play before it asks for work
        let _ = self.sit_down(name);
        let mut state = lock(&self.state);
        state.last += 1;
        let last = state.last;
        if let Some(page) = state.pages.iter_mut().find(|page| page.name == name) {
            page.order = last;
        }
    }

    fn answered(&self, id: u64, outcome: Outcome) {
        if let Some(waiting) = lock(&self.state).running.remove(&id) {
            let _ = waiting.send(outcome);
        }
    }

    /// Has the page that played last use a tool.
    pub async fn call(&self, name: &str, input: Value) -> Outcome {
        let (tell, mut told) = oneshot::channel();
        let (id, page) = {
            let mut state = lock(&self.state);
            state.last += 1;
            let id = state.last;
            let Some(page) = state.pages.iter_mut().filter(|page| page.is_open()).max_by_key(|page| page.order) else { return Outcome::Sorry(CLOSED.into()) };
            page.calls.push_back(Call { id, name: name.into(), input });
            page.bell.notify_one();
            let page = page.name.clone();
            state.running.insert(id, tell);
            (id, page)
        };
        let _running = Running { agents: self, id };
        let end = Instant::now() + PATIENCE;
        loop {
            match tokio::time::timeout(Duration::from_secs(1), &mut told).await {
                Ok(Ok(outcome)) => return outcome,
                Ok(Err(_)) => return Outcome::Sorry("Agents were switched off in Music Galaxy.".into()),
                Err(_) if Instant::now() > end => return Outcome::Sorry("Music Galaxy took too long to answer.".into()),
                Err(_) if !lock(&self.state).pages.iter().any(|open| open.name == page && open.is_open()) => return Outcome::Sorry(CLOSED.into()),
                Err(_) => {}
            }
        }
    }

    /// For the window: a port of its own, open only as long as agents are switched on.
    pub async fn serve(self: Arc<Self>, port: u16) {
        let mut on = self.on.subscribe();
        loop {
            self.port.send_replace(Port::Shut);
            turned(&mut on, true).await;
            let agents = self.clone();
            let opened = || { self.port.send_replace(Port::Open); };
            let open = listen::serve(port, opened, move |request| {
                let agents = agents.clone();
                async move { if listen::from_here(&request) && request.uri().path() == DOOR { agents.answer(request).await } else { empty(StatusCode::NOT_FOUND) } }
            });
            tokio::select! {
                // Another program has the port. It may be gone later
                _ = open => {
                    self.port.send_replace(Port::Taken);
                    let _ = tokio::time::timeout(Duration::from_secs(5), turned(&mut on, false)).await;
                }
                () = turned(&mut on, false) => {}
            }
        }
    }

    /// A request at the door. Whoever calls this has made sure that it came to an address of this computer.
    pub async fn answer(&self, request: Request<Incoming>) -> Response<Answer> {
        // Claude's own key works also while nobody else may come in
        let turn = key_in(request.headers()).and_then(|key| self.claude.turn_of(key));
        if turn.is_none() && !self.is_on() {
            return empty(StatusCode::NOT_FOUND);
        }
        // A browser says which page asks. Only the app's own could be meant, and it has no need to
        let host = request.headers().get(header::HOST).and_then(|host| host.to_str().ok()).unwrap_or_default();
        if request.headers().get(header::ORIGIN).is_some_and(|origin| origin.as_bytes() != format!("http://{host}").as_bytes()) {
            return empty(StatusCode::FORBIDDEN);
        }
        if turn.is_none() && !self.knows(request.headers()) {
            let mut answer = empty(StatusCode::UNAUTHORIZED);
            answer.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
            return answer;
        }
        if request.method() != Method::POST {
            let mut answer = empty(StatusCode::METHOD_NOT_ALLOWED);
            answer.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
            return answer;
        }
        let headers = request.headers().clone();
        if !text(&headers, "content-type").is_some_and(|kind| kind.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/json")) {
            return empty(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
        let Some(body) = listen::body(request.into_body(), LARGEST).await else { return empty(StatusCode::PAYLOAD_TOO_LARGE) };
        let Ok(message) = serde_json::from_slice::<Value>(&body) else {
            return refuse(StatusCode::BAD_REQUEST, &Value::Null, PARSE, "That isn't JSON.");
        };
        let id = message.get("id").cloned().unwrap_or_default();
        let Some(method) = message["method"].as_str().filter(|_| message["jsonrpc"] == "2.0") else {
            return refuse(StatusCode::BAD_REQUEST, &Value::Null, NOT_A_REQUEST, "One JSON-RPC 2.0 request at a time.");
        };
        if message.get("id").is_none() {
            // Something to know, not to answer
            return empty(StatusCode::ACCEPTED);
        }
        if !id.is_string() && !id.is_number() {
            return refuse(StatusCode::BAD_REQUEST, &Value::Null, NOT_A_REQUEST, "The id has to be a text or a number.");
        }
        let nothing = Map::new();
        let params = message["params"].as_object().unwrap_or(&nothing);
        let said = text(&headers, "mcp-protocol-version");
        if params.get("_meta").is_some_and(|meta| meta.get(VERSION).is_some()) || said.is_some_and(|version| version > OLDER[0]) {
            self.answer_newer(turn, &id, method, params, &headers).await
        } else {
            self.answer_older(turn, &id, method, params, said).await
        }
    }

    async fn answer_newer(&self, turn: Option<u64>, id: &Value, method: &str, params: &Map<String, Value>, headers: &HeaderMap) -> Response<Answer> {
        let bad = |code, why: &str| refuse(StatusCode::BAD_REQUEST, id, code, why);
        let meta = params.get("_meta").unwrap_or(&Value::Null);
        let (Some(version), true) = (meta[VERSION].as_str(), meta[CAPABILITIES].is_object()) else {
            return bad(WRONG_INPUT, &format!("_meta has to have {VERSION} and {CAPABILITIES}."));
        };
        if text(headers, "mcp-protocol-version") != Some(version) {
            return bad(HEADERS_DIFFER, "The header MCP-Protocol-Version has to be there and equal the version in _meta.");
        }
        if version != NEWEST {
            let mut error = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": OTHER_VERSION, "message": "That version of MCP isn't spoken here." } });
            error["error"]["data"] = json!({ "requested": version, "supported": versions() });
            return json_answer(StatusCode::BAD_REQUEST, &error);
        }
        if text(headers, "mcp-method") != Some(method) {
            return bad(HEADERS_DIFFER, "The header Mcp-Method has to be there and equal the method.");
        }
        let mut result = match method {
            "server/discover" => json!({ "supportedVersions": versions(), "capabilities": { "tools": {} }, "instructions": ABOUT, "ttlMs": 0, "cacheScope": "private" }),
            "tools/list" => json!({ "tools": self.tools(turn), "ttlMs": 0, "cacheScope": "private" }),
            "tools/call" => {
                if text(headers, "mcp-name").and_then(plain_name).as_deref() != params.get("name").and_then(Value::as_str) {
                    return bad(HEADERS_DIFFER, "The header Mcp-Name has to be there and equal the tool's name.");
                }
                match self.use_tool(turn, params).await {
                    Ok(result) => result,
                    Err(why) => return refuse(StatusCode::OK, id, WRONG_INPUT, &why),
                }
            }
            _ => return refuse(StatusCode::NOT_FOUND, id, NO_SUCH_METHOD, "There is no such method here."),
        };
        result["resultType"] = "complete".into();
        result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": this_app() });
        give(id, &result)
    }

    async fn answer_older(&self, turn: Option<u64>, id: &Value, method: &str, params: &Map<String, Value>, said: Option<&str>) -> Response<Answer> {
        if method != "initialize" && said.is_some_and(|version| !OLDER.contains(&version)) {
            return refuse(StatusCode::BAD_REQUEST, id, NOT_A_REQUEST, "That version of MCP isn't spoken here.");
        }
        match method {
            "initialize" => {
                let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
                let version = OLDER.into_iter().find(|version| *version == asked).unwrap_or(OLDER[0]);
                give(id, &json!({ "protocolVersion": version, "capabilities": { "tools": {} }, "serverInfo": this_app(), "instructions": ABOUT }))
            }
            "ping" => give(id, &json!({})),
            "tools/list" => give(id, &json!({ "tools": self.tools(turn) })),
            "tools/call" => match self.use_tool(turn, params).await {
                Ok(result) => give(id, &result),
                Err(why) => refuse(StatusCode::OK, id, WRONG_INPUT, &why),
            },
            _ => refuse(StatusCode::OK, id, NO_SUCH_METHOD, "There is no such method here."),
        }
    }

    fn tools(&self, turn: Option<u64>) -> Vec<Value> {
        turn.map_or_else(|| self.look(|kept| kept.tools.clone()), |turn| self.claude.tools(turn))
    }

    async fn use_tool(&self, turn: Option<u64>, params: &Map<String, Value>) -> Result<Value, String> {
        let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
        if !self.tools(turn).iter().any(|tool| tool["name"] == name) {
            return Err(format!("There is no tool called {name:?}."));
        }
        let input = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
        if !input.is_object() {
            return Err("The arguments have to be an object.".into());
        }
        let outcome = match turn {
            Some(turn) => self.claude.call(turn, name, input).await,
            None => self.call(name, input).await,
        };
        let (words, wrong) = match outcome {
            Outcome::Done(value) => (value.to_string(), false),
            Outcome::Sorry(why) => (why, true),
        };
        Ok(json!({ "content": [{ "type": "text", "text": words }], "isError": wrong }))
    }

    fn knows(&self, headers: &HeaderMap) -> bool {
        let Some(print) = key_in(headers).map(print) else { return false };
        self.look(|kept| kept.keys.iter().any(|known| known.print == print))
    }
}

async fn turned(on: &mut watch::Receiver<bool>, to: bool) {
    // It can't fail: whoever waits here holds the other end
    let _ = on.wait_for(|on| *on == to).await.map(|_| ());
}

/// A page waiting for work. When the page is closed, its question ends, and so does this.
struct Asking<'a> {
    agents: &'a Agents,
    name: String,
}

impl Drop for Asking<'_> {
    fn drop(&mut self) {
        if let Some(page) = lock(&self.agents.state).pages.iter_mut().find(|page| page.name == self.name) {
            page.asking -= 1;
            page.seen = Instant::now();
        }
    }
}

/// A tool in use. Once nobody waits for it any more, a page that hasn't begun must not begin.
struct Running<'a> {
    agents: &'a Agents,
    id: u64,
}

impl Drop for Running<'_> {
    fn drop(&mut self) {
        let mut state = lock(&self.agents.state);
        state.running.remove(&self.id);
        for page in &mut state.pages {
            page.calls.retain(|call| call.id != self.id);
        }
    }
}

fn versions() -> Vec<&'static str> {
    std::iter::once(NEWEST).chain(OLDER).collect()
}

fn this_app() -> Value {
    json!({ "name": "music-galaxy", "title": "Music Galaxy", "version": env!("CARGO_PKG_VERSION") })
}

/// The keys have too much chance in them to be guessed from this.
pub(crate) fn print(key: &str) -> String {
    digest::digest(&digest::SHA256, key.as_bytes()).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn key_in(headers: &HeaderMap) -> Option<&str> {
    let (kind, key) = text(headers, "authorization")?.split_once(' ')?;
    kind.eq_ignore_ascii_case("bearer").then(|| key.trim())
}

fn text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok().map(str::trim)
}

/// A name as it stands in a header: as it is, or as `=?base64?...?=` when it has letters that a header can't hold.
fn plain_name(said: &str) -> Option<String> {
    let Some(hidden) = said.strip_prefix("=?base64?").and_then(|rest| rest.strip_suffix("?=")) else { return Some(said.into()) };
    let (mut bits, mut count, mut bytes) = (0_u32, 0, Vec::new());
    for letter in hidden.trim_end_matches('=').bytes() {
        let six = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        (bits, count) = ((bits << 6 | u32::from(six)) & 0xffff, count + 6);
        if count >= 8 {
            count -= 8;
            bytes.push((bits >> count & 0xff) as u8);
        }
    }
    String::from_utf8(bytes).ok()
}

fn give(id: &Value, result: &Value) -> Response<Answer> {
    json_answer(StatusCode::OK, &json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn refuse(status: StatusCode, id: &Value, code: i32, why: &str) -> Response<Answer> {
    json_answer(status, &json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": why } }))
}

fn empty(status: StatusCode) -> Response<Answer> {
    let mut answer = Response::new(Answer::Text(Bytes::new()));
    *answer.status_mut() = status;
    answer
}
