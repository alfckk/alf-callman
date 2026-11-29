mod checks;
mod db;
mod engine;
mod jar;
mod loadtest;
mod resolve;
mod runner;
mod workspace;

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use checks::TestReport;
use engine::HttpResponse;
use resolve::RequestDraft;
use runner::{Run, RunConfig, RunResult};
use workspace::{Environment, GLOBALS_ID, ImportNode, Node, NodeKind};

struct AppState {
    db: Mutex<Connection>,
    in_flight: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

fn s(e: impl Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SendResult {
    response: HttpResponse,
    tests: TestReport,
    /// Name of the environment extracted variables were written to, if any.
    saved_to: Option<String>,
}

#[tauri::command]
async fn send_request(
    state: State<'_, AppState>,
    draft: RequestDraft,
    node_id: Option<String>,
    environment_id: Option<String>,
    execution_id: String,
) -> Result<SendResult, String> {
    let (request, jar_before, vars) = {
        let conn = state.db.lock().unwrap();
        let scope = resolve::build_scope(&conn, node_id.as_deref(), environment_id.as_deref()).map_err(s)?;
        let request = resolve::prepare(&draft, &scope, &execution_id)?;
        let jar = if request.settings.use_cookie_jar { jar::load_lines(&conn).map_err(s)? } else { vec![] };
        (request, jar, scope.vars)
    };

    let cancel = Arc::new(AtomicBool::new(false));
    state.in_flight.lock().unwrap().insert(execution_id.clone(), cancel.clone());
    let (req, jar) = (request.clone(), jar_before.clone());
    let outcome = tauri::async_runtime::spawn_blocking(move || engine::execute(&req, cancel, &jar))
        .await
        .map_err(s)
        .and_then(|r| r);
    state.in_flight.lock().unwrap().remove(&execution_id);

    let mut conn = state.db.lock().unwrap();
    let result = outcome.map(|(response, jar_after)| {
        if let Some(after) = jar_after
            && let Err(err) = jar::apply(&mut conn, &jar_before, &after)
        {
            eprintln!("failed to update cookie jar: {err}");
        }
        response
    });
    if let Err(err) = db::record_execution(&conn, &request, node_id.as_deref(), &result, None) {
        eprintln!("failed to record execution: {err}");
    }
    let response = result?;

    let tests = checks::evaluate(&draft.assertions, &draft.extractors, &response, &vars);
    let values: Vec<(String, String)> = tests.extracted.iter().filter_map(|e| Some((e.name.clone(), e.value.clone()?))).collect();
    let saved_to = if values.is_empty() {
        None
    } else {
        let target = environment_id.as_deref().unwrap_or(GLOBALS_ID);
        workspace::set_environment_vars(&conn, target, &values)?;
        workspace::get_environment(&conn, target).map_err(s)?.map(|e| e.name)
    };
    Ok(SendResult { response, tests, saved_to })
}

#[tauri::command]
fn start_run(app: AppHandle, state: State<'_, AppState>, config: RunConfig) -> Result<Run, String> {
    let (run, requests) = runner::create_run(&state.db.lock().unwrap(), config)?;
    let cancel = Arc::new(AtomicBool::new(false));
    state.in_flight.lock().unwrap().insert(run.id.clone(), cancel.clone());
    let started = run.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let id = run.id.clone();
        runner::execute_run(&state.db, run, requests, cancel, &|event| {
            if let Err(err) = app.emit("run-event", event) {
                eprintln!("failed to emit run event: {err}");
            }
        });
        state.in_flight.lock().unwrap().remove(&id);
    });
    Ok(started)
}

/// Starts a load test of one request in the background and returns its id. Progress arrives as
/// `load-test` events; the last one has a non-running status.
#[tauri::command]
fn start_load_test(
    app: AppHandle,
    state: State<'_, AppState>,
    draft: RequestDraft,
    node_id: Option<String>,
    environment_id: Option<String>,
    config: loadtest::LoadConfig,
) -> Result<String, String> {
    config.validate()?;
    let (scope, jar) = {
        let conn = state.db.lock().unwrap();
        let scope = resolve::build_scope(&conn, node_id.as_deref(), environment_id.as_deref()).map_err(s)?;
        let jar = if draft.settings.use_cookie_jar { jar::load_lines(&conn).map_err(s)? } else { vec![] };
        (scope, jar)
    };
    // Surface unresolved variables and bad bodies before starting.
    resolve::prepare(&draft, &scope, "load-test")?;

    let id = workspace::new_id();
    let cancel = Arc::new(AtomicBool::new(false));
    state.in_flight.lock().unwrap().insert(id.clone(), cancel.clone());
    let test_id = id.clone();
    std::thread::spawn(move || {
        let emit = |snapshot: loadtest::LoadSnapshot| {
            if let Err(err) = app.emit("load-test", snapshot) {
                eprintln!("failed to emit load test event: {err}");
            }
        };
        let last = loadtest::run(&test_id, &draft, &scope, &jar, &config, &cancel, &emit);
        app.state::<AppState>().in_flight.lock().unwrap().remove(&test_id);
        emit(last);
    });
    Ok(id)
}

#[tauri::command]
fn request_history(state: State<'_, AppState>, request_id: String, limit: Option<u32>) -> Result<Vec<db::HistoryEntry>, String> {
    db::request_history(&state.db.lock().unwrap(), &request_id, limit.unwrap_or(100)).map_err(s)
}

