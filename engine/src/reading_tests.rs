//! Tests of reading a song in parts, against a made-up YouTube on this computer.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

use crate::media::tests::song;
use crate::media::PIECE;
use crate::{Engine, Error, Failure, Options, Route, Song, Stream};

const ID: &str = "abcdefghijk";

/// Vision Pro gives the first address, the other routes the second.
struct MadeUp {
    file: Vec<u8>,
    /// The size of the file that the other routes have
    other_size: usize,
    /// Vision Pro's address is refused from this byte on
    refuse_from: usize,
    /// So many answers of audio stop after this many bytes: by a lost connection, or until `more`
    cut: Mutex<(usize, usize)>,
    more: Option<Semaphore>,
    /// Vision Pro's audio comes in drops
    drips: bool,
    /// What was asked: the first and last byte of audio, or the path
    asked: Mutex<Vec<String>>,
}

impl MadeUp {
    fn new(size: usize) -> MadeUp {
        let (cut, asked) = (Mutex::default(), Mutex::default());
        MadeUp { file: song(size), other_size: size, refuse_from: usize::MAX, cut, more: None, drips: false, asked }
    }

    async fn start(self) -> (Arc<MadeUp>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (site, me) = (address.clone(), Arc::new(self));
        let made_up = me.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let (made_up, site) = (made_up.clone(), site.clone());
                // Failing means that the engine has hung up
                tokio::spawn(async move { made_up.answer(socket, &site).await });
            }
        });
        (me, address)
    }

    async fn answer(&self, mut socket: TcpStream, site: &str) -> std::io::Result<()> {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(socket.read_u8().await?);
        }
        let head = String::from_utf8(head).unwrap().to_lowercase();
        let header = |name: &str| Some(head.split(&format!("\r\n{name}: ")).nth(1)?.split("\r\n").next()?.to_owned());
        let path = head.split(' ').nth(1).unwrap().to_owned();
        let mut body = vec![0; header("content-length").map_or(0, |length| length.parse().unwrap())];
        socket.read_exact(&mut body).await?;
        if let Some(range) = header("range") {
            return self.give_audio(socket, &path, range.strip_prefix("bytes=").unwrap()).await;
        }
        self.asked.lock().unwrap().push(path.clone());
        let answer = if path.starts_with("/sw.js_data") {
            r#"["CgtNYWRlVXBWaXNpdG9yKJj4"]"#.into()
        } else if path.starts_with("/youtubei/v1/player") {
            let first = String::from_utf8(body).unwrap().contains(r#""clientName":"VISIONOS""#);
            let (address, size) = if first { ("first", self.file.len()) } else { ("second", self.other_size) };
            json!({
                "playabilityStatus": { "status": "OK" },
                "videoDetails": { "videoId": ID },
                "streamingData": { "adaptiveFormats": [{
                    "itag": 251, "mimeType": "audio/webm", "bitrate": 130_000, "contentLength": size.to_string(),
                    "url": format!("{site}/videoplayback?{address}"),
                }] },
            })
            .to_string()
        } else {
            return socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        };
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len());
        socket.write_all(&[head.as_bytes(), answer.as_bytes()].concat()).await
    }

    async fn give_audio(&self, mut socket: TcpStream, path: &str, range: &str) -> std::io::Result<()> {
        let (start, end) = range.split_once('-').unwrap();
        let (start, end): (usize, usize) = (start.parse().unwrap(), end.parse().unwrap());
        let (first, size) = if path.ends_with("second") { (false, self.other_size) } else { (true, self.file.len()) };
        // The checks of a new address aren't reading
        if end - start != 1023 {
            self.asked.lock().unwrap().push(range.into());
        }
        if first && end >= self.refuse_from {
            return socket.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
        }
        let head = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{size}\r\nConnection: close\r\n\r\n",
            end - start + 1
        );
        socket.write_all(head.as_bytes()).await?;
        let cut = {
            let mut cut = self.cut.lock().unwrap();
            let now = cut.0 > 0;
            cut.0 = cut.0.saturating_sub(1);
            if now { cut.1 } else { usize::MAX }
        };
        let audio = &self.file[start..=end];
        if first && self.drips && audio.len() != 1024 {
            for drop in audio.chunks(100) {
                socket.write_all(drop).await?;
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            return Ok(());
        }
        let (now, later) = audio.split_at(cut.min(audio.len()));
        socket.write_all(now).await?;
        match &self.more {
            Some(more) if !later.is_empty() => more.acquire().await.unwrap().forget(),
            None if !later.is_empty() => return Ok(()),
            _ => {}
        }
        socket.write_all(later).await
    }

    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }
}

