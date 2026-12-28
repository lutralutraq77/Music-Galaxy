//! What you type freely goes to Claude Code (K1 in docs/feature-6.md). Here a small script stands in for it: it writes down
//! what it was started with, and answers once there is a file with the answer.

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::Duration;

use galaxy_core::claude::{help, Helping, DESK};
use galaxy_core::store::Kept;
use galaxy_core::Sorry;
use serde_json::{json, Value};

use crate::made_up::*;

const SCRIPT: &str = r#"#!/bin/sh
here="$(dirname "$0")"
if [ "$1 $2" = "auth login" ]; then
    echo $$ > "$here/login"
    echo "Opening browser to sign in…"
    echo "https://claude.ai/oauth/authorize?made=up"
    read -r code
    if [ "$code" = right ]; then echo '{"loggedIn":true}' > "$here/auth"; else echo "That code wasn't accepted."; exit 1; fi
    exit
fi
if [ "$1" = auth ]; then echo look >> "$here/looks"; cat "$here/auth"; exit; fi
cat > "$here/asked"
printf '%s\n' "$@" > "$here/args"
env > "$here/env"
ls -A > "$here/room"
for last; do :; done
cp "$last" "$here/copy"
echo $$ > "$here/pid"
mv "$here/copy" "$here/tools"
while [ ! -f "$here/answer" ]; do sleep 0.02; done
cat "$here/answer"
"#;

struct Talk {
    app: App,
    _kept: Folder,
    /// Where the script is, and what it writes down
    script: Folder,
    helping: Option<Helping>,
}

impl Talk {
    async fn new(on: bool, signed_in: bool) -> Talk {
        let (kept, script) = (Folder::new(), Folder::new());
        std::fs::create_dir_all(&script.0).unwrap();
        let app = core(&YouTube::default(), &Music::default(), &kept.0).await;
        let program = script.0.join("claude");
        std::fs::write(&program, SCRIPT).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut talk = Talk { app, _kept: kept, script, helping: None };
        talk.signed_in(signed_in);
        talk.switch(on);
        talk.helping = Some(help(talk.app.agents.clone(), Some(program)).await.unwrap());
        talk
    }

    fn signed_in(&self, yes: bool) {
        std::fs::write(self.file("auth"), json!({ "loggedIn": yes }).to_string()).unwrap();
    }

    fn switch(&self, on: bool) {
        self.app.keep(Kept { choices: [("claude".into(), on)].into(), ..Kept::default() }).unwrap();
    }

    fn file(&self, name: &str) -> PathBuf {
        self.script.0.join(name)
    }

