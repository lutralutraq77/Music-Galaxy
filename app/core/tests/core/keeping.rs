use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::albums::Group;
use galaxy_core::store::{Artist, Kept};
use galaxy_core::{Server, Sorry};

use crate::made_up::*;

fn yours() -> Kept {
    Kept {
        artists: Some(vec![Artist { name: "Björk".into(), album: "Post".into(), mbid: None, place: None }]),
        look: Some("dark".into()),
        server: Some(Server { address: "http://192.168.1.5:7411".into(), key: "very-secret".into() }),
        uncharted_hidden: true,
    }
}

#[tokio::test]
async fn everything_is_back_after_a_restart() {
    let folder = Folder::new();
    let core1 = core(&YouTube::default(), &Music::default(), &folder.0).await;
    assert_eq!(core1.start().kept, Kept::default());
    core1.keep(yours()).unwrap();
    let again = core(&YouTube::default(), &Music::default(), &folder.0).await.start();
    assert_eq!((again.kept, again.damaged), (yours(), false));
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
        assert_eq!((start.kept, start.damaged), (Kept::default(), true));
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
    assert_eq!((start.kept.look.as_deref(), start.damaged), (Some("light"), false));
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

async fn until(done: impl Fn() -> bool) {
    for _ in 0..500 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}
