use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::albums::Sought;
use galaxy_core::downloads::{State, Wish};
use galaxy_core::songs::{Track, Who};
use galaxy_core::Sorry;
use tokio::task::JoinHandle;

use crate::made_up::*;

const SOON: Duration = Duration::from_millis(5);

fn song(id: &str, title: &str) -> Track {
    Track { video_id: id.into(), ..track(title, "Björk", "Post") }
}

fn wish(track: &Track) -> Wish {
    Wish { sought: sought(track), track: Some(track.clone()) }
}

fn sought(track: &Track) -> Sought {
    Sought { artist: track.artist.clone(), title: track.title.clone(), album: "Post".into(), seconds: track.seconds }
}

/// The app, fetching what is asked for until the test is over.
struct Running(Arc<App>, JoinHandle<()>);

impl Running {
    async fn new(youtube: &YouTube, music: &Music, folder: &Path) -> Running {
        let app = Arc::new(core(youtube, music, folder).await);
        let fetching = app.clone();
        Running(app, tokio::spawn(async move { fetching.fetch(SOON, SOON).await }))
    }

    async fn until(&self, states: &[State]) {
        for _ in 0..500 {
            if self.states() == states {
                return;
            }
            tokio::time::sleep(SOON).await;
        }
        panic!("it stayed at {:?}", self.states());
    }

    fn states(&self) -> Vec<State> {
        self.0.downloads().songs.iter().map(|song| song.state).collect()
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.1.abort();
    }
}

fn files(folder: &Path) -> usize {
    std::fs::read_dir(folder.join("downloads")).map_or(0, Iterator::count)
}

#[tokio::test]
async fn a_downloaded_song_plays_without_internet_also_after_a_restart() {
    let (folder, youtube, music) = (Folder::new(), YouTube::default(), Music::default());
    let songs = [song("goodsong_01", "Isobel"), song("refusedsong", "Hyperballad")];
    {
        let app = Running::new(&youtube, &music, &folder.0).await;
        app.0.download(songs.iter().map(wish).collect()).unwrap();
        app.until(&[State::Here, State::Here]).await;
        assert_eq!(app.0.downloads().bytes, 2 * SIZE);
    }
    youtube.0.off.store(true, Ordering::SeqCst);
    music.offline.store(true, Ordering::SeqCst);
    let (asked, read) = (youtube.0.finds.load(Ordering::SeqCst), youtube.0.read.load(Ordering::SeqCst));
    let app = Running::new(&youtube, &music, &folder.0).await;
    let found = app.0.find(&app.0.matching(&sought(&songs[0])).await.unwrap().track).await.unwrap();
    assert_eq!((found.seconds, found.loudness), (Some(200.5), Some(3.5)));
    assert!(get(&found.address, &[("Origin", WINDOW)]).await.body == audio(0, SIZE));
    assert!(get(&found.address, &[("Origin", WINDOW), ("Range", "bytes=900001-")]).await.body == audio(900_001, SIZE));
    // What it says about another upload is still true
    let other = app.0.find(&songs[1]).await.unwrap();
    assert_eq!((other.video_id.as_str(), other.instead.unwrap().title.as_str()), ("othersong_1", "Another one"));
    // An artist whose songs were never looked up has at least these
    let known = app.0.songs(&Who { name: "Björk".into(), albums: vec![], ..Who::default() }).await.unwrap();
    assert!(known.part, "it is not all there is of them");
    assert_eq!(known.songs.iter().map(|song| song.title.as_str()).collect::<Vec<_>>(), ["Isobel", "Hyperballad"]);
    assert_eq!((youtube.0.finds.load(Ordering::SeqCst), youtube.0.read.load(Ordering::SeqCst)), (asked, read));
}

#[tokio::test]
async fn a_removed_download_takes_no_room_and_a_shared_file_stays() {
    let (folder, youtube) = (Folder::new(), YouTube::default());
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    let one = song("goodsong_01", "Isobel");
    let again = Wish { sought: Sought { album: "Best Of".into(), ..sought(&one) }, track: Some(one.clone()) };
    app.0.download(vec![wish(&one), again.clone()]).unwrap();
    app.until(&[State::Here, State::Here]).await;
    assert_eq!((files(&folder.0), app.0.downloads().bytes, youtube.0.finds.load(Ordering::SeqCst)), (1, SIZE, 1));
    app.0.remove_downloads(&[sought(&one)]).unwrap();
    assert_eq!((files(&folder.0), app.states()), (1, vec![State::Here]));
    app.0.remove_downloads(&[again.sought]).unwrap();
    assert_eq!((files(&folder.0), app.states()), (0, vec![]));
}

#[tokio::test]
async fn one_that_fails_doesnt_hold_up_the_others_and_can_be_tried_again() {
    let (folder, youtube) = (Folder::new(), YouTube::default());
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    let (gone, good) = (song("gonesong__1", "Isobel"), song("goodsong_01", "Hyperballad"));
    app.0.download(vec![wish(&gone), wish(&good)]).unwrap();
    app.until(&[State::Failed, State::Here]).await;
    assert_eq!(app.0.downloads().songs[0].sorry, Some(Sorry::Unavailable));
    let asked = youtube.0.finds.load(Ordering::SeqCst);
    app.0.download(vec![wish(&gone)]).unwrap();
    for _ in 0..200 {
        if youtube.0.finds.load(Ordering::SeqCst) > asked { break }
        tokio::time::sleep(SOON).await;
    }
    app.until(&[State::Failed, State::Here]).await;
    assert!(youtube.0.finds.load(Ordering::SeqCst) > asked);
}

