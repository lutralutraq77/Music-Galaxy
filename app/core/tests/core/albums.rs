use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use galaxy_core::albums::{Release, Song, Sought, Wanted};
use galaxy_core::songs::Track;
use galaxy_core::Sorry;

use crate::made_up::*;

fn wanted(title: &str, year: u32) -> Wanted {
    Wanted { artist: "Björk".into(), title: title.into(), year: Some(year) }
}

fn sought(title: &str, album: &str, seconds: u32) -> Sought {
    Sought { artist: "Björk".into(), title: title.into(), album: album.into(), seconds: Some(seconds) }
}

fn edition(date: &str, songs: &[&str]) -> Release {
    Release { date: date.into(), songs: songs.iter().map(|title| Song { title: title.to_string(), artist: String::new(), seconds: Some(200) }).collect() }
}

fn recording(id: &str, title: &str, album: &str, seconds: u32) -> Track {
    Track { video_id: id.into(), seconds: Some(seconds), ..track(title, "Björk", album) }
}

#[tokio::test]
async fn an_album_shows_the_songs_of_its_first_edition_and_is_kept() {
    let folder = Folder::new();
    let editions = vec![edition("2005", &["Army of Me", "Hyperballad", "Extra"]), edition("1995", &["Reissue of that year"]), edition("1995-06-07", &["Army of Me", "Hyperballad"]), edition("1990", &[]), edition("", &["No date"])];
    let shop = Shop { groups: vec![group(1, "Post", "Someone Else", 1995), group(2, "Post", "Björk", 1995)], releases: HashMap::from([(id(2), editions)]), ..Shop::default() };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    let album = app.album(&wanted("Post", 1995)).await.unwrap();
    assert_eq!(album.mbid, id(2));
    assert_eq!(album.songs.iter().map(|song| song.title.as_str()).collect::<Vec<_>>(), ["Army of Me", "Hyperballad"]);
    assert_eq!(app.album(&wanted("Unknown", 1995)).await, Err(Sorry::Nobody));
    // Also after a restart and without internet
    shop.offline.store(true, Ordering::SeqCst);
    let music = Music::default();
    music.offline.store(true, Ordering::SeqCst);
    let again = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    assert_eq!(again.album(&wanted("Post", 1995)).await.unwrap(), album);
    assert_eq!(again.album(&wanted("Debut", 1993)).await, Err(Sorry::Offline));
}

#[tokio::test]
async fn youtube_music_names_the_songs_when_musicbrainz_doesnt() {
    let on = |title: &str| edition("", &[title]).songs;
    let theirs = vec![(group(3, "Post", "Someone Else", 1995), on("Not this one")), (group(4, "Post (Deluxe)", "Björk", 2020), on("Extra")), (group(5, "Post", "Björk", 1995), on("Army of Me"))];
    let music = Music { albums: theirs, ..Music::default() };
    let first = |album: galaxy_core::albums::Album| (album.mbid, album.songs[0].title.clone());
    let known = Shop { groups: vec![group(2, "Post", "Björk", 1995)], releases: HashMap::from([(id(2), vec![edition("1995", &["From MusicBrainz"])])]), ..Shop::default() };
    // Out of reach, slow, or without the album
    let away = known.clone();
    away.offline.store(true, Ordering::SeqCst);
    for shop in [away.clone(), Shop { slow: true, offline: Default::default(), ..known.clone() }, Shop::default()] {
        let folder = Folder::new();
        let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
        assert_eq!(first(app.album(&wanted("Post", 1995)).await.unwrap()), (String::new(), "Army of Me".into()));
        // Once MusicBrainz answers again, its songs count
        let app = with_shop(&YouTube::default(), &music, &Shop { offline: Default::default(), ..known.clone() }, &folder.0).await;
        assert_eq!(first(app.album(&wanted("Post", 1995)).await.unwrap()), (id(2), "From MusicBrainz".into()));
        assert_eq!(app.album(&wanted("Unknown", 1995)).await, Err(Sorry::Nobody));
    }
    // YouTube answers, so it isn't the internet
    let folder = Folder::new();
    let app = with_shop(&YouTube::default(), &music, &away, &folder.0).await;
    assert_eq!(app.album(&wanted("Unknown", 1995)).await, Err(Sorry::NotNow));
}

