use std::sync::atomic::Ordering;

use serde_json::json;

use crate::made_up::*;

#[tokio::test]
async fn a_song_comes_with_everything_the_app_needs() {
    // C1
    let server = start().await;
    let before = now() * 1000;
    let mut answer = server.get(&format!("/v1/songs/{SONG}")).await.json();
    let ends = answer["ticketExpires"].as_u64().unwrap();
    assert!((ends as i64 - before as i64 - 6 * 60 * 60 * 1000).abs() < 5000);
    let audio = answer["audio"].as_str().unwrap();
    assert!(audio.starts_with(&format!("/v1/songs/{SONG}/audio/251-{SIZE}?ticket=")), "{audio}");
    for name in ["audio", "ticketExpires"] {
        answer.as_object_mut().unwrap().remove(name);
    }
    assert_eq!(answer, json!({
        "videoId": SONG, "file": format!("251-{SIZE}"), "mimeType": "audio/webm; codecs=\"opus\"",
        "contentLength": SIZE, "durationMs": 200_000, "loudnessDb": -3.5,
    }));

    let plain = server.get(&format!("/v1/songs/{PLAIN}")).await.json();
    assert!(plain["durationMs"].is_null() && plain["loudnessDb"].is_null());
    assert!(plain.as_object().unwrap().contains_key("durationMs"));

    let named = format!("/v1/songs/{REFUSED}?title=Go&artist=Somebody&durationMs=1000");
    let other = server.get(&named).await.json();
    assert_eq!(other["videoId"], REPLACEMENT);
    assert_eq!(other["substitute"], json!({ "title": "Go (Official)", "artist": "Somebody", "same": "official-video" }));
    assert_eq!(server.listen(other["audio"].as_str().unwrap(), "").await.body, audio_of_whole());
}

fn audio_of_whole() -> Vec<u8> {
    audio(0, SIZE)
}

