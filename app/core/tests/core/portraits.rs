//! The pictures of who is in view in the galaxy.
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use galaxy_core::portraits::{InView, Portrait};
use galaxy_core::songs::{Page, Track, Who};

use crate::made_up::*;

const JPEG: &[u8] = b"\xff\xd8\xff";

fn who(name: &str) -> Who {
    Who { name: name.into(), albums: vec![format!("Album of {name}")], ..Who::default() }
}

/// An artist whose album is known, with a song of the same name.
fn artist(id: &'static str, name: &'static str) -> (&'static str, &'static str, Page) {
    let song = Track { artist_id: Some(id.into()), ..track(name, name, &format!("Album of {name}")) };
    (id, name, page(&[song], &[]))
}

fn shop(pictures: &[&'static str]) -> Shop {
    Shop { faces: pictures.iter().map(|at| (*at, JPEG.to_vec())).collect(), ..Shop::default() }
}

fn portrait(name: &str, sure: bool) -> Option<Portrait> {
    Some(Portrait { name: Some(format!("{name}~small")), sure })
}

/// What the galaxy gets, asking again and again until everyone is certain. Also everything before that.
async fn look(app: &App, view: impl Fn() -> InView) -> Vec<Vec<Option<Portrait>>> {
    let asking = async {
        let mut seen = Vec::new();
        for _ in 0..40 {
            seen.push(app.portraits(view()).await.faces);
            if seen.last().unwrap().iter().all(|face| face.as_ref().is_some_and(|face| face.sure)) {
                break;
            }
        }
        seen
    };
    tokio::select! {
        seen = asking => seen,
        () = app.draw_portraits(0) => unreachable!(),
        () = app.draw_portraits(1) => unreachable!(),
    }
}

fn in_view(names: &[&str]) -> impl Fn() -> InView {
    let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
    move || InView { who: names.iter().map(|name| who(name)).collect(), ahead: vec![] }
}

#[tokio::test]
async fn two_questions_are_enough_for_an_artist_with_the_mark() {
    let folder = Folder::new();
    let music = Music { artists: vec![artist("1", "Gojira")], found: vec![("7", "Gojira", "https://yt3.ggpht.com/hers=s88", true), ("8", "Gojira", "https://yt3.ggpht.com/fan=s88", false)], ..Music::default() };
    let shop = shop(&["https://yt3.ggpht.com/hers=s88"]);
    let app = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    let begun = Instant::now();
    assert_eq!(look(&app, in_view(&["Gojira"])).await, [[portrait("hers", true)]]);
    assert!(begun.elapsed() < Duration::from_millis(200), "it waited for nothing");
    let mut asked = music.asked.lock().unwrap().clone();
    asked.sort();
    assert_eq!(asked, ["artists Gojira", "channels Gojira"]);
    assert_eq!(*shop.asked.lock().unwrap(), ["face https://yt3.ggpht.com/hers=s88 96"]);
    assert!(app.face_picture("hers~small").is_some());
    assert!(!folder.0.join("songs.json").exists(), "their songs were kept");
    // It is known after a restart, at once and without internet
    drop(app);
    music.offline.store(true, Ordering::SeqCst);
    let again = with_shop(&YouTube::default(), &music, &shop, &folder.0).await;
    assert_eq!(again.portraits(in_view(&["Gojira"])()).await.faces, [portrait("hers", true)]);
}

#[tokio::test]
async fn the_mark_is_not_enough_when_two_have_the_name() {
    let folder = Folder::new();
    let other = ("2", "Anna", page(&[track("Another", "Anna", "")], &[]));
    let music = Music {
        artists: vec![other, artist("1", "Anna")],
        found: vec![("7", "ANNA", "https://yt3.ggpht.com/other=s88", true)],
        channels: HashMap::from([("Anna_______", ("Anna", "https://yt3.ggpht.com/hers=s88"))]),
        ..Music::default()
    };
    let app = with_shop(&YouTube::default(), &music, &shop(&["https://yt3.ggpht.com/other=s88", "https://yt3.ggpht.com/hers=s88"]), &folder.0).await;
    assert_eq!(look(&app, in_view(&["Anna"])).await.last().unwrap(), &[portrait("hers", true)]);
}

#[tokio::test]
async fn somebody_with_a_famous_namesake_doesnt_get_that_ones_picture() {
    let folder = Folder::new();
    let music = Music { artists: vec![artist("1", "Nirvana")], found: vec![("1", "Nirvana", "https://yt3.ggpht.com/famous=s88", true)], ..Music::default() };
    let app = with_shop(&YouTube::default(), &music, &shop(&["https://yt3.ggpht.com/famous=s88"]), &folder.0).await;
    let other = || InView { who: vec![Who { name: "Nirvana".into(), albums: vec!["The Story of Simon Simopath".into()], namesake: true }], ahead: vec![] };
    for seen in look(&app, other).await {
        assert!(seen[0].as_ref().is_none_or(|face| face.name.is_none()), "{seen:?}");
    }
}

#[tokio::test]
async fn two_with_the_same_channel_both_get_its_picture() {
    let folder = Folder::new();
    let music = Music { artists: vec![artist("1", "Bring Me")], found: vec![("1", "Bring Me", "https://yt3.ggpht.com/one=s88", true)], ..Music::default() };
    let app = with_shop(&YouTube::default(), &music, &shop(&["https://yt3.ggpht.com/one=s88"]), &folder.0).await;
    assert_eq!(look(&app, in_view(&["Bring Me", "BRING ME"])).await.last().unwrap(), &[portrait("one", true), portrait("one", true)]);
}

#[tokio::test]
async fn one_who_couldnt_be_looked_up_is_not_given_up() {
    let folder = Folder::new();
    // Their page answers, but their picture doesn't
    let music = Music { artists: vec![artist("1", "Gojira")], found: vec![("1", "Gojira", "https://yt3.ggpht.com/hers=s88", true)], ..Music::default() };
    let app = with_shop(&YouTube::default(), &music, &Shop { broken: true, ..Shop::default() }, &folder.0).await;
    let last = look(&app, in_view(&["Gojira"])).await;
    assert_eq!(last.last().unwrap(), &[None]);
    assert_eq!(music.asked.lock().unwrap().len(), 2, "asked again at once");
}

#[tokio::test]
async fn a_first_picture_is_shown_until_the_better_one_is_found() {
    let folder = Folder::new();
    let music = Music {
        artists: vec![artist("1", "Archspire")],
        found: vec![("1", "Archspire - Topic", "https://yt3.ggpht.com/made=s88", false)],
        channels: HashMap::from([("Archspire__", ("Archspire", "https://yt3.ggpht.com/own=s88"))]),
        ..Music::default()
    };
    let app = with_shop(&YouTube::default(), &music, &shop(&["https://yt3.ggpht.com/made=s88", "https://yt3.ggpht.com/own=s88"]), &folder.0).await;
    let view = in_view(&["Archspire"]);
    // One hand, one job at a time
    let seen = tokio::select! {
        seen = async { app.portraits(view()).await.faces } => seen,
        () = app.draw_portraits(0) => unreachable!(),
    };
    assert!([portrait("made", false), portrait("own", true)].contains(&seen[0]), "{seen:?}");
    assert_eq!(look(&app, view).await.last().unwrap(), &[portrait("own", true)]);
    let shown: Vec<String> = music.asked.lock().unwrap().iter().filter(|asked| asked.starts_with("artists")).cloned().collect();
    assert_eq!(shown.len(), 1, "the second look searched again");
}

#[tokio::test]
async fn everyone_in_view_gets_a_first_look_before_anyone_gets_a_second_or_is_looked_up_ahead() {
    let folder = Folder::new();
    let music = Music { artists: vec![artist("1", "One"), artist("2", "Two"), artist("3", "Three")], ..Music::default() };
    let app = with_shop(&YouTube::default(), &music, &Shop::default(), &folder.0).await;
    let view = || InView { who: vec![who("One"), who("Two")], ahead: vec![who("Three")] };
    tokio::select! {
        () = async { while music.asked.lock().unwrap().iter().all(|asked| asked != "artists Three") { app.portraits(view()).await; } } => {}
        () = app.draw_portraits(0) => unreachable!(),
    }
    let asked = music.asked.lock().unwrap().clone();
    let at = |what: &str| asked.iter().position(|asked| asked == what).unwrap_or_else(|| panic!("no {what} in {asked:?}"));
    assert!(at("artists One") < at("artists Two") && at("artists Two") < at("page 1"));
    assert!(at("page 2") < at("artists Three"));
}

#[tokio::test]
async fn without_an_answer_nobody_is_asked_for_a_while() {
    let folder = Folder::new();
    let music = Music { artists: vec![artist("1", "One")], ..Music::default() };
    music.offline.store(true, Ordering::SeqCst);
    let app = with_shop(&YouTube::default(), &music, &Shop::default(), &folder.0).await;
    let view = in_view(&["One", "Two", "Three", "Four", "Five", "Six"]);
    let last = tokio::select! {
        last = async { let mut last = app.portraits(view()).await; for _ in 0..5 { last = app.portraits(view()).await; } last } => last,
        () = app.draw_portraits(0) => unreachable!(),
    };
    assert!(last.rest);
    assert_eq!(last.faces, vec![None; 6], "somebody was given up");
    assert!(music.asked.lock().unwrap().len() <= 2, "{:?}", music.asked.lock().unwrap());
}
