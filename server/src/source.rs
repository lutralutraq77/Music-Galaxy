use std::future::Future;

use playback_engine::{Engine, Error, Stream, Substitute};

use crate::Question;

/// Where the songs come from: the engine, or something made up in the tests.
pub trait Source: Send + Sync + 'static {
    /// Finds a song, or another upload of it if the question allows that.
    fn find(&self, question: &Question) -> impl Future<Output = Result<(Stream, Option<Substitute>), Error>> + Send;

    /// Finds exactly this upload, as this file if any route still has it.
    fn find_file(&self, video_id: &str, itag: u32, size: u64) -> impl Future<Output = Result<Stream, Error>> + Send;

    /// Fetches the bytes from `start` up to, but not including, `end`: at most [`PIECE`]. It switches
    /// to another route by itself when one breaks, and `stream` then holds the new address.
    fn read(&self, stream: &mut Stream, start: u64, end: u64) -> impl Future<Output = Result<Vec<u8>, Error>> + Send;
}

/// As much as the engine fetches in one go.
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

    async fn read(&self, stream: &mut Stream, start: u64, end: u64) -> Result<Vec<u8>, Error> {
        let mut bytes = Engine::read(self, stream, start).await?;
        bytes.truncate((end - start) as usize);
        Ok(bytes)
    }
}
