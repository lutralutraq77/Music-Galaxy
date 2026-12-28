//! What a browser gets, and what everybody else doesn't. Nothing here uses the internet.

#[allow(dead_code)]
#[path = "../../core/tests/core/made_up.rs"]
mod made_up;

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use galaxy_core::{Core, Place};
use galaxy_web::Site;
use made_up::*;
use serde_json::{json, Value};
use tokio::net::TcpListener;

/// The site's address, with the real screens and the real map.
async fn site(folder: &Folder) -> String {
    let files = std::env::temp_dir().join(format!("galaxy-web-{}", folder.0.file_name().unwrap().to_string_lossy()));
    let app = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").canonicalize().unwrap();
    std::fs::create_dir_all(&files).unwrap();
    #[cfg(unix)]
    for (name, real) in [("ui", app.join("ui")), ("map", app.join("../mockup/map"))] {
        let _ = std::os::unix::fs::symlink(real, files.join(name));
    }
    let music = Music { artists: vec![("1", "Poppy", page(&[track("Scary", "Poppy", "Negative Spaces")], &[]))], channels: HashMap::from([("Scary______", ("Poppy", "https://yt3.ggpht.com/poppy=s176"))]), ..Music::default() };
    let shop = Shop { faces: HashMap::from([("https://yt3.ggpht.com/poppy=s176", b"\xff\xd8\xff".to_vec())]), ..Shop::default() };
    let core = Core::new(YouTube::default(), music, shop, &folder.0, quick(), Place::Page).await.unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(Arc::new(Site { core, files }).serve(listener));
    address
}

async fn ask(site: &str, question: &str, what: Value) -> (u16, Value) {
    let got = post(site, question, &what.to_string(), Some(site)).await;
    (got.status, serde_json::from_slice(&got.body).unwrap())
}

async fn post(site: &str, question: &str, body: &str, origin: Option<&str>) -> Got {
    let length = body.len().to_string();
    let mut headers = vec![("Content-Length", length.as_str())];
    headers.extend(origin.map(|origin| ("Origin", origin)));
    send("POST", &format!("{site}/api/{question}"), &headers, body.as_bytes()).await
}

#[tokio::test]
async fn the_page_brings_what_was_kept_and_only_its_own_scripts_run() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let kept = json!({ "artists": [{ "name": "</script><script>alert(1)", "album": "", "mbid": null, "place": null }], "look": "dark", "server": null, "unchartedHidden": false });
    assert_eq!(ask(&site, "keep", json!({ "before": {}, "kept": kept })).await.0, 200);
    let got = get(&site, &[]).await;
    let page = String::from_utf8(got.body.clone()).unwrap();
    assert_eq!(got.status, 200);
    assert!(page.contains("\"look\":\"dark\"") && !page.contains("<script>alert"));
    let rules = got.header("Content-Security-Policy").unwrap();
    let mark = rules.split("'nonce-").nth(1).unwrap().split('\'').next().unwrap();
    assert!(!page.contains("<script>") && page.matches(&format!("nonce=\"{mark}\"")).count() >= 2);
    assert!(rules.starts_with("default-src 'none'") && !rules.contains("script-src 'self' 'unsafe") && !rules.contains("http"));
    // Everything it loads is there
    let loads: Vec<&str> = page.split("src=\"").skip(1).filter_map(|rest| rest.split('"').next()).filter(|name| name.ends_with(".js")).collect();
    assert!(loads.len() > 8 && loads.contains(&"sound.js"), "{loads:?}");
    for name in loads {
        let script = get(&format!("{site}/{name}"), &[]).await;
        assert_eq!((script.status, script.header("Content-Type")), (200, Some("text/javascript")), "{name}");
    }
    let again = get(&site, &[]).await;
    assert_ne!(again.header("Content-Security-Policy"), got.header("Content-Security-Policy"));
}

