use std::sync::atomic::Ordering;
use std::time::Duration;

use engine_server::{talk, Settings};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::watch;

use crate::made_up::*;

fn few() -> Settings {
    Settings { max_finds: 1, max_waiting: 1, max_listeners: 2, ..Settings::default() }
}

#[tokio::test]
async fn ten_equal_questions_make_one_search() {
    // C7
    let server = start().await;
    let path = format!("/v1/songs/{SLOW}?title=Go&artist=Somebody");
    let bearer = format!("Bearer {}", server.key);
    let mut waiting = Vec::new();
    for _ in 0..10 {
        waiting.push(server.send("GET", &path, &[("Authorization", &bearer)]).await);
    }
    let count = |count: &std::sync::atomic::AtomicUsize| count.load(Ordering::SeqCst);
    until("the search starts", || count(&server.counts.finds) == 1).await;
    // All but one hang up, and it goes on
    waiting.truncate(1);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(count(&server.counts.stopped), 0);
    waiting.push(server.send("GET", &path, &[("Authorization", &bearer)]).await);
    tokio::time::sleep(Duration::from_millis(50)).await;
    server.go.add_permits(1);
    for connection in waiting {
        assert_eq!(hear(connection).await.json()["videoId"], SLOW);
    }
    assert_eq!(count(&server.counts.finds), 1);

    // When all of them hang up, it stops
    let path = "/v1/songs/slowsong__2";
    let waiting = [server.send("GET", path, &[("Authorization", &bearer)]).await, server.send("GET", path, &[("Authorization", &bearer)]).await];
    until("the second search starts", || count(&server.counts.finds) == 2).await;
    drop(waiting);
    until("the search stops", || count(&server.counts.stopped) == 2).await;
    assert_eq!(server.status().await["finds"], 0);
    // Asking again starts afresh
    server.go.add_permits(1);
    assert_eq!(server.get(path).await.status, 200);
}

