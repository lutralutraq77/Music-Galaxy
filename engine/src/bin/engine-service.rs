//! The engine as a program of its own, for a player that isn't written in Rust. It reads questions
//! as lines of JSON and answers in the same way. README.md lists them.

use std::sync::Arc;

use playback_engine::{serve, Engine, Options};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let engine = Arc::new(Engine::new(Options::default())?);
    serve(engine, tokio::io::stdin(), tokio::io::stdout()).await?;
    // Reading from the keyboard or a pipe can't be stopped halfway, so don't wait for it
    std::process::exit(0)
}