#[tokio::test]
async fn songs_are_found_and_their_sound_can_be_fetched_in_parts() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let (status, found) = ask(&site, "songs", json!({ "who": { "name": "Poppy", "albums": ["Negative Spaces"] } })).await;
    assert_eq!((status, &found["sure"]), (200, &json!(true)));
    let (status, playable) = ask(&site, "find", json!({ "track": found["songs"][0] })).await;
    assert_eq!(status, 200);
    let address = playable["address"].as_str().unwrap();
    assert!(address.starts_with("/sound/"));
    let part = get(&format!("{site}{address}"), &[("Range", "bytes=1000-1999")]).await;
    assert_eq!(part.status, 206, "{address} {}", part.head);
    assert_eq!(part.body, audio(1000, 2000));
    // Not without the secret in the address
    let mut wrong: Vec<&str> = address.split('/').collect();
    wrong[2] = "0123456789abcdef0123456789abcdef";
    assert_eq!(get(&format!("{site}{}", wrong.join("/")), &[]).await.status, 401);
    // What goes wrong is one word
    assert_eq!(ask(&site, "songs", json!({ "who": { "name": "Nobody At All", "albums": [] } })).await, (409, json!("nobody")));
}

#[tokio::test]
async fn no_other_page_and_no_other_name_gets_anything() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let kept = r#"{"before":{},"kept":{"look":"dark"}}"#;
    for origin in [None, Some("http://evil.example"), Some("null"), Some("http://localhost:1")] {
        assert_eq!(post(&site, "keep", kept, origin).await.status, 403, "{origin:?}");
    }
    assert!(!folder.0.join("yours.json").exists());
    for (host, status) in [("evil.example", 403), ("localhost.evil.example", 403), ("192.168.1.5:7412", 403), ("localhost:7412", 200), ("127.0.0.1", 200), ("[::1]:7412", 200)] {
        let got = send("GET", &site, &[("Host", host)], b"").await;
        assert_eq!(got.status, status, "{host}");
        assert_eq!(got.header("Cross-Origin-Resource-Policy"), Some("same-origin"));
    }
}

#[tokio::test]
async fn only_the_screens_and_the_map_are_given_out() {
    let folder = Folder::new();
    let site = site(&folder).await;
    for (path, kind) in [("app.js", "text/javascript"), ("style.css", "text/css"), ("index.html", "text/html; charset=utf-8"), ("map/2/index.js", "text/javascript"), ("icon.png", "image/png"), ("fonts/radio-canada-big-latin.woff2", "font/woff2"), ("pictures/poppy.webp", "image/webp")] {
        let got = get(&format!("{site}/{path}"), &[]).await;
        assert_eq!((got.status, got.header("Content-Type")), (200, Some(kind)), "{path}");
    }
    for path in ["../core/Cargo.toml", "%2e%2e/core/src/lib.rs", "yours.json", "map/../ui/app.js", "fonts/OFL.txt", "api/"] {
        assert_ne!(get(&format!("{site}/{path}"), &[]).await.status, 200, "{path}");
    }
    assert_eq!(get(&format!("{site}/health"), &[]).await.status, 200);
    let large = format!("{{\"kept\":{{\"look\":\"{}\"}}}}", "x".repeat(5_000_000));
    assert_eq!(post(&site, "keep", &large, Some(&site)).await.status, 413);
    assert_eq!(post(&site, "keep", "not json", Some(&site)).await.status, 400);
}

/// What the page gets at this address.
async fn start(address: &str) -> Value {
    let page = String::from_utf8(get(address, &[]).await.body).unwrap();
    let start = page.split("window.START = ").nth(1).unwrap().split("; window.MAP_AT").next().unwrap();
    serde_json::from_str(start).unwrap()
}

