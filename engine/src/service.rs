//! Talks to a player in lines of JSON, in the words that Timbre and its own engine use.

use std::collections::HashMap;
use std::future::Future;
use std::hash::Hash;
use std::io;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::task::{AbortHandle, Id, JoinSet};

use crate::media::PIECE;
use crate::{Engine, Error, Route, Song, Stream, Substitute};

/// What a player can ask for. Equal questions share one search.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Question {
    Prepare,
    Extract {
        video_id: String,
        /// Routes the player had trouble with
        without: Vec<Route>,
        /// Kind and size of the file that broke off while playing
        playing: Option<(u32, u64)>,
    },
}

impl Question {
    fn read(message: &Value) -> Option<Question> {
        match message["type"].as_str()? {
            "prepare" => Some(Question::Prepare),
            "extract" => {
                let names = message["excludedClients"].as_array().into_iter().flatten().filter_map(Value::as_str);
                let without: Vec<Route> = names.filter_map(Route::from_name).collect();
                let playing = &message["playing"];
                Some(Question::Extract {
                    video_id: message["videoId"].as_str()?.into(),
                    // In a fixed order, so the same routes make the same question
                    without: Route::ALL.into_iter().filter(|route| without.contains(route)).collect(),
                    playing: playing["itag"]
                        .as_u64()
                        .map(|itag| (itag as u32, playing["contentLength"].as_u64().unwrap_or(0))),
                })
            }
            _ => None,
        }
    }
}

/// Reads a player's message. Equal requests share one search.
trait Request: Clone + Eq + Hash {
    fn read(message: &Value) -> Option<Self>;
}

impl Request for Question {
    fn read(message: &Value) -> Option<Question> {
        Question::read(message)
    }
}

/// A question, and the song's name if the player gave it. Then another upload will do too.
/// The last part is true if the song's turn is still to come.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Named(Question, Option<Song>, bool);

impl Request for Named {
    fn read(message: &Value) -> Option<Named> {
        let ahead = message["type"] == "expect";
        let question = if ahead {
            let mut message = message.clone();
            message["type"] = json!("extract");
            Question::read(&message)?
        } else {
            Question::read(message)?
        };
        let song = &message["song"];
        let named = match (&question, song["title"].as_str(), song["artist"].as_str()) {
            // A song that broke off already has the upload that plays
            (Question::Extract { video_id, playing: None, .. }, Some(title), Some(artist)) => Some(Song {
                video_id: video_id.clone(),
                title: title.into(),
                artist: artist.into(),
                duration_ms: song["durationMs"].as_f64().map(|length| length as u32),
            }),
            _ => None,
        };
        // Only a song with a name can be found ahead
        (!ahead || named.is_some()).then_some(Named(question, named, ahead))
    }
}

/// Answers questions until the input ends.
pub async fn serve(
    engine: Arc<Engine>,
    input: impl AsyncRead + Unpin,
    output: impl AsyncWrite + Unpin,
) -> io::Result<()> {
    run(input, output, move |Named(question, song, ahead)| {
        let engine = engine.clone();
        async move {
            match (question, song) {
                (Question::Extract { without, .. }, Some(song)) if ahead => {
                    engine.find_ahead(&song, &without).await.map(|_| true.into()).map_err(|error| explain(&error))
                }
                (Question::Extract { without, .. }, Some(song)) => answer_song(&engine, &song, &without).await,
                (question, _) => answer(&engine, question).await,
            }
        }
    })
    .await
}

async fn answer(engine: &Engine, question: Question) -> Result<Value, String> {
    match question {
        Question::Prepare => {
            engine.prepare().await;
            Ok(true.into())
        }
        Question::Extract { video_id, without, playing } => {
            let found = match playing {
                Some((itag, size)) => engine.resume(&video_id, itag, size, &without).await,
                None => engine.stream_without(&video_id, &without).await,
            };
            found.map(|stream| describe(&stream, playing)).map_err(|error| explain(&error))
        }
    }
}

async fn answer_song(engine: &Engine, song: &Song, without: &[Route]) -> Result<Value, String> {
    let (stream, substitute) = engine.stream_song(song, without).await.map_err(|error| explain(&error))?;
    Ok(describe_song(&stream, substitute.as_ref()))
}

