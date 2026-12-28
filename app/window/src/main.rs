//! Music Galaxy's window. Everything it does is in `app/core`; the screens are in `app/ui`.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use galaxy_core::ids::MusicBrainz;
use galaxy_core::songs::{Songs, Track, Who};
use galaxy_core::store::Kept;
use galaxy_core::{map, Core, Patience, Playable, Sorry};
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

async fn part_of_map(folder: Option<PathBuf>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let answer = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, WINDOW);
    if let Some((path, kind)) = folder.and_then(|folder| map::file(&folder, request.uri().path())) {
        if let Ok(bytes) = tokio::fs::read(path).await {
            return answer.header(header::CONTENT_TYPE, kind).body(bytes).expect("a valid answer");
        }
    }
    answer.status(StatusCode::NOT_FOUND).body(Vec::new()).expect("a valid answer")
}

fn open(app: &tauri::App) -> Result<(), Box<dyn Error>> {
    let engine = Arc::new(Engine::new(Default::default()).map_err(|problem| -> Box<dyn Error> { problem })?);
    let core: App = async_runtime::block_on(Core::new(engine.clone(), engine, &app.path().app_data_dir()?, Patience::default()))?;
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
        .on_navigation(|to: &Url| to.as_str().starts_with(WINDOW))
        .build()?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("map", |context, request, answer| {
            let folder = context.app_handle().path().resource_dir().ok().map(|folder| folder.join("map"));
            async_runtime::spawn(async move { answer.respond(part_of_map(folder, request).await) });
        })
        .invoke_handler(tauri::generate_handler![songs, find, keep])
        .setup(|app| open(app))
        .run(tauri::generate_context!())
        .expect("Music Galaxy couldn't start");
}
