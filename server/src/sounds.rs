use std::sync::Arc;

use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::{Request, Response, StatusCode};
use tokio::sync::Semaphore;

use crate::audio::{Answer, Playing};
use crate::finds::{Finds, Found, Question};
use crate::range::{part, Part};
use crate::refusal::{Refusal, Word};
use crate::requests::{no_body, Note};
use crate::{Log, Settings, Source};

/// Finds songs and passes their audio on. Who may ask is decided elsewhere, so an app can use it too.
pub struct Sounds<S> {
    pub(crate) source: Arc<S>,
    pub(crate) finds: Finds<S>,
    pub(crate) log: Log,
    listeners: Arc<Semaphore>,
}

pub type Reply = Result<Response<Answer>, Refusal>;

impl<S: Source> Sounds<S> {
    pub fn new(source: S, settings: &Settings, log: Log) -> Sounds<S> {
        let source = Arc::new(source);
        Sounds {
            finds: Finds::new(source.clone(), settings),
            source,
            log,
            listeners: Arc::new(Semaphore::new(settings.max_listeners)),
        }
    }

    pub fn source(&self) -> &Arc<S> {
        &self.source
    }

    pub async fn find(&self, question: Question) -> Result<Found, Word> {
        self.finds.song(question).await
    }

    /// Places left for listeners.
    pub(crate) fn room(&self) -> usize {
        self.listeners.available_permits()
    }

    /// Answers a request for one file of a song, whole or in part.
    pub async fn listen(self: &Arc<Self>, request: &Request<Incoming>, id: &str, file: &str) -> Reply {
        self.answer(request, true, id, file, &mut Note::default()).await
    }

    /// The same, or only the headers if it isn't `whole`.
    pub(crate) async fn answer(self: &Arc<Self>, request: &Request<Incoming>, whole: bool, id: &str, file: &str, note: &mut Note) -> Reply {
        no_body(request)?;
        // Before the search, so that one too many doesn't cost YouTube a question
        let place = if whole { Some(self.listeners.clone().try_acquire_owned().map_err(|_| Word::Busy)?) } else { None };
        // "251-3433514"
        let (itag, size) = file.split_once('-').and_then(|(itag, size)| Some((itag.parse().ok()?, size.parse().ok()?))).ok_or(Word::Invalid)?;
        let stream = self.finds.file(id, itag, size).await?;
        note.route = Some(stream.route);

        let tag = format!("\"{file}\"");
        let text = |name| request.headers().get(name).and_then(|value: &HeaderValue| value.to_str().ok());
        // Somebody who already has a part of another file needs this one from the beginning
        let same = text(header::IF_RANGE).is_none_or(|asked| asked == tag);
        let (status, wanted) = match part(text(header::RANGE).filter(|_| same && whole), size) {
            Part::Whole => (StatusCode::OK, 0..size),
            Part::Some(wanted) => (StatusCode::PARTIAL_CONTENT, wanted),
            Part::Missing => return Err(Refusal::NoSuchPart(size)),
        };
        let mut answer = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, &stream.mime)
            .header(header::CONTENT_LENGTH, wanted.end - wanted.start)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, tag)
            .header(header::CACHE_CONTROL, "private, no-store");
        if status == StatusCode::PARTIAL_CONTENT {
            answer = answer.header(header::CONTENT_RANGE, format!("bytes {}-{}/{size}", wanted.start, wanted.end - 1));
        }
        let body = match place {
            Some(place) => Answer::Audio(Playing::start(self, stream, wanted, place).await?),
            None => Answer::Text(Bytes::new()),
        };
        // Only a kind of file that can't stand in a header would spoil it
        answer.body(body).map_err(|_| Word::NoPlayableStream.into())
    }
}
