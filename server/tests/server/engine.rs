//! The same with the real engine, which asks a made-up YouTube on this computer.

use std::sync::{Arc, Mutex};

use playback_engine::{Engine, Options, Route};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::made_up::*;

/// The first route's address ends in "first" and stops working at a byte. The other route has a file
/// of another size, or the same one.
struct YouTube {
    refuse_from: u64,
    other_size: u64,
    /// The first and last byte of all audio asked for, without the engine's checks of an address
    asked: Mutex<Vec<String>>,
}

impl YouTube {
    async fn start(refuse_from: u64, other_size: u64) -> (Arc<YouTube>, Server<Engine>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let site = format!("http://{}", listener.local_addr().unwrap());
        let me = Arc::new(YouTube { refuse_from, other_size, asked: Mutex::default() });
        let (youtube, address) = (me.clone(), site.clone());
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let (youtube, address) = (youtube.clone(), address.clone());
                // Failing means that the engine has hung up
                tokio::spawn(async move { youtube.answer(socket, &address).await });
            }
        });
        let options = Options { routes: vec![Route::VisionPro, Route::YoutubeCreate], ..Options::default() };
        let engine = Engine::with_youtube(options, &site).unwrap();
        let folder = folder();
        let key = command(&folder, &["key", "add", "phone"]).unwrap();
        (me, start_around(engine, folder, key, Default::default(), times()).await)
    }

    async fn answer(&self, mut socket: TcpStream, site: &str) -> std::io::Result<()> {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(socket.read_u8().await?);
        }
        let head = String::from_utf8(head).unwrap().to_lowercase();
        let header = |name: &str| head.lines().find_map(|line| line.strip_prefix(name)?.strip_prefix(": ").map(str::to_owned));
        let path = head.split(' ').nth(1).unwrap();
        let mut body = vec![0; header("content-length").map_or(0, |length| length.parse().unwrap())];
        socket.read_exact(&mut body).await?;
        let (status, extra, answer) = if path.starts_with("/videoplayback") {
            let range = header("range").unwrap();
            let (start, end) = range.strip_prefix("bytes=").unwrap().split_once('-').unwrap();
            let (start, end): (u64, u64) = (start.parse().unwrap(), end.parse().unwrap());
            if end - start != 1023 {
                self.asked.lock().unwrap().push(format!("{start}-{end}"));
            }
            let first = path.ends_with("first");
            if first && end >= self.refuse_from {
                ("403 Forbidden", String::new(), Vec::new())
            } else {
                let size = if first { SIZE } else { self.other_size };
                ("206 Partial Content", format!("Content-Range: bytes {start}-{end}/{size}\r\n"), audio(start, end + 1))
            }
        } else if path.starts_with("/sw.js_data") {
            ("200 OK", String::new(), br#"["CgtNYWRlVXBWaXNpdG9yKJj4"]"#.to_vec())
        } else if path.starts_with("/youtubei/v1/player") {
            let first = String::from_utf8(body).unwrap().contains(r#""clientName":"VISIONOS""#);
            let (name, size) = if first { ("first", SIZE) } else { ("second", self.other_size) };
            let answer = json!({
                "playabilityStatus": { "status": "OK" },
                "videoDetails": { "videoId": SONG },
                "streamingData": { "adaptiveFormats": [{
                    "itag": 251, "mimeType": "audio/webm", "bitrate": 130_000, "contentLength": size.to_string(),
                    "url": format!("{site}/videoplayback?{name}"),
                }] },
            });
            ("200 OK", String::new(), answer.to_string().into_bytes())
        } else {
            ("404 Not Found", String::new(), Vec::new())
        };
        let head = format!("HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n", answer.len());
        socket.write_all(&[head.as_bytes(), &answer].concat()).await
    }

    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }
}

#[tokio::test]
async fn a_small_part_fetches_only_that_part() {
    // C2
    let (youtube, server) = YouTube::start(u64::MAX, SIZE).await;
    let path = server.find(SONG).await;
    youtube.asked();
    for (range, from, to) in [("bytes=0-1", 0, 2), ("bytes=700001-700099", 700_001, 700_100), ("bytes=-1", SIZE - 1, SIZE)] {
        let part = server.listen(&path, range).await;
        assert!(part.status == 206 && part.body == audio(from, to), "{range}");
        assert_eq!(youtube.asked(), [format!("{from}-{}", to - 1)]);
    }
    let whole = server.ask("GET", &path, &[]).await;
    assert!(whole.is_complete() && whole.body == audio(0, SIZE));
    assert_eq!(youtube.asked(), ["0-524287", "524288-1048575", "1048576-1299999"]);
}

#[tokio::test]
async fn when_a_route_stops_halfway_the_other_one_goes_on() {
    // C3
    let (_, server) = YouTube::start(BREAK, SIZE).await;
    let path = server.find(SONG).await;
    // Whichever route it starts with, the bytes are the same
    let whole = server.ask("GET", &path, &[]).await;
    assert!(whole.is_complete() && whole.body == audio(0, SIZE));
}

#[tokio::test]
async fn when_the_other_route_has_another_file_the_app_is_told() {
    // C3
    let (_, server) = YouTube::start(BREAK, SIZE - 5).await;
    let path = server.find(SONG).await;
    assert!(path.contains(&format!("251-{SIZE}?")), "{path}");
    let song = server.ask("GET", &path, &[]).await;
    assert!(!song.is_complete() && song.body == audio(0, song.body.len() as u64));
    assert_eq!(server.listen(&path, "bytes=600000-").await.error(), (409, "FILE_CHANGED".into()));
    let new = server.get(&format!("/v1/songs/{SONG}")).await.json();
    assert_eq!(new["contentLength"], SIZE - 5);
}
