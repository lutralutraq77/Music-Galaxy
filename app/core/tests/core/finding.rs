use std::sync::atomic::Ordering;

use galaxy_core::songs::{self, Page, Trouble, Who};
use galaxy_core::Sorry;

use crate::made_up::*;

fn who(name: &str, albums: &[&str]) -> Who {
    Who { name: name.into(), albums: albums.iter().map(|title| title.to_string()).collect() }
}

fn titles(songs: &songs::Songs) -> Vec<&str> {
    songs.songs.iter().map(|track| track.title.as_str()).collect()
}

#[tokio::test]
async fn the_best_known_song_comes_first_and_other_versions_last() {
    let theirs = [
        track("Holy Roller (Live)", "Spiritbox", ""),
        track("Circle With Me", "Spiritbox", "Eternal Blue"),
        track("Holy Roller", "Spiritbox", ""),
        track("Circle With Me - Remastered 2024", "Spiritbox", ""),
        track("Somebody Else's Song", "A Friend", ""),
        track("Live Forever", "Spiritbox, A Friend", ""),
    ];
    let music = Music { artists: vec![("1", "Spiritbox", page(&theirs, &["Eternal Blue"]))], ..Music::default() };
    let songs = songs::of(&music, &who("Spiritbox", &["Eternal Blue"])).await.unwrap();
    assert!(songs.sure);
    assert_eq!(titles(&songs), ["Circle With Me", "Holy Roller", "Live Forever"]);
}

#[tokio::test]
async fn albums_tell_two_of_the_same_name_apart() {
    let music = Music {
        artists: vec![
            ("1", "Avalon", page(&[track("Gospel", "Avalon", "")], &["A Maze of Grace"])),
            ("0", "Avalon Emerson", page(&[track("Dance", "Avalon Emerson", "")], &["Whities"])),
            ("2", "AVALON", page(&[track("Doom", "AVALON", "")], &["New"])),
        ],
        releases: [("2", vec!["Mystic Places".to_string()])].into(),
        ..Music::default()
    };
    let songs = songs::of(&music, &who("Avalon", &["Mystic Places"])).await.unwrap();
    assert_eq!((titles(&songs), songs.sure), (vec!["Doom"], true));
    // Neither fits: the first one, but never as if it were certain
    let songs = songs::of(&music, &who("Avalon", &["Something Else"])).await.unwrap();
    assert_eq!((titles(&songs), songs.sure), (vec!["Gospel"], false));
    let songs = songs::of(&music, &who("Avalon", &[])).await.unwrap();
    assert!(!songs.sure);
}

#[tokio::test]
async fn an_album_named_after_the_artist_proves_nothing() {
    let music = Music { artists: vec![("1", "Blurred", page(&[track("A", "Blurred", "Blurred")], &["Blurred"]))], ..Music::default() };
    assert!(!songs::of(&music, &who("Blurred", &["Blurred", "Real One"])).await.unwrap().sure);
}

#[tokio::test]
async fn a_name_in_another_alphabet_needs_two_albums_to_agree() {
    let mut found = track("Летучий фрегат", "Nastya", "Невеста");
    found.artist_id = Some("1".into());
    let mut music = Music {
        artists: vec![("1", "Nastya", page(&[found.clone()], &[]))],
        releases: [("1", vec!["Невеста".to_string(), "Тацу".to_string()])].into(),
        tracks: vec![found],
        ..Music::default()
    };
    let nastya = who("Настя", &["Тацу", "Невеста"]);
    let songs = songs::of(&music, &nastya).await.unwrap();
    assert_eq!((titles(&songs), songs.sure), (vec!["Летучий фрегат"], true));
    music.releases = [("1", vec!["Невеста".to_string()])].into();
    assert_eq!(songs::of(&music, &nastya).await, Err(Trouble::Nobody));
}

#[tokio::test]
async fn a_long_name_is_enough_if_nobody_else_has_it() {
    let one = ("1", "Krassimira Stoyanova", page(&[track("Otello", "Krassimira Stoyanova", "")], &[]));
    let singer = who("Krassimira Stoyanova", &["Slavic Heroines"]);
    let mut music = Music { artists: vec![one.clone()], ..Music::default() };
    assert!(songs::of(&music, &singer).await.unwrap().sure);
    music.artists.push(("2", "Krassimira Stoyanova", one.2));
    assert!(!songs::of(&music, &singer).await.unwrap().sure);
}

#[tokio::test]
async fn songs_are_remembered_also_after_a_restart_and_without_internet() {
    let folder = Folder::new();
    let music = Music { artists: vec![("1", "Poppy", page(&[track("new way out", "Poppy", "Negative Spaces")], &[]))], ..Music::default() };
    let poppy = who("Poppy", &["Negative Spaces"]);
    let first = core(&YouTube::default(), &music, &folder.0).await.songs(&poppy).await.unwrap();
    let asked = music.asked.lock().unwrap().len();
    music.offline.store(true, Ordering::SeqCst);
    let again = core(&YouTube::default(), &music, &folder.0).await;
    assert_eq!(again.songs(&poppy).await.unwrap(), first);
    assert_eq!(music.asked.lock().unwrap().len(), asked);
    assert_eq!(again.songs(&who("Cannons", &[])).await, Err(Sorry::Offline));
}

#[tokio::test]
async fn a_missing_page_hides_nobody_else() {
    // The first of the name has no page any more
    let music = Music { artists: vec![("gone", "Poppy", Page::default()), ("2", "Poppy", page(&[track("new way out", "Poppy", "Negative Spaces")], &[]))], ..Music::default() };
    let found = songs::of(&music, &who("Poppy", &["Negative Spaces"])).await.unwrap();
    assert!(found.sure);
    assert_eq!(titles(&found), ["new way out"]);
}
