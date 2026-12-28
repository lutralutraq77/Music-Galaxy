//! Does the spare server that YouTube names in every address send the first bytes sooner? A trial, not part of the engine.
//! cargo run --release --example spare-server -- SONGS COUNT
//! Prints no addresses, only times. Use songs that weren't played lately: servers keep those ready.

use std::time::{Duration, Instant};

use serde_json::{json, Value};

const AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

fn client() -> reqwest::Client {
    reqwest::Client::builder().timeout(Duration::from_secs(10)).build().unwrap()
}

async fn ask(http: &reqwest::Client, id: &str, visitor: &str) -> Option<Value> {
    let body = json!({ "context": { "client": { "clientName": "VISIONOS", "clientVersion": "0.1", "userAgent": AGENT, "hl": "en", "gl": "US",
        "visitorData": visitor, "osName": "VISION_OS", "osVersion": "1.3", "deviceMake": "Apple", "deviceModel": "RealityDevice14,1",
        "platform": "MOBILE" } }, "videoId": id, "contentCheckOk": true, "racyCheckOk": true });
    let request = http
        .post("https://music.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("User-Agent", AGENT)
        .header("Origin", "https://music.youtube.com")
        .header("X-YouTube-Client-Name", "101")
        .header("X-YouTube-Client-Version", "0.1")
        .header("X-Goog-Visitor-Id", visitor)
        .json(&body);
    request.send().await.ok()?.json().await.ok()
}

/// The time until the first kilobyte of audio is here over a new connection, or why it isn't.
async fn taste(url: Option<String>, range: String) -> Result<u128, String> {
    let url = url.ok_or("none")?;
    let started = Instant::now();
    let answer = client().get(url).header("Range", range).send().await.map_err(|_| "error")?;
    let status = answer.status().as_u16();
    answer.bytes().await.map_err(|_| "error")?;
    if status == 206 { Ok(started.elapsed().as_millis()) } else { Err(status.to_string()) }
}

/// The same address at the second server it names: `mn` lists their places, `fvip` the spare's number.
fn spare(url: &str) -> Option<String> {
    let mut address = url::Url::parse(url).ok()?;
    let part = |name: &str| address.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    let (places, number) = (part("mn")?, part("fvip")?);
    let host = format!("rr{number}---{}.googlevideo.com", places.split(',').nth(1)?);
    address.set_host(Some(&host)).ok()?;
    Some(address.into())
}

fn show(name: &str, mut times: Vec<u128>) {
    times.sort_unstable();
    let at = |part: usize| times.get(times.len() * part / 100).copied().unwrap_or(0);
    println!("{name}: {} times, half within {} ms, three in four {} ms, nine in ten {} ms, longest {} ms", times.len(), at(50), at(75), at(90), times.last().unwrap_or(&0));
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let text = std::fs::read_to_string(&args[0]).unwrap();
    let count: usize = args[1].parse().unwrap();
    let ids: Vec<&str> = text.lines().filter(|line| !line.starts_with('#')).filter_map(|line| line.split_whitespace().last()).take(count).collect();

    let http = client();
    let page = http.get("https://music.youtube.com/sw.js_data").header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0");
    let page = page.send().await.unwrap().text().await.unwrap();
    let visitor = regex::Regex::new(r#""(Cg[ts][\w%=-]{20,})""#).unwrap().captures(&page).unwrap()[1].to_owned();

    // The engine asks for both ends of the best file, and starts with whichever comes first
    let names = ["start", "end", "start, spare server", "start of the AAC file"];
    println!("song  {}", names.join("  "));
    let mut rows: Vec<Vec<Option<u128>>> = Vec::new();
    for (number, id) in ids.iter().enumerate() {
        let Some(answer) = ask(&http, id, &visitor).await else {
            println!("{:>4}  no answer", number + 1);
            continue;
        };
        let formats = answer["streamingData"]["adaptiveFormats"].as_array().cloned().unwrap_or_default();
        let file = |itag: u32| formats.iter().find(|format| format["itag"] == itag && format["url"].is_string());
        let Some(best) = file(251) else {
            println!("{:>4}  no Opus file", number + 1);
            continue;
        };
        let url = best["url"].as_str().unwrap();
        let size: u64 = best["contentLength"].as_str().and_then(|size| size.parse().ok()).unwrap_or(0);
        let start = || "bytes=0-1023".to_owned();
        let (a, b, c, d) = tokio::join!(
            taste(Some(url.into()), start()),
            taste(Some(url.into()), format!("bytes={}-{}", size.saturating_sub(1024), size.saturating_sub(1))),
            taste(spare(url), start()),
            taste(file(140).and_then(|file| file["url"].as_str()).map(str::to_owned), start()),
        );
        let row = [a, b, c, d];
        println!("{:>4}  {}", number + 1, row.iter().map(|time| time.as_ref().map_or_else(Clone::clone, u128::to_string)).collect::<Vec<_>>().join("  "));
        rows.push(row.into_iter().map(Result::ok).collect());
    }
    println!();
    for (which, name) in names.iter().enumerate() {
        show(name, rows.iter().filter_map(|row| row[which]).collect());
    }
    for (name, which) in [("first of start and end (now)", &[0, 1][..]), ("first of those and the spare server", &[0, 1, 2]), ("first of those and the AAC file", &[0, 1, 3])] {
        show(name, rows.iter().filter_map(|row| which.iter().filter_map(|&at| row[at]).min()).collect());
    }
}
