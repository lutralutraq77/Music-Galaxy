//! `galaxy-web` gives out Music Galaxy at http://localhost:7412. `galaxy-web health` says whether it does, and
//! `galaxy-web claude` starts Claude Code for it in a container of its own.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::claude::{help, Helper, Key};
use galaxy_core::musicbrainz::MusicBrainz;
use galaxy_core::portraits;
use galaxy_core::{Core, Patience, Place};
use galaxy_web::Site;
use playback_engine::{Engine, Options, Route};
use tokio::net::TcpListener;

const PORT: u16 = 7412;

fn main() -> ExitCode {
    let result = match std::env::args().nth(1).as_deref() {
        None => start(),
        Some("health") => if is_healthy() { Ok(()) } else { Err("it doesn't answer".into()) },
        Some("claude") => help_from_afar(),
        Some(_) => Err("usage: galaxy-web [health | claude]".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(problem) => {
            eprintln!("{problem}");
            ExitCode::FAILURE
        }
    }
}

fn folder(name: &str, usual: &str) -> PathBuf {
    std::env::var_os(name).map_or_else(|| usual.into(), PathBuf::from)
}

#[tokio::main]
async fn start() -> Result<(), String> {
    // As in the engine server: this route's script program may take hundreds of megabytes
    let routes = Route::ALL.into_iter().filter(|route| *route != Route::WebMusic).collect();
    let engine = Arc::new(Engine::new(Options { routes, ..Options::default() }).map_err(|_| "the engine can't start")?);
    let library = MusicBrainz::new().map_err(|_| "it can't ask MusicBrainz")?;
    let core = Core::new(engine.clone(), engine, library, &folder("DATA", "/data"), Patience::default(), Place::Page).await;
    let core = core.map_err(|error| format!("it can't start: {}", error.kind()))?;
    // Everything in a container has to listen on all of its own addresses. compose.yaml lets only this computer in
    let all = std::env::var("LISTEN_ALL").is_ok_and(|yes| yes == "1");
    let address = if all { Ipv4Addr::UNSPECIFIED } else { Ipv4Addr::LOCALHOST };
    let listener = TcpListener::bind((address, PORT)).await.map_err(|error| format!("port {PORT} can't be opened: {}", error.kind()))?;
    let site = Arc::new(Site { core, files: folder("FILES", "/files") });
    let helping = match std::env::var_os("CLAUDE_KEY") {
        // Claude Code is in another container, which reads the key there. Without it, only Claude doesn't work
        Some(file) => {
            if let Err(error) = std::fs::write(file, site.core.agents.claude.key()) {
                eprintln!("Claude can't be used: its key can't be written: {}", error.kind());
            }
            None
        }
        None => Some(help(site.core.agents.clone(), None).await.map_err(|error| format!("Claude's address can't be opened: {}", error.kind()))?),
    };
    let lookups = site.clone();
    tokio::spawn(async move { lookups.core.identify(Duration::from_millis(1100)).await });
    portraits::all_hands(
        |hand| {
            let site = site.clone();
            async move { site.core.draw_portraits(hand).await }
        },
        |work| drop(tokio::spawn(work)),
    );
    let downloads = site.clone();
    tokio::spawn(async move { downloads.core.fetch(Duration::from_secs(1), Duration::from_secs(30)).await });
    println!("Music Galaxy is at http://localhost:{PORT}");
    tokio::select! {
        () = site.serve(listener) => {}
        () = told_to_stop() => {}
    }
    if let Some(helping) = helping {
        helping.stop().await;
    }
    Ok(())
}

#[tokio::main]
async fn help_from_afar() -> Result<(), String> {
    let file = std::env::var_os("CLAUDE_KEY").ok_or("CLAUDE_KEY has to say where the app's key is")?;
    let sign_in = std::env::var("SIGN_IN").unwrap_or_else(|_| "claude auth login".into());
    // Not "localhost", which can also mean an address where the app doesn't listen
    let helper = Helper { app: format!("http://127.0.0.1:{PORT}"), key: Key::In(file.into()), sign_in, program: None };
    tokio::select! {
        () = helper.work() => Err("the app doesn't answer".into()),
        () = told_to_stop() => Ok(()),
    }
}

async fn told_to_stop() {
    #[cfg(unix)]
    if let Ok(mut terminate) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
        return;
    }
    let _ = tokio::signal::ctrl_c().await;
}

fn is_healthy() -> bool {
    let ask = || -> std::io::Result<bool> {
        let time = Duration::from_secs(3);
        let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, PORT)), time)?;
        stream.set_read_timeout(Some(time))?;
        stream.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut start = [0; 12];
        stream.read_exact(&mut start)?;
        Ok(&start == b"HTTP/1.1 200")
    };
    ask().unwrap_or(false)
}
