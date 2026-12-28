//! The playback engine as a small server. `docs/spec.md` says what it does; the letters and numbers
//! in the comments here (Q1, R8) are the ones used there.

mod audio;
mod commands;
mod connection;
mod finds;
mod keys;
mod log;
mod range;
mod refusal;
mod requests;
mod settings;
mod sounds;
mod source;
mod ticket;

pub use commands::run as command;
pub use connection::{serve, talk};
pub use audio::Answer;
pub use finds::{file, Found, Question};
pub use keys::Keys;
pub use log::Log;
pub use refusal::{Refusal, Word};
pub use requests::{json_answer, parameters, refuse, App};
pub use settings::{Settings, Times};
pub use sounds::{Reply, Sounds};
pub use source::Source;

/// Inside the container it always listens here. Docker decides who reaches it.
pub const PORT: u16 = 7411;

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// These hold only plain values, so a crash while one was locked leaves nothing half done.
fn lock<T: ?Sized>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
