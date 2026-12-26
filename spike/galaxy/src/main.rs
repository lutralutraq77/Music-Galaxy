//! Throwaway: is the mock-up's galaxy smooth enough inside a Rust window?
//! Opens the same page first in a Rust window and then in a browser, runs the mock-up's own speed test in both,
//! and prints frames a second and memory side by side.
use std::{collections::{HashMap, HashSet}, env, fs, io::{BufRead, BufReader, Read, Write}, net::{TcpListener, TcpStream}, path::{Component, Path, PathBuf},
    process::{exit, Command, Stdio}, sync::mpsc::{channel, Receiver, Sender}, thread, time::{Duration, Instant}};
use tao::{dpi::LogicalSize, event::{Event, WindowEvent}, event_loop::{ControlFlow, EventLoopBuilder}, window::WindowBuilder};
use wry::WebViewBuilder;

const LIMIT: Duration = Duration::from_secs(150);

/// Runs in the page: waits for the galaxy, lets it settle, then runs its speed test and sends back the numbers
const SCRIPT: &str = r#"
(function () {
  const send = o => fetch('/result', { method: 'POST', body: Object.entries(o).map(([k, v]) => k + '=' + v).join('\n') });
  const begun = Date.now(), wait = setInterval(() => {
    if (!window.SKY || !SKY.frames) { if (Date.now() - begun > 60000) { clearInterval(wait); send({ error: 'the galaxy never appeared' }); } return; }
    clearInterval(wait);
    setTimeout(() => SKY.speed(r => send({ fps: r.fps, slow: r.slow, mid: r.mid, dots: r.dots, size: innerWidth + ' x ' + innerHeight, software: SKY.unaided })), 5000);
  }, 200);
})();
"#;

type Found = HashMap<String, String>;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let mockup = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mockup").canonicalize().expect("the mockup folder is missing");
    // The window runs as a program of its own, so its memory can be counted apart
    if args.first().map(String::as_str) == Some("--window") { window(&args[1]); }

    let (tell, hear) = channel();
    let server = TcpListener::bind("127.0.0.1:0").expect("no free port");
    let page = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
    thread::spawn(move || for s in server.incoming().flatten() { let (m, t) = (mockup.clone(), tell.clone()); thread::spawn(move || { let _ = answer(s, &m, &t); }); });

    println!("Two windows will open one after the other, for about a minute each. Leave them in front and don't touch them.\n");
    let me = env::current_exe().unwrap();
    let mut rows = vec![("Rust window", run(Command::new(me).args(["--window", &page]), &hear))];
    let profile = env::temp_dir().join(format!("galaxy-test-{}", std::process::id()));
    match browser() {
        Some(b) => {
            let mut c = Command::new(&b);
            c.arg(format!("--user-data-dir={}", profile.display())).args(["--no-first-run", "--no-default-browser-check", "--window-size=1280,800"]).arg(format!("--app={page}"));
            if env::var_os("GALAXY_TEST_NO_SANDBOX").is_some() { c.arg("--no-sandbox"); }
            rows.push(("Browser", run(&mut c, &hear)));
            let _ = fs::remove_dir_all(&profile);
        }
        None => println!("No Chromium or Chrome found, so there is nothing to compare with. Set BROWSER_FOR_TEST to its path to add it.\n"),
    }
    println!("{:<13}{:>12}{:>16}{:>10}{:>14}{:>12}  {}", "", "Frames/s", "Slowest 1%", "Dots", "Memory", "Size", "Graphics chip");
    let mut failed = false;
    for (name, r) in &rows {
        match r {
            Ok((f, mb)) => { let g = |k: &str| f.get(k).map(String::as_str).unwrap_or("?"); let n = |k: &str| g(k).parse::<f64>().unwrap_or(f64::NAN);
                println!("{name:<13}{:>12.0}{:>13.0} ms{:>10}{:>11.0} MB{:>12}  {}", n("fps"), n("slow"), g("dots"), mb, g("size"), if g("software") == "true" { "NOT USED" } else { "used, or the window can't tell" }) }
            Err(e) => { failed = true; println!("{name:<13}  failed: {e}") }
        }
    }
    println!("\nCopy everything above into the thread.");
    exit(failed as i32);
}

/// Starts one of the two, waits for its numbers, counts its memory and closes it
fn run(c: &mut Command, hear: &Receiver<Found>) -> Result<(Found, f64), String> {
    while hear.try_recv().is_ok() {}
    let mut child = c.stdout(Stdio::null()).spawn().map_err(|e| format!("it didn't start: {e}"))?;
    let begun = Instant::now();
    let found = loop {
        if let Ok(f) = hear.recv_timeout(Duration::from_millis(500)) { break Ok(f); }
        if let Ok(Some(s)) = child.try_wait() { break Err(format!("it closed before the test ended ({s})")); }
        if begun.elapsed() > LIMIT { break Err("no answer in time".into()); }
    };
    let mb = memory(child.id());
    let _ = child.kill(); let _ = child.wait();
    let f = found?;
    match f.get("error") { Some(e) => Err(e.clone()), None => Ok((f, mb)) }
}

