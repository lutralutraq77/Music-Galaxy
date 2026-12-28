//! Looks up artists on YouTube Music: `cargo run --example artists < list.tsv`. A line holds a name and then their
//! albums, with tabs between them.
use std::{io::BufRead, sync::Arc, time::Instant};

use galaxy_core::songs::{self, Who};
use playback_engine::Engine;

#[tokio::main]
async fn main() {
    let engine = Arc::new(Engine::new(Default::default()).unwrap());
    let (mut sure, mut all) = (0, 0);
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let mut parts = line.split('\t').map(String::from);
        let who = Who { name: parts.next().unwrap(), albums: parts.collect(), ..Who::default() };
        let begun = Instant::now();
        let got = songs::of(&engine, &who).await;
        all += 1;
        match got {
            Ok(found) => {
                sure += found.sure as u32;
                let first = &found.songs[0];
                println!("{}\t{}\t{} [{}]\t{} songs\t{} ms\t{}", if found.sure { "sure" } else { "UNSURE" }, who.name, first.title, first.album.as_deref().unwrap_or("?"), found.songs.len(), begun.elapsed().as_millis(), first.video_id);
            }
            Err(trouble) => println!("{trouble:?}\t{}", who.name),
        }
    }
    println!("{sure} of {all} sure");
}