/// A made-up YouTube, and a song from it that is ready to be read.
async fn playing(made_up: MadeUp) -> (Arc<MadeUp>, Engine, Stream) {
    let (made_up, address) = made_up.start().await;
    let routes = vec![Route::VisionPro, Route::YoutubeCreate];
    let engine = Engine::with_youtube(Options { routes, ..Options::default() }, &address).unwrap();
    let stream = engine.stream_without(ID, &[Route::YoutubeCreate]).await.unwrap();
    assert_eq!(stream.url, format!("{address}/videoplayback?first"));
    made_up.asked();
    (made_up, engine, stream)
}

async fn read(engine: &Engine, stream: &mut Stream, start: u64, end: u64) -> Result<Vec<u8>, Error> {
    let (mut part, mut all) = (engine.read_part(stream, start..end), Vec::new());
    while let Some(bytes) = part.next().await? {
        assert!(!bytes.is_empty());
        all.extend(bytes);
    }
    Ok(all)
}

#[tokio::test]
async fn any_part_comes_exactly_and_nothing_more_is_fetched() {
    let size = 1_300_000;
    let (made_up, engine, mut stream) = playing(MadeUp::new(size as usize)).await;
    let ranges = [
        (0, 2, vec!["0-1"]),
        (700_001, 700_100, vec!["700001-700099"]),
        (size - 1, size, vec!["1299999-1299999"]),
        // Longer than the largest piece that every route gives
        (100, size, vec!["100-524387", "524388-1048675", "1048676-1299999"]),
        // The song ends before
        (size - 10, size + 10, vec!["1299990-1299999"]),
        (size, size + 10, vec![]),
        (5, 5, vec![]),
        (size + 5, size + 9, vec![]),
    ];
    for (start, end, asked) in ranges {
        let expected = &made_up.file[start.min(size) as usize..end.min(size) as usize];
        assert!(read(&engine, &mut stream, start, end).await.unwrap() == expected, "{start} to {end}");
        assert_eq!(made_up.asked(), asked, "{start} to {end}");
    }
}

#[tokio::test]
async fn the_first_bytes_are_there_before_the_rest() {
    let more = Some(Semaphore::new(0));
    let (made_up, engine, mut stream) = playing(MadeUp { more, ..MadeUp::new(5000) }).await;
    *made_up.cut.lock().unwrap() = (1, 1500);
    let mut part = engine.read_part(&mut stream, 0..5000);
    let mut all = Vec::new();
    while all.len() < 1500 {
        all.extend(tokio::time::timeout(Duration::from_secs(5), part.next()).await.expect("it waits for the rest").unwrap().unwrap());
    }
    assert_eq!(all, made_up.file[..1500]);
    made_up.more.as_ref().unwrap().add_permits(1);
    while let Some(bytes) = part.next().await.unwrap() {
        all.extend(bytes);
    }
    assert_eq!(all, made_up.file);
}

#[tokio::test]
async fn after_a_lost_connection_it_goes_on_at_the_same_byte() {
    let (made_up, engine, mut stream) = playing(MadeUp::new(9000)).await;
    // More breaks than are allowed without any progress
    *made_up.cut.lock().unwrap() = (4, 1000);
    assert_eq!(read(&engine, &mut stream, 500, 9000).await.unwrap(), made_up.file[500..]);
    assert_eq!(made_up.asked(), ["500-8999", "1500-8999", "2500-8999", "3500-8999", "4500-8999"]);
    assert_eq!(stream.route, Route::VisionPro);
}

#[tokio::test]
async fn another_route_with_the_same_file_goes_on_at_the_same_byte() {
    let (made_up, engine, mut stream) = playing(MadeUp { refuse_from: 600_000, ..MadeUp::new(1_300_000) }).await;
    assert!(read(&engine, &mut stream, 0, 1_300_000).await.unwrap() == made_up.file);
    assert_eq!(stream.route, Route::YoutubeCreate);
    let audio: Vec<_> = made_up.asked().into_iter().filter(|asked| !asked.starts_with('/')).collect();
    assert_eq!(audio, ["0-524287", "524288-1048575", "524288-1048575", "1048576-1299999"]);
}

#[tokio::test]
async fn another_file_is_not_joined_on() {
    let made_up = MadeUp { refuse_from: 600_000, other_size: 1_200_000, ..MadeUp::new(1_300_000) };
    let (made_up, engine, mut stream) = playing(made_up).await;
    let (mut part, mut all) = (engine.read_part(&mut stream, 0..1_300_000), Vec::new());
    let error = loop {
        match part.next().await {
            Ok(bytes) => all.extend(bytes.expect("the song isn't complete")),
            Err(error) => break error,
        }
    };
    assert!(all == made_up.file[..PIECE as usize]);
    assert!(matches!(error, Error::OtherVersion(other) if other.size == 1_200_000 && other.route == Route::YoutubeCreate));
}