#[tokio::test]
async fn the_status_counts_and_health_says_nothing_else() {
    // C1
    let server = start().await;
    let playing = server.send("GET", &server.find(HUGE).await, &[]).await;
    server.find(SONG).await;
    server.get(&format!("/v1/songs/{REFUSED}?title=Go&artist=Somebody")).await;
    server.get("/v1/songs/gonesong__1").await;
    server.get("/v1/songs/gonesong__1").await;
    server.get("/v1/songs/short").await;
    until("the listener counts", || server.counts.given.load(Ordering::SeqCst) > 0).await;
    let waiting = server.send("GET", &format!("/v1/songs/{SLOW}"), &[("Authorization", &format!("Bearer {}", server.key))]).await;
    until("the search runs", || server.counts.finds.load(Ordering::SeqCst) == 6).await;
    let mut status = server.status().await;
    let (since, memory) = (status["upSince"].take(), status["memoryBytes"].take());
    assert!(since.as_u64().unwrap() > 1_700_000_000_000);
    assert!(!cfg!(target_os = "linux") || memory.as_u64().unwrap() > 1_000_000);
    assert_eq!(status, json!({
        "version": env!("CARGO_PKG_VERSION"), "upSince": null, "memoryBytes": null,
        "finds": 1, "listeners": 1, "found": 3, "replaced": 1,
        "errors": {
            "INVALID": 1, "NOT_ALLOWED": 0, "TICKET_EXPIRED": 0, "AGE_RESTRICTED": 0, "UNAVAILABLE": 2, "FILE_CHANGED": 0,
            "LIVE": 0, "BUSY": 0, "NO_PLAYABLE_STREAM": 0, "NETWORK": 0,
        },
    }));
    drop((playing, waiting));
    until("both are gone", || server.counts.stopped.load(Ordering::SeqCst) == 6).await;
    let health = server.ask("GET", "/health", &[]).await;
    assert_eq!((health.status, health.body.as_slice()), (200, &br#"{"ok":true}"#[..]));
}

#[tokio::test]
async fn the_audio_is_the_same_to_the_byte() {
    // C2
    let server = start().await;
    let path = server.find(SONG).await;
    let whole = server.ask("GET", &path, &[]).await;
    assert_eq!((whole.status, whole.is_complete()), (200, true));
    assert!(whole.body == audio(0, SIZE));
    assert_eq!(whole.headers["etag"], format!("\"251-{SIZE}\""));
    assert_eq!(whole.headers["accept-ranges"], "bytes");
    assert_eq!(whole.headers["content-type"], "audio/webm; codecs=\"opus\"");

    let head = server.ask("HEAD", &path, &[]).await;
    assert!(head.body.is_empty());
    let without_date = |reply: &Reply| {
        let mut headers = reply.headers.clone();
        headers.remove("date");
        headers
    };
    assert_eq!((head.status, without_date(&head)), (200, without_date(&whole)));

    let last = SIZE - 1;
    for (range, from, to) in [("bytes=700001-", 700_001, SIZE), ("bytes=-1", last, SIZE), ("bytes=0-0", 0, 1), ("bytes=524287-524288", 524_287, 524_289)] {
        let part = server.listen(&path, range).await;
        assert_eq!((part.status, part.is_complete()), (206, true), "{range}");
        assert_eq!(part.headers["content-range"], format!("bytes {from}-{}/{SIZE}", to - 1));
        assert!(part.body == audio(from, to), "{range}");
    }
    let mut song = Vec::new();
    while (song.len() as u64) < SIZE {
        song.extend(server.listen(&path, &format!("bytes={0}-{1}", song.len(), song.len() + 49_998)).await.body);
    }
    assert!(song == audio(0, SIZE));
    let missing = server.listen(&path, &format!("bytes={SIZE}-")).await;
    assert_eq!((missing.status, missing.headers["content-range"].as_str()), (416, format!("bytes */{SIZE}").as_str()));
    assert!(missing.body.is_empty());
}

#[tokio::test]
async fn a_part_of_an_older_file_becomes_the_whole_new_one() {
    let server = start().await;
    let path = server.find(SONG).await;
    for (tag, status) in [(format!("\"251-{SIZE}\""), 206), ("\"140-5\"".into(), 200)] {
        let reply = server.ask("GET", &path, &[("Range", "bytes=5-9"), ("If-Range", &tag)]).await;
        assert_eq!(reply.status, status, "{tag}");
    }
}

#[tokio::test]
async fn a_route_that_fails_halfway_does_not_change_a_byte() {
    // C3
    let server = start().await;
    let path = server.find(SWITCHES).await;
    let song = server.ask("GET", &path, &[]).await;
    assert!(song.is_complete() && song.body == audio(0, SIZE));
    // The next listener starts at the route that works
    server.listen(&path, "bytes=900000-900001").await;
    let log = server.log.text();
    assert!(log.lines().last().unwrap().contains("audio 206 youtube-create"), "{log}");
    assert_eq!(server.counts.finds.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn when_only_another_file_is_left_the_connection_ends_early() {
    // C3
    let server = start().await;
    let path = server.find(BREAKS).await;
    let song = server.ask("GET", &path, &[]).await;
    assert_eq!((song.status, song.is_complete()), (200, false));
    assert!(song.body.len() as u64 <= BREAK && song.body == audio(0, song.body.len() as u64));
    let next = server.listen(&path, "bytes=600000-").await;
    assert_eq!(next.error(), (409, "FILE_CHANGED".into()));
    let new = server.get(&format!("/v1/songs/{BREAKS}")).await.json();
    assert_eq!(new["file"], format!("251-{}", SIZE + 1));
}

#[tokio::test]
async fn a_file_that_is_gone_from_the_start_gets_a_proper_answer() {
    // C3
    let server = start().await;
    let path = server.find(BREAKS).await;
    assert_eq!(server.listen(&path, "bytes=700000-").await.error(), (409, "FILE_CHANGED".into()));
}

#[tokio::test]
async fn an_address_still_works_after_a_restart() {
    let mut old = start().await;
    let path = old.find(SONG).await;
    old.stop.take().unwrap().send(()).unwrap();
    let new = start_in(old.folder.clone(), old.key.clone(), Default::default(), times()).await;
    assert!(new.listen(&path, "bytes=100-199").await.body == audio(100, 200));
    assert_eq!(new.counts.finds.load(Ordering::SeqCst), 1);
}
