use std::sync::Arc;
use std::time::Duration;

use galaxy_core::agents::{Agents, Ask, Outcome};
use galaxy_core::Sorry;
use serde_json::{json, Value};

use crate::made_up::*;

const NEWEST: &str = "2026-07-28";

/// An app with its door on a port of its own, and nobody at home.
struct House {
    app: App,
    address: String,
    folder: Folder,
}

impl House {
    async fn new() -> House {
        let folder = Folder::new();
        let app = core(&YouTube::default(), &Music::default(), &folder.0).await;
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        tokio::spawn(app.agents.clone().serve(port));
        House { app, address: format!("http://127.0.0.1:{port}/mcp"), folder }
    }

    /// Open, with a page that answers with what it was asked, except for `seek`.
    async fn open() -> (House, String) {
        let house = House::new().await;
        house.ask(json!({ "do": "switch", "on": true })).await;
        let key = house.ask(json!({ "do": "key", "name": "Claude" })).await["key"].as_str().unwrap().to_owned();
        page(house.app.agents.clone(), "one");
        for _ in 0..200 {
            let list = house.older(&key, "tools/list", json!({})).await;
            if list["result"]["tools"][0]["name"] == "control" {
                return (house, key);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the page's tools never came");
    }

    async fn ask(&self, ask: Value) -> Value {
        self.app.agents.ask(serde_json::from_value(ask).unwrap()).await.unwrap()
    }

    async fn post(&self, body: &str, headers: &[(&str, &str)]) -> Got {
        let length = body.len().to_string();
        let own = [("Content-Type", "application/json"), ("Content-Length", length.as_str())];
        let own = own.into_iter().filter(|(name, _)| !headers.iter().any(|(other, _)| other == name));
        for _ in 0..200 {
            if tokio::net::TcpStream::connect(self.address.trim_start_matches("http://").trim_end_matches("/mcp")).await.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        send("POST", &self.address, &own.chain(headers.iter().copied()).collect::<Vec<_>>(), body.as_bytes()).await
    }

    async fn older(&self, key: &str, method: &str, params: Value) -> Value {
        let got = self.post(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string(), &[("Authorization", &format!("Bearer {key}"))]).await;
        serde_json::from_slice(&got.body).unwrap()
    }

    /// As the newest agents ask, with these headers instead of the right ones.
    async fn newer(&self, key: &str, method: &str, mut params: Value, other: &[(&str, &str)]) -> (u16, Value) {
        if params.get("_meta").is_none() {
            params["_meta"] = json!({ "io.modelcontextprotocol/protocolVersion": NEWEST, "io.modelcontextprotocol/clientCapabilities": {} });
        }
        let name = params["name"].as_str().unwrap_or_default().to_owned();
        let key = format!("Bearer {key}");
        let right = [("Authorization", key.as_str()), ("MCP-Protocol-Version", NEWEST), ("Mcp-Method", method), ("Mcp-Name", &name)];
        let headers: Vec<_> = right.into_iter().filter(|(name, _)| !other.iter().any(|(changed, _)| changed == name)).chain(other.iter().copied()).filter(|(_, value)| !value.is_empty()).collect();
        let got = self.post(&json!({ "jsonrpc": "2.0", "id": "a", "method": method, "params": params }).to_string(), &headers).await;
        (got.status, serde_json::from_slice(&got.body).unwrap_or_default())
    }
}

fn page(agents: Arc<Agents>, name: &'static str) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let tools = json!([{ "name": "control", "inputSchema": { "type": "object" } }, { "name": "seek", "inputSchema": { "type": "object" } }, { "name": "slow", "inputSchema": { "type": "object" } }]);
        let mut tools = Some(tools.as_array().unwrap().clone());
        loop {
            let work = agents.ask(Ask::Work { page: name.into(), tools: tools.take() }).await.unwrap();
            for call in work["calls"].as_array().unwrap() {
                let outcome = match call["name"].as_str().unwrap() {
                    "seek" => Outcome::Sorry("Nothing is playing yet.".into()),
                    "slow" => continue,
                    _ => Outcome::Done(json!({ "page": name, "input": call["input"] })),
                };
                agents.ask(Ask::Answer { id: call["id"].as_u64().unwrap(), outcome }).await.unwrap();
            }
            if work["on"] == false {
                return;
            }
        }
    })
}

fn code(answer: &Value) -> i64 {
    answer["error"]["code"].as_i64().unwrap_or_else(|| panic!("no error: {answer}"))
}

/// E1
#[tokio::test]
async fn the_door_is_shut_until_it_is_opened_and_one_switch_shuts_it_again() {
    let house = House::new().await;
    assert!(!house.app.start().agents);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let port = house.address.trim_start_matches("http://").trim_end_matches("/mcp").to_owned();
    assert!(tokio::net::TcpStream::connect(&port).await.is_err());
    let (house, key) = House::open().await;
    let port = house.address.trim_start_matches("http://").trim_end_matches("/mcp").to_owned();
    // Somebody is waiting for a slow tool just then
    let slow = async { house.older(&key, "tools/call", json!({ "name": "slow" })).await };
    let shut = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        house.ask(json!({ "do": "switch", "on": false })).await
    };
    let (slow, _) = tokio::join!(slow, shut);
    assert_eq!(slow["result"]["isError"], true);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(tokio::net::TcpStream::connect(&port).await.is_err());
}

