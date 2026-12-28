use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use engine_server::{Log, Settings, Times};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::made_up::*;

#[tokio::test]
async fn every_error_has_its_word_and_number() {
    // C4. The others are in the tests of tickets, limits and broken songs
    let server = start().await;
    for (id, status, word) in [
        ("short", 400, "INVALID"),
        ("agelimit__1", 403, "AGE_RESTRICTED"),
        ("gonesong__1", 404, "UNAVAILABLE"),
        ("livestream1", 422, "LIVE"),
        ("livestream2", 422, "LIVE"),
        ("noroute___1", 502, "NO_PLAYABLE_STREAM"),
        ("offline___1", 503, "NETWORK"),
    ] {
        let reply = server.get(&format!("/v1/songs/{id}")).await;
        assert_eq!(reply.error(), (status, word.into()));
        let message = reply.json()["message"].as_str().unwrap().to_owned();
        assert!(message.ends_with('.') && reply.json().as_object().unwrap().len() == 2, "{message}");
    }
    let nothing = server.get("/v1/nothing").await;
    assert_eq!((nothing.status, nothing.body.len()), (404, 0));
    let bearer = format!("Bearer {}", server.key);
    let audio = server.find(SONG).await;
    for (path, allowed) in [("/health", "GET"), ("/v1/status", "GET"), ("/v1/songs/goodsong_-1", "GET"), (audio.as_str(), "GET, HEAD")] {
        let wrong = server.ask("DELETE", path, &[("Authorization", &bearer)]).await;
        assert_eq!((wrong.status, wrong.headers["allow"].as_str(), wrong.body.len()), (405, allowed, 0));
    }
}

#[tokio::test]
async fn nothing_secret_comes_out() {
    // C11
    let server = start_with(Settings { debug: true, ..Settings::default() }, times()).await;
    Log::new(server.log.clone()).hush_crashes();
    let mut answers = Vec::new();
    let mut tickets = Vec::new();
    for id in [SONG, BREAKS, SWITCHES, READ_CRASHES, PLAIN] {
        let path = server.find(id).await;
        tickets.push(path.split_once('=').unwrap().1.to_owned());
        for reply in [server.ask("GET", &path, &[]).await, server.listen(&path, "bytes=9000000-").await, server.ask("HEAD", &path, &[]).await] {
            // The audio itself is no text
            answers.push(format!("{:?}", reply.headers));
        }
        assert_eq!(server.ask("GET", &format!("{path}0"), &[]).await.status, 401);
    }
    for path in [
        "/health", "/v1/status", "/nothing", "/v1/songs/short", "/v1/songs/agelimit__1", "/v1/songs/gonesong__1", "/v1/songs/livestream1",
        "/v1/songs/noroute___1", "/v1/songs/offline___1", "/v1/songs/crashes___1", "/v1/songs/refusedsong?title=Go&artist=Me",
    ] {
        let reply = server.get(path).await;
        answers.push(format!("{:?} {}", reply.headers, String::from_utf8(reply.body).unwrap()));
    }
    server.ask("GET", &format!("/v1/songs/{SONG}?key={}", server.key), &[]).await;
    let (log, answers) = (server.log.text(), answers.join("\n"));
    for secret in [server.key.as_str(), "googlevideo", IP, "127.0.0.1", "http"] {
        assert!(!log.contains(secret), "{secret} in {log}");
        assert!(!answers.contains(secret), "{secret} in {answers}");
    }
    assert!(tickets.iter().all(|ticket| !log.contains(ticket.as_str()) && !log.contains(&ticket[..12])));
    assert!(log.contains("something crashed at"));
    // Only then are song ids allowed
    assert!(log.contains(SONG));
    let usual = start().await;
    usual.find(SONG).await;
    let log = usual.log.text();
    assert!(!log.contains(SONG) && log.contains("song 200 vision-pro"), "{log}");
}

