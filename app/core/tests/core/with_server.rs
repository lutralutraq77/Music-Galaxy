//! With the user's own server (A1 and A2 in docs/spec.md). It is the real one, around a YouTube of its own.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use engine_server::{serve, App, Keys, Log, Settings, Times};
use galaxy_core::songs::Track;
use galaxy_core::store::Kept;
use galaxy_core::{Core, Server};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use crate::made_up::*;

struct Home {
    server: Server,
    youtube: YouTube,
    running: JoinHandle<()>,
    _folder: Folder,
}

impl Home {
    async fn new() -> Home {
        let (folder, youtube) = (Folder::new(), YouTube::default());
        std::fs::create_dir_all(&folder.0).unwrap();
        let log = Log::new(std::io::sink());
        let mut said = Vec::new();
        engine_server::command(&["key", "add", "app"], |_| None, &folder.0, 0, &mut said).unwrap();
        let key = String::from_utf8(said).unwrap().trim().to_string();
        let keys = Keys::open(&folder.0, log.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let app = Arc::new(App::new(youtube.clone(), keys, Settings::default(), Times::default(), log));
        let running = tokio::spawn(serve(app, listener, std::future::pending()));
        Home { server: Server { address, key }, youtube, running, _folder: folder }
    }
}

fn song(id: &str) -> Track {
    Track { video_id: id.into(), ..track("Song", "Somebody", "") }
}

async fn using(server: &Server, folder: &Folder) -> (Core<YouTube, Music>, YouTube) {
    let own = YouTube::default();
    let core = core(&own, &Music::default(), &folder.0).await;
    core.keep(Kept { server: Some(server.clone()), ..Kept::default() }).unwrap();
    (core, own)
}

fn finds(youtube: &YouTube) -> usize {
    youtube.0.finds.load(Ordering::SeqCst)
}

#[tokio::test]
async fn songs_come_from_the_server() {
    let (home, folder) = (Home::new().await, Folder::new());
    let (core, own) = using(&home.server, &folder).await;
    let found = core.find(&song("goodsong_01")).await.unwrap();
    assert_eq!((found.seconds, found.loudness, found.wrong_key), (Some(200.5), Some(3.5), false));
    assert!(!found.address.contains(&home.server.address) && !found.address.contains("ticket"));
    assert!(get(&found.address, &[("Origin", WINDOW)]).await.body == audio(0, SIZE));
    let part = get(&found.address, &[("Origin", WINDOW), ("Range", "bytes=900001-")]).await;
    assert!(part.body == audio(900_001, SIZE));
    assert_eq!((finds(&own), own.0.read.load(Ordering::SeqCst)), (0, 0));
    let other = core.find(&song("refusedsong")).await.unwrap().instead.unwrap();
    assert_eq!((other.title.as_str(), other.same), ("Another one", false));
}

#[tokio::test]
async fn a_server_that_is_off_or_silent_never_stops_the_music() {
    let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let nobody = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    for address in [silent.local_addr().unwrap(), nobody] {
        let folder = Folder::new();
        let (core, own) = using(&Server { address: format!("http://{address}"), key: "k".into() }, &folder).await;
        assert!(!core.find(&song("goodsong_01")).await.unwrap().wrong_key);
        // And it is left alone for a while, so the next song doesn't wait again
        let begun = Instant::now();
        core.find(&song("goodsong_02")).await.unwrap();
        assert!(begun.elapsed() < Duration::from_millis(200));
        assert_eq!(finds(&own), 2);
    }
}

#[tokio::test]
async fn a_wrong_key_is_said_and_a_right_one_helps_at_once() {
    let (home, folder) = (Home::new().await, Folder::new());
    let wrong = Server { key: "wrong".into(), ..home.server.clone() };
    let (core, own) = using(&wrong, &folder).await;
    assert!(core.find(&song("goodsong_01")).await.unwrap().wrong_key);
    assert!(core.find(&song("goodsong_02")).await.unwrap().wrong_key);
    core.keep(Kept { server: Some(home.server.clone()), ..Kept::default() }).unwrap();
    assert!(!core.find(&song("goodsong_03")).await.unwrap().wrong_key);
    assert_eq!((finds(&own), finds(&home.youtube)), (2, 1));
}

#[tokio::test]
async fn the_server_is_asked_again_after_a_while() {
    let (home, folder) = (Home::new().await, Folder::new());
    // It answers, but has no way to YouTube
    let (core, own) = using(&home.server, &folder).await;
    let _ = core.find(&song("offline___1")).await;
    core.find(&song("goodsong_01")).await.unwrap();
    assert_eq!((finds(&own), finds(&home.youtube)), (2, 1));
    tokio::time::sleep(quick().alone).await;
    core.find(&song("goodsong_02")).await.unwrap();
    assert_eq!((finds(&own), finds(&home.youtube)), (2, 2));
}

#[tokio::test]
async fn a_song_only_the_server_cant_get_doesnt_turn_it_off() {
    let (home, folder) = (Home::new().await, Folder::new());
    let (core, own) = using(&home.server, &folder).await;
    let _ = core.find(&song("gonesong__1")).await;
    core.find(&song("goodsong_01")).await.unwrap();
    assert_eq!((finds(&own), finds(&home.youtube)), (1, 2));
}

/// Plays until something has arrived, then the server is gone, then the rest.
async fn play_while(address: &str, gone: impl FnOnce()) -> Vec<u8> {
    let (host, path) = address.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut stream = TcpStream::connect(host).await.unwrap();
    stream.write_all(format!("GET /{path} HTTP/1.1\r\nHost: {host}\r\nOrigin: {WINDOW}\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
    let mut all = vec![0; 1000];
    stream.read_exact(&mut all).await.unwrap();
    gone();
    let _ = stream.read_to_end(&mut all).await;
    let cut = all.windows(4).position(|four| four == b"\r\n\r\n").unwrap();
    all.split_off(cut + 4)
}

#[tokio::test]
async fn when_the_server_goes_during_a_song_the_same_song_goes_on() {
    let (home, folder) = (Home::new().await, Folder::new());
    let (core, own) = using(&home.server, &folder).await;
    let address = core.find(&song("goodsong_01")).await.unwrap().address;
    let got = play_while(&address, || home.running.abort()).await;
    assert!(got == audio(0, SIZE));
    let read = own.0.read.load(Ordering::SeqCst) as u64;
    assert!(read > 0 && read < SIZE, "{read}");
    // Seeking back works too, though the server that found it is gone
    assert!(get(&address, &[("Origin", WINDOW), ("Range", "bytes=5-9999")]).await.body == audio(5, 10_000));
}

#[tokio::test]
async fn another_file_is_never_glued_onto_the_first() {
    let (home, folder) = (Home::new().await, Folder::new());
    let (core, own) = using(&home.server, &folder).await;
    own.0.other_file.store(true, Ordering::SeqCst);
    let address = core.find(&song("goodsong_01")).await.unwrap().address;
    let got = play_while(&address, || home.running.abort()).await;
    // It breaks off, and the window asks again and goes on at the same second
    assert!((got.len() as u64) < SIZE && got == audio(0, got.len() as u64));
    let again = core.find(&song("goodsong_01")).await.unwrap().address;
    assert_ne!(again, address);
    assert_eq!(get(&again, &[("Origin", WINDOW)]).await.body.len() as u64, SIZE + 1);
}