fn describe(stream: &Stream, playing: Option<(u32, u64)>) -> Value {
    let song = !stream.is_live();
    let mut answer = json!({
        "url": stream.url,
        "headers": {},
        "expires": stream.expires_at.map(|seconds| seconds * 1000),
        "contentLength": song.then_some(stream.size),
        "itag": stream.itag,
        "mimeType": stream.mime,
        "client": stream.route.name(),
        "profile": stream.route.name(),
        "live": stream.is_live(),
        "durationMs": stream.duration_ms,
        "loudnessDb": stream.loudness_db,
        "requireBoundedRange": song,
        "useRangeChunks": song,
        "rangeChunkSizeBytes": song.then_some(PIECE),
        "engine": concat!("playback-engine ", env!("CARGO_PKG_VERSION")),
    });
    if let Some(name) = &stream.user_agent {
        answer["headers"]["User-Agent"] = json!(name);
    }
    if let Some(file) = playing {
        answer["sameFile"] = json!(file == (stream.itag, stream.size));
    }
    answer
}

fn describe_song(stream: &Stream, substitute: Option<&Substitute>) -> Value {
    let mut answer = describe(stream, None);
    answer["videoId"] = json!(stream.video_id);
    if let Some(Substitute { title, artist, same }) = substitute {
        answer["substitute"] = json!({ "title": title, "artist": artist, "same": same.name() });
    }
    answer
}

/// Timbre reads the word between the brackets.
fn explain(error: &Error) -> String {
    let reason = match error {
        Error::InvalidId => return "Invalid playback request.".into(),
        Error::AgeRestricted(_) => "AGE_RESTRICTED",
        Error::Unavailable(_) => "UNAVAILABLE",
        Error::Offline(_) => "NETWORK",
        Error::NoRoute(_) | Error::BrokeOff | Error::OtherVersion(_) => "NO_PLAYABLE_STREAM",
    };
    format!("Playback engine could not resolve this song ({reason}).")
}

/// A search, and the ids of everyone waiting for it.
struct Job {
    waiting: Vec<Value>,
    task: AbortHandle,
}

async fn run<Q: Request, F>(
    input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
    find: impl Fn(Q) -> F,
) -> io::Result<()>
where
    F: Future<Output = Result<Value, String>> + Send + 'static,
{
    let mut input = BufReader::new(input);
    // Not as text: a line in another alphabet's code would end the program. Keeps a part of a line too.
    let mut line = Vec::new();
    let mut jobs: HashMap<Q, Job> = HashMap::new();
    // Dropping these at the end stops every search
    let mut tasks: JoinSet<Result<Value, String>> = JoinSet::new();
    let version = env!("CARGO_PKG_VERSION");
    say(&mut output, json!({ "type": "ready", "engine": "playback-engine", "version": version })).await?;
    loop {
        tokio::select! {
            read = input.read_until(b'\n', &mut line) => {
                if read? == 0 && line.is_empty() {
                    return Ok(());
                }
                let message = serde_json::from_slice::<Value>(&std::mem::take(&mut line));
                let Ok(message) = message else { continue };
                let id = &message["id"];
                if id.is_null() {
                    continue;
                }
                if message["type"] == "cancel" {
                    jobs.retain(|_, job| {
                        job.waiting.retain(|waiting| waiting != id);
                        if job.waiting.is_empty() {
                            job.task.abort();
                        }
                        !job.waiting.is_empty()
                    });
                } else if let Some(question) = Q::read(&message) {
                    let job = jobs.entry(question.clone()).or_insert_with(|| {
                        Job { waiting: Vec::new(), task: tasks.spawn(find(question)) }
                    });
                    job.waiting.push(id.clone());
                } else if message["type"] == "extract" || message["type"] == "expect" {
                    say(&mut output, json!({ "type": "result", "id": id, "error": explain(&Error::InvalidId) })).await?;
                }
            }
            Some(done) = tasks.join_next_with_id() => {
                let (task, result): (Id, _) = match done {
                    Ok(done) => done,
                    // Cancelled, in which case nobody waits for it, or crashed
                    Err(error) => (error.id(), Err("The playback engine crashed on this song (UNAVAILABLE).".into())),
                };
                let question = jobs.iter().find(|(_, job)| job.task.id() == task).map(|(question, _)| question.clone());
                let waiting = question.and_then(|question| jobs.remove(&question)).map(|job| job.waiting);
                for id in waiting.into_iter().flatten() {
                    let mut answer = json!({ "type": "result", "id": id });
                    match &result {
                        Ok(value) => answer["value"] = value.clone(),
                        Err(error) => answer["error"] = json!(error),
                    }
                    say(&mut output, answer).await?;
                }
            }
        }
    }
}

