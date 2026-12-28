//! The address on this computer where the window gets its sound from (P5 in docs/app.md).

use std::convert::Infallible;
use std::io;
use std::net::Ipv4Addr;
use std::sync::Arc;

use engine_server::{refuse, Answer, Refusal, Sounds, Source, Word};
use hyper::body::Incoming;
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response};
use hyper_util::rt::{TokioIo, TokioTimer};
use ring::rand::{SecureRandom, SystemRandom};
use tokio::net::TcpListener;

/// The window's own origin on Linux and on Windows. No other page gets an answer.
const WINDOW: [&str; 2] = ["tauri://localhost", "http://tauri.localhost"];

/// Listens for as long as the program runs. Gives the address that songs start with, which holds a
/// secret: only the window may know it.
pub async fn listen<S: Source>(sounds: Arc<Sounds<S>>) -> io::Result<String> {
    let mut random = [0; 16];
    SystemRandom::new().fill(&mut random).map_err(|_| io::Error::other("no random numbers"))?;
    let secret: Arc<str> = random.iter().map(|byte| format!("{byte:02x}")).collect::<String>().into();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let address = format!("http://{}/{secret}", listener.local_addr()?);
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                continue;
            };
            let (sounds, secret) = (sounds.clone(), secret.clone());
            tokio::spawn(async move {
                let service = service_fn(|request| {
                    let (sounds, secret) = (sounds.clone(), secret.clone());
                    async move { Ok::<_, Infallible>(answer(&sounds, &secret, &request).await) }
                });
                // An error here is only a player that hangs up
                let _ = http1::Builder::new().timer(TokioTimer::new()).serve_connection(TokioIo::new(stream), service).await;
            });
        }
    });
    Ok(address)
}

async fn answer<S: Source>(sounds: &Arc<Sounds<S>>, secret: &str, request: &Request<Incoming>) -> Response<Answer> {
    let origin = request.headers().get(header::ORIGIN).and_then(|origin| WINDOW.into_iter().find(|window| origin == window));
    let path: Vec<&str> = request.uri().path().split('/').skip(1).collect();
    let result = match (origin, &path[..]) {
        (Some(_), &[said, id, file]) if said == secret => {
            if request.method() == Method::GET { sounds.listen(request, id, file).await } else { Err(Refusal::Method("GET")) }
        }
        _ => Err(Word::NotAllowed.into()),
    };
    let mut response = result.unwrap_or_else(|refusal| refuse(&refusal));
    if let Some(origin) = origin {
        response.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static(origin));
    }
    response
}