    /// What the script wrote down, as soon as it did.
    async fn wrote(&self, name: &str) -> String {
        for _ in 0..500 {
            if let Ok(text) = std::fs::read_to_string(self.file(name)) {
                return text;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("it never wrote {name}");
    }

    async fn ask(&self, ask: Value) -> Result<Value, Sorry> {
        self.app.agents.claude.ask(serde_json::from_value(ask).unwrap()).await
    }

    async fn say(&self, words: &str) -> u64 {
        assert_eq!(self.ask(json!({ "do": "state" })).await.unwrap()["state"], "ready");
        let talk = json!([{ "role": "user", "content": "hello" }, { "role": "assistant", "content": "Hi." }, { "role": "user", "content": words }]);
        let said = self.ask(json!({ "do": "say", "brief": "Be brief.", "talk": talk, "tools": [{ "name": "control" }] })).await;
        said.unwrap().as_u64().unwrap()
    }

    async fn follow(&self, turn: u64) -> Value {
        self.ask(json!({ "do": "follow", "turn": turn })).await.unwrap()
    }

    async fn is_gone(&self) -> bool {
        let pid = self.wrote("pid").await;
        for _ in 0..1000 {
            // One that has ended is still listed until somebody asks how it went
            if std::fs::read_to_string(format!("/proc/{}/stat", pid.trim())).map_or(true, |about| about.contains(") Z ")) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }
}

/// Uses the tools as Claude Code would, with what it was given for that.
async fn at_the_door(tools: &str, method: &str, params: Value) -> (u16, Value) {
    let tools: Value = serde_json::from_str(tools).unwrap();
    let galaxy = &tools["mcpServers"]["galaxy"];
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string();
    let length = body.len().to_string();
    let headers = [("Content-Type", "application/json"), ("Content-Length", length.as_str()), ("Authorization", galaxy["headers"]["Authorization"].as_str().unwrap())];
    let got = send("POST", galaxy["url"].as_str().unwrap(), &headers, body.as_bytes()).await;
    (got.status, serde_json::from_slice(&got.body).unwrap_or_default())
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_code_gets_the_words_and_the_pages_tools_until_it_has_answered() {
    std::env::set_var("ANTHROPIC_API_KEY", "somebody-elses");
    let talk = Talk::new(true, true).await;
    let turn = talk.say("something sad").await;
    let tools = talk.wrote("tools").await;
    assert_eq!(talk.wrote("asked").await, "Conversation so far:\n\n<user>\nhello\n</user>\n<assistant>\nHi.\n</assistant>\n\nReply to the user's latest message:\nsomething sad");
    assert!(talk.wrote("args").await.contains("Be brief.") && !talk.wrote("env").await.contains("somebody-elses"));
    // It works in an empty folder, and what it may use isn't among its arguments
    assert_eq!(talk.wrote("room").await, "");
    let key = serde_json::from_str::<Value>(&tools).unwrap()["mcpServers"]["galaxy"]["headers"]["Authorization"].as_str().unwrap().replace("Bearer ", "");
    assert!(!talk.wrote("args").await.contains(&key));
    // Other agents stay shut out, and this one gets in
    assert!(!talk.app.agents.is_on());
    assert_eq!(at_the_door(&tools.replace(&key, "mg_another"), "tools/list", json!({})).await.0, 404);
    assert_eq!(at_the_door(&tools, "tools/list", json!({})).await.1["result"]["tools"], json!([{ "name": "control" }]));
    let page = async {
        let step = talk.follow(turn).await;
        assert_eq!((&step["calls"][0]["name"], &step["calls"][0]["input"], &step["end"]), (&json!("control"), &json!({ "action": "skip" }), &Value::Null));
        talk.ask(json!({ "do": "answer", "turn": turn, "id": step["calls"][0]["id"], "outcome": { "done": { "playing": "Poppy" } } })).await.unwrap();
    };
    let ((status, used), ()) = tokio::join!(at_the_door(&tools, "tools/call", json!({ "name": "control", "arguments": { "action": "skip" } })), page);
    assert_eq!((status, &used["result"]["content"][0]["text"]), (200, &json!("{\"playing\":\"Poppy\"}")));
    std::fs::write(talk.file("answer"), json!({ "subtype": "success", "is_error": false, "result": "Here’s Poppy." }).to_string()).unwrap();
    assert_eq!(talk.follow(turn).await, json!({ "calls": [], "end": { "reply": "Here’s Poppy." } }));
    assert_eq!(at_the_door(&tools, "tools/list", json!({})).await.0, 404);
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_is_started_before_it_is_switched_on() {
    let talk = Talk::new(false, true).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let state = talk.ask(json!({ "do": "state" })).await.unwrap();
    assert_eq!(state["on"], false);
    let say = json!({ "do": "say", "brief": "", "talk": [{ "role": "user", "content": "hello" }], "tools": [] });
    assert_eq!(talk.ask(say.clone()).await, Err(Sorry::NotNow));
    assert!(!talk.file("looks").exists());
    talk.switch(true);
    assert_eq!(talk.ask(json!({ "do": "state" })).await.unwrap(), json!({ "on": true, "state": "ready", "signIn": "claude auth login" }));
    let turn = talk.ask(say.clone()).await.unwrap().as_u64().unwrap();
    talk.wrote("pid").await;
    // Off means at once, also for what is on its way
    talk.switch(false);
    assert_eq!(talk.follow(turn).await["end"], json!({ "sorry": "notNow" }));
    assert!(talk.is_gone().await);
    assert_eq!(talk.ask(say).await, Err(Sorry::NotNow));
}

#[tokio::test(flavor = "multi_thread")]
async fn what_nobody_waits_for_any_more_ends() {
    let talk = Talk::new(true, true).await;
    let turn = talk.say("something sad").await;
    let tools = talk.wrote("tools").await;
    let (used, _) = tokio::join!(at_the_door(&tools, "tools/call", json!({ "name": "control" })), async {
        talk.follow(turn).await;
        talk.ask(json!({ "do": "stop", "turn": turn })).await.unwrap();
    });
    assert_eq!(used.1["result"]["isError"], true);
    assert!(talk.is_gone().await);
    // The next question gets its turn. Its page is closed without a word
    for name in ["tools", "pid"] {
        std::fs::remove_file(talk.file(name)).unwrap();
    }
    talk.say("something else").await;
    assert!(talk.is_gone().await);
}

#[tokio::test(flavor = "multi_thread")]
async fn claude_code_ends_with_the_app() {
    let mut talk = Talk::new(true, true).await;
    talk.say("something sad").await;
    let args = talk.wrote("args").await;
    let folder = PathBuf::from(args.lines().last().unwrap()).parent().unwrap().to_owned();
    assert!(folder.is_dir());
    talk.wrote("pid").await;
    talk.helping.take().unwrap().stop().await;
    assert!(!folder.exists());
    assert!(talk.is_gone().await);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_sign_in_is_told_and_noticed() {
    let talk = Talk::new(true, false).await;
    assert_eq!(talk.ask(json!({ "do": "state" })).await.unwrap()["state"], "signedOut");
    // Signing in is noticed without starting anything again
    talk.signed_in(true);
    for _ in 0..150 {
        if talk.ask(json!({ "do": "state" })).await.unwrap()["state"] == "ready" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let turn = talk.say("something sad").await;
    // The sign-in ran out since
    talk.signed_in(false);
    std::fs::write(talk.file("answer"), json!({ "subtype": "success", "is_error": true, "api_error_status": 401, "result": "Failed to authenticate." }).to_string()).unwrap();
    assert_eq!(talk.follow(turn).await["end"], json!({ "sorry": "signedOut" }));
    for _ in 0..100 {
        if talk.ask(json!({ "do": "state" })).await.unwrap()["state"] == "signedOut" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("it still says that it is signed in");
}

#[tokio::test(flavor = "multi_thread")]
async fn you_sign_in_on_the_page() {
    let talk = Talk::new(true, false).await;
    let code = |code: &str| talk.ask(json!({ "do": "code", "code": code }));
    let start = || talk.ask(json!({ "do": "signIn" }));
    assert_eq!(talk.ask(json!({ "do": "state" })).await.unwrap()["state"], "signedOut");
    // Nothing waits for a code yet
    assert_eq!(code("right").await, Ok(json!(false)));
    assert_eq!(start().await, Ok(json!("https://claude.ai/oauth/authorize?made=up")));
    // More than one line would be typed into Claude Code as more than the code
    assert_eq!(code("right\nmore").await, Ok(json!(false)));
    assert_eq!(code("wrong").await, Ok(json!(false)));
    // After a wrong code it starts afresh
    assert!(start().await.is_ok());
    assert_eq!(code(" right ").await, Ok(json!(true)));
    assert_eq!(talk.ask(json!({ "do": "state" })).await.unwrap()["state"], "ready");
}

#[tokio::test(flavor = "multi_thread")]
async fn of_two_sign_ins_the_last_one_counts() {
    let talk = Talk::new(true, false).await;
    assert_eq!(talk.ask(json!({ "do": "state" })).await.unwrap()["state"], "signedOut");
    let start = || talk.ask(json!({ "do": "signIn" }));
    let (first, second) = tokio::join!(biased; start(), start());
    assert_eq!((first, second.is_ok()), (Err(Sorry::NotNow), true));
    assert_eq!(talk.ask(json!({ "do": "code", "code": "right" })).await, Ok(json!(true)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_sign_in_ends_when_claude_is_switched_off() {
    let talk = Talk::new(true, false).await;
    assert!(talk.ask(json!({ "do": "signIn" })).await.is_ok());
    std::fs::rename(talk.file("login"), talk.file("pid")).unwrap();
    talk.switch(false);
    assert!(talk.is_gone().await);
    assert_eq!(talk.ask(json!({ "do": "signIn" })).await, Err(Sorry::NotNow));
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_helper_gets_work() {
    let talk = Talk::new(true, true).await;
    talk.say("something sad").await;
    let tools: Value = serde_json::from_str(&talk.wrote("tools").await).unwrap();
    let desk = tools["mcpServers"]["galaxy"]["url"].as_str().unwrap().replace("/mcp", DESK);
    let right = format!("Bearer {}", talk.app.agents.claude.key());
    let turn = tools["mcpServers"]["galaxy"]["headers"]["Authorization"].as_str().unwrap();
    let body = br#"{"do":"over","turn":99}"#;
    for (headers, status) in [(vec![("Authorization", right.as_str())], 200), (vec![], 401), (vec![("Authorization", turn)], 401), (vec![("Authorization", right.as_str()), ("Origin", "http://localhost:7412")], 403), (vec![("Authorization", right.as_str()), ("Host", "example.com")], 403)] {
        let headers: Vec<_> = headers.into_iter().chain([("Content-Length", "23")]).collect();
        assert_eq!(send("POST", &desk, &headers, body).await.status, status, "{headers:?}");
    }
}
