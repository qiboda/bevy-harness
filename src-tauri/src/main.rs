#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{Context, Result};
use bevy_harness_core::{
    brp as remote,
    engine::{self, Engine, EngineMode, EngineSwitch, Game},
    mcp,
    project::{Project, Toolchain},
    runner::{self, Report, Runner, Spec, Summary},
    scaffold::{Template, create_game},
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
    repair: Mutex<Option<Arc<Game>>>,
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

// The WebView only selects a mode, never an engine path, remote or branch.
fn shared_engine() -> Result<Engine> {
    #[cfg(debug_assertions)]
    {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap();
        if let Some(parent) = root.parent() {
            let local = parent.join("bevy");
            if local.join("Cargo.toml").is_file() && local.join("crates/bevy_ecs").is_dir() {
                return Ok(Engine {
                    path: local,
                    development: true,
                });
            }
        }
        Ok(Engine::shared(root))
    }
    #[cfg(not(debug_assertions))]
    {
        let exe = env::current_exe()?;
        let dir = exe.parent().context("无法确定工作台位置")?;
        // A local build in target/release should survive cargo clean.
        let root = dir
            .parent()
            .filter(|p| p.ends_with("target"))
            .and_then(|p| p.parent())
            .filter(|p| p.join("src-tauri/tauri.conf.json").is_file())
            .unwrap_or(dir);
        Ok(Engine::shared(root))
    }
}

#[tauri::command]
async fn environment(app: tauri::AppHandle) -> Response<Value> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let engine = shared_engine().map_err(message)?;
    let parent = if engine.development {
        engine.path.parent().map(PathBuf::from)
    } else {
        app.path().document_dir().ok().filter(|p| p.is_dir())
    };
    background(move || {
        Ok(
            json!({"exe":exe, "engine":engine.status(), "projectEngine":engine::PROJECT_ENGINE,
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
    mode: Option<EngineMode>,
) -> Response<PathBuf> {
    background(move || {
        create_game(
            &parent,
            &name,
            template,
            &shared_engine()?,
            mode.unwrap_or_default(),
        )
    })
    .await
}

#[tauri::command]
async fn download_engine() -> Response<PathBuf> {
    background(move || {
        let engine = shared_engine()?;
        engine.prepare()?;
        Ok(engine.path)
    })
    .await
}

#[tauri::command]
async fn engine_options(state: State<'_, Desktop>) -> Response<engine::EngineOptions> {
    let project = state.project()?;
    background(move || Game::from(project.as_ref()).options(&shared_engine()?)).await
}

#[tauri::command]
async fn switch_project_engine(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    mode: EngineMode,
    repair: bool,
) -> Response<Value> {
    let project = state.project.lock().unwrap().clone();
    let game = if repair {
        state
            .repair
            .lock()
            .unwrap()
            .clone()
            .ok_or("请重新打开游戏")?
    } else {
        Arc::new(Game::from(project.as_deref().ok_or("请先打开项目")?))
    };
    if state.runner.busy() || state.agent.busy() {
        return Err("请先停止运行中的任务".into());
    }
    background(move || {
        let plan = EngineSwitch::prepare(&game, &shared_engine()?, mode)?;
        let state = app.state::<Desktop>();
        let mut current = state.project.lock().unwrap();
        anyhow::ensure!(
            (if repair {
                state
                    .repair
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|g| Arc::ptr_eq(g, &game))
            } else {
                current
                    .as_ref()
                    .zip(project.as_ref())
                    .is_some_and(|(p, old)| Arc::ptr_eq(p, old))
            }) && !state.runner.busy()
                && !state.agent.busy(),
            "项目已切换或正在执行任务，未修改 Cargo.toml"
        );
        let next = plan.apply()?;
        *state.repair.lock().unwrap() = None;
        let data = json!(next);
        *current = Some(Arc::new(next));
        Ok(data)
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
    let result = background(move || match Project::load(&path, toolchain) {
        Ok(project) => Ok(Ok(project)),
        Err(err) => {
            let game = Game::missing(path, toolchain);
            if let Ok(options) = game.options(&shared_engine()?) {
                Ok(Err((game, options)))
            } else {
                Err(err)
            }
        }
    })
    .await?;
    let mut current = state.project.lock().unwrap();
    if state.runner.busy() || state.agent.busy() {
        return Err("请先停止运行中的任务".into());
    }
    let mut repair = state.repair.lock().unwrap();
    *repair = None;
    let project = match result {
        Ok(project) => project,
        Err((game, options)) => {
            *repair = Some(Arc::new(game));
            return Ok(json!({"missingEngine":options}));
        }
    };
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
            engine_options,
            switch_project_engine,
            open_project,
            preview,
            start,
            stop,
            poll,
            history,
            report,
            source,
            agent::chatgpt_login,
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
