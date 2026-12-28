use std::time::{Duration, Instant};

use engine_server::Times;
use tokio::io::AsyncReadExt;

use crate::made_up::*;

const NO: (u16, &str) = (401, "NOT_ALLOWED");

fn refused(reply: &Reply, (status, word): (u16, &str)) {
    assert_eq!(reply.error(), (status, word.into()));
    assert_eq!(reply.headers["www-authenticate"], "Bearer");
}

#[tokio::test]
async fn nobody_gets_in_without_the_right_key() {
    // C5
    let server = start().await;
    let key = server.key.clone();
    let song = format!("/v1/songs/{SONG}");
    for path in [song.as_str(), "/v1/status", "/", "/nothing", "/v1/songs/short"] {
        refused(&server.ask("GET", path, &[]).await, NO);
        refused(&server.ask("POST", path, &[]).await, NO);
    }
    let changed = format!("{}{}", &key[..63], if key.ends_with('0') { '1' } else { '0' });
    for header in [format!("Bearer {changed}"), format!("Basic {key}"), key.clone(), "Bearer ".into(), "Bearer phone".into()] {
        refused(&server.ask("GET", &song, &[("Authorization", &header)]).await, NO);
    }
    refused(&server.ask("GET", &format!("{song}?key={key}"), &[]).await, NO);
    assert_eq!(server.ask("GET", &song, &[("Authorization", &format!("bearer {key}"))]).await.status, 200);
}

#[tokio::test]
async fn a_ticket_is_only_for_its_own_file_and_not_for_ever() {
    // C5
    let server = start().await;
    let path = server.find(SONG).await;
    let ticket = path.split_once('=').unwrap().1;
    let bearer = format!("Bearer {}", server.key);
    let last = if path.ends_with('0') { "1" } else { "0" };
    for wrong in [
        path.replace(SONG, OTHER_SONG),
        path.replace(&SIZE.to_string(), "1300001"),
        format!("{}{last}", &path[..path.len() - 1]),
        path.split_once('?').unwrap().0.into(),
        format!("{path}&ticket={ticket}"),
        format!("/v1/songs/{SONG}/audio/nonsense?ticket={ticket}"),
    ] {
        // A key doesn't help here either
        refused(&server.ask("GET", &wrong, &[("Authorization", &bearer)]).await, NO);
    }
    assert_eq!(server.ask("GET", &path, &[]).await.status, 200);

    let short = start_with(Default::default(), Times { ticket: Duration::ZERO, ..times() }).await;
    let path = short.find(SONG).await;
    refused(&short.ask("GET", &path, &[]).await, (401, "TICKET_EXPIRED"));
}

#[tokio::test]
async fn a_removed_key_stops_at_once_and_its_music_too() {
    // C5
    let server = start().await;
    let path = server.find(HUGE).await;
    let mut playing = server.send("GET", &path, &[]).await;
    let mut some = vec![0; 100_000];
    playing.read_exact(&mut some).await.unwrap();
    let other = command(&server.folder, &["key", "add", "tablet"]).unwrap();

    command(&server.folder, &["key", "remove", "phone"]).unwrap();
    // A new key with the old name is another key
    command(&server.folder, &["key", "add", "phone"]).unwrap();
    refused(&server.get("/v1/status").await, NO);
    refused(&server.ask("GET", &path, &[]).await, NO);
    // What the system still held for it is gone too, even if it reads slowly
    tokio::time::sleep(Duration::from_millis(500)).await;
    let started = Instant::now();
    let mut rest = Vec::new();
    let end = playing.read_to_end(&mut rest).await;
    assert_eq!(end.unwrap_err().kind(), std::io::ErrorKind::ConnectionReset);
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_eq!(server.ask("GET", "/v1/status", &[("Authorization", &format!("Bearer {other}"))]).await.status, 200);
    // The promise is 5 seconds
    assert!(Times::default().look <= Duration::from_secs(2));
}

#[tokio::test]
async fn without_any_key_only_health_answers() {
    // C6
    let server = start_in(folder(), "0".repeat(64), Default::default(), times()).await;
    assert_eq!(server.ask("GET", "/health", &[]).await.status, 200);
    refused(&server.get("/v1/status").await, NO);
    assert!(server.log.text().contains("engine-server key add NAME"));
}

#[tokio::test]
async fn damaged_files_let_nobody_in_and_do_not_crash() {
    // C10
    let server = start().await;
    let path = server.find(SONG).await;
    let keys = server.folder.join("keys.json");
    let good = std::fs::read(&keys).unwrap();
    let half = &good[..good.len() / 2];
    for bad in [&b""[..], half, b"{}", b"{\"keys\":[{\"name\":\"phone\"}]}", b"\xff\xfe"] {
        std::fs::write(&keys, bad).unwrap();
        refused(&server.get("/v1/status").await, NO);
        refused(&server.ask("GET", &path, &[]).await, NO);
        assert!(command(&server.folder, &["key", "add", "new"]).unwrap_err().contains("damaged"));
        assert_eq!(std::fs::read(&keys).unwrap(), bad);
    }
    assert!(server.log.text().contains("damaged"));
    std::fs::write(&keys, &good).unwrap();
    assert_eq!(server.get("/v1/status").await.status, 200);

    std::fs::write(server.folder.join("secret"), "half").unwrap();
    let next = start_in(server.folder.clone(), server.key.clone(), Default::default(), times()).await;
    refused(&next.ask("GET", &path, &[]).await, NO);
    let path = next.find(SONG).await;
    assert_eq!(next.ask("GET", &path, &[]).await.status, 200);
    assert!(next.log.text().contains("secret"));
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_full_disk_or_a_read_only_one_does_not_crash_it() {
    // C10
    let folder = folder();
    let key = command(&folder, &["key", "add", "phone"]).unwrap();
    let before = std::fs::read(folder.join("keys.json")).unwrap();
    // Everything written to /dev/full fails as on a full disk
    for name in ["keys.new", "secret.new"] {
        std::os::unix::fs::symlink("/dev/full", folder.join(name)).unwrap();
    }
    assert!(command(&folder, &["key", "add", "tablet"]).unwrap_err().contains("can't be saved"));
    assert_eq!(std::fs::read(folder.join("keys.json")).unwrap(), before);
    let server = start_in(folder, key, Default::default(), times()).await;
    let path = server.find(SONG).await;
    assert_eq!(server.ask("GET", &path, &[]).await.status, 200);
    assert!(server.log.text().contains("can't be written"));

    // Nobody can write here, not even root
    let locked = std::path::PathBuf::from("/proc/self");
    assert!(command(&locked, &["key", "add", "phone"]).is_err());
    assert!(Keys::open(&locked, Log::new(Written::default())).id_of("x").is_none());
}

#[cfg(target_os = "linux")]
use engine_server::{Keys, Log};

#[cfg(unix)]
#[tokio::test]
async fn only_the_program_can_read_its_files() {
    // R6
    use std::os::unix::fs::PermissionsExt;
    let server = start().await;
    for name in ["keys.json", "secret"] {
        let mode = std::fs::metadata(server.folder.join(name)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "{name}");
    }
    let kept = std::fs::read_to_string(server.folder.join("keys.json")).unwrap();
    assert!(!kept.contains(&server.key));
}
