//! Timbre's own routes: asks YouTube's player service directly, pretending to be one of its apps.
//! The app names, versions and devices come from InnerTubeX's `YouTubeClient.kt`, and those of YouTube
//! Create and the Samsung TV from yt-dlp (`ios_producer` and `tv_samsung`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};
use url::Url;

use crate::media;
use crate::engine::Failure;

/// One audio version of a song, as YouTube lists it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Audio {
    pub address: Address,
    pub itag: u32,
    pub mime: String,
    pub bitrate: u32,
    pub channels: Option<u8>,
    /// Zero for a live stream, which has no end
    pub size: u64,
    pub duration_ms: Option<u32>,
    pub loudness_db: Option<f32>,
    /// Not a dubbed voice or a version with flattened loudness
    pub original: bool,
    /// YouTube refuses the audio until an advert would have been over. Zero for routes without adverts.
    pub wait: Duration,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Address {
    Plain(String),
    /// Address and signature in one, with the signature scrambled
    Scrambled(String),
}

/// The app a request pretends to come from.
pub(crate) struct App {
    pub name: &'static str,
    pub version: &'static str,
    pub id: &'static str,
    pub user_agent: &'static str,
    /// System, version, maker, model
    pub device: Option<[&'static str; 4]>,
    /// Extra fields some apps send
    pub extra: &'static [(&'static str, &'static str)],
}

pub(crate) const VISION_PRO: App = App {
    name: "VISIONOS",
    version: "0.1",
    id: "101",
    user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
    device: Some(["VISION_OS", "1.3", "Apple", "RealityDevice14,1"]),
    extra: &[("platform", "MOBILE")],
};

pub(crate) const VISION_PRO_NEW: App = App {
    name: "VISIONOS",
    version: "1.02",
    id: "101",
    user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    device: Some(["visionOS", "26.5.23O471", "Apple", "RealityDevice17,1"]),
    extra: &[],
};

pub(crate) const ANDROID_VR: App = App {
    name: "ANDROID_VR",
    version: "1.65.10",
    id: "28",
    user_agent: "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    device: Some(["Android", "12L", "Oculus", "Quest 3"]),
    extra: &[("androidSdkVersion", "32")],
};

pub(crate) const YOUTUBE_CREATE: App = App {
    name: "IOS_PRODUCER",
    version: "0.147.945",
    id: "92",
    user_agent: "com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    device: Some(["iPhone", "18.3.2.22D82", "Apple", "iPhone16,2"]),
    extra: &[],
};

pub(crate) const SAMSUNG_TV: App = App {
    name: "TVHTML5",
    version: "5.20260707",
    id: "7",
    user_agent: "Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1",
    device: Some(["Tizen", "2.4.0", "Samsung", "UKS9800"]),
    extra: &[],
};

pub(crate) const WEB_MUSIC: App = App {
    name: "WEB_REMIX",
    version: "1.20260707.12.00",
    id: "67",
    user_agent: BROWSER,
    device: None,
    extra: &[],
};

pub(crate) const BROWSER: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";

const PLAYER: &str = "https://music.youtube.com/youtubei/v1/player?prettyPrint=false";

/// The parts of the answer that [`read_answer`] looks at. YouTube then leaves out the rest, which is
/// about three quarters of it. A part that isn't named here is missing for every song.
const PARTS: &str = "playabilityStatus.status,playabilityStatus.reason,\
    videoDetails.videoId,videoDetails.isLive,adPlacements,\
    streamingData.adaptiveFormats.url,streamingData.adaptiveFormats.signatureCipher,\
    streamingData.adaptiveFormats.itag,streamingData.adaptiveFormats.mimeType,\
    streamingData.adaptiveFormats.bitrate,streamingData.adaptiveFormats.audioChannels,\
    streamingData.adaptiveFormats.contentLength,streamingData.adaptiveFormats.approxDurationMs,\
    streamingData.adaptiveFormats.loudnessDb,streamingData.adaptiveFormats.audioTrack,\
    streamingData.adaptiveFormats.isDrc,streamingData.adaptiveFormats.drmFamilies,\
    streamingData.adaptiveFormats.targetDurationSec";

/// True once YouTube refused a question for parts of the answer and answered the same one in full.
static IN_FULL: AtomicBool = AtomicBool::new(false);

/// Asks YouTube Music for a new visitor name, the way its website does in the background.
pub(crate) async fn new_visitor(http: &reqwest::Client) -> Result<String, Failure> {
    let response = http
        .get("https://music.youtube.com/sw.js_data")
        .header("User-Agent", BROWSER)
        .send()
        .await
        .map_err(Failure::network)?;
    accept(response.status().as_u16())?;
    let page = response.text().await.map_err(Failure::network)?;
    read_visitor(&page).ok_or_else(|| Failure::Changed("YouTube gave no visitor name".into()))
}

fn accept(status: u16) -> Result<(), Failure> {
    match status {
        200 => Ok(()),
        403 | 429 => Err(Failure::Blocked("too many requests".into())),
        // Seen for ten songs in a row from one start and for none from the next, so a new visitor may help
        400 => Err(Failure::Blocked("YouTube answered with status 400".into())),
        status => Err(Failure::Changed(format!("YouTube answered with status {status}"))),
    }
}

fn read_visitor(page: &str) -> Option<String> {
    Some(Regex::new(r#""(Cg[ts][\w%=-]{20,})""#).unwrap().captures(page)?[1].into())
}

/// Asks for a song's audio versions. `script_date` tells YouTube which player script will
/// unscramble the addresses; only the website needs it.
pub(crate) async fn ask(
    http: &reqwest::Client,
    app: &App,
    video_id: &str,
    visitor: &str,
    script_date: Option<u32>,
) -> Result<Vec<Audio>, Failure> {
    let body = request(app, video_id, visitor, script_date);
    read_answer(&post(http, PLAYER, app, visitor, &body, &IN_FULL).await?, video_id)
}

/// Asks for the parts we need, and for the whole answer if YouTube doesn't know one of them any more.
async fn post(
    http: &reqwest::Client,
    address: &str,
    app: &App,
    visitor: &str,
    body: &Value,
    in_full: &AtomicBool,
) -> Result<Value, Failure> {
    let ask = |parts: Option<&'static str>| async move {
        let mut request = http
            .post(address)
            .header("User-Agent", app.user_agent)
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .header("X-YouTube-Client-Name", app.id)
            .header("X-YouTube-Client-Version", app.version)
            .header("X-Goog-Visitor-Id", visitor)
            .json(body);
        if let Some(parts) = parts {
            request = request.header("X-Goog-FieldMask", parts);
        }
        let response = request.send().await.map_err(Failure::network)?;
        let status = response.status().as_u16();
        if status == 400 && parts.is_some() {
            return Ok(None);
        }
        accept(status)?;
        response.json().await.map(Some).map_err(|e| Failure::Changed(e.to_string()))
    };
    if !in_full.load(Ordering::Relaxed) {
        if let Some(answer) = media::again_if_slow(|| ask(Some(PARTS))).await? {
            return Ok(answer);
        }
    }
    // Status 400 can also be about the visitor. Then the whole answer is refused too.
    let answer = media::again_if_slow(|| ask(None)).await?.unwrap_or_default();
    in_full.store(true, Ordering::Relaxed);
    Ok(answer)
}

fn request(app: &App, video_id: &str, visitor: &str, script_date: Option<u32>) -> Value {
    let mut client = json!({
        "clientName": app.name, "clientVersion": app.version, "userAgent": app.user_agent,
        "hl": "en", "gl": "US", "visitorData": visitor,
    });
    if let Some([system, version, maker, model]) = app.device {
        client["osName"] = system.into();
        client["osVersion"] = version.into();
        client["deviceMake"] = maker.into();
        client["deviceModel"] = model.into();
    }
    for (name, value) in app.extra {
        client[*name] = (*value).into();
    }
    let mut body =
        json!({ "context": { "client": client }, "videoId": video_id, "contentCheckOk": true, "racyCheckOk": true });
    if let Some(date) = script_date {
        body["playbackContext"] = json!({ "contentPlaybackContext": { "signatureTimestamp": date } });
    }
    body
}

fn read_answer(answer: &Value, video_id: &str) -> Result<Vec<Audio>, Failure> {
    let playable = &answer["playabilityStatus"];
    let status = playable["status"].as_str().unwrap_or_default();
    if status != "OK" {
        let reason = playable["reason"].as_str().filter(|reason| !reason.is_empty()).unwrap_or(status);
        return Err(refusal(status, reason));
    }
    if answer["videoDetails"]["videoId"].as_str() != Some(video_id) {
        return Err(Failure::Changed("YouTube answered with another song".into()));
    }
    let formats = answer["streamingData"]["adaptiveFormats"].as_array().map(Vec::as_slice).unwrap_or_default();
    let wait = advert(answer);
    let live = answer["videoDetails"]["isLive"].as_bool().unwrap_or(false);
    let audio: Vec<Audio> = formats.iter().filter_map(|format| read_format(format, live)).map(|audio| Audio { wait, ..audio }).collect();
    if audio.is_empty() {
        if live {
            // YouTube Create has these only in a form we don't read, which is no fault of the route
            return Err(Failure::NoLiveAudio);
        }
        return Err(Failure::NoAudio);
    }
    Ok(audio)
}

/// How long the advert before a song lasts, or takes until it could be skipped.
fn advert(answer: &Value) -> Duration {
    let placements = answer["adPlacements"].as_array().into_iter().flatten().map(|ad| &ad["adPlacementRenderer"]);
    let ms = placements
        .filter(|ad| ad["config"]["adPlacementConfig"]["kind"] == "AD_PLACEMENT_KIND_START")
        .map(|ad| &ad["renderer"]["instreamVideoAdRenderer"])
        .map(|ad| {
            let length = || {
                let vars = url::form_urlencoded::parse(ad["playerVars"].as_str()?.as_bytes());
                vars.filter(|(name, _)| name == "length_seconds").find_map(|(_, value)| value.parse::<u64>().ok())
            };
            ad["skipOffsetMilliseconds"].as_u64().or_else(|| Some(length()? * 1000)).unwrap_or(0)
        });
    Duration::from_millis(ms.sum())
}

/// Turns YouTube's words into what they mean for us. "Not a bot" and "reloaded" are about this
/// visit, not about the song, so another route or a new visitor can still work.
fn refusal(status: &str, reason: &str) -> Failure {
    let words = reason.to_lowercase();
    if words.contains("not a bot") || words.contains("reloaded") || words.contains("try again later") {
        Failure::Blocked(reason.into())
    } else if status.starts_with("AGE_") || words.contains("your age") || words.contains("age-restricted") {
        Failure::AgeRestricted
    } else {
        Failure::Unavailable(reason.into())
    }
}

fn read_format(format: &Value, live: bool) -> Option<Audio> {
    let mime = format["mimeType"].as_str().filter(|mime| mime.starts_with("audio/"))?;
    if format["drmFamilies"].is_array() {
        return None;
    }
    let address = match (format["url"].as_str(), format["signatureCipher"].as_str()) {
        (Some(url), _) => Address::Plain(url.into()),
        (None, Some(cipher)) => Address::Scrambled(cipher.into()),
        (None, None) => return None,
    };
    let number = |name: &str| format[name].as_str().and_then(|text| text.parse::<u64>().ok());
    Some(Audio {
        address,
        itag: format["itag"].as_u64()? as u32,
        mime: mime.into(),
        bitrate: format["bitrate"].as_u64().unwrap_or(0) as u32,
        channels: format["audioChannels"].as_u64().map(|channels| channels as u8),
        size: match number("contentLength").filter(|size| *size > 0) {
            Some(size) => size,
            None if live && format["targetDurationSec"].is_number() => 0,
            None => return None,
        },
        duration_ms: number("approxDurationMs").map(|ms| ms as u32),
        loudness_db: format["loudnessDb"].as_f64().map(|db| db as f32),
        original: format["audioTrack"]["audioIsDefault"].as_bool().unwrap_or(true)
            && !format["isDrc"].as_bool().unwrap_or(false),
        wait: Duration::ZERO,
    })
}

/// The best version, ranked as Timbre does: Opus, then stereo, then the most data per second.
pub(crate) fn best(audio: Vec<Audio>) -> Option<Audio> {
    audio.into_iter().max_by_key(|a| (a.original, a.mime.starts_with("audio/webm"), a.channels == Some(2), a.bitrate))
}

/// Only YouTube's own audio servers, over a secure connection.
pub(crate) fn is_audio_server(address: &str) -> bool {
    Url::parse(address).is_ok_and(|url| {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.path() == "/videoplayback"
            && url.host_str().is_some_and(|host| host.ends_with(".googlevideo.com"))
    })
}

/// When an address stops working, in seconds since 1970.
pub(crate) fn expiry(address: &str) -> Option<u64> {
    Regex::new("[?&]expire=([0-9]+)").unwrap().captures(address)?[1].parse().ok()
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    fn answer(formats: Value) -> Value {
        json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": { "videoId": "abcdefghijk" },
            "streamingData": { "adaptiveFormats": formats },
        })
    }