#[tauri::command]
fn list_runs(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<Run>, String> {
    runner::list_runs(&state.db.lock().unwrap(), limit.unwrap_or(100)).map_err(s)
}

#[tauri::command]
fn get_run_results(state: State<'_, AppState>, id: String) -> Result<Vec<RunResult>, String> {
    runner::run_results(&state.db.lock().unwrap(), &id).map_err(s)
}

#[tauri::command]
fn delete_run(state: State<'_, AppState>, id: String) -> Result<(), String> {
    runner::delete_run(&state.db.lock().unwrap(), &id).map_err(s)
}

#[tauri::command]
fn cancel_request(state: State<'_, AppState>, id: String) {
    if let Some(flag) = state.in_flight.lock().unwrap().get(&id) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn list_history(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<db::HistoryEntry>, String> {
    db::list_history(&state.db.lock().unwrap(), limit.unwrap_or(200)).map_err(s)
}

#[tauri::command]
fn clear_history(state: State<'_, AppState>) -> Result<(), String> {
    db::clear_history(&state.db.lock().unwrap()).map_err(s)
}

#[tauri::command]
fn list_nodes(state: State<'_, AppState>) -> Result<Vec<Node>, String> {
    workspace::list_nodes(&state.db.lock().unwrap()).map_err(s)
}

#[tauri::command]
fn create_node(
    state: State<'_, AppState>,
    parent_id: Option<String>,
    kind: NodeKind,
    name: String,
    data: Option<Value>,
) -> Result<Node, String> {
    workspace::create_node(&state.db.lock().unwrap(), parent_id.as_deref(), kind, &name, &data.unwrap_or(Value::Null))
}

#[tauri::command]
fn update_node(state: State<'_, AppState>, id: String, name: Option<String>, data: Option<Value>) -> Result<(), String> {
    workspace::update_node(&state.db.lock().unwrap(), &id, name.as_deref(), data.as_ref())
}

#[tauri::command]
fn move_node(state: State<'_, AppState>, id: String, parent_id: Option<String>, index: usize) -> Result<(), String> {
    workspace::move_node(&mut state.db.lock().unwrap(), &id, parent_id.as_deref(), index)
}

#[tauri::command]
fn delete_node(state: State<'_, AppState>, id: String) -> Result<(), String> {
    workspace::delete_node(&state.db.lock().unwrap(), &id).map_err(s)
}

#[tauri::command]
fn duplicate_node(state: State<'_, AppState>, id: String) -> Result<String, String> {
    workspace::duplicate_node(&mut state.db.lock().unwrap(), &id)
}

#[tauri::command]
fn import_nodes(state: State<'_, AppState>, parent_id: Option<String>, nodes: Vec<ImportNode>) -> Result<Vec<String>, String> {
    workspace::import_nodes(&mut state.db.lock().unwrap(), parent_id.as_deref(), &nodes)
}

#[tauri::command]
fn list_environments(state: State<'_, AppState>) -> Result<Vec<Environment>, String> {
    workspace::list_environments(&state.db.lock().unwrap()).map_err(s)
}

#[tauri::command]
fn save_environment(state: State<'_, AppState>, environment: Environment) -> Result<Environment, String> {
    workspace::save_environment(&state.db.lock().unwrap(), &environment).map_err(s)
}

#[tauri::command]
fn delete_environment(state: State<'_, AppState>, id: String) -> Result<(), String> {
    workspace::delete_environment(&state.db.lock().unwrap(), &id)
}

#[tauri::command]
fn list_cookies(state: State<'_, AppState>) -> Result<Vec<jar::StoredCookie>, String> {
    jar::list(&state.db.lock().unwrap()).map_err(s)
}

#[tauri::command]
fn delete_cookie(state: State<'_, AppState>, domain: String, path: String, name: String) -> Result<(), String> {
    jar::delete(&state.db.lock().unwrap(), &domain, &path, &name).map_err(s)
}

#[tauri::command]
fn clear_cookies(state: State<'_, AppState>, domain: Option<String>) -> Result<(), String> {
    jar::clear(&state.db.lock().unwrap(), domain.as_deref()).map_err(s)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    fn hide_traffic_lights(window: &tauri::WebviewWindow) {
        use objc2_app_kit::{NSWindow, NSWindowButton};
        let Ok(ptr) = window.ns_window() else { return };
        // SAFETY: Tauri hands out the live NSWindow backing this window; we only touch it on the main thread.
        let ns_window = unsafe { &*ptr.cast::<NSWindow>() };
        for kind in [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
            if let Some(button) = ns_window.standardWindowButton(kind) {
                button.setHidden(true);
            }
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = db::open(&data_dir.join("callman.db"))?;
            runner::mark_interrupted(&conn)?;
            app.manage(AppState { db: Mutex::new(conn), in_flight: Mutex::new(HashMap::new()) });
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                hide_traffic_lights(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // AppKit re-adds the standard buttons when it relayouts the title bar (e.g. leaving full screen).
            #[cfg(target_os = "macos")]
            if let (tauri::WindowEvent::Resized(_), Some(webview)) = (event, window.get_webview_window(window.label())) {
                hide_traffic_lights(&webview);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            send_request,
            cancel_request,
            list_history,
            clear_history,
            list_nodes,
            create_node,
            update_node,
            move_node,
            delete_node,
            duplicate_node,
            import_nodes,
            list_environments,
            save_environment,
            delete_environment,
            list_cookies,
            delete_cookie,
            clear_cookies,
            start_run,
            list_runs,
            get_run_results,
            delete_run,
            start_load_test,
            request_history,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
