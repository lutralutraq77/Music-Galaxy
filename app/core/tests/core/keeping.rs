use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::albums::Group;
use galaxy_core::store::{Artist, Kept};
use galaxy_core::{Damaged, Heard, Server, Sorry};

use serde_json::{json, Value};

use crate::made_up::*;

fn yours() -> Kept {
    Kept {
        artists: Some(vec![Artist { name: "Björk".into(), album: "Post".into(), mbid: None, place: None }]),
        look: Some("dark".into()),
        speech: Some("http://127.0.0.1:8080/".into()),
        map: Some("2026-12-25 00:19".into()),
        server: Some(Server { address: "http://192.168.1.5:7411".into(), key: "very-secret".into() }),
        uncharted_hidden: true,
        clusters: Some(vec![json!({ "name": "Rain", "tone": 1, "list": [] })]),
        queue: Some(json!({ "list": [{ "title": "Army of Me" }] })),
        volume: Some(60),
        choices: [("gravity".into(), false)].into(),
    }
}

#[tokio::test]
async fn everything_is_back_after_a_restart() {
    let folder = Folder::new();
    let core1 = core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_eq!(core1.start().kept, Kept::default());
    core1.keep(yours()).unwrap();
    let again = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
    assert_eq!((again.kept, again.damaged.damaged), (yours(), false));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(folder.0.join("yours.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[tokio::test]
async fn a_damaged_file_is_put_aside_and_the_app_starts() {
    let folder = Folder::new();
    std::fs::create_dir_all(&folder.0).unwrap();
    for number in 1..3 {
        std::fs::write(folder.0.join("yours.json"), format!("{{\"artists\": [{number}")).unwrap();
        let start = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
        assert_eq!((start.kept, start.damaged.damaged), (Kept::default(), true));
        let aside = std::fs::read_to_string(folder.0.join(format!("yours.damaged-{number}"))).unwrap();
        assert!(aside.ends_with(&number.to_string()));
    }
}

#[tokio::test]
async fn a_file_from_a_later_version_can_be_read() {
    let folder = Folder::new();
    std::fs::create_dir_all(&folder.0).unwrap();
    std::fs::write(folder.0.join("yours.json"), r#"{"look": "light", "clusters": []}"#).unwrap();
    let start = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
    assert_eq!((start.kept.look.as_deref(), start.damaged.damaged), (Some("light"), false));
}

#[tokio::test]
async fn a_disk_that_takes_nothing_doesnt_stop_the_app() {
    let folder = Folder::new();
    // A file stands where the folder should be
    std::fs::write(&folder.0, "").unwrap();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_eq!(core.keep(yours()), Err(Sorry::NotSaved));
    assert_eq!(core.start().kept, yours());
    std::fs::remove_file(&folder.0).unwrap();
}

#[tokio::test]
async fn only_an_address_with_a_key_counts_as_a_server() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let with = |address: &str, key: &str| Kept { server: Some(Server { address: address.into(), key: key.into() }), ..Kept::default() };
    for (address, key) in [("192.168.1.5:7411", "k"), ("file:///etc", "k"), ("http://a/b", "k"), ("http://me:pw@a", "k"), ("http://a", " "), ("http://a", "k\r\nX: y")] {
        assert_eq!(core.keep(with(address, key)), Err(Sorry::NotAnAddress), "{address}");
    }
    core.keep(with(" http://192.168.1.5:7411/ ", " k ")).unwrap();
    assert_eq!(core.start().kept, with("http://192.168.1.5:7411", "k"));
    assert!(!format!("{:?}", with("http://a", "very-secret")).contains("very-secret"));
}

#[tokio::test]
async fn your_artists_get_their_permanent_id_only_if_it_is_certain() {
    let folder = Folder::new();
    let groups = vec![group(1, "Post", "Bjork", 1995), group(2, "Post", "Someone Else", 1995), group(3, "Post Live", "Björk", 1999), group(4, "Songs", "Nirvana", 1990), Group { by: vec![("Nirvana".into(), "another".into())], ..group(5, "Songs", "", 1970) }];
    let shop = Shop { groups, ..Shop::default() };
    shop.offline.store(true, Ordering::SeqCst);
    let core1 = Arc::new(with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await);
    let artist = |name: &str, album: &str| Artist { name: name.into(), album: album.into(), mbid: None, place: None };
    let kept = Kept { artists: Some(vec![artist("Björk", "Post"), artist("Nirvana", "Songs"), artist("No Album", "")]), ..Kept::default() };
    let working = core1.clone();
    let work = tokio::spawn(async move { working.identify(Duration::from_millis(1)).await });
    core1.keep(kept.clone()).unwrap();
    let ids = || core1.start().kept.artists.unwrap().into_iter().map(|artist| artist.mbid).collect::<Vec<_>>();
    // Without internet it tries again
    until(|| shop.questions() >= 1).await;
    shop.offline.store(false, Ordering::SeqCst);
    until(|| ids()[0].is_some()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(ids(), [Some("Bjork-id".to_string()), None, None]);
    // The window doesn't know the ID, and keeps other things
    let asked = shop.questions();
    core1.keep(Kept { look: Some("dark".into()), ..kept }).unwrap();
    assert_eq!(ids()[0].as_deref(), Some("Bjork-id"));
    let again = core(&YouTube::default(), &Music::default(), &folder.0).await.start().kept;
    assert_eq!(again.artists.unwrap()[0].mbid.as_deref(), Some("Bjork-id"));
    // Whoever isn't certain is not asked about again and again
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(shop.questions(), asked);
    work.abort();
}

fn cluster(name: &str, tone: u8) -> Value {
    json!({ "name": name, "tone": tone, "list": [] })
}

fn copies(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(folder.join("copies")).unwrap().map(|file| file.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

#[tokio::test]
async fn a_copy_is_kept_for_each_of_the_last_seven_days() {
    let folder = Folder::new();
    std::fs::create_dir_all(folder.0.join("copies")).unwrap();
    for day in 1..10 {
        std::fs::write(folder.0.join(format!("copies/yours.2025-12-0{day}.json")), "{}").unwrap();
    }
    std::fs::write(folder.0.join("copies/corrections.2025-11-01.json"), "{}").unwrap();
    let app = core(&YouTube::default(), &Music::default(), &folder.0).await;
    app.keep(yours()).unwrap();
    app.keep(Kept { look: Some("light".into()), ..yours() }).unwrap();
    let all = copies(&folder.0);
    assert_eq!(all.len(), 8, "seven, and the one of another file: {all:?}");
    assert_eq!(all[..2], ["corrections.2025-11-01.json", "yours.2025-12-04.json"]);
    let last = std::fs::read(folder.0.join("copies").join(&all[7])).unwrap();
    assert_eq!(last, std::fs::read(folder.0.join("yours.json")).unwrap(), "today's copy is as new as the file");
}

#[tokio::test]
async fn the_newest_good_copy_takes_the_place_of_a_damaged_file() {
    let folder = Folder::new();
    core(&YouTube::default(), &Music::default(), &folder.0).await.keep(yours()).unwrap();
    let today = copies(&folder.0).pop().unwrap();
    std::fs::rename(folder.0.join("copies").join(today), folder.0.join("copies/yours.2025-12-02.json")).unwrap();
    std::fs::write(folder.0.join("copies/yours.2025-12-01.json"), r#"{"look": "light"}"#).unwrap();
    std::fs::write(folder.0.join("copies/yours.2025-12-03.json"), "half a fi").unwrap();
    for damage in [Some("{\"artists\": [1"), Some(""), None] {
        match damage {
            Some(damage) => std::fs::write(folder.0.join("yours.json"), damage).unwrap(),
            None => std::fs::remove_file(folder.0.join("yours.json")).unwrap(),
        }
        let start = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
        assert_eq!((start.kept, start.damaged.damaged, start.damaged.copy.as_deref()), (yours(), true, Some("2025-12-02")));
        // From now on that is the file again
        let start = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
        assert_eq!((start.kept, start.damaged), (yours(), Damaged::default()));
    }
    assert_eq!(std::fs::read_to_string(folder.0.join("yours.damaged-1")).unwrap(), "{\"artists\": [1");
}

#[tokio::test]
async fn one_can_go_back_to_an_earlier_day_and_undo_it() {
    let folder = Folder::new();
    let first = core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_eq!(first.days(), Vec::<String>::new());
    first.keep(yours()).unwrap();
    let earlier = Kept { look: Some("light".into()), ..Kept::default() };
    std::fs::write(folder.0.join("copies/yours.2026-01-02.json"), json!(earlier).to_string()).unwrap();
    std::fs::write(folder.0.join("copies/yours.2026-01-03.json"), "{\"look\": \"li").unwrap();
    assert_eq!(first.days(), ["2026-01-03", "2026-01-02"], "today's is what is there already");
    for wrong in ["2026-01-01", "../yours", "2026-01-03", "before-1"] {
        assert_eq!(first.go_back(wrong), Err(Sorry::NotSaved), "{wrong}");
        assert_eq!(first.start().kept, yours());
    }
    first.go_back("2026-01-02").unwrap();
    assert_eq!(first.start().kept, earlier);
    assert_eq!(core(&YouTube::default(), &Music::default(), &folder.0).await.start().kept, earlier, "also after a restart");
    // Another day after that doesn't lose how it was at first
    let third = json!(Kept { volume: Some(3), ..Kept::default() }).to_string();
    std::fs::write(folder.0.join("copies/yours.2026-01-01.json"), third).unwrap();
    first.go_back("2026-01-01").unwrap();
    let days = first.days();
    assert!(days[0].starts_with("before-") && days[1].starts_with("before-") && !days[2].starts_with("before-"), "{days:?}");
    first.go_back(&days[1]).unwrap();
    assert_eq!(first.start().kept, yours());
}

#[tokio::test]
async fn the_servers_key_stays_unless_the_address_is_another() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let with = |address: &str, key: &str| Kept { server: Some(Server { address: address.into(), key: key.into() }), ..yours() };
    core.keep(yours()).unwrap();
    core.keep(with("http://192.168.1.5:7411/", "")).unwrap();
    assert_eq!(core.start().kept, yours());
    assert_eq!(core.keep(with("http://192.168.1.6:7411", "")), Err(Sorry::NotAnAddress), "the key isn't for that one");
    assert_eq!(core.start().kept, yours());
    core.keep(with("http://192.168.1.5:7411", "newer")).unwrap();
    assert_eq!(core.start().kept, with("http://192.168.1.5:7411", "newer"));
}

#[tokio::test]
async fn damaged_corrections_are_told_apart_from_the_rest() {
    let folder = Folder::new();
    core(&YouTube::default(), &Music::default(), &folder.0).await.keep(yours()).unwrap();
    std::fs::write(folder.0.join("corrections.json"), "{").unwrap();
    let start = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
    assert_eq!((start.kept, start.damaged), (yours(), Damaged { part: true, ..Damaged::default() }));
}

#[tokio::test]
async fn a_crash_while_writing_leaves_the_file_from_before() {
    let folder = Folder::new();
    core(&YouTube::default(), &Music::default(), &folder.0).await.keep(yours()).unwrap();
    std::fs::write(folder.0.join("yours.new"), "{\"artists\": [").unwrap();
    let again = core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_eq!((again.start().kept, again.start().damaged), (yours(), Damaged::default()));
    again.keep(Kept { look: None, ..yours() }).unwrap();
    assert_eq!(core(&YouTube::default(), &Music::default(), &folder.0).await.start().kept.look, None);
}

#[tokio::test]
async fn two_pages_dont_undo_each_others_clusters() {
    let folder = Folder::new();
    let app = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let with = |clusters: &[Value], gravity: bool| Kept { clusters: Some(clusters.to_vec()), choices: [("gravity".into(), gravity)].into(), ..Kept::default() };
    let before = with(&[cluster("Favorites", 0), cluster("Rain", 1), cluster("Run", 2)], true);
    app.keep(before.clone()).unwrap();
    // One adds and deletes, and the other changes one, while each still has the old list
    app.keep_changes(before.clone(), with(&[cluster("Favorites", 0), cluster("Rain", 1), cluster("New", 3)], true)).unwrap();
    app.keep_changes(before, with(&[cluster("Favorites", 5), cluster("Rain", 1), cluster("Run", 2)], false)).unwrap();
    let now = app.start().kept;
    assert_eq!(now.clusters.unwrap(), [cluster("Favorites", 5), cluster("Rain", 1), cluster("New", 3)]);
    assert_eq!(now.choices["gravity"], false);
}

#[tokio::test]
async fn what_was_listened_to_is_remembered_and_the_oldest_goes_first() {
    let folder = Folder::new();
    let song = |title: String| Heard { artist: "Björk".into(), mbid: None, title, seconds: 12.5, ended: false, skipped: false, at: 7 };
    let many: Vec<Heard> = (0..5000).map(|number| song(number.to_string())).collect();
    std::fs::create_dir_all(&folder.0).unwrap();
    std::fs::write(folder.0.join("heard.json"), serde_json::to_vec(&many).unwrap()).unwrap();
    core(&YouTube::default(), &Music::default(), &folder.0).await.heard(song("Jóga".into())).unwrap();
    let all: Vec<Heard> = serde_json::from_slice(&std::fs::read(folder.0.join("heard.json")).unwrap()).unwrap();
    assert_eq!((all.len(), all[0].title.as_str(), all[4999].title.as_str()), (5000, "1", "Jóga"));
    assert!(all[4999].at > 1_700_000_000, "the time is filled in here");
}

async fn until(done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}

#[tokio::test]
async fn a_new_maps_numbers_and_ids_are_kept() {
    let folder = Folder::new();
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let one = |mbid: Option<&str>, place| Kept { artists: Some(vec![Artist { name: "Björk".into(), album: "Post".into(), mbid: mbid.map(String::from), place: Some(place) }]), ..Kept::default() };
    core.keep(one(None, 1)).unwrap();
    core.keep_changes(one(None, 1), one(Some("her-id"), 2)).unwrap();
    assert_eq!(core.start().kept, one(Some("her-id"), 2));
    // A page that doesn't know the ID yet doesn't take it away
    core.keep_changes(one(None, 1), one(None, 3)).unwrap();
    assert_eq!(core.start().kept, one(Some("her-id"), 3));
}