/// E2
#[tokio::test]
async fn only_this_computer_with_a_key_gets_in() {
    let (house, key) = House::open().await;
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string();
    let right = format!("Bearer {key}");
    assert_eq!(house.post(&list, &[("Authorization", &right)]).await.status, 200);
    let without = house.post(&list, &[]).await;
    assert_eq!((without.status, without.header("WWW-Authenticate"), without.body.len()), (401, Some("Bearer"), 0));
    for wrong in ["Bearer ", "Bearer mg_", &key, &format!("Bearer {}", &key[..key.len() - 1]), &format!("Basic {key}")] {
        assert_eq!(house.post(&list, &[("Authorization", wrong)]).await.status, 401, "{wrong}");
    }
    for page in ["https://example.com", "http://localhost:7412", "null"] {
        assert_eq!(house.post(&list, &[("Authorization", &right), ("Origin", page)]).await.status, 403, "{page}");
    }
    // A page that gives its own name this computer's number
    assert_eq!(house.post(&list, &[("Authorization", &right), ("Host", "example.com")]).await.status, 404);
    let get = request("GET", &house.address, &[("Authorization", &right)]).await;
    assert_eq!((get.status, get.header("Allow")), (405, Some("POST")));
    assert_eq!(house.post(&list, &[("Authorization", &right), ("Content-Type", "text/plain")]).await.status, 415);
    assert_eq!(house.post(&"x".repeat(300_000), &[("Authorization", &right)]).await.status, 413);
}

/// E7
#[tokio::test]
async fn a_key_is_kept_only_as_a_fingerprint_and_can_be_taken_back() {
    let (house, key) = House::open().await;
    let second = house.ask(json!({ "do": "key", "name": " Claude " })).await;
    assert_eq!(second["door"]["keys"][1]["name"], "Claude 2");
    let kept = std::fs::read_to_string(house.folder.0.join("agents.json")).unwrap();
    assert!(!kept.contains(&key) && !kept.contains(second["key"].as_str().unwrap()));
    // Both the door and the keys are as before after a restart
    let again = core(&YouTube::default(), &Music::default(), &house.folder.0).await;
    assert!(again.start().agents);
    assert_eq!(again.agents.ask(Ask::Door).await.unwrap(), house.ask(json!({ "do": "door" })).await);
    house.ask(json!({ "do": "remove", "name": "Claude" })).await;
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }).to_string();
    assert_eq!(house.post(&ping, &[("Authorization", &format!("Bearer {key}"))]).await.status, 401);
    assert_eq!(house.post(&ping, &[("Authorization", &format!("Bearer {}", second["key"].as_str().unwrap()))]).await.status, 200);
    for _ in 0..19 {
        house.ask(json!({ "do": "key", "name": "" })).await;
    }
    assert_eq!(house.app.agents.ask(Ask::Key { name: "One too many".into() }).await, Err(Sorry::NotNow));
}