#[tokio::test]
async fn two_open_pages_dont_undo_each_others_changes() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let artist = |name: &str, album: &str| json!({ "name": name, "album": album, "mbid": null, "place": null });
    let (poppy, blurred, spiritbox) = (artist("Poppy", ""), artist("Blurred", ""), artist("Spiritbox", "Eternal Blue"));
    let nothing = json!({ "artists": null, "look": null, "server": null, "unchartedHidden": false });
    let with = |artists: Value| { let mut kept = nothing.clone(); kept["artists"] = artists; kept };
    let first = with(json!([poppy, blurred]));
    // One page adds an artist
    let added = json!({ "before": first, "kept": with(json!([artist("Poppy", "Flux"), blurred, spiritbox])) });
    assert_eq!(ask(&site, "keep", added).await.0, 200);
    // The other still has the first two, removes one, and then turns dark
    let removed = with(json!([poppy]));
    assert_eq!(ask(&site, "keep", json!({ "before": first, "kept": removed })).await.0, 200);
    let mut dark = removed.clone();
    dark["look"] = "dark".into();
    assert_eq!(ask(&site, "keep", json!({ "before": removed, "kept": dark })).await.0, 200);
    let kept = start(&site).await["kept"].clone();
    assert_eq!((&kept["artists"], &kept["look"]), (&json!([artist("Poppy", "Flux"), spiritbox]), &json!("dark")));
    assert_eq!(start(&format!("{site}/index.html")).await["kept"], kept);
}

