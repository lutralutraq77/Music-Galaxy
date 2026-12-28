//! What you say goes straight to the speech model. A test of its own, because it changes the settings of the whole program.

#[allow(dead_code)]
#[path = "core/made_up.rs"]
mod made_up;

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use galaxy_core::speech::Spoken;
use galaxy_core::store::Kept;
use made_up::*;

/// Counts who comes, and has the same words for everybody.
fn listener() -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let came = Arc::new(AtomicUsize::new(0));
    let count = came.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            count.fetch_add(1, Ordering::SeqCst);
            let _ = stream.read(&mut [0; 4096]);
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 16\r\n\r\n{\"text\": \"play\"}");
        }
    });
    (address, came)
}

#[test]
fn nobody_in_between_gets_the_sound_of_your_voice() {
    let ((proxy, through), (model, straight)) = (listener(), listener());
    std::env::set_var("http_proxy", &proxy);
    std::env::remove_var("no_proxy");
    std::env::remove_var("NO_PROXY");
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let folder = Folder::new();
        let core = core(&YouTube::default(), &Music::default(), &folder.0).await;
        core.keep(Kept { speech: Some(model), ..Kept::default() }).unwrap();
        assert!(core.can_hear().await);
        assert_eq!(core.words(&Spoken { samples: vec![1, 2], names: vec![] }).await, Ok("play".into()));
    });
    assert_eq!((through.load(Ordering::SeqCst), straight.load(Ordering::SeqCst)), (0, 2));
}
