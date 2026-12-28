use std::collections::HashMap;
use std::sync::atomic::Ordering;

use galaxy_core::songs::{self, Page, Track, Trouble, Who};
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

#[tokio::test]
async fn an_artists_picture_is_the_one_of_their_own_channel_and_is_kept() {
    let folder = Folder::new();
    let songs = [track("Berghain", "Björk", "One"), track("Army of Me", "Björk", "Post")];
    let picture = b"\xff\xd8\xff and so on".to_vec();
    let music = Music {
        artists: vec![("1", "Björk", page(&songs, &["Post"]))],
        // A song with a friend is on the friend's channel
        channels: HashMap::from([("Berghain___", ("ROSALÍA", "https://yt3.ggpht.com/friend=s176-c")), ("Army of Me_", ("björk Official", "https://yt3.ggpht.com/ytc/her_own-1=s176-c"))]),
        ..Music::default()
    };
    let shop = Shop { faces: HashMap::from([("https://yt3.ggpht.com/ytc/her_own-1=s176-c", picture.clone())]), ..Shop::default() };
    let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    for _ in 0..2 {
        assert_eq!(app.face(&who("Björk", &["Post"]), false).await, Ok(Some("her_own-1".into())));
    }
    assert_eq!(app.face_picture("her_own-1"), Some((picture.clone(), "image/jpeg")));
    assert_eq!(app.face_picture("../yours.json"), None);
    assert_eq!(shop.questions(), 1, "fetched once");
    // Also after a restart and without internet
    music.offline.store(true, Ordering::SeqCst);
    shop.offline.store(true, Ordering::SeqCst);
    let again = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    assert_eq!(again.face(&who("Björk", &["Post"]), false).await, Ok(Some("her_own-1".into())));
    assert_eq!(again.face(&who("Poppy", &["Flux"]), false).await, Err(Sorry::Offline));
}

#[tokio::test]
async fn nobody_gets_somebody_elses_picture() {
    let picture = "https://yt3.ggpht.com/a=s176";
    let face = |channel: &'static str, known: &'static str| async move {
        let folder = Folder::new();
        let music = Music { artists: vec![("1", "Death", page(&[track("Crystal Mountain", "Death", "Symbolic")], &[]))], channels: HashMap::from([("Crystal Mou", (channel, picture))]), ..Music::default() };
        let shop = Shop { faces: HashMap::from([(picture, b"\xff\xd8\xff".to_vec())]), ..Shop::default() };
        with_shop(&YouTube::default(), &music, &shop, &folder.0).await.face(&who("Death", &[known]), false).await.unwrap().is_some()
    };
    for theirs in ["Death - Topic", "DeathVEVO", "Death Official Channel"] {
        assert!(face(theirs, "Symbolic").await, "{theirs}");
    }
    assert!(!face("Death Metal Hits", "Symbolic").await);
    // Another artist called Death
    assert!(!face("Death", "An album only the map knows").await);
}

#[tokio::test]
async fn the_many_in_the_galaxy_get_a_small_picture_and_push_nobody_out() {
    let folder = Folder::new();
    let theirs = |name: &str, song: &str| page(&[track(song, name, "")], &[]);
    let music = Music {
        artists: vec![("1", "Poppy", theirs("Poppy", "Scary")), ("2", "Muse", theirs("Muse", "Uprising"))],
        channels: HashMap::from([("Scary______", ("Poppy", "https://yt3.ggpht.com/poppy=s176")), ("Uprising___", ("Muse", "https://yt3.ggpht.com/muse=s176"))]),
        ..Music::default()
    };
    let shop = Shop { faces: ["https://yt3.ggpht.com/poppy=s176", "https://yt3.ggpht.com/muse=s176"].map(|at| (at, b"\xff\xd8\xff".to_vec())).into(), ..Shop::default() };
    let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    for name in ["Poppy", "Muse"] {
        assert_eq!(app.face(&who(name, &[]), true).await, Ok(Some(format!("{}~small", name.to_lowercase()))));
    }
    assert!(app.face_picture("poppy~small").is_some());
    assert_eq!(app.face_picture("poppy"), None);
    assert_eq!(shop.asked.lock().unwrap()[0], "face https://yt3.ggpht.com/poppy=s176 96");
    assert!(!folder.0.join("songs.json").exists(), "their songs were kept");
    // The large one of the same channel needs no other question to YouTube Music
    let before = music.asked.lock().unwrap().len();
    assert_eq!(app.face(&who("Poppy", &[]), false).await, Ok(Some("poppy".into())));
    assert_eq!(music.asked.lock().unwrap().len(), before);
    // Both are still known after a restart, although they came right after each other
    drop(app);
    music.offline.store(true, Ordering::SeqCst);
    let again = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    assert_eq!(again.face(&who("Muse", &[]), true).await, Ok(Some("muse~small".into())));
}

#[tokio::test]
async fn an_artist_known_from_an_older_version_gets_their_own_picture_too() {
    let folder = Folder::new();
    let song = Track { artist_id: Some("UCfinntroll".into()), ..track("Trollhammaren", "Finntroll", "") };
    let music = Music {
        artists: vec![("1", "Finntroll", page(&[song], &[]))],
        channels: HashMap::from([("Trollhammar", ("Season of Mist", "https://yt3.ggpht.com/label=s176")), ("UCfinntroll", ("Finntroll - Topic", "https://yt3.ggpht.com/theirs=s176"))]),
        ..Music::default()
    };
    let shop = Shop { faces: HashMap::from([("https://yt3.ggpht.com/theirs=s176", b"\xff\xd8\xff".to_vec())]), ..Shop::default() };
    let finntroll = who("Finntroll", &[]);
    let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    app.songs(&finntroll).await.unwrap();
    drop(app);
    // It didn't write whose page a song is on
    let file = folder.0.join("songs.json");
    let old = std::fs::read_to_string(&file).unwrap().replace("artist_id", "not_there_yet");
    std::fs::write(&file, old).unwrap();
    let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    assert_eq!(app.face(&finntroll, true).await, Ok(Some("theirs~small".into())));
}

#[tokio::test]
async fn an_artist_whose_songs_are_on_a_labels_channel_gets_their_own_picture() {
    let label = ("Season of Mist", "https://yt3.ggpht.com/label=s176");
    let own = track("Trollhammaren", "Finntroll", "Nattfödd");
    let songs = [Track { artist_id: Some("UCfinntroll".into()), ..own }, track("Jaktens Tid", "Finntroll", "")];
    let face = |made: (&'static str, &'static str)| {
        let music = Music { channels: HashMap::from([("Trollhammar", label), ("Jaktens Tid", label), ("UCfinntroll", made)]), ..Music::default() };
        let songs = songs.clone();
        async move { songs::face(&music, "Finntroll", &songs).await }
    };
    assert_eq!(face(("Finntroll - Topic", "theirs")).await, Ok(Some("theirs".into())));
    assert_eq!(face(label).await, Ok(None));
}
