//! The address on this computer where the window gets its sound from (P5 in docs/app.md).

use std::convert::Infallible;
use std::future::Future;
use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;

use engine_server::{refuse, Answer, Refusal, Sounds, Source, Word};
use hyper::body::{Body, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response};
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::rand::{SecureRandom, SystemRandom};
use tokio::net::TcpListener;

/// The window's own origin on Linux and on Windows. No other page gets an answer.
const WINDOW: [&str; 2] = ["tauri://localhost", "http://tauri.localhost"];

/// Where the sound can be fetched. The page's own server has a door of its own, so nothing else listens.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Place {
    Window,
    Page,
}

/// What only the screens may know, new at every start.
pub fn secret() -> io::Result<Arc<str>> {
    let mut random = [0; 16];
    SystemRandom::new().fill(&mut random).map_err(|_| io::Error::other("no random numbers"))?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect::<String>().into())
}

/// Listens for as long as the program runs. Gives the address that songs start with, which holds a
/// secret: only the window may know it.
pub async fn listen<S: Source>(sounds: Arc<Sounds<S>>, secret: Arc<str>) -> io::Result<String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let address = format!("http://{}/{secret}", listener.local_addr()?);
    tokio::spawn(serve_on(listener, move |request| {
        let (sounds, secret) = (sounds.clone(), secret.clone());
        async move { answer(&sounds, &secret, &request).await }
    }));
    Ok(address)
}

/// Answers on this port of this computer for as long as it is waited for. Ends only if the port can't be had.
/// `opened` is told once it is.
pub async fn serve<F: Future<Output = Response<Answer>> + Send + 'static>(port: u16, opened: impl FnOnce(), answer: impl Fn(Request<Incoming>) -> F + Clone + Send + Sync + 'static) -> io::Result<()> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    opened();
    serve_on(listener, answer).await;
    Ok(())
}

pub(crate) async fn serve_on<F: Future<Output = Response<Answer>> + Send + 'static>(listener: TcpListener, answer: impl Fn(Request<Incoming>) -> F + Clone + Send + Sync + 'static) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            continue;
        };
        let answer = answer.clone();
        tokio::spawn(async move {
            let service = service_fn(|request| {
                let answer = answer(request);
                async move { Ok::<_, Infallible>(answer.await) }
            });
            // An error here is only somebody who hangs up
            let _ = http1::Builder::new().timer(TokioTimer::new()).serve_connection(TokioIo::new(stream), service).await;
        });
    }
}

/// Whether the address that was asked is this computer's own. Otherwise another page could reach the app by
/// giving its own name this computer's number.
pub fn from_here(request: &Request<Incoming>) -> bool {
    let Some(host) = request.headers().get(header::HOST).and_then(|host| host.to_str().ok()) else { return false };
    let name = host.rsplit_once(':').filter(|(_, port)| port.bytes().all(|byte| byte.is_ascii_digit())).map_or(host, |(name, _)| name);
    name == "localhost" || name.trim_matches(['[', ']']).parse::<IpAddr>().is_ok_and(|address| address.is_loopback())
}

/// All of it, or nothing if it is larger than that.
pub async fn body(mut body: Incoming, largest: usize) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    while let Some(frame) = std::future::poll_fn(|cx| std::pin::Pin::new(&mut body).poll_frame(cx)).await {
        if let Ok(bytes) = frame.ok()?.into_data() {
            all.extend_from_slice(&bytes);
        }
        if all.len() > largest {
            return None;
        }
    }
    Some(all)
}

async fn answer<S: Source>(sounds: &Arc<Sounds<S>>, secret: &str, request: &Request<Incoming>) -> Response<Answer> {
    let origin = request.headers().get(header::ORIGIN).and_then(|origin| WINDOW.into_iter().find(|window| origin == window));
    let mut response = if origin.is_some() { hand_over(sounds, secret, request.uri().path(), request).await } else { refuse(&Word::NotAllowed.into()) };
    if let Some(origin) = origin {
        response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static(origin));
    }
    response
}

/// The sound at `/SECRET/ID/FILE`.
pub async fn hand_over<S: Source>(sounds: &Arc<Sounds<S>>, secret: &str, path: &str, request: &Request<Incoming>) -> Response<Answer> {
    let path: Vec<&str> = path.split('/').skip(1).collect();
    let result = match path[..] {
        [said, id, file] if said == secret => {
            if request.method() == Method::GET { sounds.listen(request, id, file).await } else { Err(Refusal::Method("GET")) }
        }
        _ => Err(Word::NotAllowed.into()),
    };
    result.unwrap_or_else(|refusal| refuse(&refusal))
}
