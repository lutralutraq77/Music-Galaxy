//! Music Galaxy's window. Everything it does is in `app/core`; the screens are in `app/ui`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::error::Error;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use galaxy_core::agents::{Ask, DOOR};
use galaxy_core::claude::{self, Helping};
use galaxy_core::albums::{Album, Match, Sought, Wanted};
use galaxy_core::downloads::{Downloads, Wish};
use galaxy_core::musicbrainz::MusicBrainz;
use galaxy_core::portraits::{self, InView, Portraits};
use galaxy_core::songs::{Songs, Track, Who};
use galaxy_core::map::OnMap;
use galaxy_core::speech::Spoken;
use galaxy_core::store::{Artist, Kept};
use galaxy_core::taste::{Company, Taste};
use galaxy_core::{map, Core, Heard, Patience, Place, Playable, Sorry};
use playback_engine::Engine;
use serde_json::Value;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::webview::NewWindowResponse;
use tauri::{async_runtime, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindowBuilder};

type App = Core<Arc<Engine>, Arc<Engine>, MusicBrainz>;

#[tauri::command]
async fn songs(core: State<'_, App>, who: Who) -> Result<Songs, Sorry> {
    core.songs(&who).await
}

#[tauri::command]
async fn find(core: State<'_, App>, track: Track) -> Result<Playable, Sorry> {
    core.find(&track).await
}

#[tauri::command]
async fn albums(core: State<'_, App>, wanted: Vec<Wanted>) -> Result<Vec<Option<String>>, Sorry> {
    core.albums(&wanted).await
}

#[tauri::command]
async fn album(core: State<'_, App>, wanted: Wanted) -> Result<Album, Sorry> {
    core.album(&wanted).await
}

#[tauri::command]
async fn matching(core: State<'_, App>, sought: Sought) -> Result<Match, Sorry> {
    core.matching(&sought).await
}

#[tauri::command]
async fn correct(core: State<'_, App>, sought: Sought, wrong: Vec<String>) -> Result<Match, Sorry> {
    core.correct(&sought, &wrong).await
}

#[tauri::command]
async fn keep(core: State<'_, App>, kept: Kept) -> Result<(), Sorry> {
    core.keep(kept)
}

#[tauri::command]
async fn heard(core: State<'_, App>, song: Heard) -> Result<Taste, Sorry> {
    core.heard(song)
}

#[tauri::command]
async fn download(core: State<'_, App>, songs: Vec<Wish>) -> Result<Downloads, Sorry> {
    core.download(songs)
}

#[tauri::command]
async fn downloads(core: State<'_, App>) -> Result<Downloads, Sorry> {
    Ok(core.downloads())
}

#[tauri::command]
async fn remove_downloads(core: State<'_, App>, songs: Vec<Sought>) -> Result<Downloads, Sorry> {
    core.remove_downloads(&songs)
}

#[tauri::command]
async fn agents(core: State<'_, App>, ask: Ask) -> Result<Value, Sorry> {
    core.agents.ask(ask).await
}

#[tauri::command]
async fn claude(core: State<'_, App>, ask: claude::Ask) -> Result<Value, Sorry> {
    core.agents.claude.ask(ask).await
}

#[tauri::command]
async fn face(core: State<'_, App>, who: Who) -> Result<Option<String>, Sorry> {
    core.face(&who).await
}

#[tauri::command]
async fn portraits(core: State<'_, App>, who: Vec<Who>, ahead: Vec<Who>) -> Result<Portraits, Sorry> {
    Ok(core.portraits(InView { who, ahead }).await)
}

#[tauri::command]
async fn alike(core: State<'_, App>, who: Artist) -> Result<Company, Sorry> {
    core.alike(&who).await
}

#[tauri::command]
async fn on_map(app: tauri::AppHandle, core: State<'_, App>, made: String, who: Vec<Artist>) -> Result<OnMap, Sorry> {
    core.on_map(&map_folder(&app).ok_or(Sorry::NotNow)?, &made, &who).await
}

#[tauri::command]
async fn can_hear(core: State<'_, App>) -> Result<bool, Sorry> {
    Ok(core.can_hear().await)
}

#[tauri::command]
async fn words(core: State<'_, App>, spoken: Spoken) -> Result<String, Sorry> {
    core.words(&spoken).await
}

#[tauri::command]
async fn days(core: State<'_, App>) -> Result<Vec<String>, Sorry> {
    Ok(core.days())
}

/// The window's start script has what was kept, so the app starts again.
#[tauri::command]
async fn go_back(app: tauri::AppHandle, core: State<'_, App>, day: String) -> Result<(), Sorry> {
    core.go_back(&day)?;
    app.request_restart();
    Ok(())
}

/// Where other agents come in. The web page has them at its own address.
const AGENTS: u16 = 7413;

/// Where the window finds the map. Windows has no addresses of an own kind.
const MAP: &str = if cfg!(windows) { "http://map.localhost/" } else { "map://localhost/" };
const WINDOW: &str = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };

/// Installed, it is where the system keeps an app's files. Unpacked from an archive, it is beside the program.
fn map_folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    let beside = || Some(std::env::current_exe().ok()?.parent()?.join("map"));
    app.path().resource_dir().ok().map(|folder| folder.join("map")).filter(|folder| folder.is_dir()).or_else(beside)
}

/// A file of the map, an album's cover at `/cover/ID`, or an artist's picture at `/face/NAME`.
async fn part_of_map(app: &tauri::AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let (folder, answer) = (map_folder(app), Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, WINDOW));
    let (path, core) = (request.uri().path(), app.state::<App>());
    let picture = match (path.strip_prefix("/cover/"), path.strip_prefix("/face/")) {
        (Some(album), _) => Some(core.cover(album).await),
        (_, Some(name)) => Some(core.face_picture(name)),
        _ => None,
    };
    if let Some(found) = picture {
        return match found {
            Some((picture, kind)) => answer.header(header::CONTENT_TYPE, kind).body(picture),
            None => answer.status(StatusCode::NOT_FOUND).body(Vec::new()),
        }
        .expect("a valid answer");
    }
    if let Some((path, kind)) = folder.and_then(|folder| map::file(&folder, request.uri().path())) {
        if let Ok(bytes) = tokio::fs::read(path).await {
            return answer.header(header::CONTENT_TYPE, kind).body(bytes).expect("a valid answer");
        }
    }
    answer.status(StatusCode::NOT_FOUND).body(Vec::new()).expect("a valid answer")
}

/// Nothing else may open in the window: its start script holds the server's key.
fn is_app(to: &Url) -> bool {
    to.port().is_none() && to.username().is_empty() && WINDOW == format!("{}://{}", to.scheme(), to.host_str().unwrap_or_default())
}

fn open(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let engine = Arc::new(Engine::new(Default::default()).map_err(|problem| -> Box<dyn Error> { problem })?);
    let core: App = async_runtime::block_on(Core::new(engine.clone(), engine, MusicBrainz::new()?, &app.path().app_data_dir()?, Patience::default(), Place::Window))?;
    let mut start = serde_json::to_value(core.start())?;
    start["door"] = format!("http://127.0.0.1:{AGENTS}{DOOR}").into();
    start["speedTest"] = std::env::args().any(|word| word == "--speed-test").into();
    async_runtime::spawn(core.agents.clone().serve(AGENTS));
    // Without it everything but Claude works
    app.manage(Mutex::new(async_runtime::block_on(claude::help(core.agents.clone(), None)).ok()));
    app.manage(core);
    let handle = app.handle().clone();
    // MusicBrainz asks for no more than one question a second
    async_runtime::spawn(async move { handle.state::<App>().identify(Duration::from_millis(1100)).await });
    portraits::all_hands(
        |hand| {
            let handle = app.handle().clone();
            async move { handle.state::<App>().draw_portraits(hand).await }
        },
        |work| drop(async_runtime::spawn(work)),
    );
    let handle = app.handle().clone();
    async_runtime::spawn(async move { handle.state::<App>().fetch(Duration::from_secs(1), Duration::from_secs(30)).await });
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Music Galaxy")
        .inner_size(1280.0, 760.0)
        .min_inner_size(360.0, 560.0)
        .initialization_script(format!("window.START = {start}; window.MAP_AT = '{MAP}';"))
        // The window shows the app and nothing else
        .on_navigation(is_app)
        .on_new_window(|address, _| {
            if claude::is_sign_in(address.as_str()) {
                in_browser(address.as_str());
            }
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// Opens Claude's sign-in in your own browser. If there is none, the settings also say what to type.
fn in_browser(address: &str) {
    let program = if cfg!(windows) { ("rundll32", vec!["url.dll,FileProtocolHandler", address]) } else { ("xdg-open", vec![address]) };
    if let Ok(mut opening) = std::process::Command::new(program.0).args(program.1).spawn() {
        std::thread::spawn(move || opening.wait());
    }
}

fn main() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("map", |context, request, answer| {
            let app = context.app_handle().clone();
            async_runtime::spawn(async move { answer.respond(part_of_map(&app, request).await) });
        })
        .invoke_handler(tauri::generate_handler![songs, face, portraits, albums, album, matching, correct, find, keep, heard, download, downloads, remove_downloads, agents, claude, alike, on_map, can_hear, words, days, go_back])
        .setup(|app| open(app))
        .build(tauri::generate_context!())
        .expect("Music Galaxy couldn't start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let helping = app.try_state::<Mutex<Option<Helping>>>().and_then(|helping| helping.lock().ok()?.take());
                if let Some(helping) = helping {
                    async_runtime::block_on(helping.stop());
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_app_opens_in_the_window() {
        let opens = |address: String| is_app(&Url::parse(&address).unwrap());
        assert!(opens(format!("{WINDOW}/index.html")));
        for other in ["https://example.com/".into(), format!("{WINDOW}.example.com/"), format!("{WINDOW}@example.com/"), format!("{WINDOW}:8080/"), "file:///etc/passwd".into()] {
            assert!(!opens(other.clone()), "{other}");
        }
    }
}
