//! Music Galaxy's window. Everything it does is in `app/core`; the screens are in `app/ui`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::ids::MusicBrainz;
use galaxy_core::songs::{Songs, Track, Who};
use galaxy_core::store::Kept;
use galaxy_core::{map, Core, Patience, Place, Playable, Sorry};
use playback_engine::Engine;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{async_runtime, Manager, State, Url, WebviewUrl, WebviewWindowBuilder};

type App = Core<Arc<Engine>, Arc<Engine>>;

#[tauri::command]
async fn songs(core: State<'_, App>, who: Who) -> Result<Songs, Sorry> {
    core.songs(&who).await
}

#[tauri::command]
async fn find(core: State<'_, App>, track: Track) -> Result<Playable, Sorry> {
    core.find(&track).await
}

#[tauri::command]
async fn keep(core: State<'_, App>, kept: Kept) -> Result<(), Sorry> {
    core.keep(kept)
}

/// Where the window finds the map. Windows has no addresses of an own kind.
const MAP: &str = if cfg!(windows) { "http://map.localhost/" } else { "map://localhost/" };
const WINDOW: &str = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };

/// Installed, it is where the system keeps an app's files. Unpacked from an archive, it is beside the program.
fn map_folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    let beside = || Some(std::env::current_exe().ok()?.parent()?.join("map"));
    app.path().resource_dir().ok().map(|folder| folder.join("map")).filter(|folder| folder.is_dir()).or_else(beside)
}

async fn part_of_map(folder: Option<PathBuf>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let answer = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, WINDOW);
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
    let core: App = async_runtime::block_on(Core::new(engine.clone(), engine, &app.path().app_data_dir()?, Patience::default(), Place::Window))?;
    let mut start = serde_json::to_value(core.start())?;
    start["speedTest"] = std::env::args().any(|word| word == "--speed-test").into();
    app.manage(core);
    let (handle, register) = (app.handle().clone(), MusicBrainz::new()?);
    // MusicBrainz asks for no more than one question a second
    async_runtime::spawn(async move { handle.state::<App>().identify(register, Duration::from_millis(1100)).await });
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Music Galaxy")
        .inner_size(1280.0, 760.0)
        .min_inner_size(360.0, 560.0)
        .initialization_script(format!("window.START = {start}; window.MAP_AT = '{MAP}';"))
        // The window shows the app and nothing else
        .on_navigation(is_app)
        .build()?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("map", |context, request, answer| {
            let folder = map_folder(context.app_handle());
            async_runtime::spawn(async move { answer.respond(part_of_map(folder, request).await) });
        })
        .invoke_handler(tauri::generate_handler![songs, find, keep])
        .setup(|app| open(app))
        .run(tauri::generate_context!())
        .expect("Music Galaxy couldn't start");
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
