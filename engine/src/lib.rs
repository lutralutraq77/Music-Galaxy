//! Finds a playable audio stream for a song on YouTube Music.
//!
//! YouTube can be asked for a song by several routes, each pretending to be a different app.
//! YouTube closes and changes them without notice, so [`Engine::stream`] tries one after the other
//! until it holds audio that really plays. One route is RustyPipe's; the others are ported from
//! the engine in Timbre (InnerTubeX).
//!
//! Nothing in here knows about Music Galaxy, so another player can use it as it is.

mod engine;
mod health;
mod media;
#[cfg(test)]
mod reading_tests;
mod routes;
mod service;
mod substitute;
mod unscramble;
mod youtube;

pub use engine::{Attempt, Engine, Error, Failure, Options, Part, Segment, Stream};
pub use routes::Route;
pub use service::serve;
pub use substitute::{Sameness, Song, Substitute};
