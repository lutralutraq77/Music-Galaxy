//! A page to try the engine by ear: cargo run --release --example listen
//! It opens only on this computer, at http://127.0.0.1:8750

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use playback_engine::{Engine, Options, Song, Stream};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

const PORT: u16 = 8750;
const PIECE: u64 = 512 * 1024;
const PAGE: &str = include_str!("listen.html");

struct Player {
    engine: Engine,
    /// The songs asked for so far, by number
    streams: Mutex<Vec<Stream>>,
}

#[tokio::main]
async fn main() {
    let player = Arc::new(Player { engine: Engine::new(Options::default()).expect("the engine starts"), streams: Mutex::default() });
    player.engine.prepare().await;
    // Only this computer can reach this address
    let listener = TcpListener::bind(("127.0.0.1", PORT)).await.expect("port 8750 is free");
    println!("Open http://127.0.0.1:{PORT} in your browser. Close this window to stop.");
    while let Ok((socket, _)) = listener.accept().await {
        let player = player.clone();
        tokio::spawn(async move {
            let _ = answer(&player, socket).await;
        });
    }
}

async fn answer(player: &Player, socket: TcpStream) -> std::io::Result<()> {
    let mut socket = BufReader::new(socket);
    let mut first = String::new();
    socket.read_line(&mut first).await?;
    let (mut start, mut ours) = (0, false);
    loop {
        let mut line = String::new();
        if socket.read_line(&mut line).await? == 0 || line.trim().is_empty() {
            break;
        }
        let line = line.trim().to_lowercase();
        if let Some(range) = line.strip_prefix("range: bytes=") {
            start = range.split('-').next().and_then(|start| start.parse().ok()).unwrap_or(0);
        }
        // Another website that finds its way here has another name
        ours |= line == format!("host: 127.0.0.1:{PORT}") || line == format!("host: localhost:{PORT}");
    }
    let path = first.split(' ').nth(1).unwrap_or("/");
    let Some(url) = url::Url::parse("http://127.0.0.1").ok().and_then(|base| base.join(path).ok()).filter(|_| ours) else {
        return say(&mut socket, "403 Forbidden", "text/plain", "", b"").await;
    };
    let asked: HashMap<String, String> = url.query_pairs().into_owned().collect();
    let value = |name: &str| asked.get(name).cloned().unwrap_or_default();
    let song = Song { video_id: value("id"), title: value("title"), artist: value("artist"), duration_ms: value("ms").parse().ok() };
    let result = match url.path() {
        "/" => return say(&mut socket, "200 OK", "text/html; charset=utf-8", "", PAGE.as_bytes()).await,
        "/audio" => return audio(player, &mut socket, value("n").parse().unwrap_or(usize::MAX), start).await,
        "/search" => search(player, &value("q")).await,
        "/expect" => {
            let _ = player.engine.expect(&song, &[]).await;
            json!(true)
        }
        "/play" => {
            let started = Instant::now();
            match player.engine.stream_song(&song, &[]).await {
                Ok((stream, substitute)) => {
                    let took = started.elapsed().as_millis() as u64;
                    let other = substitute.map(|other| json!({ "kind": other.same.name(), "title": other.title, "artist": other.artist }));
                    let mut streams = player.streams.lock().unwrap();
                    let answer = json!({ "n": streams.len(), "took": took, "route": stream.route.to_string(), "seconds": stream.duration_ms.map(|ms| ms / 1000), "other": other });
                    streams.push(stream);
                    answer
                }
                Err(error) => json!({ "error": error.to_string() }),
            }
        }
        _ => return say(&mut socket, "404 Not Found", "text/plain", "", b"").await,
    };
    say(&mut socket, "200 OK", "application/json", "", result.to_string().as_bytes()).await
}

async fn search(player: &Player, words: &str) -> Value {
    let query = match player.engine.rustypipe().await {
        Ok(query) => query,
        Err(failure) => return json!({ "error": failure.to_string() }),
    };
    match query.music_search_tracks(words).await {
        Ok(found) => {
            let songs = found.items.items.into_iter().take(12).map(|item| {
                let artist: Vec<String> = item.artists.into_iter().map(|artist| artist.name).collect();
                json!({ "id": item.id, "title": item.name, "artist": artist.join(", "), "album": item.album.map(|album| album.name), "seconds": item.duration })
            });
            json!(songs.collect::<Vec<_>>())
        }
        Err(_) => json!({ "error": "the search failed" }),
    }
}

/// One piece at a time: the browser asks for the next one itself.
async fn audio(player: &Player, socket: &mut BufReader<TcpStream>, n: usize, start: u64) -> std::io::Result<()> {
    let stream = player.streams.lock().unwrap().get(n).cloned();
    let Some(mut stream) = stream.filter(|stream| start < stream.size) else {
        return say(socket, "404 Not Found", "text/plain", "", b"").await;
    };
    // In the engine's own steps, so that a piece it has ready is used
    let from = start / PIECE * PIECE;
    match player.engine.read(&mut stream, from).await {
        Ok(piece) => {
            let piece = &piece[(start - from) as usize..];
            let range = format!("Accept-Ranges: bytes\r\nContent-Range: bytes {start}-{}/{}\r\n", start + piece.len() as u64 - 1, stream.size);
            let kind = stream.mime.split(';').next().unwrap_or("audio/webm").to_owned();
            // Another route may have taken over
            if let Some(kept) = player.streams.lock().unwrap().get_mut(n) {
                *kept = stream;
            }
            say(socket, "206 Partial Content", &kind, &range, piece).await
        }
        Err(_) => say(socket, "502 Bad Gateway", "text/plain", "", b"").await,
    }
}

async fn say(socket: &mut BufReader<TcpStream>, status: &str, kind: &str, more: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{more}Connection: close\r\n\r\n", body.len());
    socket.write_all(head.as_bytes()).await?;
    socket.write_all(body).await?;
    socket.flush().await
}
