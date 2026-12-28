//! Times each part of a song's start, and a few ideas for making it shorter. A trial, not part of the engine.
//! cargo run --release --example where-time-goes -- SONGS COUNT
//! Prints no addresses: servers get a letter for their place and their own number.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const FIELDS: &str = "playabilityStatus.status,playabilityStatus.reason,videoDetails.videoId,videoDetails.isLive,adPlacements,streamingData.adaptiveFormats";

fn client() -> reqwest::Client {
    reqwest::Client::builder().pool_idle_timeout(Duration::from_secs(200)).timeout(Duration::from_secs(10)).build().unwrap()
}

async fn ask(http: &reqwest::Client, id: &str, visitor: &str, fields: bool) -> Option<(Value, Duration, usize)> {
    let started = Instant::now();
    let body = json!({ "context": { "client": { "clientName": "VISIONOS", "clientVersion": "0.1", "userAgent": AGENT, "hl": "en", "gl": "US",
        "visitorData": visitor, "osName": "VISION_OS", "osVersion": "1.3", "deviceMake": "Apple", "deviceModel": "RealityDevice14,1",
        "platform": "MOBILE" } }, "videoId": id, "contentCheckOk": true, "racyCheckOk": true });
    let mut request = http
        .post("https://music.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("User-Agent", AGENT)
        .header("Origin", "https://music.youtube.com")
        .header("X-YouTube-Client-Name", "101")
        .header("X-YouTube-Client-Version", "0.1")
        .header("X-Goog-Visitor-Id", visitor)
        .json(&body);
    if fields {
        request = request.header("X-Goog-FieldMask", FIELDS);
    }
    let answer = request.send().await.ok()?.bytes().await.ok()?;
    let size = answer.len();
    Some((serde_json::from_slice(&answer).ok()?, started.elapsed(), size))
}

/// The status and the time until the first kilobyte of audio is here.
async fn taste(http: &reqwest::Client, url: &str) -> (String, u128) {
    let started = Instant::now();
    let status = match http.get(url).header("Range", "bytes=0-1023").send().await {
        Ok(answer) => {
            let status = answer.status().as_u16();
            match answer.bytes().await {
                Ok(bytes) if status == 206 && (bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) || bytes.get(4..8) == Some(b"ftyp")) => "audio".into(),
                _ => status.to_string(),
            }
        }
        Err(_) => "error".into(),
    };
    (status, started.elapsed().as_millis())
}

fn middle(mut times: Vec<u128>) -> String {
    times.sort_unstable();
    let at = |part: usize| times.get(times.len() * part / 100).copied().unwrap_or(0);
    format!("{} times, typical {} ms, one in ten at least {} ms", times.len(), at(50), at(90))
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

    // A connection to each server used so far stays open in here, as in the engine
    let warm = client();
    let mut places: Vec<String> = Vec::new();
    let mut used: Vec<(String, usize)> = Vec::new();
    let mut parts: HashMap<&str, Vec<u128>> = HashMap::new();
    let mut elsewhere: HashMap<String, usize> = HashMap::new();
    println!("song  answer  answer(short)  name  connect  audio(new connection)  other server, same place  other server, other place");
    for (number, id) in ids.iter().enumerate() {
        // Take turns going first
        let (full, short) = if number % 2 == 0 {
            let full = ask(&http, id, &visitor, false).await;
            (full, ask(&http, id, &visitor, true).await)
        } else {
            let short = ask(&http, id, &visitor, true).await;
            (ask(&http, id, &visitor, false).await, short)
        };
        let (Some((answer, full, full_size)), Some((_, short, short_size))) = (full, short) else {
            println!("{:>4}  no answer", number + 1);
            continue;
        };
        parts.entry("the answer").or_default().push(full.as_millis());
        parts.entry("the short answer").or_default().push(short.as_millis());
        let formats = answer["streamingData"]["adaptiveFormats"].as_array().cloned().unwrap_or_default();
        let Some(url) = formats.iter().find(|format| format["mimeType"].as_str().is_some_and(|mime| mime.starts_with("audio/"))).and_then(|format| format["url"].as_str()) else {
            println!("{:>4}  {}", number + 1, answer["playabilityStatus"]["status"]);
            continue;
        };
        let host = url::Url::parse(url).unwrap().host_str().unwrap().to_owned();
        let place_of = |host: &str| host.split("---").nth(1).unwrap_or(host).to_owned();
        let place = places.iter().position(|place| *place == place_of(&host)).unwrap_or_else(|| {
            places.push(place_of(&host));
            places.len() - 1
        });

        let started = Instant::now();
        let found: Vec<_> = tokio::net::lookup_host((host.as_str(), 443)).await.map(|all| all.collect()).unwrap_or_default();
        let name = started.elapsed().as_millis();
        let started = Instant::now();
        if let Some(address) = found.first() {
            let _ = tokio::time::timeout(Duration::from_secs(3), tokio::net::TcpStream::connect(address)).await;
        }
        let connect = started.elapsed().as_millis();
        parts.entry("looking up the audio server's name").or_default().push(name);
        parts.entry("reaching it (one round trip)").or_default().push(connect);

        let mut others = [String::from("-"), String::from("-")];
        for (which, same) in [(0, true), (1, false)] {
            if let Some((other, _)) = used.iter().rev().find(|(other, at)| *other != host && (*at == place) == same) {
                let (status, took) = taste(&warm, &url.replacen(&host, other, 1)).await;
                others[which] = format!("{status} {took}");
                *elsewhere.entry(format!("{}: {status}", if same { "same place" } else { "other place" })).or_default() += 1;
                if status == "audio" {
                    parts.entry(if same { "audio from another server in the same place" } else { "audio from another server elsewhere" }).or_default().push(took);
                }
            }
        }
        let seen = used.iter().any(|(old, _)| *old == host);
        let (status, took) = taste(&client(), url).await;
        if status == "audio" {
            parts.entry("audio over a new connection").or_default().push(took);
        }
        let (again, open) = taste(&warm, url).await;
        if again == "audio" && seen {
            parts.entry("audio over an open connection").or_default().push(open);
        }
        if !seen {
            used.push((host.clone(), place));
        }
        let server = host.split("---").next().unwrap_or("");
        println!(
            "{:>4}  {} ({} kB)  {} ({} kB)  {name}  {connect}  {status} {took}  {}  {}   {}/{server}{}",
            number + 1, full.as_millis(), full_size / 1000, short.as_millis(), short_size / 1000, others[0], others[1],
            char::from(b'A' + (place % 26) as u8), if seen { " (used before)" } else { "" }
        );
    }
    println!("\n{} places, {} servers", places.len(), used.len());
    let mut parts: Vec<_> = parts.into_iter().collect();
    parts.sort();
    for (part, times) in parts {
        println!("{part}: {}", middle(times));
    }
    println!("{elsewhere:?}");
}
