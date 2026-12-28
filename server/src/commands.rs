use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use playback_engine::{Engine, Options, Route};
use tokio::net::{TcpListener, TcpSocket};

use crate::log::clock;
use crate::{keys, serve, App, Keys, Log, Settings, Times};

const USAGE: &str = "usage: engine-server
       engine-server key add NAME
       engine-server key list
       engine-server key remove NAME
       engine-server health";

/// Does what K1 to K5 say. An error is one line for the user.
pub fn run(
    arguments: &[&str],
    setting: impl Fn(&str) -> Option<String>,
    folder: &Path,
    port: u16,
    output: &mut impl Write,
) -> Result<(), String> {
    let mut say = |text: String| writeln!(output, "{text}").map_err(|error| format!("this can't be shown: {}", error.kind()));
    match arguments {
        [] => start(Settings::read(setting)?, folder, port),
        ["key", "add", name] => say(keys::add(folder, name)?),
        ["key", "list"] => {
            keys::list(folder)?.iter().try_for_each(|entry| say(format!("{}  {}", clock(entry.made / 1000), entry.name)))
        }
        ["key", "remove", name] => {
            keys::remove(folder, name)?;
            say(format!("\"{name}\" is removed"))
        }
        ["health"] => if is_healthy(port) { Ok(()) } else { Err("the server doesn't answer".into()) },
        _ => Err(USAGE.into()),
    }
}

fn start(settings: Settings, folder: &Path, port: u16) -> Result<(), String> {
    let log = Log::new(std::io::stdout());
    log.hush_crashes();
    // Two are plenty for passing audio on, and each costs memory
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
    let runtime = runtime.map_err(|error| format!("the server can't start: {}", error.kind()))?;
    let result = runtime.block_on(async {
        // Before anything slow, so that being told to stop always works
        let stop = told_to_stop().map_err(|error| format!("the server can't start: {}", error.kind()))?;
        // Its script program may take hundreds of megabytes (R12)
        let routes = Route::ALL.into_iter().filter(|route| *route != Route::WebMusic).collect();
        let engine = Engine::new(Options { routes, ..Options::default() }).map_err(|_| "the engine can't start")?;
        let listener = listen(port);
        let listener = listener.map_err(|error| format!("port {port} can't be opened: {}", error.kind()))?;
        let keys = Keys::open(folder, log.clone());
        let app = Arc::new(App::new(engine, keys, settings, Times::default(), log.clone()));
        log.say(&format!("engine-server {} is ready on port {port}", env!("CARGO_PKG_VERSION")));
        let source = app.sounds.source().clone();
        tokio::spawn(async move { source.prepare().await });
        serve(app, listener, stop).await;
        Ok(())
    });
    // Whatever is still busy isn't waited for
    runtime.shutdown_background();
    result
}

fn listen(port: u16) -> std::io::Result<TcpListener> {
    let socket = TcpSocket::new_v4()?;
    // A restart shouldn't have to wait until the old connections are forgotten
    #[cfg(unix)]
    socket.set_reuseaddr(true)?;
    // The system would otherwise hold megabytes for a slow listener, on top of R11
    socket.set_send_buffer_size(256 * 1024)?;
    socket.bind((Ipv4Addr::UNSPECIFIED, port).into())?;
    socket.listen(1024)
}

/// Ready when Docker or the user asks the program to stop.
fn told_to_stop() -> std::io::Result<impl std::future::Future<Output = ()>> {
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    Ok(async move {
        #[cfg(unix)]
        tokio::select! {
            _ = terminate.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
    })
}

fn is_healthy(port: u16) -> bool {
    let ask = || -> std::io::Result<bool> {
        let time = Duration::from_secs(3);
        let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), time)?;
        stream.set_read_timeout(Some(time))?;
        stream.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut start = [0; 12];
        stream.read_exact(&mut start)?;
        Ok(&start == b"HTTP/1.1 200")
    };
    ask().unwrap_or(false)
}
