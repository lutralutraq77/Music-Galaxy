//! Fetches audio from YouTube's servers, in pieces, and checks that it really comes.

use std::future::Future;
use std::time::Duration;

use reqwest::header::{CONTENT_RANGE, RANGE, USER_AGENT};
use url::Url;

use crate::engine::Failure;

/// Some routes refuse larger requests.
pub(crate) const PIECE: u64 = 512 * 1024;
/// Enough to recognise the kind of file
const TASTE: u64 = 1024;

/// An answer usually takes a tenth of a second. A lost packet at the start of a connection costs a
/// whole second, so asking once more is quicker than waiting for it.
const SLOW: Duration = Duration::from_millis(200);

/// For larger pieces, which may be slow to begin on a slow connection. An idle connection can have
/// died in the computer's sleep, and then nothing comes at all.
const STUCK: Duration = Duration::from_secs(2);

/// Asks a second time if the answer is slow, and takes whichever comes first.
pub(crate) async fn again_if_slow<T, F: Future<Output = Result<T, Failure>>>(ask: impl Fn() -> F) -> Result<T, Failure> {
    again_after(SLOW, ask).await
}

async fn again_after<T, F: Future<Output = Result<T, Failure>>>(wait: Duration, ask: impl Fn() -> F) -> Result<T, Failure> {
    let first = ask();
    tokio::pin!(first);
    if let Ok(result) = tokio::time::timeout(wait, &mut first).await {
        return result;
    }
    let second = ask();
    tokio::pin!(second);
    tokio::select! {
        result = &mut first => if result.is_ok() { result } else { second.await },
        result = &mut second => if result.is_ok() { result } else { first.await },
    }
}

/// Asks for the bytes from `start` up to and including `end` of a file of `size` bytes, and waits
/// until they begin to come. `most` is the most time until the last one, if not the usual.
pub(crate) async fn open(
    http: &reqwest::Client,
    address: &str,
    user_agent: Option<&str>,
    start: u64,
    end: u64,
    size: u64,
    most: Option<Duration>,
) -> Result<reqwest::Response, Failure> {
    let response = again_after(STUCK, || async {
        let mut request = http.get(address).header(RANGE, format!("bytes={start}-{end}"));
        if let Some(name) = user_agent {
            request = request.header(USER_AGENT, name);
        }
        if let Some(most) = most {
            request = request.timeout(most);
        }
        request.send().await.map_err(Failure::network)
    })
    .await?;
    if response.status().as_u16() != 206 {
        return Err(Failure::AudioRefused(format!("status {}", response.status().as_u16())));
    }
    let promised = format!("bytes {start}-{end}/{size}");
    if response.headers().get(CONTENT_RANGE).and_then(|range| range.to_str().ok()) != Some(&promised) {
        return Err(Failure::AudioRefused("another piece than asked for".into()));
    }
    Ok(response)
}

/// Fetches those bytes all together.
pub(crate) async fn fetch(
    http: &reqwest::Client,
    address: &str,
    user_agent: Option<&str>,
    start: u64,
    end: u64,
    size: u64,
) -> Result<Vec<u8>, Failure> {
    let response = open(http, address, user_agent, start, end, size, None).await?;
    let bytes = response.bytes().await.map_err(Failure::network)?;
    if bytes.len() as u64 != end - start + 1 {
        return Err(Failure::AudioRefused("an incomplete piece".into()));
    }
    Ok(bytes.into())
}

/// Fetches a little from the start and from the end. The start alone proves nothing: some routes
/// hand out the first megabyte and refuse the rest. A live stream (size 0) only has to be on the air.
pub(crate) async fn check(
    http: &reqwest::Client,
    address: &str,
    user_agent: Option<&str>,
    size: u64,
) -> Result<(), Failure> {
    if size == 0 {
        return match live(http, address, user_agent, None).await? {
            Live { status: 200, bytes, .. } if is_audio_file(&bytes) => Ok(()),
            Live { status: 200, .. } => Err(Failure::AudioRefused("not an audio file".into())),
            Live { status, .. } => Err(Failure::AudioRefused(format!("status {status}"))),
        };
    }
    tokio::try_join!(first_bytes(http, address, user_agent, size), last_bytes(http, address, user_agent, size)).map(|_| ())
}

/// The same, but one end is enough, whichever comes first. For routes that give either a whole song
/// or nothing. If one stops halfway after all, [`crate::Engine::read`] goes on by another.
pub(crate) async fn check_quickly(
    http: &reqwest::Client,
    address: &str,
    user_agent: Option<&str>,
    size: u64,
) -> Result<(), Failure> {
    if size == 0 {
        return check(http, address, user_agent, size).await;
    }
    let (start, end) = (first_bytes(http, address, user_agent, size), last_bytes(http, address, user_agent, size));
    tokio::pin!(start, end);
    // A refusal of one end counts, a hitch in one connection doesn't
    tokio::select! {
        result = &mut start => if result.as_ref().is_err_and(Failure::is_silence) { end.await } else { result },
        result = &mut end => if result.as_ref().is_err_and(Failure::is_silence) { start.await } else { result },
    }
}