/// Memory of a program and everything it started, in MB. Memory shared between programs is counted once, split between them (PSS)
fn memory(root: u32) -> f64 {
    let mut parents = vec![];
    for d in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Ok(pid) = d.file_name().to_string_lossy().parse::<u32>() else { continue };
        let Ok(stat) = fs::read_to_string(d.path().join("stat")) else { continue };
        if let Some(p) = stat.rsplit(')').next().and_then(|s| s.split_whitespace().nth(1)).and_then(|s| s.parse::<u32>().ok()) { parents.push((pid, p)); }
    }
    let mut all = HashSet::from([root]);
    loop { let n = all.len(); for (c, p) in &parents { if all.contains(p) { all.insert(*c); } } if all.len() == n { break; } }
    all.iter().filter_map(|p| fs::read_to_string(format!("/proc/{p}/smaps_rollup")).ok())
        .filter_map(|s| s.lines().find(|l| l.starts_with("Pss:")).and_then(|l| l.split_whitespace().nth(1)?.parse::<f64>().ok())).sum::<f64>() / 1024.0
}

fn browser() -> Option<PathBuf> {
    if let Some(b) = env::var_os("BROWSER_FOR_TEST") { return Some(b.into()); }
    let path = env::var_os("PATH")?;
    ["chromium", "google-chrome-stable", "google-chrome", "chromium-browser", "brave"].iter().find_map(|n| env::split_paths(&path).map(|d| d.join(n)).find(|p| p.is_file()))
}

/// A tiny web server for the mock-up's files, on this computer only. Both windows load the page from it
fn answer(mut s: TcpStream, mockup: &Path, tell: &Sender<Found>) -> std::io::Result<()> {
    let mut r = BufReader::new(s.try_clone()?);
    let mut first = String::new(); r.read_line(&mut first)?;
    let mut length = 0;
    loop {
        let mut l = String::new(); if r.read_line(&mut l)? == 0 || l == "\r\n" { break; }
        if let Some((k, v)) = l.split_once(':') { if k.eq_ignore_ascii_case("content-length") { length = v.trim().parse().unwrap_or(0); } }
    }
    let mut w = first.split_whitespace(); let (method, url) = (w.next().unwrap_or(""), w.next().unwrap_or("/"));
    if method == "POST" && url == "/result" {
        let mut b = String::new(); r.take(length).read_to_string(&mut b)?;
        let _ = tell.send(b.lines().filter_map(|l| l.split_once('=')).map(|(k, v)| (k.into(), v.into())).collect());
        return s.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
    }
    let name = url.split('?').next().unwrap().trim_start_matches('/'); let name = if name.is_empty() { "index.html" } else { name };
    let safe = Path::new(name).components().all(|c| matches!(c, Component::Normal(_)));
    let Some(mut body) = safe.then(|| fs::read(mockup.join(name)).ok()).flatten() else { return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); };
    if name == "index.html" { body.extend_from_slice(format!("<script>{SCRIPT}</script>").as_bytes()); }
    let kind = match name.rsplit('.').next() { Some("html") => "text/html", Some("js") => "text/javascript", Some("css") => "text/css", Some("png") => "image/png", Some("jpg") => "image/jpeg", Some("webp") => "image/webp", Some("svg") => "image/svg+xml", _ => "application/octet-stream" };
    write!(s, "HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len())?;
    s.write_all(&body)
}

fn window(page: &str) -> ! {
    let events = EventLoopBuilder::new().build();
    let win = WindowBuilder::new().with_title("Music Galaxy: Rust test").with_inner_size(LogicalSize::new(1280.0, 800.0)).build(&events).expect("no window");
    let view = WebViewBuilder::new().with_url(page);
    #[cfg(target_os = "linux")]
    let view = { use {tao::platform::unix::WindowExtUnix, wry::WebViewBuilderExtUnix}; view.build_gtk(win.default_vbox().unwrap()) };
    #[cfg(not(target_os = "linux"))]
    let view = view.build(&win);
    let _view = view.expect("no web view");
    events.run(move |e, _, flow| { *flow = ControlFlow::Wait; if let Event::WindowEvent { event: WindowEvent::CloseRequested, .. } = e { *flow = ControlFlow::Exit; } })
}
