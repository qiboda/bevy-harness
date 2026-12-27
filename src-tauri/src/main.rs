#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{Context, Result};
use bevy_harness_core::{
    brp as remote, mcp,
    project::{Project, Toolchain},
    runner::{self, Report, Runner, Spec, Summary},
    scaffold::{self, Template, create_game},
};
use serde_json::{Value, json};
use std::{
    env,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
mod agent;
mod credentials;
mod sessions;

type Response<T> = Result<T, String>;
fn message(e: anyhow::Error) -> String {
    format!("{e:#}")
}
#[derive(Default)]
struct Desktop {
    project: Mutex<Option<Arc<Project>>>,
    runner: Runner,
    agent: agent::Agent,
}
impl Desktop {
    fn project(&self) -> Response<Arc<Project>> {
        self.project
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "请先打开项目".into())
    }
}

// The WebView cannot supply an engine path, Git remote or branch.
fn engine_path(app: &tauri::AppHandle) -> Response<(PathBuf, bool)> {
    #[cfg(debug_assertions)]
    if let Some(parent) = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
    {
        let local = parent.join("bevy");
        if local.join("Cargo.toml").is_file() && local.join("crates/bevy_ecs").is_dir() {
            return Ok((local, true));
        }
    }
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok((dir.join("engines/harness/bevy"), false))
}

#[tauri::command]
async fn environment(app: tauri::AppHandle) -> Response<Value> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let (path, development) = engine_path(&app)?;
    let parent = if development {
        path.parent().map(PathBuf::from)
    } else {
        app.path().document_dir().ok().filter(|p| p.is_dir())
    };
    background(move || {
        let ready = development || scaffold::is_harness_checkout(&path);
        Ok(
            json!({"exe":exe, "engine":{"path":path,"development":development,"ready":ready},
            "defaultParent":parent,"tools":mcp::tools(false),"controls":remote::CONTROL_METHODS}),
        )
    })
    .await
}

#[tauri::command]
async fn pick_project(purpose: Option<String>) -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .set_title(match purpose.as_deref() {
            Some("parent") => "选择游戏项目的存放目录",
            _ => "选择含 Cargo.toml 的 Bevy 项目",
        })
        .pick_folder()
        .await
        .map(|f| f.path().to_owned())
}
#[tauri::command]
async fn create_project(
    parent: PathBuf,
    name: String,
    template: Template,
    app: tauri::AppHandle,
) -> Response<PathBuf> {
    let (engine, dev) = engine_path(&app)?;
    background(move || {
        anyhow::ensure!(
            dev || scaffold::is_harness_checkout(&engine),
            "需要先下载 qiboda/bevy 的 harness 分支"
        );
        create_game(&parent, &name, template, &engine)
    })
    .await
}
#[tauri::command]
async fn download_engine(app: tauri::AppHandle) -> Response<PathBuf> {
    let (path, dev) = engine_path(&app)?;
    background(move || {
        if dev || scaffold::is_harness_checkout(&path) {
            return Ok(path);
        }
        let parent = path.parent().context("无法确定引擎位置")?;
        std::fs::create_dir_all(parent)?;
        scaffold::download_engine(parent)
    })
    .await
}
async fn background<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Response<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .map_err(message)
}
#[tauri::command]
async fn open_project(
    path: PathBuf,
    toolchain: Option<Toolchain>,
    state: State<'_, Desktop>,
) -> Response<Value> {
    let project = background(move || Project::load(&path, toolchain)).await?;
    let mut current = state.project.lock().unwrap();
    if state.runner.busy() || state.agent.busy() {
        return Err("请先停止运行中的任务".into());
    }
    let data = json!(project);
    *current = Some(Arc::new(project));
    Ok(data)
}
#[tauri::command]
fn preview(spec: Spec, state: State<Desktop>) -> Response<String> {
    spec.preview(state.project()?.as_ref()).map_err(message)
}
#[tauri::command]
fn start(spec: Spec, state: State<Desktop>) -> Response<Summary> {
    let p = state.project.lock().unwrap();
    state
        .runner
        .start(
            p.as_deref().context("请先打开项目").map_err(message)?,
            spec,
            "Desktop",
        )
        .map_err(message)
}
#[tauri::command]
fn stop(state: State<Desktop>) {
    state.runner.stop()
}
#[tauri::command]
fn poll(after: u64, state: State<Desktop>) -> Option<Report> {
    state.runner.poll(after)
}
#[tauri::command]
async fn history(state: State<'_, Desktop>) -> Response<Vec<Summary>> {
    let p = state.project()?;
    background(move || runner::history(&p.root)).await
}
#[tauri::command]
async fn report(id: String, state: State<'_, Desktop>) -> Response<Report> {
    let p = state.project()?;
    background(move || runner::read_report(&p.root, &id)).await
}
#[tauri::command]
async fn source(target: String, state: State<'_, Desktop>) -> Response<String> {
    let p = state.project()?;
    background(move || p.source(&target)).await
}
#[tauri::command]
async fn brp(port: u16, method: String, params: Option<Value>) -> Response<Value> {
    background(move || remote::request(port, &method, params, true)).await
}

fn main() {
    if env::args().nth(1).as_deref() == Some("--mcp") {
        if let Err(e) = mcp::run(env::args().skip(2)) {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .manage(Desktop::default())
        .invoke_handler(tauri::generate_handler![
            environment,
            pick_project,
            create_project,
            download_engine,
            open_project,
            preview,
            start,
            stop,
            poll,
            history,
            report,
            source,
            agent::agent_turn,
            agent::agent_stop,
            sessions::agent_sessions,
            sessions::agent_session,
            sessions::rename_agent_session,
            sessions::delete_agent_session,
            credentials::deepseek_key_saved,
            credentials::save_deepseek_key,
            credentials::delete_deepseek_key,
            brp
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 Bevy Harness")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<Desktop>().agent.stop();
                app.state::<Desktop>().runner.shutdown()
            }
        });
}