    fn format(itag: u32, mime: &str, bitrate: u32) -> Value {
        json!({ "itag": itag, "url": format!("https://x.googlevideo.com/videoplayback?itag={itag}"),
                "mimeType": mime, "bitrate": bitrate, "audioChannels": 2, "contentLength": "1000",
                "approxDurationMs": "180000", "loudnessDb": -3.5 })
    }

    /// Answers with `whole`, or with `parts` to a question that names the parts it wants. Counts both.
    async fn player(parts: u16, whole: u16) -> (String, std::sync::Arc<[AtomicUsize; 2]>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/player", listener.local_addr().unwrap());
        let asked = std::sync::Arc::<[AtomicUsize; 2]>::default();
        let count = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut connection, _)) = listener.accept().await {
                let (mut heard, mut piece) = (Vec::new(), [0; 4096]);
                while !heard.ends_with(b"}") {
                    let read = connection.read(&mut piece).await.unwrap();
                    heard.extend_from_slice(&piece[..read]);
                }
                let named = String::from_utf8_lossy(&heard).to_lowercase().contains("x-goog-fieldmask");
                count[usize::from(!named)].fetch_add(1, Ordering::SeqCst);
                let status = if named { parts } else { whole };
                let answer = format!("HTTP/1.1 {status} x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                connection.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        (address, asked)
    }

    #[tokio::test]
    async fn asks_for_parts_of_the_answer_as_long_as_youtube_knows_them() {
        // What YouTube answers to parts and to the whole, whether it worked, and how often each was
        // asked for two songs
        for (parts, whole, works, asked) in [(200, 200, true, [2, 0]), (400, 200, true, [1, 2]), (400, 400, false, [2, 2]), (403, 200, false, [2, 0])] {
            let (address, count) = player(parts, whole).await;
            let (http, in_full) = (reqwest::Client::new(), AtomicBool::new(false));
            for _ in 0..2 {
                let answer = post(&http, &address, &VISION_PRO, "visitor", &json!({}), &in_full).await;
                assert_eq!(answer.is_ok(), works, "{parts} {whole}");
            }
            assert_eq!([0, 1].map(|n| count[n].load(Ordering::SeqCst)), asked, "{parts} {whole}");
        }
    }

    #[test]
    fn asks_for_every_part_it_reads() {
        let code = include_str!("youtube.rs").split("#[cfg(test)]").next().unwrap();
        let reader = &code[code.find("fn read_format(").unwrap()..];
        let reader = &reader[..reader.find("\n}\n").unwrap()];
        let names = Regex::new(r#"(?:format\[|number\()"(\w+)""#).unwrap();
        let read: Vec<&str> = names.captures_iter(reader).map(|found| found.get(1).unwrap().as_str()).collect();
        assert!(read.len() > 10);
        for name in read {
            assert!(PARTS.split(',').any(|part| part == format!("streamingData.adaptiveFormats.{name}")), "{name}");
        }
    }

    #[test]
    fn picks_the_best_original_audio() {
        let mut dubbed = format(251, "audio/webm; codecs=\"opus\"", 170_000);
        dubbed["audioTrack"] = json!({ "audioIsDefault": false });
        let mut flattened = format(251, "audio/webm; codecs=\"opus\"", 165_000);
        flattened["isDrc"] = true.into();
        let found = read_answer(
            &answer(json!([
                format(137, "video/mp4; codecs=\"avc1\"", 4_000_000),
                format(140, "audio/mp4; codecs=\"mp4a.40.2\"", 200_000),
                dubbed,
                flattened,
                format(249, "audio/webm; codecs=\"opus\"", 50_000),
                format(251, "audio/webm; codecs=\"opus\"", 130_000),
            ])),
            "abcdefghijk",
        )
        .unwrap();
        assert_eq!(found.len(), 5);
        let best = best(found).unwrap();
        assert_eq!((best.itag, best.bitrate), (251, 130_000));
        assert_eq!((best.size, best.duration_ms, best.loudness_db), (1000, Some(180_000), Some(-3.5)));
    }

    #[test]
    fn the_audio_waits_for_the_advert_before_the_song() {
        let wait = |ads: Value| {
            let mut answer = answer(json!([format(251, "audio/webm", 130_000)]));
            answer["adPlacements"] = ads;
            read_answer(&answer, "abcdefghijk").unwrap()[0].wait
        };
        let ad = |kind: &str, renderer: Value| {
            json!({ "adPlacementRenderer": { "config": { "adPlacementConfig": { "kind": kind } },
                    "renderer": { "instreamVideoAdRenderer": renderer } } })
        };
        let skippable = ad("AD_PLACEMENT_KIND_START", json!({ "skipOffsetMilliseconds": 5000, "playerVars": "length_seconds=15" }));
        let whole = ad("AD_PLACEMENT_KIND_START", json!({ "playerVars": "a=b&length_seconds=6" }));
        let halfway = ad("AD_PLACEMENT_KIND_MILLISECONDS", json!({ "skipOffsetMilliseconds": 5000 }));
        assert_eq!(wait(json!([skippable, halfway])), Duration::from_secs(5));
        assert_eq!(wait(json!([whole])), Duration::from_secs(6));
        assert_eq!(wait(json!([skippable, whole])), Duration::from_secs(11));
        assert_eq!(wait(json!([halfway])), Duration::ZERO);
        assert_eq!(wait(Value::Null), Duration::ZERO);
    }

    #[test]
    fn a_live_stream_has_audio_without_a_size() {
        let mut segments = format(140, "audio/mp4; codecs=\"mp4a.40.2\"", 144_000);
        segments.as_object_mut().unwrap().remove("contentLength");
        segments["targetDurationSec"] = 5.into();
        let mut answer = answer(json!([segments]));
        // Without the word that it's live, a missing size means something is wrong
        assert_eq!(read_answer(&answer, "abcdefghijk"), Err(Failure::NoAudio));
        answer["videoDetails"]["isLive"] = true.into();
        assert_eq!(read_answer(&answer, "abcdefghijk").unwrap()[0].size, 0);
        answer["streamingData"] = json!({ "hlsManifestUrl": "https://x" });
        let failure = read_answer(&answer, "abcdefghijk").unwrap_err();
        assert_eq!(failure, Failure::NoLiveAudio);
        assert!(!failure.blames_route());
    }

    #[test]
    fn a_scrambled_address_is_kept_for_unscrambling() {
        let found = read_answer(
            &answer(json!([{ "itag": 251, "mimeType": "audio/webm", "contentLength": "5", "signatureCipher": "s=x" }])),
            "abcdefghijk",
        );
        assert_eq!(found.unwrap()[0].address, Address::Scrambled("s=x".into()));
    }

    #[test]
    fn an_answer_without_addresses_is_no_audio() {
        let bare = answer(json!([{ "itag": 251, "mimeType": "audio/webm", "contentLength": "5" }]));
        assert_eq!(read_answer(&bare, "abcdefghijk"), Err(Failure::NoAudio));
        assert!(matches!(read_answer(&bare, "otherSong12"), Err(Failure::Changed(_))));
    }

    #[test]
    fn tells_a_blocked_visit_from_a_missing_song() {
        let refused = |status: &str, reason: &str| {
            read_answer(&json!({ "playabilityStatus": { "status": status, "reason": reason } }), "abcdefghijk").unwrap_err()
        };
        assert!(matches!(refused("LOGIN_REQUIRED", "Sign in to confirm you’re not a bot"), Failure::Blocked(_)));
        assert!(matches!(refused("UNPLAYABLE", "The page needs to be reloaded."), Failure::Blocked(_)));
        assert_eq!(refused("LOGIN_REQUIRED", "Sign in to confirm your age"), Failure::AgeRestricted);
        assert_eq!(refused("ERROR", "This video is unavailable"), Failure::Unavailable("This video is unavailable".into()));
    }

    #[test]
    fn too_many_requests_is_a_block_that_may_pass() {
        assert_eq!(accept(200), Ok(()));
        assert!(matches!(accept(429), Err(Failure::Blocked(_))));
        assert!(matches!(accept(500), Err(Failure::Changed(_))));
    }

    #[test]
    fn a_bad_request_counts_against_the_visitor() {
        assert!(matches!(accept(400), Err(Failure::Blocked(_))));
    }

    #[test]
    fn finds_the_visitor_name() {
        let page = ")]}'\n[[\"yt.sw.adr\",null,[[[\"en\",\"US\",\"CgtkSk9zWlI5WmFiYyiVlLvKBjIKCgJVUxIEGgAgLQ%3D%3D\"]]]]]";
        assert_eq!(read_visitor(page).as_deref(), Some("CgtkSk9zWlI5WmFiYyiVlLvKBjIKCgJVUxIEGgAgLQ%3D%3D"));
        assert_eq!(read_visitor("<html>sorry</html>"), None);
    }

    #[test]
    fn only_youtubes_audio_servers_are_trusted() {
        assert!(is_audio_server("https://rr2---sn-p5qs7nd7.googlevideo.com/videoplayback?expire=5"));
        for wrong in [
            "http://rr2.googlevideo.com/videoplayback",
            "https://googlevideo.com.example.org/videoplayback",
            "https://rr2.googlevideo.com/other",
            "https://user@rr2.googlevideo.com/videoplayback",
        ] {
            assert!(!is_audio_server(wrong), "{wrong}");
        }
        assert_eq!(expiry("https://x.googlevideo.com/videoplayback?a=1&expire=1798000000&b=2"), Some(1_798_000_000));
    }

    #[test]
    fn the_request_carries_the_app_and_the_song() {
        let body = request(&VISION_PRO, "abcdefghijk", "visitor", None);
        assert_eq!(body["videoId"], "abcdefghijk");
        assert_eq!(body["context"]["client"]["deviceModel"], "RealityDevice14,1");
        assert_eq!(body["context"]["client"]["platform"], "MOBILE");
        assert!(body["playbackContext"].is_null());
        let web = request(&WEB_MUSIC, "abcdefghijk", "visitor", Some(20_802));
        assert_eq!(web["playbackContext"]["contentPlaybackContext"]["signatureTimestamp"], 20_802);
    }
}
