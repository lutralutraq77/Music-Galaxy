//! What you say becomes words (V1 in docs/app.md). The speech model is a made-up one that shows what it was sent.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use galaxy_core::speech::Spoken;
use galaxy_core::store::Kept;
use galaxy_core::Sorry;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::made_up::*;

/// Answers every question the same, and keeps what it was asked.
struct Model {
    address: String,
    asked: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl Model {
    async fn saying(status: &'static str, answer: &'static str, wait: Duration) -> Model {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let kept = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let kept = kept.clone();
                tokio::spawn(async move {
                    let mut question = Vec::new();
                    while !whole(&question) {
                        let mut part = [0; 4096];
                        match stream.read(&mut part).await {
                            Ok(size) if size > 0 => question.extend(&part[..size]),
                            _ => return,
                        }
                    }
                    kept.lock().unwrap().push(question);
                    tokio::time::sleep(wait).await;
                    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len()).as_bytes()).await;
                });
            }
        });
        Model { address, asked }
    }

    fn last(&self) -> Vec<u8> {
        self.asked.lock().unwrap().last().unwrap().clone()
    }
}

fn whole(question: &[u8]) -> bool {
    let Some(end) = question.windows(4).position(|four| four == b"\r\n\r\n") else { return false };
    let head = String::from_utf8_lossy(&question[..end]).to_lowercase();
    let size = head.lines().find_map(|line| line.strip_prefix("content-length: ")).map_or(0, |size| size.parse().unwrap());
    question.len() >= end + 4 + size
}

fn spoken() -> Spoken {
    Spoken { samples: vec![0, 1200, -1200], names: vec!["Björk".into(), "Sigur\r\n--Rós".into()] }
}

async fn with(folder: &Folder, address: &str) -> App {
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    core.keep(Kept { speech: Some(address.into()), ..Kept::default() }).unwrap();
    core
}

#[tokio::test]
async fn the_model_gets_the_sound_and_gives_words() {
    let (folder, model) = (Folder::new(), Model::saying("200 OK", r#"{"text": " Play Björk.\n"}"#, Duration::ZERO).await);
    let core = with(&folder, &model.address).await;
    assert_eq!(core.words(&spoken()).await, Ok("Play Björk".into()));
    let asked = model.last();
    let read = String::from_utf8_lossy(&asked);
    assert!(read.starts_with("POST /inference HTTP/1.1"), "{read}");
    assert!(read.contains("name=\"prompt\"\r\n\r\nBjörk, Sigur--Rós\r\n"), "{read}");
    // One channel, 16,000 samples a second of two bytes, and then the three samples
    let sound = asked.windows(4).position(|four| four == b"RIFF").unwrap();
    assert_eq!(asked[sound + 22..sound + 28], [1, 0, 0x80, 0x3e, 0, 0]);
    assert_eq!(asked[sound + 40..sound + 50], [6, 0, 0, 0, 0, 0, 0xb0, 0x04, 0x50, 0xfb]);
    assert!(asked[sound + 50..].starts_with(b"\r\n--"));
}

#[tokio::test]
async fn an_address_with_a_path_is_used_as_it_is() {
    let (folder, model) = (Folder::new(), Model::saying("200 OK", r#"{"text": ""}"#, Duration::ZERO).await);
    let core = with(&folder, &format!("{}/v1/audio/transcriptions", model.address)).await;
    assert_eq!(core.words(&spoken()).await, Ok(String::new()));
    assert!(model.last().starts_with(b"POST /v1/audio/transcriptions HTTP/1.1"));
}

#[tokio::test]
async fn a_model_that_is_slow_or_broken_is_given_up_on() {
    for (status, answer, wait) in [("200 OK", r#"{"text": "late"}"#, 1500), ("500 Broken", "", 0), ("200 OK", "not json", 0)] {
        let (folder, model) = (Folder::new(), Model::saying(status, answer, Duration::from_millis(wait)).await);
        assert_eq!(with(&folder, &model.address).await.words(&spoken()).await, Err(Sorry::NotNow), "{status} {answer}");
    }
    let (folder, model) = (Folder::new(), Model::saying("200 OK", r#"{"text": "long"}"#, Duration::ZERO).await);
    let endless = Spoken { samples: vec![0; 16_000 * 31], names: vec![] };
    assert_eq!(with(&folder, &model.address).await.words(&endless).await, Err(Sorry::NotNow));
}

#[tokio::test]
async fn the_app_knows_whether_there_is_a_model() {
    let folder = Folder::new();
    let nobody = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let core = with(&folder, &format!("http://{nobody}")).await;
    assert!(!core.can_hear().await);
    assert_eq!(core.words(&spoken()).await, Err(Sorry::NotNow));
    // It may not know its first page. It is there all the same
    let model = Model::saying("404 Not Found", "", Duration::ZERO).await;
    core.keep(Kept { speech: Some(model.address.clone()), ..Kept::default() }).unwrap();
    assert!(core.can_hear().await);
    core.keep(Kept::default()).unwrap();
    assert!(!core.can_hear().await);
    assert_eq!(core.keep(Kept { speech: Some("localhost:8080".into()), ..Kept::default() }), Err(Sorry::NotAnAddress));
}
