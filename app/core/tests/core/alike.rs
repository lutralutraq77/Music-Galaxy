//! Who is alike (L2), and what your listening says (L3).

use galaxy_core::albums::Group;
use galaxy_core::store::Artist;
use galaxy_core::taste::{Company, Near};
use galaxy_core::{Heard, Sorry};

use crate::made_up::*;

const RADIOHEAD: &str = "a74b1b7f-71a5-4011-9441-d0b5e4122711";
const MUSE: &str = "9c9f1380-2516-4fc9-a3e6-f9f61941d090";

fn shop() -> Shop {
    let near = Near { name: "Muse".into(), mbid: MUSE.into(), score: 500.0 };
    let album = Group { by: vec![("Radiohead".into(), RADIOHEAD.into())], ..group(1, "OK Computer", "Radiohead", 1997) };
    Shop { groups: vec![album], near: [(RADIOHEAD.into(), vec![near])].into(), ..Shop::default() }
}

fn artist(name: &str, album: &str, mbid: Option<&str>) -> Artist {
    Artist { name: name.into(), album: album.into(), mbid: mbid.map(Into::into), place: None }
}

#[tokio::test]
async fn an_artist_is_asked_for_by_id_or_found_by_an_album_and_only_once() {
    let (folder, shop) = (Folder::new(), shop());
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    for who in [artist("Radiohead", "OK Computer", None), artist("Radiohead", "", Some(RADIOHEAD)), artist("Radiohead", "OK Computer", None)] {
        let all = app.alike(&who).await.unwrap();
        assert_eq!(all.mbid.as_deref(), Some(RADIOHEAD));
        assert_eq!(all.near.iter().map(|one| (one.name.as_str(), one.like)).collect::<Vec<_>>(), [("Muse", 0.9)]);
    }
    let asked = shop.asked.lock().unwrap().clone();
    assert_eq!(asked.iter().filter(|asked| asked.starts_with("near")).count(), 2, "{asked:?}");
}

#[tokio::test]
async fn whoever_isnt_certain_is_like_nobody_and_nothing_is_kept_without_internet() {
    let (folder, shop) = (Folder::new(), shop());
    let app = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    assert_eq!(app.alike(&artist("Somebody", "", None)).await, Ok(Company::default()));
    shop.offline.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(app.alike(&artist("Radiohead", "", Some(RADIOHEAD))).await, Err(Sorry::Offline));
    shop.offline.store(false, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(app.alike(&artist("Radiohead", "", Some(RADIOHEAD))).await.unwrap().near.len(), 1);
}

#[tokio::test]
async fn what_you_listen_to_counts_at_once_and_after_a_restart() {
    let folder = Folder::new();
    let song = |ended| Heard { artist: "Poppy".into(), mbid: None, title: "A".into(), seconds: if ended { 200.0 } else { 4.0 }, ended, skipped: !ended, at: 0 };
    let app = with_shop(&YouTube::default(), &Music::default(), &shop(), &folder.0).await;
    assert!(app.heard(song(true)).unwrap().artists[0].lean > 0.0);
    let taste = app.heard(song(false)).unwrap();
    assert_eq!((taste.plays, taste.artists[0].lean), (1, 0.0));
    drop(app);
    let app = with_shop(&YouTube::default(), &Music::default(), &shop(), &folder.0).await;
    assert_eq!(app.start().taste, taste);
}
