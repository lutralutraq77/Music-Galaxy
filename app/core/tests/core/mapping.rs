use std::path::Path;

use galaxy_core::map::{file, OnMap, Spot};
use galaxy_core::store::Artist;
use galaxy_core::Sorry;
use std::sync::atomic::Ordering;

use crate::made_up::*;

#[test]
fn only_the_maps_own_files_have_an_address() {
    let folder = Path::new("/apps/map");
    assert_eq!(file(folder, "/2/index.js"), Some((folder.join("2/index.js"), "text/javascript")));
    assert_eq!(file(folder, "/c/12.webp"), Some((folder.join("c/12.webp"), "image/webp")));
    for wrong in ["", "/", "/index", "/secret.txt", "/../yours.json", "/2/../../a.js", "/%2e%2e/a.js", "/..%2fa.js", "//etc/a.js", "/2//a.js", "/2\\a.js", "/C:/a.js", "/.hidden.js"] {
        // A second slash at the start is dropped, so the address stays inside the folder
        assert!(file(folder, wrong).map_or(true, |(path, _)| path.starts_with(folder) && !path.to_string_lossy().contains("..")), "{wrong}");
    }
    assert_eq!(file(folder, "/../yours.js"), None);
    assert_eq!(file(folder, "/2/../a.js"), None);
}

const MADE: &str = "2027-01-25 00:19";

/// A map with so many artists whose IDs end in their number.
fn map_of(folder: &Folder, many: u32) {
    let mut ids = MADE.as_bytes().to_vec();
    for number in 0..many {
        ids.extend([0xa7, 0x4b, 0x1b, 0x7f, 0x71, 0xa5, 0x40, 0x11, 0x94, 0x41, 0xd0, 0xb5]);
        ids.extend(number.to_be_bytes());
    }
    std::fs::create_dir_all(folder.0.join("2")).unwrap();
    std::fs::write(folder.0.join("2/ids.bin"), ids).unwrap();
}

fn number(place: u32) -> String {
    format!("a74b1b7f-71a5-4011-9441-d0b5{place:08x}")
}

fn who(name: &str, album: &str, mbid: Option<String>, place: Option<u32>) -> Artist {
    Artist { name: name.into(), album: album.into(), mbid, place }
}

fn spot(mbid: Option<String>, place: Option<u32>) -> Spot {
    Spot { mbid, place }
}

#[tokio::test]
async fn saved_artists_are_found_on_a_new_map() {
    let (folder, map) = (Folder::new(), Folder::new());
    // More than is read in one go, and the last one too
    map_of(&map, 70_000);
    let mut album = group(1, "The First Two", "Heroes", 1998);
    album.by = vec![("Heroes".into(), number(5))];
    let shop = Shop { groups: vec![album], ..Shop::default() };
    let core = with_shop(&YouTube::default(), &Music::default(), &shop, &folder.0).await;
    let asked = [
        who("By ID", "", Some(number(69_999)), None),
        who("By number", "", None, Some(65_536)),
        who("Heroes", "The First Two", None, None),
        who("Gone", "", Some(number(70_000)), None),
        who("Broken", "", Some("nonsense".into()), None),
        who("Nothing known", "", None, None),
    ];
    let found = core.on_map(&map.0, MADE, &asked).await.unwrap();
    assert!(found.ids);
    let expected = [
        spot(Some(number(69_999)), Some(69_999)),
        spot(Some(number(65_536)), Some(65_536)),
        spot(Some(number(5)), Some(5)),
        spot(Some(number(70_000)), None),
        spot(Some("nonsense".into()), None),
        spot(None, None),
    ];
    assert_eq!(found.who, expected);
    // Without internet somebody may be on it after all, so it doesn't say no
    shop.offline.store(true, Ordering::SeqCst);
    assert_eq!(core.on_map(&map.0, MADE, &[who("Heroes", "Another", None, None)]).await, Err(Sorry::Offline));
}

#[tokio::test]
async fn ids_of_another_map_are_not_used() {
    let (folder, map) = (Folder::new(), Folder::new());
    let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
    let asked = [who("By ID", "", Some(number(1)), None)];
    assert_eq!(core.on_map(&map.0, MADE, &asked).await, Ok(OnMap::default()));
    map_of(&map, 3);
    assert!(core.on_map(&map.0, MADE, &asked).await.unwrap().ids);
    assert_eq!(core.on_map(&map.0, "2026-12-25 00:19", &asked).await, Ok(OnMap::default()));
}