#[tokio::test]
async fn without_a_title_there_is_never_another_upload() {
    // C7
    let server = start().await;
    let named = format!("/v1/songs/{REFUSED}?title=Go&artist=Somebody");
    assert_eq!(server.get(&named).await.json()["videoId"], REPLACEMENT);
    assert_eq!(server.get(&format!("/v1/songs/{REFUSED}")).await.error(), (404, "UNAVAILABLE".into()));
    // The one that plays was already found, and by its own id it replaces nothing
    let own = server.get(&format!("/v1/songs/{REPLACEMENT}")).await.json();
    assert_eq!((own["videoId"].as_str(), own.get("substitute")), (Some(REPLACEMENT), None));
    assert_eq!(server.get(&named).await.json()["substitute"]["artist"], "Somebody");
    assert_eq!(server.counts.finds.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn one_search_too_many_is_busy() {
    // C8
    let server = start_with(few(), times()).await;
    let bearer = format!("Bearer {}", server.key);
    let slow = |number: u32| format!("/v1/songs/slowsong__{number}");
    let first = server.send("GET", &slow(1), &[("Authorization", &bearer)]).await;
    until("the first search starts", || server.counts.finds.load(Ordering::SeqCst) == 1).await;
    let second = server.send("GET", &slow(2), &[("Authorization", &bearer)]).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    // The second one waits for its turn
    assert_eq!(server.counts.finds.load(Ordering::SeqCst), 1);
    let third = server.get(&slow(3)).await;
    assert_eq!(third.error(), (429, "BUSY".into()));
    assert!(third.headers["retry-after"].parse::<u32>().unwrap() > 0);
    server.go.add_permits(3);
    assert_eq!((hear(first).await.status, hear(second).await.status), (200, 200));
    assert_eq!(server.get(&slow(3)).await.status, 200);
}

#[tokio::test]
async fn one_listener_too_many_is_busy() {
    // C8
    let server = start_with(few(), times()).await;
    let path = server.find(HUGE).await;
    let mut playing = Vec::new();
    for _ in 0..2 {
        let mut listener = server.send("GET", &path, &[]).await;
        listener.read_exact(&mut [0; 1000]).await.unwrap();
        playing.push(listener);
    }
    assert_eq!(server.ask("GET", &path, &[]).await.error(), (429, "BUSY".into()));
    assert_eq!(server.ask("HEAD", &path, &[]).await.status, 200);
    playing.pop();
    let mut again = server.listen(&path, "bytes=0-9").await;
    for _ in 0..100 {
        if again.status != 429 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
        again = server.listen(&path, "bytes=0-9").await;
    }
    assert_eq!(again.body, audio(0, 10));
}

#[tokio::test]
async fn it_never_holds_more_than_two_pieces_for_a_listener() {
    // C9. Over a pipe that holds next to nothing, so that all that isn't taken is in the server
    let server = start().await;
    let path = server.find(HUGE).await;
    let given = || server.counts.given.load(Ordering::SeqCst);
    let (mut player, connection) = tokio::io::duplex(1000);
    let (_going_on, stopping) = watch::channel(false);
    let line = tokio::spawn(talk(server.app.clone(), connection, stopping));
    player.write_all(format!("GET {path} HTTP/1.1\r\nHost: server\r\n\r\n").as_bytes()).await.unwrap();
    let mut taken = 0;
    let mut some = vec![0; 10_000];
    // A slow one
    for _ in 0..300 {
        taken += player.read(&mut some).await.unwrap() as u64;
        assert!(given() <= taken + 1024 * 1024 + 1000, "{} for {taken}", given());
    }
    // One that stops taking audio is let go
    tokio::time::sleep(Duration::from_millis(100)).await;
    let before = given();
    assert!(!line.is_finished() && before <= taken + 1024 * 1024 + 1000);
    until("the server lets go", || line.is_finished()).await;
    assert_eq!((given(), server.status().await["listeners"].as_u64()), (before, Some(0)));

    // One that hangs up
    let mut listener = server.send("GET", &path, &[]).await;
    listener.read_exact(&mut some).await.unwrap();
    drop(listener);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let before = given();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!((given(), server.status().await["listeners"].as_u64()), (before, Some(0)));
}

#[tokio::test]
async fn a_listener_counts_until_the_last_byte_has_gone_out() {
    // C8
    let server = start_with(few(), times()).await;
    let path = server.find(HUGE).await;
    let mut players = Vec::new();
    for _ in 0..2 {
        let (mut player, connection) = tokio::io::duplex(1000);
        let app = server.app.clone();
        tokio::spawn(async move {
            let (_going_on, stopping) = watch::channel(false);
            talk(app, connection, stopping).await
        });
        player.write_all(format!("GET {path} HTTP/1.1\r\nHost: server\r\nRange: bytes=0-99999\r\n\r\n").as_bytes()).await.unwrap();
        player.read_exact(&mut [0; 500]).await.unwrap();
        players.push(player);
    }
    assert_eq!(server.status().await["listeners"], 2);
    assert_eq!(server.ask("GET", &path, &[]).await.error(), (429, "BUSY".into()));
}

#[tokio::test]
async fn somebody_who_listens_slowly_is_not_let_go() {
    // C9
    let server = start().await;
    let path = server.find(HUGE).await;
    let (mut player, connection) = tokio::io::duplex(1000);
    let (_going_on, stopping) = watch::channel(false);
    let line = tokio::spawn(talk(server.app.clone(), connection, stopping));
    player.write_all(format!("GET {path} HTTP/1.1\r\nHost: server\r\n\r\n").as_bytes()).await.unwrap();
    // Longer than somebody may take nothing
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(player.read(&mut [0; 1000]).await.unwrap() > 0);
    }
    assert!(!line.is_finished());
}

#[tokio::test]
async fn it_remembers_two_hundred_songs_for_as_long_as_they_play() {
    // R10
    let server = start().await;
    let finds = || server.counts.finds.load(Ordering::SeqCst);
    for number in 0..200 {
        server.find(&format!("many{number:07}")).await;
    }
    server.find("many0000000").await;
    assert_eq!(finds(), 200);
    server.find("many0000200").await;
    server.find("many0000001").await;
    assert_eq!(finds(), 201);
    server.find("many0000000").await;
    assert_eq!(finds(), 202);
    server.find(SHORT_LIVED).await;
    server.find(SHORT_LIVED).await;
    assert_eq!(finds(), 204);
}
