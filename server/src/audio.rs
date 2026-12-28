use std::io;
use std::ops::Range;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use hyper::body::{Body, Bytes, Frame, SizeHint};
use playback_engine::Stream;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::AbortHandle;

use crate::refusal::Word;
use crate::source::PIECE;
use crate::{Source, Sounds};

/// What the server sends back.
pub enum Answer {
    Text(Bytes),
    Audio(Playing),
}

/// Audio on its way to one listener.
pub struct Playing {
    first: Option<Bytes>,
    more: UnboundedReceiver<Result<Bytes, Word>>,
    left: u64,
    fetching: AbortHandle,
    _place: Arc<OwnedSemaphorePermit>,
}

/// Audio that is still held for a listener. Its room comes free when the last byte has gone out, and
/// so does the listener's place, since hyper is done with [`Playing`] before that.
struct Held {
    bytes: Vec<u8>,
    _room: OwnedSemaphorePermit,
    _place: Arc<OwnedSemaphorePermit>,
}

impl AsRef<[u8]> for Held {
    fn as_ref(&self) -> &[u8] {
        &self.bytes
    }
}

impl Playing {
    /// Waits for the first audio, so that trouble at the start still gets a proper answer.
    pub async fn start<S: Source>(
        sounds: &Arc<Sounds<S>>,
        stream: Stream,
        part: Range<u64>,
        place: OwnedSemaphorePermit,
    ) -> Result<Playing, Word> {
        let left = part.end - part.start;
        let place = Arc::new(place);
        let (give, more) = unbounded_channel();
        let fetching = tokio::spawn(fetch(sounds.clone(), stream, part, place.clone(), give)).abort_handle();
        let mut playing = Playing { first: None, more, left, fetching, _place: place };
        // No answer at all means that it crashed (R14)
        playing.first = Some(playing.more.recv().await.unwrap_or(Err(Word::NoPlayableStream))?);
        Ok(playing)
    }
}

impl Drop for Playing {
    fn drop(&mut self) {
        self.fetching.abort();
    }
}

/// Fetches audio, but never holds more than two pieces that the listener hasn't taken (R11).
async fn fetch<S: Source>(
    sounds: Arc<Sounds<S>>,
    mut stream: Stream,
    part: Range<u64>,
    place: Arc<OwnedSemaphorePermit>,
    give: UnboundedSender<Result<Bytes, Word>>,
) {
    let room = Arc::new(Semaphore::new(2 * PIECE as usize));
    let mut start = part.start;
    while start < part.end {
        let end = part.end.min(start + PIECE);
        let Ok(mut room) = room.clone().acquire_many_owned((end - start) as u32).await else { return };
        let asked = stream.clone();
        // All of it is sent at once, since there is room for it already
        let result = sounds.source.read(&mut stream, start, end, |bytes| {
            let Some(_room) = room.split(bytes.len()) else { return };
            start += bytes.len() as u64;
            let _ = give.send(Ok(Bytes::from_owner(Held { bytes, _room, _place: place.clone() })));
        });
        let word = match result.await {
            Ok(()) if start == end => {
                if stream.url != asked.url {
                    sounds.finds.moved(&stream);
                }
                continue;
            }
            Ok(()) => Word::NoPlayableStream,
            Err(error) => {
                sounds.finds.broke(&asked, &error);
                Word::from(&error)
            }
        };
        if start > part.start {
            sounds.log.say(&format!("a song broke off: {}", word.name()));
        }
        let _ = give.send(Err(word));
        return;
    }
}

impl Body for Answer {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        let playing = match self.get_mut() {
            Answer::Text(text) if text.is_empty() => return Poll::Ready(None),
            Answer::Text(text) => return Poll::Ready(Some(Ok(Frame::data(std::mem::take(text))))),
            Answer::Audio(playing) => playing,
        };
        if playing.left == 0 {
            return Poll::Ready(None);
        }
        let next = match playing.first.take() {
            Some(first) => Some(Ok(first)),
            None => std::task::ready!(playing.more.poll_recv(cx)),
        };
        // An error here makes hyper end the connection early, so the player knows that it isn't the end
        Poll::Ready(Some(match next {
            Some(Ok(bytes)) => {
                playing.left -= bytes.len() as u64;
                Ok(Frame::data(bytes))
            }
            _ => Err(io::ErrorKind::UnexpectedEof.into()),
        }))
    }

    fn is_end_stream(&self) -> bool {
        self.size_hint().exact() == Some(0)
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(match self {
            Answer::Text(text) => text.len() as u64,
            Answer::Audio(playing) => playing.left,
        })
    }
}