async fn say(output: &mut (impl AsyncWrite + Unpin), message: Value) -> io::Result<()> {
    output.write_all(format!("{message}\n").as_bytes()).await?;
    output.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio::io::{DuplexStream, Lines};
    use tokio::sync::Notify;

    /// A player talking to the service. Searches wait until they are let go.
    struct Player {
        questions: DuplexStream,
        answers: Lines<BufReader<DuplexStream>>,
        started: Arc<AtomicUsize>,
        stopped: Arc<AtomicUsize>,
        go: Arc<Notify>,
    }

    struct Stopped(Arc<AtomicUsize>);
    impl Drop for Stopped {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    impl Player {
        async fn start() -> Player {
            let (questions, input) = tokio::io::duplex(10_000);
            let (output, answers) = tokio::io::duplex(10_000);
            let (started, stopped, go) = (Arc::<AtomicUsize>::default(), Arc::<AtomicUsize>::default(), Arc::<Notify>::default());
            let (count, ends, wait) = (started.clone(), stopped.clone(), go.clone());
            tokio::spawn(run(input, output, move |question| {
                count.fetch_add(1, Ordering::SeqCst);
                let (end, wait) = (Stopped(ends.clone()), wait.clone());
                async move {
                    let _end = end;
                    wait.notified().await;
                    match question {
                        Question::Extract { video_id, .. } if video_id == "crash" => panic!("as RustyPipe can"),
                        Question::Extract { video_id, .. } => Ok(video_id.into()),
                        Question::Prepare => Err("no".into()),
                    }
                }
            }));
            let mut player = Player { questions, answers: BufReader::new(answers).lines(), started, stopped, go };
            assert_eq!(player.hear().await["type"], "ready");
            player
        }

        async fn say(&mut self, message: Value) {
            say(&mut self.questions, message).await.unwrap();
        }

        async fn hear(&mut self) -> Value {
            let line = tokio::time::timeout(Duration::from_secs(5), self.answers.next_line()).await;
            serde_json::from_str(&line.expect("an answer").unwrap().unwrap()).unwrap()
        }

        async fn until(count: &AtomicUsize, wanted: usize) {
            for _ in 0..500 {
                if count.load(Ordering::SeqCst) == wanted {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            panic!("{} instead of {wanted}", count.load(Ordering::SeqCst));
        }
    }

    fn song(id: &str, video_id: &str) -> Value {
        json!({ "type": "extract", "id": id, "videoId": video_id })
    }

    #[tokio::test]
    async fn the_same_song_is_searched_once_and_answered_to_everyone() {
        let mut player = Player::start().await;
        player.say(song("1", "a")).await;
        player.say(song("2", "a")).await;
        player.say(song("3", "b")).await;
        Player::until(&player.started, 2).await;
        player.go.notify_waiters();
        let mut answers = vec![player.hear().await, player.hear().await, player.hear().await];
        answers.sort_by_key(|answer| answer["id"].to_string());
        let answer = |id: &str, value: &str| json!({ "type": "result", "id": id, "value": value });
        assert_eq!(answers, [answer("1", "a"), answer("2", "a"), answer("3", "b")]);
        assert_eq!(player.started.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_search_stops_when_the_last_one_waiting_cancels() {
        let mut player = Player::start().await;
        player.say(song("1", "a")).await;
        player.say(song("2", "a")).await;
        player.say(json!({ "type": "cancel", "id": "1" })).await;
        player.say(song("3", "b")).await;
        Player::until(&player.started, 2).await;
        assert_eq!(player.stopped.load(Ordering::SeqCst), 0);
        player.say(json!({ "type": "cancel", "id": "2" })).await;
        Player::until(&player.stopped, 1).await;
        // Asking again starts afresh, and the cancelled ones get no answer
        player.say(song("4", "a")).await;
        Player::until(&player.started, 3).await;
        player.go.notify_waiters();
        let mut ids = [player.hear().await["id"].clone(), player.hear().await["id"].clone()];
        ids.sort_by_key(Value::to_string);
        assert_eq!(ids, ["3", "4"]);
    }

    #[tokio::test]
    async fn everything_stops_when_the_player_is_gone() {
        let mut player = Player::start().await;
        player.say(song("1", "a")).await;
        Player::until(&player.started, 1).await;
        drop(player.questions);
        Player::until(&player.stopped, 1).await;
    }

    #[tokio::test]
    async fn nonsense_and_crashes_do_not_stop_the_service() {
        let mut player = Player::start().await;
        player.questions.write_all(b"not json\n[]\n{\"type\":\"tokenResult\",\"id\":\"x\"}\n").await.unwrap();
        player.say(json!({ "type": "extract", "id": "1" })).await;
        assert_eq!(player.hear().await, json!({ "type": "result", "id": "1", "error": "Invalid playback request." }));
        player.say(song("2", "crash")).await;
        Player::until(&player.started, 1).await;
        player.go.notify_waiters();
        assert!(player.hear().await["error"].as_str().unwrap().contains("crashed"));
        player.say(song("3", "a")).await;
        Player::until(&player.started, 2).await;
        player.go.notify_waiters();
        assert_eq!(player.hear().await["value"], "a");
    }

    #[tokio::test]
    async fn a_line_that_is_not_utf_8_is_skipped() {
        let mut player = Player::start().await;
        player.questions.write_all(b"{\"type\":\"extract\",\"id\":\"1\",\"videoId\":\"caf\xe9\"}\n").await.unwrap();
        player.say(json!({ "type": "extract", "id": "2" })).await;
        assert_eq!(player.hear().await["id"], "2");
    }

    #[test]
    fn reads_what_timbre_asks() {
        let question = Question::read(&json!({
            "type": "extract", "id": "1", "videoId": "abcdefghijk", "refresh": true,
            "excludedClients": ["vision-pro-new", "VISIONOS_0_1__nopo", "vision-pro"],
            "playing": { "itag": 251, "contentLength": 1000 },
        }));
        let without = vec![Route::VisionPro, Route::VisionProNew];
        assert_eq!(question, Some(Question::Extract { video_id: "abcdefghijk".into(), without, playing: Some((251, 1000)) }));
    }

    #[test]
    fn tells_a_song_from_a_live_stream_and_the_same_file_from_another() {
        let mut stream = Stream {
            video_id: "abcdefghijk".into(),
            route: Route::YoutubeCreate,
            url: "https://x.googlevideo.com/videoplayback".into(),
            user_agent: Some("app".into()),
            itag: 140,
            mime: "audio/mp4".into(),
            bitrate: 130_000,
            size: 1000,
            duration_ms: None,
            loudness_db: None,
            expires_at: Some(5),
            attempts: Vec::new(),
        };
        let song = describe(&stream, None);
        assert_eq!((&song["contentLength"], &song["live"], &song["expires"]), (&json!(1000), &json!(false), &json!(5000)));
        assert_eq!((&song["headers"], &song["requireBoundedRange"]), (&json!({ "User-Agent": "app" }), &json!(true)));
        assert!(song.get("sameFile").is_none());
        assert_eq!(describe(&stream, Some((140, 1000)))["sameFile"], true);
        assert_eq!(describe(&stream, Some((251, 1000)))["sameFile"], false);
        stream.size = 0;
        let live = describe(&stream, None);
        assert_eq!((&live["contentLength"], &live["live"], &live["useRangeChunks"]), (&Value::Null, &json!(true), &json!(false)));
    }

    #[test]
    fn a_song_can_be_announced_if_it_has_a_name() {
        let mut message = json!({
            "type": "expect",
            "videoId": "abcdefghijk",
            "song": { "title": "Go", "artist": "The Chemical Brothers" },
        });
        let ahead = Named::read(&message).unwrap();
        assert!(ahead.2);
        // The two are different questions: the answer to one doesn't do for the other
        message["type"] = json!("extract");
        let now = Named::read(&message).unwrap();
        assert!(!now.2 && now != ahead);
        assert_eq!((now.0, now.1), (ahead.0, ahead.1));
        message["type"] = json!("expect");
        message["song"] = Value::Null;
        assert_eq!(Named::read(&message), None);
    }

    #[test]
    fn a_question_with_the_songs_name_may_get_another_upload() {
        let mut message = json!({
            "type": "extract",
            "videoId": "abcdefghijk",
            "song": { "title": "Go", "artist": "The Chemical Brothers", "durationMs": 260721.0 },
        });
        let song = Song {
            video_id: "abcdefghijk".into(),
            title: "Go".into(),
            artist: "The Chemical Brothers".into(),
            duration_ms: Some(260721),
        };
        assert_eq!(Named::read(&message).unwrap().1, Some(song));
        message["playing"] = json!({ "itag": 251, "contentLength": 1000 });
        assert_eq!(Named::read(&message).unwrap().1, None);
        message["playing"] = Value::Null;
        message["song"]["artist"] = Value::Null;
        assert_eq!(Named::read(&message).unwrap().1, None);
    }
}
