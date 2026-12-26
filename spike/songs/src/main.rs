//! Throwaway: can Rust find the right song on YouTube Music, and get its sound?
//! `songs-test` matches the 100 songs of songs.tsv. `songs-test play` also fetches the first part of the sound of 12 of them.
//! First it searches for the song. If that gives nothing certain, it looks for the album and takes the song from there, then tries other words and videos ("sure*").
//! "sure" means title, artist and length all agree. The rest is flagged, never quietly played.
use rustypipe::{client::RustyPipe, model::TrackItem, param::StreamFilter};
use std::{env, fs, time::Instant};

/// Lower case, without accents' marks, punctuation, and what is added in brackets or after "feat."
fn plain(s: &str) -> String {
    let low = s.to_lowercase(); let mut out = String::new(); let mut deep = 0;
    for c in low.chars() { match c { '(' | '[' => deep += 1, ')' | ']' => deep -= 1, _ if deep > 0 => {}, c if c.is_alphanumeric() => out.push(c), '&' => out.push_str(" and "), '\'' | '’' | '.' => {}, _ => out.push(' ') } }
    let words: Vec<&str> = out.split_whitespace().take_while(|w| *w != "feat" && *w != "ft").collect();
    if words.is_empty() { low } else { words.join(" ") }
}
/// Another version of a song, unless that is what was asked for
fn other(title: &str, asked: &str) -> bool {
    let (t, a) = (title.to_lowercase(), asked.to_lowercase());
    ["live", "remix", "acoustic", "cover", "karaoke", "instrumental", "sped up", "slowed", "demo", "tribute"].iter().any(|w| t.contains(w) && !a.contains(w))
}
/// "Song - remastered 2011" is the same song
fn bare(s: &str) -> String { let l = s.to_lowercase(); let cut = l.rfind(" - ").filter(|i| l[*i..].contains("remaster")); plain(cut.map_or(l.as_str(), |i| &l[..i])) }
struct Fit { score: i32, sure: bool }
fn judge(t: &TrackItem, artist: &str, title: &str, album: &str, secs: i64) -> Fit {
    let (want, have) = (bare(title), bare(&t.name)); let who = plain(artist);
    let same_album = t.album.as_ref().is_some_and(|a| bare(&a.name) == bare(album));
    let same = want == have; let near = same || want.contains(&have) || have.contains(&want);
    let by = t.artists.iter().any(|a| { let a = plain(&a.name); a == who || who.starts_with(&format!("{a} and ")) }); let off = t.duration.map(|d| (d as i64 - secs).abs()).unwrap_or(99);
    let v = other(&t.name, title);
    Fit { score: same as i32 * 4 + near as i32 * 2 + by as i32 * 5 + if off <= 3 { 4 } else if off <= 10 { 2 } else { 0 } - v as i32 * 5, sure: same && by && !v && off <= if same_album { 15 } else { 5 } }
}

#[tokio::main]
async fn main() {
    let play = env::args().nth(1).as_deref() == Some("play");
    let here = env!("CARGO_MANIFEST_DIR"); let rp = RustyPipe::builder().storage_dir(env::temp_dir()).no_reporter().build().unwrap();
    let list = fs::read_to_string(format!("{here}/songs.tsv")).unwrap(); let mut found = vec![];
    println!("range\tsure\talbum\tasked\tfound");
    for l in list.lines() {
        let c: Vec<&str> = l.split('\t').collect(); let (band, artist, title, album, secs) = (c[0], c[1], c[2], c[3], c[4].parse::<i64>().unwrap());
        let hits = match rp.query().music_search_tracks(format!("{artist} {title}")).await { Ok(r) => r.items.items, Err(e) => { println!("{band}\tFAILED\t-\t{artist} - {title}\t{e}"); continue } };
        let mut later = false;
        let pick = |h: &[TrackItem]| h.iter().enumerate().map(|(i, t)| (judge(t, artist, title, album, secs), i)).max_by_key(|(f, i)| (f.score, -(*i as i32))).map(|(f, i)| (f, i, h[i].clone()));
        let mut best = pick(&hits);
        if !best.as_ref().is_some_and(|b| b.0.sure) {
            if let Ok(r) = rp.query().music_search_albums(format!("{artist} {album}")).await {
                let who = plain(artist);
                for a in r.items.items.iter().filter(|a| a.artists.iter().any(|x| plain(&x.name) == who) && (bare(&a.name).contains(&bare(album)) || bare(album).contains(&bare(&a.name)))).take(3) {
                    let Ok(mut full) = rp.query().music_album(&a.id).await else { continue };
                    for t in &mut full.tracks { if t.artists.is_empty() { t.artists = a.artists.clone(); } }
                    if let Some(b) = pick(&full.tracks) { if b.0.sure { best = Some(b); later = true; break; } }
                }
            }
        }
        // Still nothing: other words for the search, and videos
        if !best.as_ref().is_some_and(|b| b.0.sure) {
            for (q, video) in [(format!("{artist} {}", plain(title)), false), (format!("{title} {album} {artist}"), false), (format!("{artist} {title}"), true)] {
                let r = if video { rp.query().music_search_videos(&q).await } else { rp.query().music_search_tracks(&q).await };
                if let Ok(r) = r { if let Some(b) = pick(&r.items.items) { if b.0.sure { best = Some(b); later = true; break; } } }
            }
        }
        let Some((f, _, t)) = best.take() else { println!("{band}\tNOTHING\t-\t{artist} - {title}\t"); continue };
        let al = t.album.as_ref().map(|a| a.name.as_str()).unwrap_or("?");
        println!("{band}\t{}\t{}\t{artist} - {title} [{album}] {secs}s\t{} - {} [{al}] {}s {}", if f.sure && later { "sure*" } else if f.sure { "sure" } else { "unsure" }, if plain(al) == plain(album) { "same" } else { "other" },
            t.artists.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(", "), t.name, t.duration.unwrap_or(0), t.id);
        if f.sure { found.push((format!("{artist} - {title}"), t.id.clone())); }
    }
    println!("{} of {} sure", found.len(), list.lines().count());
    if !play { return; }
    let web = reqwest::Client::new(); let (mut ok, n) = (0, 12.min(found.len()));
    for i in 0..n {
        let (name, id) = &found[i * found.len() / n]; let begun = Instant::now();
        let r: Result<usize, String> = async {
            let p = rp.query().player(id).await.map_err(|e| e.to_string())?;
            let s = p.select_audio_stream(&StreamFilter::new()).ok_or("no sound in the answer")?;
            let a = web.get(&s.url).header("Range", "bytes=0-524287").send().await.map_err(|e| e.without_url().to_string())?;
            if !a.status().is_success() { return Err(format!("the sound was refused: {}", a.status())); }
            Ok(a.bytes().await.map_err(|e| e.to_string())?.len())
        }.await;
        match r { Ok(b) => { ok += 1; println!("plays\t{name}\t{} KB in {:.1} s", b / 1024, begun.elapsed().as_secs_f32()) } Err(e) => println!("FAILS\t{name}\t{e}") }
    }
    println!("sound of {ok} of {n} songs");
}