/// E3, for agents that shake hands first
#[tokio::test]
async fn older_agents_are_understood() {
    let (house, key) = House::open().await;
    for (asked, given) in [("2025-11-25", "2025-11-25"), ("2025-06-18", "2025-06-18"), ("2024-11-05", "2025-11-25")] {
        let hello = house.older(&key, "initialize", json!({ "protocolVersion": asked, "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } })).await;
        assert_eq!((&hello["result"]["protocolVersion"], &hello["result"]["serverInfo"]["name"]), (&json!(given), &json!("music-galaxy")));
    }
    let known = format!("Bearer {key}");
    let told = house.post(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string(), &[("Authorization", &known)]).await;
    assert_eq!((told.status, told.body.len()), (202, 0));
    assert_eq!(house.older(&key, "ping", json!({})).await["result"], json!({}));
    let done = house.older(&key, "tools/call", json!({ "name": "control", "arguments": { "action": "skip" } })).await;
    assert_eq!(done["result"]["isError"], false);
    assert_eq!(serde_json::from_str::<Value>(done["result"]["content"][0]["text"].as_str().unwrap()).unwrap(), json!({ "page": "one", "input": { "action": "skip" } }));
    let not = house.older(&key, "tools/call", json!({ "name": "seek" })).await;
    assert_eq!(not["result"], json!({ "content": [{ "type": "text", "text": "Nothing is playing yet." }], "isError": true }));
    assert_eq!(code(&house.older(&key, "tools/call", json!({ "name": "constructor" })).await), -32602);
    assert_eq!(code(&house.older(&key, "tools/call", json!({ "name": "control", "arguments": [] })).await), -32602);
    assert_eq!(code(&house.older(&key, "resources/list", json!({})).await), -32601);
    for (wrong, why) in [("{", -32700), ("[]", -32600), ("7", -32600), (r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#, -32600), (r#"{"id":1,"method":"ping"}"#, -32600)] {
        let got = house.post(wrong, &[("Authorization", &known)]).await;
        assert_eq!((got.status, code(&serde_json::from_slice(&got.body).unwrap())), (400, why), "{wrong}");
    }
    assert_eq!(house.post(&json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }).to_string(), &[("Authorization", &known), ("MCP-Protocol-Version", "1999-01-01")]).await.status, 400);
}

/// E3, for agents that say all there is to know every time
#[tokio::test]
async fn the_newest_agents_are_understood() {
    let (house, key) = House::open().await;
    let (status, found) = house.newer(&key, "server/discover", json!({}), &[]).await;
    assert_eq!((status, &found["result"]["supportedVersions"], &found["result"]["resultType"]), (200, &json!([NEWEST, "2025-11-25", "2025-06-18"]), &json!("complete")));
    let (_, list) = house.newer(&key, "tools/list", json!({}), &[]).await;
    assert_eq!((list["result"]["tools"].as_array().unwrap().len(), &list["result"]["ttlMs"], &list["result"]["cacheScope"]), (3, &json!(0), &json!("private")));
    let tool = json!({ "name": "control", "arguments": {} });
    // The name may come in a form that fits every header
    for name in ["control", "=?base64?Y29udHJvbA==?="] {
        assert_eq!(house.newer(&key, "tools/call", tool.clone(), &[("Mcp-Name", name)]).await.1["result"]["isError"], false, "{name}");
    }
    for wrong in [("Mcp-Name", "seek"), ("Mcp-Name", ""), ("Mcp-Name", "=?base64?*?="), ("Mcp-Method", "tools/list"), ("Mcp-Method", ""), ("MCP-Protocol-Version", "2025-11-25"), ("MCP-Protocol-Version", "")] {
        let (status, answer) = house.newer(&key, "tools/call", tool.clone(), &[wrong]).await;
        assert_eq!((status, code(&answer)), (400, -32020), "{wrong:?}");
    }
    let (status, answer) = house.newer(&key, "tools/list", json!({ "_meta": {} }), &[]).await;
    assert_eq!((status, code(&answer)), (400, -32602));
    let later = json!({ "_meta": { "io.modelcontextprotocol/protocolVersion": "2030-01-01", "io.modelcontextprotocol/clientCapabilities": {} } });
    let (status, answer) = house.newer(&key, "tools/list", later, &[("MCP-Protocol-Version", "2030-01-01")]).await;
    assert_eq!((status, code(&answer), &answer["error"]["data"]["requested"]), (400, -32022, &json!("2030-01-01")));
    let (status, answer) = house.newer(&key, "resources/list", json!({}), &[]).await;
    assert_eq!((status, code(&answer)), (404, -32601));
}

/// E4
#[tokio::test(start_paused = true)]
async fn without_a_page_the_agent_is_told_so_and_the_page_that_plays_gets_the_work() {
    let folder = Folder::new();
    let app = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let agents = app.agents.clone();
    agents.ask(Ask::Switch { on: true }).await.unwrap();
    let (one, two) = (page(agents.clone(), "one"), page(agents.clone(), "two"));
    tokio::time::sleep(Duration::from_millis(10)).await;
    let call = |name: &'static str| {
        let agents = agents.clone();
        async move { agents.call(name, json!({})).await }
    };
    assert_eq!(call("control").await, Outcome::Done(json!({ "page": "two", "input": {} })));
    agents.ask(Ask::Front { page: "one".into() }).await.unwrap();
    assert_eq!(call("control").await, Outcome::Done(json!({ "page": "one", "input": {} })));
    // It is closed: the other one takes over once it has been away for a moment
    one.abort();
    tokio::time::sleep(Duration::from_millis(5500)).await;
    assert_eq!(call("control").await, Outcome::Done(json!({ "page": "two", "input": {} })));
    let start = tokio::time::Instant::now();
    assert_eq!(call("slow").await, Outcome::Sorry("Music Galaxy took too long to answer.".into()));
    assert!(start.elapsed() < Duration::from_secs(63));
    two.abort();
    tokio::time::sleep(Duration::from_millis(5500)).await;
    let Outcome::Sorry(why) = call("control").await else { panic!("nobody was there") };
    assert!(why.contains("isn’t open"), "{why}");
}

/// E1 and E7 when the app is open twice
#[tokio::test]
async fn what_one_window_shuts_is_shut_in_the_other() {
    let (house, key) = House::open().await;
    let other = core(&YouTube::default(), &Music::default(), &house.folder.0).await;
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }).to_string();
    let bearer = format!("Bearer {key}");
    let status = || async { house.post(&list, &[("Authorization", bearer.as_str())]).await.status };
    let second = house.ask(json!({ "do": "key", "name": "Second" })).await;
    other.agents.ask(Ask::Remove { name: "Claude".into() }).await.unwrap();
    assert_eq!(status().await, 401);
    let still = house.post(&list, &[("Authorization", &format!("Bearer {}", second["key"].as_str().unwrap()))]).await;
    assert_eq!(still.status, 200, "the other window knew nothing of this key, and must not lose it");
    other.agents.ask(Ask::Switch { on: false }).await.unwrap();
    assert_eq!(status().await, 404);
}