#[tokio::test]
async fn an_album_opens_at_once_and_its_first_edition_comes_later() {
    let folder = Folder::new();
    let music = Music { albums: vec![(group(5, "Post", "Björk", 1995), edition("", &["Army of Me"]).songs)], ..Music::default() };
    let known = Shop { groups: vec![group(2, "Post", "Björk", 1995)], releases: HashMap::from([(id(2), vec![edition("1995", &["From MusicBrainz"])])]), ..Shop::default() };
    let first = |album: galaxy_core::albums::Album| (album.mbid, album.songs[0].title.clone());
    let there = (String::new(), "Army of Me".to_string());
    // MusicBrainz takes its time
    let app = with_shop(&YouTube::default(), &music, &Shop { slow: true, ..known.clone() }, &folder.0).await;
    let start = Instant::now();
    assert_eq!(first(app.album(&wanted("Post", 1995)).await.unwrap()), there);
    assert!(start.elapsed() < Duration::from_secs(1), "{:?}", start.elapsed());
    let asked = music.asked.lock().unwrap().len();
    assert_eq!(first(app.album(&wanted("Post", 1995)).await.unwrap()), there);
    assert_eq!(music.asked.lock().unwrap().len(), asked, "it is remembered");
    // MusicBrainz is too busy at first, for longer than it is asked again
    known.offline.store(true, Ordering::SeqCst);
    let app = Arc::new(with_shop(&YouTube::default(), &music, &known, &folder.0).await);
    let working = app.clone();
    let work = tokio::spawn(async move { working.identify(Duration::from_millis(1)).await });
    assert_eq!(first(app.album(&wanted("Post", 1995)).await.unwrap()), there);
    tokio::time::sleep(Duration::from_millis(300)).await;
    known.offline.store(false, Ordering::SeqCst);
    let mut now = there.clone();
    for _ in 0..200 {
        now = first(app.album(&wanted("Post", 1995)).await.unwrap());
        if now != there {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    work.abort();
    assert_eq!(now, (id(2), "From MusicBrainz".into()));
}

#[tokio::test]
async fn albums_of_one_name_are_told_apart() {
    let folder = Folder::new();
    let shop = Shop { groups: vec![group(1, "Self (Green)", "Björk", 2001), group(2, "Self (Blue)", "Björk", 1994), group(3, "Twice", "Björk", 1980), group(4, "Twice", "Björk", 1999)], ..Shop::default() };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    let ids = app.albums(&[wanted("Self (Blue)", 2001), wanted("Twice", 1998), wanted("Unknown", 1998)]).await.unwrap();
    assert_eq!(ids, [Some(id(2)), Some(id(4)), None]);
    app.albums(&[wanted("Twice", 1980)]).await.unwrap();
    assert_eq!(shop.questions(), 1, "one question for an artist is enough");
}

#[tokio::test]
async fn an_album_that_wasnt_asked_for_yet_is_looked_up() {
    let folder = Folder::new();
    let shop = Shop { groups: vec![group(1, "Post", "Björk", 1995), group(2, "Debut", "Björk", 1993)], ..Shop::default() };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    assert_eq!(app.albums(&[wanted("Post", 1995)]).await.unwrap(), [Some(id(1))]);
    assert_eq!(app.albums(&[wanted("Post", 1995), wanted("Debut", 1993)]).await.unwrap(), [Some(id(1)), Some(id(2))]);
    // By name, as artists with hundreds of records would hide the one that is meant
    assert_eq!(*shop.asked.lock().unwrap(), [r#"groups Björk ["Post"]"#, r#"groups Björk ["Debut"]"#]);
}

#[tokio::test]
async fn passing_by_an_artist_costs_no_question() {
    let folder = Folder::new();
    let shop = Shop { groups: vec![group(1, "Post", "Björk", 1995)], ..Shop::default() };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    let other = [Wanted { artist: "Poppy".into(), title: "Zig".into(), year: None }];
    let post = [wanted("Post", 1995)];
    let (passed, stayed) = tokio::join!(app.albums(&other), app.albums(&post));
    assert_eq!((passed, stayed), (Err(Sorry::NotNow), Ok(vec![Some(id(1))])));
    assert_eq!(shop.questions(), 1);
}

#[tokio::test]
async fn a_recording_counts_only_if_artist_title_and_length_agree() {
    let folder = Folder::new();
    let songs = vec![
        recording("live", "Army of Me (Live)", "Post", 235),
        Track { artist: "Someone Else".into(), ..recording("other", "Army of Me", "Post", 235) },
        recording("long", "Army of Me", "Best Of", 290),
        recording("right", "Army of Me (feat. Skunk Anansie)", "Best Of", 236),
        recording("album", "Army of Me - Remastered 2015", "Post", 240),
        recording("longer", "Hyperballad", "Post", 400),
    ];
    let app = core(&YouTube::default(), &Music { tracks: songs, ..Music::default() }, &folder.0).await;
    let best = app.matching(&sought("Army of Me", "Post", 235)).await.unwrap();
    assert_eq!((best.track.video_id.as_str(), best.sure), ("album", true));
    let doubt = app.matching(&sought("Hyperballad", "Post", 321)).await.unwrap();
    assert_eq!((doubt.track.video_id.as_str(), doubt.sure), ("longer", false));
    assert_eq!(app.matching(&sought("Isobel", "Post", 340)).await, Err(Sorry::Nobody));
}

#[tokio::test]
async fn a_corrected_song_stays_corrected() {
    let folder = Folder::new();
    let songs: Vec<Track> = [("first", 235), ("second", 236), ("third", 238)].map(|(id, seconds)| recording(id, "Army of Me", "Post", seconds)).into();
    let music = Music { tracks: songs.clone(), ..Music::default() };
    let app = core(&YouTube::default(), &music, &folder.0).await;
    let song = sought("Army of Me", "Post", 235);
    let playing = |found: galaxy_core::albums::Match| (found.track.video_id, found.sure);
    assert_eq!(playing(app.matching(&song).await.unwrap()), ("first".into(), true));
    assert_eq!(playing(app.correct(&song, &["first".into()]).await.unwrap()), ("second".into(), true));
    // The screens may only know the ID it had at first
    assert_eq!(playing(app.correct(&song, &["first".into()]).await.unwrap()), ("third".into(), true));
    // None is left: the last choice stays
    assert_eq!(app.correct(&song, &["third".into()]).await, Err(Sorry::Nobody));
    let again = core(&YouTube::default(), &music, &folder.0).await;
    assert_eq!(playing(again.matching(&song).await.unwrap()), ("third".into(), true));
    // Also when it plays as one of their best-known songs, where YouTube names a guest too
    let known = Track { artist: "Björk, Skunk Anansie".into(), ..songs[0].clone() };
    assert!(again.find(&known).await.unwrap().address.contains("/third/"));
}

#[tokio::test]
async fn an_old_answer_of_musicbrainz_goes_before_a_new_one_of_youtube_music() {
    let folder = Folder::new();
    let known = Shop { groups: vec![group(2, "Post", "Björk", 1995)], releases: HashMap::from([(id(2), vec![edition("1995", &["From MusicBrainz"])])]), ..Shop::default() };
    let album = with_shop(&YouTube::default(), &Music::default(), &known, &folder.0).await.album(&wanted("Post", 1995)).await.unwrap();
    let kept = folder.0.join("albums.json");
    let mut all: serde_json::Value = serde_json::from_slice(&std::fs::read(&kept).unwrap()).unwrap();
    for answer in all.as_object_mut().unwrap().values_mut() {
        answer["since"] = 0.into();
    }
    std::fs::write(&kept, all.to_string()).unwrap();
    let music = Music { albums: vec![(group(5, "Post", "Björk", 1995), edition("", &["Army of Me", "Extra"]).songs)], ..Music::default() };
    let app = with_shop(&YouTube::default(), &music, &Shop { slow: true, ..known }, &folder.0).await;
    assert_eq!(app.album(&wanted("Post", 1995)).await.unwrap(), album);
}

#[tokio::test]
async fn a_cover_is_fetched_once_and_only_a_picture_is_one() {
    let folder = Folder::new();
    let picture = b"\xff\xd8\xff and so on".to_vec();
    let shop = Shop { covers: HashMap::from([(id(1), picture.clone()), (id(2), b"<html>".to_vec())]), ..Shop::default() };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    for _ in 0..2 {
        assert_eq!(app.cover(&id(1)).await, Some((picture.clone(), "image/jpeg")));
        assert_eq!(app.cover(&id(2)).await, None);
        assert_eq!(app.cover(&id(3)).await, None);
    }
    assert_eq!(shop.questions(), 3, "each is asked for once, also if there is none");
    assert_eq!(app.cover("../yours.json").await, None);
    shop.offline.store(true, Ordering::SeqCst);
    assert_eq!(app.cover(&id(4)).await, None);
    shop.offline.store(false, Ordering::SeqCst);
    app.cover(&id(4)).await;
    assert_eq!(shop.questions(), 5, "no internet doesn't mean no cover");
}

#[tokio::test]
async fn a_title_that_is_spelled_or_written_differently_is_found() {
    let folder = Folder::new();
    let songs = vec![
        recording("hyper", "Hyperballad", "Post", 322),
        recording("english", "Dream Lantern", "Your Name.", 132),
        recording("same", "Mr. Follow Follow", "Zombie", 778),
        recording("chance", "Isobel", "Best Of", 347),
        recording("late", "Another Lantern", "Your Name.", 200),
    ];
    let app = core(&YouTube::default(), &Music { tracks: songs, ..Music::default() }, &folder.0).await;
    let found = |title: &'static str, album: &'static str, seconds| {
        let app = &app;
        async move { app.matching(&sought(title, album, seconds)).await.map(|found| (found.track.video_id, found.sure)) }
    };
    assert_eq!(found("Hyper\u{2010}Ballad", "Post", 321).await, Ok(("hyper".into(), true)));
    // Only the length says so: never certain
    assert_eq!(found("夢灯籠", "君の名は。", 131).await, Ok(("english".into(), false)));
    assert_eq!(found("Follow Follow", "Zombie", 777).await, Ok(("same".into(), false)));
    // Another song of the same length is not this one, nor is one that YouTube only found far down
    assert_eq!(found("Joga", "Homogenic", 347).await, Err(Sorry::Nobody));
    assert_eq!(found("糸守高校", "君の名は。", 200).await, Err(Sorry::Nobody));
}

#[tokio::test]
async fn the_live_version_is_another_song() {
    let folder = Folder::new();
    let songs = vec![recording("studio", "Army of Me", "Post", 235), recording("live", "Army of Me (Live)", "Best Of", 243), recording("second", "Army of Me", "Best Of", 236)];
    let app = core(&YouTube::default(), &Music { tracks: songs, ..Music::default() }, &folder.0).await;
    let id = |found: galaxy_core::albums::Match| found.track.video_id;
    assert_eq!(id(app.matching(&sought("Army of Me", "Post", 235)).await.unwrap()), "studio");
    let live = app.matching(&sought("Army of Me (Live)", "Post", 237)).await.unwrap();
    assert_eq!((live.track.video_id.as_str(), live.sure), ("live", false));
    // Correcting one leaves the other alone
    assert_eq!(id(app.correct(&sought("Army of Me", "Post", 235), &["studio".into()]).await.unwrap()), "second");
    assert!(app.find(&live.track).await.unwrap().address.contains("/live/"));
    assert_eq!(id(app.matching(&sought("Army of Me (Live)", "Post", 243)).await.unwrap()), "live");
}

#[tokio::test]
async fn a_correction_leaves_out_all_that_was_heard_and_one_that_cant_be_kept_changes_nothing() {
    let folder = Folder::new();
    let songs: Vec<Track> = ["first", "second", "third"].map(|id| recording(id, "Army of Me", "Post", 235)).into();
    let app = core(&YouTube::default(), &Music { tracks: songs, ..Music::default() }, &folder.0).await;
    let song = sought("Army of Me", "Post", 235);
    // A folder stands where the file should go
    let blocked = folder.0.join("corrections.json");
    std::fs::create_dir_all(blocked.join("in the way")).unwrap();
    for _ in 0..2 {
        assert_eq!(app.correct(&song, &["first".into()]).await, Err(Sorry::NotSaved));
        assert_eq!(app.matching(&song).await.unwrap().track.video_id, "first");
    }
    std::fs::remove_dir_all(&blocked).unwrap();
    // The one that was asked for, and the upload that played instead of it
    assert_eq!(app.correct(&song, &["first".into(), "second".into()]).await.unwrap().track.video_id, "third");
}