#[tokio::test]
async fn the_beginning_fetched_ahead_serves_small_parts_and_then_the_song() {
    let (made_up, engine, _) = playing(MadeUp::new(700_000)).await;
    let next = Song { video_id: ID.into(), title: "Go".into(), artist: "Somebody".into(), duration_ms: None };
    engine.expect(&next, &[Route::YoutubeCreate]).await.unwrap();
    let (mut stream, _) = engine.stream_song(&next, &[]).await.unwrap();
    made_up.asked();
    for (start, end) in [(0, 2), (300, 900)] {
        assert_eq!(read(&engine, &mut stream, start, end).await.unwrap(), made_up.file[start as usize..end as usize]);
    }
    assert_eq!(made_up.asked(), [""; 0]);
    assert!(read(&engine, &mut stream, 10, 700_000).await.unwrap() == made_up.file[10..]);
    assert_eq!(made_up.asked(), ["524288-699999"]);
    // It isn't kept for longer
    read(&engine, &mut stream, 0, 2).await.unwrap();
    assert_eq!(made_up.asked(), ["0-1"]);
}

#[tokio::test]
async fn a_paused_listener_is_no_break() {
    let size = 6_000_000;
    let (made_up, mut engine, mut stream) = playing(MadeUp::new(size)).await;
    let short = reqwest::Client::builder().timeout(Duration::from_millis(300)).no_proxy();
    engine.limit_requests(short.build().unwrap());
    let mut part = engine.read_part(&mut stream, 0..PIECE);
    part.most = Duration::from_millis(300);
    let mut all = part.next().await.unwrap().unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    while let Some(bytes) = part.next().await.unwrap() {
        all.extend(bytes);
    }
    assert!(all == made_up.file[..PIECE as usize]);
    assert_eq!(made_up.asked(), ["0-524287"]);
}

#[tokio::test]
async fn a_route_that_gives_a_little_and_then_stalls_is_left() {
    // Every answer stops after 1000 bytes, and the connection stays open
    let more = Some(Semaphore::new(0));
    let (made_up, engine, mut stream) = playing(MadeUp { more, ..MadeUp::new(9000) }).await;
    *made_up.cut.lock().unwrap() = (2, 1000);
    let mut part = engine.read_part(&mut stream, 0..9000);
    part.most = Duration::from_millis(200);
    let mut all = Vec::new();
    while all.len() < 9000 {
        all.extend(part.next().await.unwrap().unwrap());
    }
    assert_eq!(all, made_up.file);
    drop(part);
    assert_eq!(stream.route, Route::YoutubeCreate);
}

#[tokio::test]
async fn a_route_that_only_drips_is_left() {
    let (made_up, engine, mut stream) = playing(MadeUp { drips: true, ..MadeUp::new(100_000) }).await;
    let started = std::time::Instant::now();
    let mut part = engine.read_part(&mut stream, 0..100_000);
    part.most = Duration::from_millis(200);
    let mut all = Vec::new();
    while let Some(bytes) = part.next().await.unwrap() {
        all.extend(bytes);
    }
    assert!(all == made_up.file);
    // By drops alone it takes 20 seconds
    assert!(started.elapsed() < Duration::from_secs(5));
    assert_eq!(stream.route, Route::YoutubeCreate);
}

#[tokio::test]
async fn nothing_reaches_the_real_youtube() {
    for address in ["https://music.youtube.com", "http://example.org", "http://192.168.0.2:80", "http://localhost.example.org", ""] {
        assert!(Engine::with_youtube(Options::default(), address).is_err(), "{address}");
    }
    let (made_up, engine, _) = playing(MadeUp::new(5000)).await;
    assert!(engine.rustypipe().await.unwrap().music_search_tracks("Go").await.is_err());
    let asked = made_up.asked();
    assert!(!asked.is_empty() && asked.iter().all(|asked| asked == "music.youtube.com:443"), "{asked:?}");
}

#[tokio::test]
async fn only_a_made_up_youtube_may_have_its_audio_on_this_computer() {
    let (_, address) = MadeUp::new(5000).start().await;
    let made_up = crate::youtube::Site::made_up(&address).unwrap();
    let real = crate::youtube::Site::default();
    let (here, there) = (format!("{address}/videoplayback?first"), "https://x.googlevideo.com/videoplayback");
    assert_eq!((made_up.is_audio_server(&here), made_up.is_audio_server(there)), (true, false));
    assert_eq!((real.is_audio_server(&here), real.is_audio_server(there)), (false, true));
    assert!(!made_up.is_audio_server(&format!("{address}/other")));
    // A route that isn't there says so
    let engine = Engine::with_youtube(Options { routes: vec![Route::WebMusic], ..Options::default() }, &address).unwrap();
    let error = engine.stream(ID).await.unwrap_err();
    assert_eq!(error.attempts()[0].failure, Some(Failure::Changed("the player script answered with status 404".into())));
}