#[tokio::test]
async fn shutting_out_works_and_new_tools_count_when_nothing_can_be_saved() {
    let (house, key) = House::open().await;
    // A folder stands where the new file should be
    std::fs::create_dir_all(house.folder.0.join("agents.new/x")).unwrap();
    house.ask(json!({ "do": "front", "page": "new" })).await;
    let agents = house.app.agents.clone();
    let tools = vec![json!({ "name": "newest", "inputSchema": { "type": "object" } })];
    let page = tokio::spawn(async move { agents.ask(Ask::Work { page: "new".into(), tools: Some(tools) }).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(house.older(&key, "tools/list", json!({})).await["result"]["tools"][0]["name"], "newest");
    assert_eq!(house.app.agents.ask(Ask::Remove { name: "Claude".into() }).await, Err(Sorry::NotSaved));
    assert_eq!(house.post("{}", &[("Authorization", &format!("Bearer {key}"))]).await.status, 401);
    assert_eq!(house.app.agents.ask(Ask::Switch { on: false }).await, Err(Sorry::NotSaved));
    assert!(!house.app.start().agents);
    page.abort();
}

#[tokio::test]
async fn one_is_told_when_another_program_has_the_port() {
    let folder = Folder::new();
    let app = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let theirs = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    tokio::spawn(app.agents.clone().serve(theirs.local_addr().unwrap().port()));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let door = app.agents.ask(Ask::Switch { on: true }).await.unwrap();
    assert_eq!((&door["on"], &door["taken"]), (&json!(true), &json!(true)));
    let house = House::new().await;
    assert_eq!(house.ask(json!({ "do": "switch", "on": true })).await["taken"], false);
}