async fn first_bytes(http: &reqwest::Client, address: &str, user_agent: Option<&str>, size: u64) -> Result<(), Failure> {
    let end = size.saturating_sub(1).min(TASTE - 1);
    let start = again_if_slow(|| fetch(http, address, user_agent, 0, end, size)).await?;
    if is_audio_file(&start) {
        Ok(())
    } else {
        Err(Failure::AudioRefused("not an audio file".into()))
    }
}

async fn last_bytes(http: &reqwest::Client, address: &str, user_agent: Option<&str>, size: u64) -> Result<(), Failure> {
    let (start, end) = (size.saturating_sub(TASTE), size.saturating_sub(1));
    again_if_slow(|| fetch(http, address, user_agent, start, end, size)).await.map(|_| ())
}

/// What YouTube says when asked for a segment of a live stream.
pub(crate) struct Live {
    pub status: u16,
    /// The number of the newest segment
    pub newest: Option<u64>,
    pub bytes: Vec<u8>,
}

/// Fetches one segment of a live stream, or the newest one. Each is a small MP4 file of its own.
/// For a segment that doesn't exist yet, YouTube waits a while before it answers.
pub(crate) async fn live(
    http: &reqwest::Client,
    address: &str,
    user_agent: Option<&str>,
    number: Option<u64>,
) -> Result<Live, Failure> {
    let mut address = Url::parse(address).map_err(|_| Failure::Changed("an address could not be read".into()))?;
    if let Some(number) = number {
        address.query_pairs_mut().append_pair("sq", &number.to_string());
    }
    let mut request = http.get(address);
    if let Some(name) = user_agent {
        request = request.header(USER_AGENT, name);
    }
    let response = request.send().await.map_err(Failure::network)?;
    let status = response.status().as_u16();
    let newest = response.headers().get("x-head-seqnum").and_then(|number| number.to_str().ok()?.parse().ok());
    let bytes = response.bytes().await.map_err(Failure::network)?.into();
    Ok(Live { status, newest, bytes })
}

