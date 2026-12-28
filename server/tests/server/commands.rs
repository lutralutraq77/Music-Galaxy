use std::io::Read;
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::made_up::*;

#[test]
fn keys_are_made_listed_and_removed() {
    // C6
    let folder = folder();
    let run = |arguments: &[&str]| command(&folder, arguments);
    assert_eq!(run(&["key", "list"]), Ok("".into()));
    let key = run(&["key", "add", "Señor's phone"]).unwrap_err();
    assert!(key.contains("a name has"), "{key}");
    let key = run(&["key", "add", "My phone"]).unwrap();
    assert_eq!(key.len(), 64);
    assert_ne!(run(&["key", "add", "PC"]).unwrap(), key);
    assert!(run(&["key", "add", "PC"]).unwrap_err().contains("already"));
    let list = run(&["key", "list"]).unwrap();
    assert!(!list.contains(&key));
    let names: Vec<_> = list.lines().map(|line| line.split_once("  ").unwrap()).collect();
    assert_eq!((names[0].1, names[1].1, names.len()), ("My phone", "PC", 2));
    assert!(names[0].0.starts_with("20") && names[0].0.ends_with('Z'));
    assert!(run(&["key", "remove", "Mac"]).unwrap_err().contains("no key"));
    run(&["key", "remove", "My phone"]).unwrap();
    assert!(!run(&["key", "list"]).unwrap().contains("My phone"));
    for wrong in [&["key"][..], &["key", "add"], &["key", "add", ""], &["key", "add", "a\nb"], &["start"], &["key", "list", "x"]] {
        assert!(run(wrong).is_err(), "{wrong:?}");
    }
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn keys_made_at_the_same_time_are_all_kept() {
    let folder = folder();
    std::thread::scope(|scope| {
        for number in 0..20 {
            let folder = &folder;
            scope.spawn(move || command(folder, &["key", "add", &number.to_string()]).unwrap());
        }
    });
    assert_eq!(command(&folder, &["key", "list"]).unwrap().lines().count(), 20);
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn a_wrong_setting_stops_the_start_with_one_line() {
    // C6
    let setting = |name: &str| (name == "MAX_FINDS").then(|| "lots".into());
    let error = engine_server::command(&[], setting, &folder(), 0, &mut Vec::new()).unwrap_err();
    assert!(error.contains("MAX_FINDS") && error.lines().count() == 1, "{error}");
}

const CHILD: &str = "ENGINE_SERVER_TEST_CHILD";

/// Not a test of its own: the next one runs this program again to get a server it can stop.
#[test]
fn child() {
    if let Ok(port) = std::env::var(CHILD) {
        engine_server::command(&[], |_| None, &folder(), port.parse().unwrap(), &mut Vec::new()).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn the_program_starts_quickly_and_stops_when_told() {
    // C6, C13 and N7, with the real engine and whatever internet there is
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let health = || engine_server::command(&["health"], |_| None, &folder(), port, &mut Vec::new());
    assert!(health().is_err());
    let started = Instant::now();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["commands::child", "--exact", "--nocapture"])
        .env(CHILD, port.to_string())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    while health().is_err() {
        assert!(started.elapsed() < Duration::from_secs(10), "it never answered");
        std::thread::sleep(Duration::from_millis(20));
    }
    let told = Instant::now();
    assert!(Command::new("kill").arg(child.id().to_string()).status().unwrap().success());
    let ended = child.wait().unwrap();
    assert!(ended.success() && told.elapsed() < Duration::from_secs(5));
    let mut log = String::new();
    child.stdout.take().unwrap().read_to_string(&mut log).unwrap();
    assert!(log.contains("is ready on port") && log.contains("stopping"), "{log}");
}