#[tokio::test]
async fn the_servers_key_stays_here_and_a_damaged_file_is_told_until_something_is_kept() {
    let folder = Folder::new();
    std::fs::create_dir_all(&folder.0).unwrap();
    let file = folder.0.join("yours.json");
    std::fs::write(&file, r#"{"server":{"address":"http://127.0.0.1:1","key":"made-up-key"}}"#).unwrap();
    let first = site(&folder).await;
    let kept = start(&first).await["kept"].clone();
    assert_eq!(kept["server"], json!({ "address": "http://127.0.0.1:1", "key": "" }));
    let mut dark = kept.clone();
    dark["look"] = "dark".into();
    assert_eq!(ask(&first, "keep", json!({ "before": kept, "kept": dark })).await.0, 200);
    let now = std::fs::read_to_string(&file).unwrap();
    assert!(now.contains("made-up-key") && now.contains("dark"));

    std::fs::write(&file, "half a fi").unwrap();
    let again = site(&folder).await;
    for _ in 0..2 {
        assert_eq!(start(&again).await["damaged"], json!(true));
    }
    assert_eq!(ask(&again, "keep", json!({ "before": {}, "kept": { "look": "dark" } })).await.0, 200);
    assert_eq!(start(&again).await["damaged"], json!(false));
}

#[tokio::test]
async fn agents_come_in_at_mcp_only_once_they_are_let_in_and_with_a_key() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let asks = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }).to_string();
    let come = |key: String, origin: Option<String>| {
        let (site, asks) = (site.clone(), asks.clone());
        async move {
            let (length, bearer) = (asks.len().to_string(), format!("Bearer {key}"));
            let mut headers = vec![("Content-Length", length.as_str()), ("Content-Type", "application/json"), ("Accept", "application/json, text/event-stream"), ("Authorization", bearer.as_str())];
            headers.extend(origin.as_deref().map(|origin| ("Origin", origin)));
            send("POST", &format!("{site}/mcp"), &headers, asks.as_bytes()).await.status
        }
    };
    let (_, new) = ask(&site, "agents", json!({ "ask": { "do": "key", "name": "test" } })).await;
    let key = new["key"].as_str().unwrap().to_owned();
    assert_eq!(come(key.clone(), None).await, 404);
    assert_eq!(ask(&site, "agents", json!({ "ask": { "do": "switch", "on": true } })).await.1["on"], true);
    assert_eq!(come(key.clone(), None).await, 200);
    assert_eq!(come("mg_wrong".into(), None).await, 401);
    assert_eq!(come(key.clone(), Some("http://example.com".into())).await, 403);
    // No other page can make itself a key
    assert_eq!(post(&site, "agents", r#"{"ask":{"do":"key","name":"x"}}"#, Some("http://example.com")).await.status, 403);
    ask(&site, "agents", json!({ "ask": { "do": "remove", "name": "test" } })).await;
    assert_eq!(come(key, None).await, 401);
}

#[tokio::test]
async fn one_can_go_back_a_day_and_the_page_has_it_at_once() {
    let folder = Folder::new();
    let site = site(&folder).await;
    ask(&site, "keep", json!({ "before": {}, "kept": { "look": "dark" } })).await;
    std::fs::write(folder.0.join("copies/yours.2026-01-02.json"), r#"{"look": "light"}"#).unwrap();
    assert_eq!(ask(&site, "days", json!({})).await, (200, json!(["2026-01-02"])));
    assert_eq!(ask(&site, "go_back", json!({ "day": "2026-01-01" })).await, (409, json!("notSaved")));
    assert_eq!(ask(&site, "go_back", json!({ "day": "2026-01-02" })).await.0, 200);
    let page = get(&site, &[]).await;
    assert!(String::from_utf8(page.body).unwrap().contains("\"look\":\"light\""));
}

#[tokio::test]
async fn who_is_alike_and_what_was_heard_get_an_answer() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let who = json!({ "name": "Poppy", "album": "", "mbid": null, "place": null });
    assert_eq!(ask(&site, "alike", json!({ "who": who })).await, (200, json!({ "mbid": null, "near": [] })));
    assert_eq!(post(&site, "alike", "{}", Some(&site)).await.status, 400);
    let song = json!({ "artist": "Poppy", "mbid": null, "title": "Scary", "seconds": 200, "ended": true, "skipped": false });
    let (status, taste) = ask(&site, "heard", json!({ "song": song })).await;
    assert_eq!((status, &taste["plays"], &taste["artists"][0]["names"][0]), (200, &json!(1), &json!("Poppy")));
}

#[tokio::test]
async fn an_artists_picture_has_an_address_of_its_own() {
    let folder = Folder::new();
    let site = site(&folder).await;
    assert_eq!(get(&format!("{site}/map/face/poppy"), &[]).await.status, 404);
    assert_eq!(ask(&site, "face", json!({ "who": { "name": "Poppy" } })).await, (200, json!("poppy")));
    // The many in the galaxy, as nobody looks them up here
    assert_eq!(ask(&site, "portraits", json!({ "who": [{ "name": "Poppy" }], "ahead": [{ "name": "Muse" }] })).await, (200, json!({ "faces": [null, null], "rest": false })));
    assert_eq!(post(&site, "portraits", "{}", Some(&site)).await.status, 400);
    let got = get(&format!("{site}/map/face/poppy"), &[]).await;
    assert!(got.header("cache-control").unwrap().contains("immutable"), "asked for again each time");
    assert_eq!((got.status, got.header("content-type"), got.body.as_slice()), (200, Some("image/jpeg"), b"\xff\xd8\xff".as_slice()));
    assert_eq!(get(&format!("{site}/map/face/../channels.json"), &[]).await.status, 404);
}

#[tokio::test]
async fn without_a_speech_model_nothing_can_be_heard() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let spoken = json!({ "samples": [0, 1], "names": [] });
    assert_eq!(ask(&site, "can_hear", json!({})).await, (200, json!(false)));
    assert_eq!(ask(&site, "words", json!({ "spoken": spoken })).await, (409, json!("notNow")));
    assert_eq!(post(&site, "words", "{}", Some(&site)).await.status, 400);
    // Half a minute of the loudest sound there is, which is the most the core takes
    let spoken = json!({ "samples": vec![-32768; 16_000 * 30], "names": [] });
    assert_eq!(ask(&site, "words", json!({ "spoken": spoken })).await.0, 409);
}

#[tokio::test]
async fn a_map_without_ids_says_so() {
    let folder = Folder::new();
    let site = site(&folder).await;
    let who = json!([{ "name": "Poppy", "album": "", "mbid": null, "place": 3 }]);
    assert_eq!(ask(&site, "on_map", json!({ "made": "2026-12-25 00:19", "who": who })).await, (200, json!({ "ids": false, "who": [] })));
    assert_eq!(post(&site, "on_map", "{}", Some(&site)).await.status, 400);
}
