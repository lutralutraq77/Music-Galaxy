use std::future::Future;
use std::sync::Arc;

use playback_engine::{Engine, Error, Stream, Substitute};

use crate::Question;

/// Where the songs come from: the engine, or something made up in the tests.
pub trait Source: Send + Sync + 'static {
    /// Finds a song, or another upload of it if the question allows that.
    fn find(&self, question: &Question) -> impl Future<Output = Result<(Stream, Option<Substitute>), Error>> + Send;

    /// Finds exactly this upload, as this file if any route still has it.
    fn find_file(&self, video_id: &str, itag: u32, size: u64) -> impl Future<Output = Result<Stream, Error>> + Send;

    /// Fetches the bytes from `start` up to, but not including, `end`, and gives them as they arrive.
    /// It switches to another route by itself when one breaks, and `stream` then holds the new address.
    fn read(&self, stream: &mut Stream, start: u64, end: u64, give: impl FnMut(Vec<u8>) + Send) -> impl Future<Output = Result<(), Error>> + Send;
}

/// As much as is fetched in one go.
pub const PIECE: u64 = 512 * 1024;

impl Source for Engine {
    async fn find(&self, question: &Question) -> Result<(Stream, Option<Substitute>), Error> {
        match &question.song {
            Some(song) => self.stream_song(song, &[]).await,
            None => Ok((self.stream(&question.video_id).await?, None)),
        }
    }

    async fn find_file(&self, video_id: &str, itag: u32, size: u64) -> Result<Stream, Error> {
        self.resume(video_id, itag, size, &[]).await
    }

    async fn read(&self, stream: &mut Stream, start: u64, end: u64, mut give: impl FnMut(Vec<u8>) + Send) -> Result<(), Error> {
        let mut part = self.read_part(stream, start..end);
        while let Some(bytes) = part.next().await? {
            give(bytes);
        }
        Ok(())
    }
}

/// One engine can also do other work, such as looking up an artist's songs.
impl<S: Source> Source for Arc<S> {
    fn find(&self, question: &Question) -> impl Future<Output = Result<(Stream, Option<Substitute>), Error>> + Send {
        S::find(self, question)
    }

    fn find_file(&self, video_id: &str, itag: u32, size: u64) -> impl Future<Output = Result<Stream, Error>> + Send {
        S::find_file(self, video_id, itag, size)
    }

    fn read(&self, stream: &mut Stream, start: u64, end: u64, give: impl FnMut(Vec<u8>) + Send) -> impl Future<Output = Result<(), Error>> + Send {
        S::read(self, stream, start, end, give)
    }
}