#[tokio::test]
async fn without_internet_it_waits_and_one_that_breaks_off_leaves_nothing_behind() {
    let (folder, youtube) = (Folder::new(), YouTube::default());
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    app.0.download(vec![wish(&song("offline___1", "Isobel"))]).unwrap();
    tokio::time::sleep(SOON * 10).await;
    assert!(youtube.0.finds.load(Ordering::SeqCst) > 1 && app.states() != [State::Failed]);
    app.0.remove_downloads(&[sought(&song("offline___1", "Isobel"))]).unwrap();
    youtube.0.off.store(true, Ordering::SeqCst);
    app.0.download(vec![wish(&song("goodsong_01", "Isobel"))]).unwrap();
    app.until(&[State::Failed]).await;
    assert_eq!(files(&folder.0), 0);
    // The next start tries again
    youtube.0.off.store(false, Ordering::SeqCst);
    drop(app);
    Running::new(&youtube, &Music::default(), &folder.0).await.until(&[State::Here]).await;
}

#[tokio::test]
async fn a_file_that_is_gone_or_cut_short_is_fetched_again() {
    let (folder, youtube) = (Folder::new(), YouTube::default());
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    app.0.download(vec![wish(&song("goodsong_01", "Isobel"))]).unwrap();
    app.until(&[State::Here]).await;
    drop(app);
    let file = std::fs::read_dir(folder.0.join("downloads")).unwrap().next().unwrap().unwrap().path();
    std::fs::write(&file, "short").unwrap();
    Running::new(&youtube, &Music::default(), &folder.0).await.until(&[State::Here]).await;
    assert_eq!(std::fs::metadata(file).unwrap().len(), SIZE);
}

#[tokio::test]
async fn a_corrected_song_is_downloaded_anew() {
    let folder = Folder::new();
    let songs: Vec<Track> = ["wrongsong_1", "rightsong_1"].map(|id| song(id, "Isobel")).into();
    let app = Running::new(&YouTube::default(), &Music { tracks: songs.clone(), ..Music::default() }, &folder.0).await;
    let wanted = sought(&songs[0]);
    // The recording isn't known yet
    app.0.download(vec![Wish { sought: wanted.clone(), track: None }]).unwrap();
    app.until(&[State::Here]).await;
    assert_eq!(app.0.matching(&wanted).await.unwrap().track.video_id, "wrongsong_1");
    app.0.correct(&wanted, &["wrongsong_1".into()]).await.unwrap();
    app.until(&[State::Here]).await;
    assert_eq!((app.0.matching(&wanted).await.unwrap().track.video_id.as_str(), files(&folder.0)), ("rightsong_1", 1));
    let name = std::fs::read_dir(folder.0.join("downloads")).unwrap().next().unwrap().unwrap().file_name().into_string().unwrap();
    assert!(name.starts_with("rightsong_1"), "{name}");
}

#[tokio::test]
async fn a_song_corrected_while_it_is_looked_up_keeps_the_correction() {
    let folder = Folder::new();
    let songs: Vec<Track> = ["wrongsong_1", "rightsong_1"].map(|id| song(id, "Isobel")).into();
    let music = Music { tracks: songs.clone(), ..Music::default() };
    let app = Running::new(&YouTube::default(), &music, &folder.0).await;
    // The wrong recording is here already, as another song
    app.0.download(vec![wish(&song("wrongsong_1", "Hunter"))]).unwrap();
    app.until(&[State::Here]).await;
    music.slow.store(300, Ordering::SeqCst);
    app.0.download(vec![Wish { sought: sought(&songs[0]), track: None }]).unwrap();
    while music.slow.load(Ordering::SeqCst) > 0 {
        tokio::time::sleep(SOON).await;
    }
    app.0.correct(&sought(&songs[0]), &["wrongsong_1".into()]).await.unwrap();
    app.until(&[State::Here, State::Here]).await;
    assert_eq!(files(&folder.0), 2);
}

#[tokio::test]
async fn a_song_that_played_from_here_still_plays_after_it_was_removed() {
    let (folder, youtube, one) = (Folder::new(), YouTube::default(), song("goodsong_01", "Isobel"));
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    app.0.download(vec![wish(&one)]).unwrap();
    app.until(&[State::Here]).await;
    drop(app);
    let app = Running::new(&youtube, &Music::default(), &folder.0).await;
    let address = app.0.find(&one).await.unwrap().address;
    assert!(get(&address, &[("Origin", WINDOW)]).await.body == audio(0, SIZE));
    app.0.remove_downloads(&[sought(&one)]).unwrap();
    assert!(get(&address, &[("Origin", WINDOW)]).await.body == audio(0, SIZE));
    app.0.download(vec![wish(&one)]).unwrap();
    app.until(&[State::Here]).await;
}