#[tokio::test]
async fn hostile_requests_do_not_stop_it() {
    // C12
    let server = start().await;
    let long = "a".repeat(100_000);
    let bearer = format!("Bearer {}", server.key);
    for text in [
        format!("GET /{long} HTTP/1.1\r\n\r\n"),
        format!("GET /health HTTP/1.1\r\nX: {long}\r\n\r\n"),
        "GET /v1/songs/../../etc/passwd HTTP/1.1\r\n\r\n".into(),
        "GET /v1/songs/%2e%2e%2fsecret?title=%00 HTTP/1.1\r\n\r\n".into(),
        "\0\0\0\r\n\r\n".into(),
        "GET  HTTP/9\r\n\r\n".into(),
        format!("GET /v1/status HTTP/1.1\r\nAuthorization: {bearer}\r\nContent-Length: 999\r\n\r\nx"),
        format!("GET /v1/status HTTP/1.1\r\nAuthorization: {bearer}\r\nTransfer-Encoding: chunked\r\n\r\nzz"),
    ] {
        let mut connection = server.connect().await;
        // It may close before all of it is sent
        let _ = connection.write_all(text.as_bytes()).await;
        let mut answer = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), connection.read_to_end(&mut answer)).await.expect("it closes");
        assert!(!answer.starts_with(b"HTTP/1.1 200"), "{}", String::from_utf8_lossy(&answer));
        assert!(!String::from_utf8_lossy(&answer).contains("root:"));
    }
    for path in ["/v1/songs/../../etc", "/v1/songs//audio", "/v1/songs/", "//", "/v1/songs/goodsong_-1/"] {
        assert!([400, 404].contains(&server.get(path).await.status), "{path}");
    }
    assert_eq!(server.get("/v1/status").await.status, 200);
}

#[tokio::test]
async fn hundreds_of_silent_connections_are_closed_again() {
    // C12
    let request = Duration::from_secs(1);
    let server = start_with(Settings::default(), Times { request, ..times() }).await;
    let started = Instant::now();
    let mut silent = Vec::new();
    for number in 0..450 {
        let mut connection = server.connect().await;
        if number % 2 == 0 {
            // Those over the limit are closed already
            let _ = connection.write_all(b"GET /health HTTP/1.1\r\nHos").await;
        }
        silent.push(connection);
    }
    tokio::time::sleep(request + Duration::from_millis(100)).await;
    assert_eq!(server.ask("GET", "/health", &[]).await.status, 200);
    // Nobody had to wait for a second round of silent ones
    assert!(started.elapsed() < request * 2);
    assert_eq!(Times::default().request, Duration::from_secs(10));
}

#[tokio::test]
async fn a_crash_does_not_disturb_another_song() {
    // C13
    let server = start().await;
    let path = server.find(SONG).await;
    let mut playing = server.send("GET", &path, &[]).await;
    let mut start = vec![0; 1000];
    playing.read_exact(&mut start).await.unwrap();
    assert_eq!(server.get(&format!("/v1/songs/{CRASHES}")).await.error(), (502, "NO_PLAYABLE_STREAM".into()));
    assert_eq!(server.get(&format!("/v1/songs/{CRASHES}")).await.error(), (502, "NO_PLAYABLE_STREAM".into()));
    // While it plays, and right at the start
    let crashes = server.find(READ_CRASHES).await;
    assert!(!server.ask("GET", &crashes, &[]).await.is_complete());
    assert_eq!(server.listen(&crashes, "bytes=700000-").await.error(), (502, "NO_PLAYABLE_STREAM".into()));
    let _ = playing.read_to_end(&mut start).await;
    assert!(read_reply(&start).body == audio(0, SIZE));
    assert_eq!(server.status().await["finds"], 0);
}

#[tokio::test]
async fn it_is_gone_soon_after_being_told_to_stop() {
    // C13
    let mut server = start().await;
    let mut playing = server.send("GET", &server.find(HUGE).await, &[]).await;
    playing.read_exact(&mut [0; 1000]).await.unwrap();
    let waiting = server.send("GET", &format!("/v1/songs/{SLOW}"), &[("Authorization", &format!("Bearer {}", server.key))]).await;
    until("the search starts", || server.counts.finds.load(Ordering::SeqCst) == 2).await;
    let told = Instant::now();
    server.stop.take().unwrap().send(()).unwrap();
    until("it is gone", || server.running.is_finished()).await;
    assert!(told.elapsed() < Duration::from_secs(2));
    assert!(tokio::net::TcpStream::connect(server.at).await.is_err());
    until("the search stops", || server.counts.stopped.load(Ordering::SeqCst) == 2).await;
    assert!(Times::default().goodbye <= Duration::from_secs(4));
    drop((playing, waiting));
}

#[tokio::test]
async fn an_idle_connection_does_not_hold_up_the_stop() {
    let long = Duration::from_secs(8);
    let mut server = start_with(Settings::default(), Times { request: long, goodbye: long, ..times() }).await;
    let mut idle = server.connect().await;
    idle.write_all(b"GET /health HTTP/1.1\r\nHost: server\r\n\r\n").await.unwrap();
    assert!(idle.read(&mut [0; 1000]).await.unwrap() > 0);
    server.stop.take().unwrap().send(()).unwrap();
    until("it is gone", || server.running.is_finished()).await;
}
