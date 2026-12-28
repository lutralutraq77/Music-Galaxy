use std::sync::atomic::Ordering;

use galaxy_core::Sorry;

use crate::made_up::*;

fn song(id: &str) -> galaxy_core::songs::Track {
    galaxy_core::songs::Track { video_id: id.into(), ..track("Song", "Somebody", "") }
}

#[tokio::test]
async fn the_window_gets_the_whole_song_or_any_part_of_it() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let found = core.find(&song("goodsong_01")).await.unwrap();
    assert_eq!((found.seconds, found.loudness, found.instead, found.wrong_key), (Some(200.5), Some(3.5), None, false));
    for origin in [WINDOW, "http://tauri.localhost"] {
        let all = get(&found.address, &[("Origin", origin)]).await;
        assert_eq!((all.status, all.header("Access-Control-Allow-Origin")), (200, Some(origin)));
        assert_eq!(all.header("Content-Type"), Some("audio/webm; codecs=\"opus\""));
        assert!(all.body == audio(0, SIZE));
    }
    let part = get(&found.address, &[("Origin", WINDOW), ("Range", "bytes=700000-")]).await;
    assert_eq!((part.status, part.header("Content-Range")), (206, Some("bytes 700000-1299999/1300000")));
    assert!(part.body == audio(700_000, SIZE));
}

#[tokio::test]
async fn a_song_found_ahead_isnt_searched_again() {
    let (folder, youtube) = (Folder::new(), YouTube::default());
    let core = core(&youtube, &Music::default(), &folder.0).await;
    let ahead = core.find(&song("goodsong_01")).await.unwrap();
    assert_eq!(core.find(&song("goodsong_01")).await.unwrap(), ahead);
    assert_eq!(youtube.0.finds.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn nobody_else_gets_the_sound() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let address = core.find(&song("goodsong_01")).await.unwrap().address;
    assert!(address.starts_with("http://127.0.0.1:"));
    let secret = address.split('/').nth(3).unwrap();
    assert!(secret.len() == 32);
    let wrong = address.replace(secret, &"0".repeat(32));
    for (address, headers) in [
        (address.as_str(), vec![]),
        (address.as_str(), vec![("Origin", "https://example.com")]),
        (address.as_str(), vec![("Origin", "null")]),
        (wrong.as_str(), vec![("Origin", WINDOW)]),
    ] {
        let got = get(address, &headers).await;
        assert_eq!(got.status, 401);
        assert!(!got.body.windows(8).any(|part| part == audio(0, 8)));
    }
    assert_eq!(get(&address, &[("Origin", "https://example.com")]).await.header("Access-Control-Allow-Origin"), None);
    assert_eq!(request("POST", &address, &[("Origin", WINDOW), ("Content-Length", "0")]).await.status, 405);
    // New at every start
    let again = crate::made_up::core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_ne!(again.find(&song("goodsong_01")).await.unwrap().address.split('/').nth(3), Some(secret));
}

#[tokio::test]
async fn what_cant_be_played_is_said_in_a_word_without_anything_private() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    for (id, sorry) in [
        ("agelimit__1", Sorry::AgeRestricted),
        ("gonesong__1", Sorry::Unavailable),
        ("offline___1", Sorry::Offline),
        ("noroute___1", Sorry::NotNow),
    ] {
        assert_eq!(core.find(&song(id)).await, Err(sorry));
    }
    let other = core.find(&song("refusedsong")).await.unwrap();
    assert!(!format!("{other:?}").contains(SECRET));
    let instead = other.instead.unwrap();
    assert_eq!((instead.title.as_str(), instead.artist.as_str(), instead.same), ("Another one", "Somebody", false));
}
