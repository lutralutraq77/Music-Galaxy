use std::convert::Infallible;
use std::future::Future;
use std::io;
use std::pin::{pin, Pin};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpListener;
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinSet;
use tokio::time::MissedTickBehavior;

use crate::{lock, App, Source};

/// More are closed at once (R8). If they waited, silent ones would keep others waiting too
const CONNECTIONS: usize = 200;
/// The most a request's address and headers may take
const REQUEST_BYTES: usize = 32 * 1024;

/// What the server remembers about one connection.
#[derive(Default)]
pub struct Line {
    /// The id of the key that the last request came with
    key: Mutex<Option<String>>,
    /// Since when the other side hasn't taken what is ready for it
    stuck: Mutex<Option<Instant>>,
}

impl Line {
    pub fn belongs_to(&self, key: &str) {
        *lock(&self.key) = Some(key.into());
    }
}

/// Answers everyone until `stop` is ready, and then ends within a few seconds.
pub async fn serve<S: Source>(app: Arc<App<S>>, listener: TcpListener, stop: impl Future<Output = ()>) {
    let (tell, stopping) = watch::channel(false);
    let room = Arc::new(Semaphore::new(CONNECTIONS));
    // Dropping these at the end closes every connection
    let mut lines = JoinSet::new();
    let mut stop = pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => break,
            accepted = listener.accept() => match accepted {
                Ok((mut stream, _)) => {
                    let Ok(place) = room.clone().try_acquire_owned() else { continue };
                    // Small answers shouldn't wait for more to say
                    let _ = stream.set_nodelay(true);
                    let (app, stopping) = (app.clone(), stopping.clone());
                    lines.spawn(async move {
                        if talk(app, &mut stream, stopping).await == End::Cut {
                            // Otherwise the system would still pass on what it holds, for a minute or more
                            let _ = stream.set_zero_linger();
                        }
                        drop(place);
                    });
                }
                // Out of some resource. Waiting a little keeps it from trying thousands of times a second
                Err(_) => {
                    app.log.say("a connection couldn't be accepted");
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            },
            Some(_) = lines.join_next() => {}
        }
    }
    drop(listener);
    app.log.say("stopping");
    let _ = tell.send(true);
    let _ = tokio::time::timeout(app.times.goodbye, async { while lines.join_next().await.is_some() {} }).await;
}

#[derive(Debug, PartialEq)]
pub enum End {
    Closed,
    /// Its key is gone, or it took nothing for too long
    Cut,
}

/// Answers the requests of one connection, until it closes or has to be closed.
pub async fn talk<S: Source>(app: Arc<App<S>>, io: impl AsyncRead + AsyncWrite + Unpin, mut stopping: watch::Receiver<bool>) -> End {
    let line = Arc::new(Line::default());
    let service = service_fn(|request| {
        let (app, line) = (app.clone(), line.clone());
        async move { Ok::<_, Infallible>(app.answer(&line, request).await) }
    });
    let connection = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(app.times.request)
        .max_buf_size(REQUEST_BYTES)
        .serve_connection(TokioIo::new(Watched { io, line: line.clone() }), service);
    let mut connection = pin!(connection);
    let mut look = tokio::time::interval(app.times.look);
    look.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut told = false;
    loop {
        tokio::select! {
            // Errors here are players that hang up
            _ = &mut connection => return End::Closed,
            _ = look.tick() => {
                let stuck = lock(&line.stuck).is_some_and(|since| since.elapsed() >= app.times.idle);
                let shut_out = lock(&line.key).as_ref().is_some_and(|key| !app.keys.has(key));
                if stuck || shut_out {
                    return End::Cut;
                }
            }
            _ = stopping.wait_for(|stopping| *stopping), if !told => {
                told = true;
                connection.as_mut().graceful_shutdown();
            }
        }
    }
}

/// Notes when the other side stops taking what is sent.
struct Watched<IO> {
    io: IO,
    line: Arc<Line>,
}

impl<IO> Watched<IO> {
    fn note<T>(&self, result: Poll<T>) -> Poll<T> {
        let mut stuck = lock(&self.line.stuck);
        if result.is_ready() {
            *stuck = None;
        } else {
            stuck.get_or_insert_with(Instant::now);
        }
        result
    }
}

impl<IO: AsyncRead + Unpin> AsyncRead for Watched<IO> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl<IO: AsyncWrite + Unpin> AsyncWrite for Watched<IO> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bytes: &[u8]) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.io).poll_write(cx, bytes);
        self.note(result)
    }

    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bytes: &[io::IoSlice<'_>]) -> Poll<io::Result<usize>> {
        let result = Pin::new(&mut self.io).poll_write_vectored(cx, bytes);
        self.note(result)
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}