/// WebM and MP4 files each start with a fixed mark.
fn is_audio_file(start: &[u8]) -> bool {
    start.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) || start.get(4..8) == Some(b"ftyp")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// A small audio server. It refuses everything from `refuse_from` on.
    pub(crate) async fn audio_server(file: Vec<u8>, refuse_from: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/videoplayback", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let file = file.clone();
                tokio::spawn(async move {
                    let mut asked = Vec::new();
                    while !asked.ends_with(b"\r\n\r\n") {
                        asked.push(socket.read_u8().await.unwrap());
                    }
                    let asked = String::from_utf8(asked).unwrap().to_lowercase();
                    let range = asked.split("range: bytes=").nth(1).unwrap().split("\r\n").next().unwrap();
                    let (start, end) = range.split_once('-').unwrap();
                    let (start, end): (usize, usize) = (start.parse().unwrap(), end.parse().unwrap());
                    let answer = if end >= refuse_from {
                        b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
                    } else {
                        let mut answer = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{end}/{}\r\nConnection: close\r\n\r\n",
                            end - start + 1,
                            file.len()
                        )
                        .into_bytes();
                        answer.extend(&file[start..=end]);
                        answer
                    };
                    socket.write_all(&answer).await.unwrap();
                });
            }
        });
        address
    }

    /// A live stream with the segments from `oldest` to `newest`. Each ends in its own number.
    pub(crate) async fn live_server(oldest: u64, newest: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/videoplayback?live=1", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut asked = Vec::new();
                while !asked.ends_with(b"\r\n\r\n") {
                    asked.push(socket.read_u8().await.unwrap());
                }
                let asked = String::from_utf8(asked).unwrap();
                let number = asked.split("&sq=").nth(1).map_or(newest, |rest| rest.split(' ').next().unwrap().parse().unwrap());
                let (status, body) = match number {
                    number if number < oldest => ("404 Not Found", Vec::new()),
                    number if number > newest => ("204 No Content", Vec::new()),
                    number => ("200 OK", [b"\0\0\0\x18ftypdash".as_slice(), &[number as u8]].concat()),
                };
                let length = if number > newest { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
                let head = format!("HTTP/1.1 {status}\r\n{length}X-Head-Seqnum: {newest}\r\nConnection: close\r\n\r\n");
                socket.write_all(&[head.as_bytes(), &body].concat()).await.unwrap();
            }
        });
        address
    }

    pub(crate) fn song(size: usize) -> Vec<u8> {
        let mut file = vec![0x1A, 0x45, 0xDF, 0xA3];
        file.extend((4..size).map(|i| (i % 251) as u8));
        file
    }

    #[tokio::test]
    async fn audio_that_comes_from_start_to_end_passes() {
        let http = reqwest::Client::new();
        for size in [600, 2_000_000] {
            let address = audio_server(song(size), size).await;
            assert_eq!(check(&http, &address, None, size as u64).await, Ok(()));
        }
    }

    #[tokio::test]
    async fn audio_that_stops_after_the_first_megabyte_fails() {
        let address = audio_server(song(2_000_000), 1_048_576).await;
        let result = check(&reqwest::Client::new(), &address, None, 2_000_000).await;
        assert_eq!(result, Err(Failure::AudioRefused("status 403".into())));
    }

    #[tokio::test]
    async fn something_other_than_audio_fails() {
        let address = audio_server(vec![b'<'; 5000], 5000).await;
        let result = check(&reqwest::Client::new(), &address, None, 5000).await;
        assert_eq!(result, Err(Failure::AudioRefused("not an audio file".into())));
    }

    #[tokio::test]
    async fn a_file_of_another_size_fails() {
        let address = audio_server(song(5000), 5000).await;
        assert!(matches!(fetch(&reqwest::Client::new(), &address, None, 0, 99, 6000).await, Err(Failure::AudioRefused(_))));
    }

    #[tokio::test]
    async fn a_connection_that_hangs_costs_little_time() {
        // The first connections get no answer, as after a lost packet
        let real = audio_server(song(5000), 5000).await;
        let real = real.strip_prefix("http://").unwrap().split('/').next().unwrap().to_owned();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/videoplayback", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut hanging = Vec::new();
            while let Ok((mut socket, _)) = listener.accept().await {
                if hanging.len() < 2 {
                    hanging.push(socket);
                    continue;
                }
                let mut server = tokio::net::TcpStream::connect(&real).await.unwrap();
                tokio::spawn(async move { tokio::io::copy_bidirectional(&mut socket, &mut server).await });
            }
        });
        let started = std::time::Instant::now();
        assert_eq!(check(&reqwest::Client::new(), &address, None, 5000).await, Ok(()));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn the_second_question_can_still_help_when_the_first_fails_late() {
        let asked = std::cell::Cell::new(0);
        let result = again_if_slow(|| {
            asked.set(asked.get() + 1);
            let first = asked.get() == 1;
            async move {
                tokio::time::sleep(SLOW + Duration::from_millis(if first { 50 } else { 0 })).await;
                if first { Err(Failure::TimedOut) } else { Ok("audio") }
            }
        });
        assert_eq!(result.await, Ok("audio"));
        // A quick refusal isn't asked again
        asked.set(0);
        let result: Result<(), _> = again_if_slow(|| {
            asked.set(asked.get() + 1);
            std::future::ready(Err(Failure::NoAudio))
        })
        .await;
        assert_eq!((result, asked.get()), (Err(Failure::NoAudio), 1));
    }

    #[tokio::test]
    async fn the_quick_check_needs_only_one_end() {
        let http = reqwest::Client::new();
        let address = audio_server(song(5000), 5000).await;
        assert_eq!(check_quickly(&http, &address, None, 5000).await, Ok(()));
        let address = audio_server(song(5000), 0).await;
        assert_eq!(check_quickly(&http, &address, None, 5000).await, Err(Failure::AudioRefused("status 403".into())));
        // One of its two connections hangs
        let real = audio_server(song(5000), 5000).await;
        let real = real.strip_prefix("http://").unwrap().split('/').next().unwrap().to_owned();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/videoplayback", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _hanging = listener.accept().await;
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut server = tokio::net::TcpStream::connect(&real).await.unwrap();
                tokio::spawn(async move { tokio::io::copy_bidirectional(&mut socket, &mut server).await });
            }
        });
        let started = std::time::Instant::now();
        assert_eq!(check_quickly(&http, &address, None, 5000).await, Ok(()));
        assert!(started.elapsed() < SLOW);
    }

    #[tokio::test]
    async fn a_piece_does_not_wait_long_for_a_dead_connection() {
        let real = audio_server(song(5000), 5000).await;
        let real = real.strip_prefix("http://").unwrap().split('/').next().unwrap().to_owned();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/videoplayback", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let _dead = listener.accept().await;
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut server = tokio::net::TcpStream::connect(&real).await.unwrap();
            tokio::io::copy_bidirectional(&mut socket, &mut server).await
        });
        let started = std::time::Instant::now();
        assert_eq!(fetch(&reqwest::Client::new(), &address, None, 0, 4999, 5000).await, Ok(song(5000)));
        assert!(started.elapsed() < STUCK + Duration::from_secs(1));
    }
}
