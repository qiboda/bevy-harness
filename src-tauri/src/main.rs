#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::{Context, Result};
use bevy_harness_core::{
    analyzer::{Analyzer, Navigation, Query, Symbol},
    assets, branches, brp as remote,
    engine::{self, Engine, EngineMode, EngineSwitch, Game},
    foam, lore, material, mcp, perfetto, plugins,
    project::{Project, Toolchain},
    regression, review,
    runner::{self, Report, Spec, Summary},
    scaffold::{Template, create_game},
    source,
    tasks::Tasks,
    visual::{self, Picture},
};
use serde_json::{Value, json};
use std::{
    env,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
mod agent;
mod attachments;
mod credentials;
mod folder;
mod sessions;

type Response<T> = Result<T, String>;
fn message(e: anyhow::Error) -> String {
    format!("{e:#}")
}
#[derive(Default)]
struct Desktop {
    project: Mutex<Option<Arc<Project>>>,
    analyzer: Mutex<Arc<Analyzer>>,
    repair: Mutex<Option<Arc<Game>>>,
    runner: Arc<Tasks>,
    materials: material::Previews,
    agent: agent::Agent,
}
impl Desktop {
    fn reset_analyzer(&self) {
        std::mem::take(&mut *self.analyzer.lock().unwrap()).stop();
    }

    fn replace_project(&self, current: &mut Option<Arc<Project>>, next: Arc<Project>) {
        self.materials.cancel(None);
        self.reset_analyzer();
        *current = Some(next);
    }

    fn language_service(&self, root: PathBuf) -> Response<(Arc<Project>, Arc<Analyzer>)> {
        let current = self.project.lock().unwrap();
        let project = current
            .as_ref()
            .filter(|p| p.root == root)
            .ok_or("项目已切换，请重新打开源码")?;
        Ok((project.clone(), self.analyzer.lock().unwrap().clone()))
    }
    fn scope(&self, lane: Option<&str>) -> Response<PathBuf> {
        let p = self.project()?;
        match lane {
            Some(key) => Ok(branches::resolve(&p, key).map_err(message)?.root),
            None => Ok(p.root.clone()),
        }
    }
    fn project(&self) -> Response<Arc<Project>> {
        self.project
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "请先打开项目".into())
    }

    fn project_at(&self, root: PathBuf) -> Response<Arc<Project>> {
        let project = self.project()?;
        if project.root != root {
            return Err("项目已切换，请重试".into());
        }
        Ok(project)
    }

    // Reloading the WebView keeps the desktop session, even when it has no jobs.
    fn active_workspace(&self) -> Option<Value> {
        let current = self.project.lock().unwrap();
        let project = current.as_deref()?;
        Some(json!({
            "project": project,
            "tasks": self.runner.list(),
            "agentBusy": self.agent.busy(),
        }))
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
    let desktop = app.state::<Desktop>();
    // A reloaded WebView has neither the old navigation history nor consent to run macros.
    desktop.reset_analyzer();
    desktop.materials.cancel(None);
    let active = desktop.active_workspace();
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let engine = shared_engine().map_err(message)?;
    let parent = if engine.development {
        engine.path.parent().map(PathBuf::from)
    } else {
        app.path().document_dir().ok().filter(|p| p.is_dir())
    };
    background(move || {
        Ok(
            json!({"exe":exe, "engine":engine.status(), "projectEngine":engine::PROJECT_ENGINE,"active":active,
            "defaultParent":parent,"loreAvailable":lore::available(),"tools":mcp::tools(false),"controls":remote::CONTROL_METHODS}),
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
    use_lore: Option<bool>,
) -> Response<PathBuf> {
    background(move || {
        let use_lore = use_lore.unwrap_or_default();
        anyhow::ensure!(!use_lore || lore::available(), "请先安装 Lore CLI");
        let game = create_game(
            &parent,
            &name,
            template,
            &shared_engine()?,
            mode.unwrap_or_default(),
        )?;
        if use_lore {
            lore::initialize_game(&game)
                .context("游戏已创建并保留，请打开已有项目，在版本页检查 Lore 状态")?;
        }
        Ok(game)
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
        state.runner.clear();
        state.replace_project(&mut current, Arc::new(next));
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
    state.runner.clear();
    state.replace_project(&mut current, Arc::new(project));
    Ok(data)
}
#[tauri::command]
async fn refresh_metadata(state: State<'_, Desktop>) -> Response<Value> {
    let before = state.project()?;
    let source = before.clone();
    let next = background(move || Project::load(&source.root, Some(source.toolchain))).await?;
    let mut current = state.project.lock().unwrap();
    if next.root != before.root || !current.as_ref().is_some_and(|p| Arc::ptr_eq(p, &before)) {
        return Err("项目已切换，请重新打开项目".into());
    }
    let data = json!(next);
    state.replace_project(&mut current, Arc::new(next));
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
fn stop(id: String, state: State<Desktop>) -> Response<()> {
    let job = state.runner.get(&id).map_err(message)?;
    job.stop();
    Ok(())
}
#[tauri::command]
fn poll(id: String, after: u64, state: State<Desktop>) -> Response<Option<Report>> {
    Ok(state.runner.get(&id).map_err(message)?.poll(after))
}
#[tauri::command]
fn tasks(state: State<Desktop>) -> Vec<Summary> {
    state.runner.list()
}

#[tauri::command]
async fn baselines(state: State<'_, Desktop>) -> Response<Vec<regression::Baseline>> {
    let p = state.project()?;
    background(move || regression::list(&p.root)).await
}
#[tauri::command]
async fn approve_baseline(
    id: String,
    name: String,
    limit: f64,
    state: State<'_, Desktop>,
) -> Response<regression::Baseline> {
    let p = state.project()?;
    background(move || regression::approve(&p.root, &id, &name, limit)).await
}
#[tauri::command]
async fn remove_baseline(id: String, state: State<'_, Desktop>) -> Response<()> {
    let p = state.project()?;
    background(move || regression::remove(&p.root, &id)).await
}

#[tauri::command]
async fn agent_copies(state: State<'_, Desktop>) -> Response<Vec<branches::CopyInfo>> {
    let p = state.project()?;
    background(move || branches::list(&p)).await
}

#[tauri::command]
async fn agent_workspace_base(
    state: State<'_, Desktop>,
    root: PathBuf,
) -> Response<branches::WorkspaceBase> {
    let p = state.project_at(root)?;
    background(move || branches::workspace_base(&p)).await
}

fn lore_scope(state: &Desktop, root: PathBuf, lane: Option<String>) -> Response<PathBuf> {
    let p = state.project()?;
    if p.root != root {
        return Err("项目已切换，请刷新版本页".into());
    }
    match lane {
        Some(key) => Ok(branches::resolve(&p, &key).map_err(message)?.root),
        None => Ok(p.root.clone()),
    }
}

#[tauri::command]
async fn lore_status(
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: Option<String>,
) -> Response<lore::Status> {
    let dir = lore_scope(&state, root, lane)?;
    background(move || lore::status(&dir)).await
}
#[tauri::command]
async fn lore_init(
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: Option<String>,
) -> Response<lore::Status> {
    let dir = lore_scope(&state, root, lane)?;
    background(move || {
        let _lease = branches::edit_lease(&dir)?;
        lore::init(&dir)
    })
    .await
}
#[tauri::command]
async fn lore_commit(
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: Option<String>,
    revision: String,
    paths: Vec<String>,
    message: String,
) -> Response<lore::Status> {
    let dir = lore_scope(&state, root, lane)?;
    background(move || {
        let _lease = branches::edit_lease(&dir)?;
        lore::commit(&dir, &revision, &paths, &message)
    })
    .await
}
#[tauri::command]
async fn lore_compare(
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: String,
) -> Response<lore::merge::Preview> {
    let project = state.project_at(root)?;
    background(move || lore::merge::compare(&project, &lane)).await
}

#[tauri::command]
async fn lore_merge(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: String,
    expected: lore::merge::Expected,
    resolutions: Vec<lore::merge::Resolution>,
    message: String,
) -> Response<String> {
    let project = state.project_at(root)?;
    background(move || {
        let state = app.state::<Desktop>();
        let current = state.project.lock().unwrap();
        anyhow::ensure!(
            current.as_ref().is_some_and(|p| Arc::ptr_eq(p, &project))
                && !state.runner.busy()
                && !state.agent.busy(),
            "项目已切换或正在执行任务，请停止任务后重新对比"
        );
        let revision = lore::merge::apply(&project, &lane, &expected, &resolutions, &message)?;
        state.reset_analyzer();
        Ok(revision)
    })
    .await
}

#[tauri::command]
async fn lore_fork(
    state: State<'_, Desktop>,
    root: PathBuf,
    revision: String,
    key: String,
) -> Response<branches::CopyInfo> {
    let p = state.project()?;
    if p.root != root {
        return Err("项目已切换，请刷新版本页".into());
    }
    background(move || branches::from_checkpoint(&p, &key, &revision)).await
}
#[tauri::command]
async fn lore_diff(
    state: State<'_, Desktop>,
    root: PathBuf,
    lane: Option<String>,
    path: Option<String>,
    revision: Option<String>,
) -> Response<String> {
    let dir = lore_scope(&state, root, lane)?;
    background(move || lore::diff(&dir, path.as_deref(), revision.as_deref())).await
}
#[tauri::command]
async fn agent_project(
    root: PathBuf,
    key: String,
    create: Option<branches::WorkspaceBase>,
    state: State<'_, Desktop>,
) -> Response<Project> {
    let p = state.project_at(root)?;
    background(move || {
        if let Some(expected) = create {
            branches::create_at(&p, &key, &expected)?;
        }
        branches::open(&p, &key)
    })
    .await
}
#[tauri::command]
async fn history(lane: Option<String>, state: State<'_, Desktop>) -> Response<Vec<Summary>> {
    let root = state.scope(lane.as_deref())?;
    background(move || runner::history(&root)).await
}
#[tauri::command]
async fn report(id: String, lane: Option<String>, state: State<'_, Desktop>) -> Response<Report> {
    let root = state.scope(lane.as_deref())?;
    background(move || runner::read_report(&root, &id)).await
}
#[tauri::command]
async fn source(target: String, state: State<'_, Desktop>) -> Response<String> {
    let p = state.project()?;
    background(move || p.source(&target)).await
}
#[tauri::command]
async fn source_files(root: PathBuf, state: State<'_, Desktop>) -> Response<source::Catalog> {
    let project = state.project_at(root)?;
    background(move || source::list(&project.root)).await
}
#[tauri::command]
async fn source_file(root: PathBuf, path: String, state: State<'_, Desktop>) -> Response<String> {
    let (project, analyzer) = state.language_service(root)?;
    if path.starts_with(":dep/") {
        return background(move || analyzer.dependency(&path)).await;
    }
    background(move || source::read(&project.root, &path)).await
}
#[tauri::command]
async fn source_navigate(
    root: PathBuf,
    query: Query,
    state: State<'_, Desktop>,
) -> Response<Navigation> {
    let (project, analyzer) = state.language_service(root)?;
    let lookup = analyzer.begin();
    background(move || lookup.run(&project, query)).await
}

#[tauri::command]
async fn source_symbol(root: PathBuf, query: Query, state: State<'_, Desktop>) -> Response<Symbol> {
    let (project, analyzer) = state.language_service(root)?;
    let lookup = analyzer.begin();
    background(move || lookup.symbol(&project, query)).await
}

#[tauri::command]
async fn source_stop(root: PathBuf, state: State<'_, Desktop>) -> Response<()> {
    let (_, analyzer) = state.language_service(root)?;
    background(move || {
        analyzer.stop();
        Ok(())
    })
    .await
}
#[tauri::command]
async fn source_definitions(
    root: PathBuf,
    path: String,
    symbol: String,
    state: State<'_, Desktop>,
) -> Response<source::Definitions> {
    let project = state.project_at(root)?;
    background(move || source::definitions(&project, &path, &symbol)).await
}
#[tauri::command]
async fn list_plugins(state: State<'_, Desktop>) -> Response<plugins::PluginCatalog> {
    let p = state.project()?;
    background(move || Ok(plugins::list(&p.root))).await
}
#[tauri::command]
async fn atom_status(
    root: PathBuf,
    target: String,
    plugin: String,
    state: State<'_, Desktop>,
) -> Response<plugins::atom::Status> {
    let project = state.project_at(root)?;
    background(move || Ok(plugins::atom::status(&project, &target, &plugin))).await
}
#[tauri::command]
async fn install_atom(
    app: tauri::AppHandle,
    root: PathBuf,
    target: String,
    plugin: String,
    automatic: bool,
    token: String,
) -> Response<Value> {
    background(move || {
        let state = app.state::<Desktop>();
        let mut current = state.project.lock().unwrap();
        let project = current.as_ref().context("请先打开项目")?;
        anyhow::ensure!(project.root == root, "项目已切换，未接入 ATOM");
        anyhow::ensure!(
            !state.runner.busy() && !state.agent.busy(),
            "请先停止运行中的任务"
        );
        let next = Arc::new(plugins::atom::install(
            project, &target, &plugin, automatic, &token,
        )?);
        let data = json!(next.as_ref());
        state.replace_project(&mut current, next);
        Ok(data)
    })
    .await
}
#[tauri::command]
async fn foam_notes(state: State<'_, Desktop>) -> Response<foam::Catalog> {
    let p = state.project()?;
    background(move || foam::list(&p.root)).await
}
#[derive(serde::Serialize)]
struct DocumentReview {
    #[serde(flatten)]
    entry: review::Entry,
    lane: Option<String>,
    busy: bool,
}

#[tauri::command]
async fn document_reviews(state: State<'_, Desktop>) -> Response<Vec<DocumentReview>> {
    let p = state.project()?;
    let mut rows = background(move || {
        let mut rows = Vec::new();
        let mut add = |root: &std::path::Path, lane: Option<String>| -> Result<()> {
            rows.extend(review::list(root)?.into_iter().map(|entry| DocumentReview {
                entry,
                lane: lane.clone(),
                busy: false,
            }));
            Ok(())
        };
        add(&p.root, None)?;
        for copy in branches::list(&p)? {
            add(&copy.root, Some(copy.key))?;
        }
        Ok(rows)
    })
    .await?;
    for row in &mut rows {
        row.busy = state.agent.running(row.lane.as_deref());
    }
    Ok(rows)
}

#[tauri::command]
async fn document_review(
    lane: Option<String>,
    path: String,
    id: String,
    state: State<'_, Desktop>,
) -> Response<review::Preview> {
    let root = state.scope(lane.as_deref())?;
    background(move || review::preview(&root, &path, &id)).await
}

#[tauri::command]
async fn decide_document_review(
    lane: Option<String>,
    path: String,
    id: String,
    accept: bool,
    state: State<'_, Desktop>,
) -> Response<()> {
    let root = state.scope(lane.as_deref())?;
    if state.agent.running(lane.as_deref()) {
        return Err("请等待此工作区的 Agent 完成本轮修改".into());
    }
    background(move || review::decide(&root, &path, &id, accept)).await
}
#[tauri::command]
async fn foam_image(path: String, state: State<'_, Desktop>) -> Response<tauri::ipc::Response> {
    let p = state.project()?;
    background(move || foam::image(&p.root, &path))
        .await
        .map(tauri::ipc::Response::new)
}
#[tauri::command]
async fn perfetto_trace(id: String, state: State<'_, Desktop>) -> Response<tauri::ipc::Response> {
    let p = state.project()?;
    background(move || perfetto::compressed(&p.root, &id))
        .await
        .map(tauri::ipc::Response::new)
}
#[tauri::command]
async fn export_trace(id: String, state: State<'_, Desktop>) -> Response<bool> {
    let p = state.project()?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("导出 Chrome Trace")
        .add_filter("Chrome Trace", &["json"])
        .set_file_name("bevy-trace.json")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    background(move || perfetto::export(&p.root, &id, file.path())).await?;
    Ok(true)
}
#[tauri::command]
async fn list_assets(target: String, state: State<'_, Desktop>) -> Response<Vec<assets::Catalog>> {
    let project = state.project()?;
    background(move || assets::list(&project, &target)).await
}
#[tauri::command]
async fn atom_table(
    target: Option<String>,
    path: String,
    state: State<'_, Desktop>,
) -> Response<Vec<serde_json::Map<String, Value>>> {
    let project = state.project()?;
    background(move || plugins::atom::table(&project, target.as_deref(), &path)).await
}
#[tauri::command]
async fn asset_dependencies(
    target: Option<String>,
    state: State<'_, Desktop>,
) -> Response<assets::DependencyGraph> {
    let project = state.project()?;
    background(move || assets::dependencies(&project, target.as_deref())).await
}
#[tauri::command]
async fn read_asset(
    target: Option<String>,
    path: String,
    state: State<'_, Desktop>,
) -> Response<tauri::ipc::Response> {
    let project = state.project()?;
    background(move || assets::read(&project, target.as_deref(), &path))
        .await
        .map(tauri::ipc::Response::new)
}
#[tauri::command]
async fn model_materials(
    target: Option<String>,
    path: String,
    state: State<'_, Desktop>,
) -> Response<Vec<material::gltf::Material>> {
    let project = state.project()?;
    background(move || material::gltf::list(&project, target.as_deref(), &path)).await
}

#[tauri::command]
async fn preview_material(
    id: String,
    session: String,
    target: Option<String>,
    spec: material::MaterialSpec,
    state: State<'_, Desktop>,
) -> Response<tauri::ipc::Response> {
    let (project, preview) = {
        let current = state.project.lock().unwrap();
        let project = current.clone().ok_or("请先打开项目")?;
        (project, state.materials.begin(id).map_err(message)?)
    };
    background(move || {
        preview.render(
            &project,
            &shared_engine()?,
            target.as_deref(),
            &session,
            spec,
        )
    })
    .await
    .map(tauri::ipc::Response::new)
}

#[tauri::command]
fn cancel_material_preview(id: String, state: State<Desktop>) {
    state.materials.cancel(Some(&id));
}

#[tauri::command]
async fn screenshot(
    port: u16,
    run_id: Option<String>,
    id: Option<String>,
    baseline_id: Option<String>,
    lane: Option<String>,
    state: State<'_, Desktop>,
) -> Response<Picture> {
    if lane.is_some() && id.is_none() {
        return Err("请指定工作区的历史截图".into());
    }
    let root = state.scope(lane.as_deref())?;
    let runner = state.runner.clone();
    background(move || {
        let mut picture = if let Some(id) = id {
            visual::archived(&root, &id)?
        } else {
            runner.verify_port(run_id.as_deref(), port)?;
            runner.screenshot(run_id.as_deref(), port)?
        };
        if let Some(baseline) = baseline_id {
            picture.compare(&root, &baseline)?;
        }
        Ok(picture)
    })
    .await
}
#[tauri::command]
async fn brp(
    run_id: Option<String>,
    port: u16,
    method: String,
    params: Option<Value>,
    state: State<'_, Desktop>,
) -> Response<Value> {
    let tasks = state.runner.clone();
    background(move || {
        tasks.verify_port(run_id.as_deref(), port)?;
        remote::request(port, &method, params, true)
    })
    .await
}

fn main() {
    if env::args().nth(1).as_deref() == Some("--agent-copy") {
        let copy = (|| -> Result<_> {
            let mut args = env::args().skip(2);
            let path = args
                .next()
                .context("用法 --agent-copy <Lore 项目根目录> <工作区名>")?;
            let key = args.next().context("请指定工作区名")?;
            anyhow::ensure!(args.next().is_none(), "多余的参数");
            let p = Project::load(&PathBuf::from(path), None)?;
            branches::create(&p, &key)
        })();
        match copy {
            Ok(info) => println!("{}", json!(info)),
            Err(e) => {
                eprintln!("{e:#}");
                std::process::exit(2)
            }
        }
        return;
    }
    if env::args().nth(1).as_deref() == Some("--regress") {
        match regression::cli(env::args().skip(2)) {
            Ok(true) => return,
            Ok(false) => std::process::exit(1),
            Err(e) => {
                eprintln!("{e:#}");
                std::process::exit(2)
            }
        }
    }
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
            refresh_metadata,
            folder::open_project_folder,
            preview,
            start,
            stop,
            poll,
            tasks,
            baselines,
            approve_baseline,
            remove_baseline,
            agent_copies,
            agent_workspace_base,
            lore_status,
            lore_init,
            lore_commit,
            lore_diff,
            lore_compare,
            lore_merge,
            lore_fork,
            agent_project,
            agent::active_agents,
            history,
            report,
            screenshot,
            source,
            source_files,
            source_file,
            source_navigate,
            source_symbol,
            source_stop,
            source_definitions,
            list_plugins,
            atom_status,
            install_atom,
            foam_notes,
            document_reviews,
            document_review,
            decide_document_review,
            foam_image,
            perfetto_trace,
            export_trace,
            list_assets,
            asset_dependencies,
            read_asset,
            model_materials,
            preview_material,
            cancel_material_preview,
            atom_table,
            agent::chatgpt_login,
            agent::art_status,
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
                app.state::<Desktop>().materials.cancel(None);
                app.state::<Desktop>().analyzer.lock().unwrap().stop();
                app.state::<Desktop>().agent.shutdown();
                app.state::<Desktop>().runner.shutdown()
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webview_reload_keeps_an_idle_workspace_until_desktop_exit() -> Result<()> {
        let desktop = Desktop::default();
        assert!(desktop.active_workspace().is_none());

        let dir = tempfile::tempdir()?;
        std::fs::write(
            dir.path().join("Cargo.toml"),
            "[package]\nname = 'reload_test'\nversion = '0.1.0'\n[workspace]\n",
        )?;
        std::fs::create_dir(dir.path().join("src"))?;
        std::fs::write(dir.path().join("src/main.rs"), "fn main() {}")?;
        let project = Project::load(dir.path(), None)?;
        let root = project.root.clone();
        *desktop.project.lock().unwrap() = Some(Arc::new(project));
        assert!(desktop.project_at(root.join("other")).is_err());
        let (_, previous) = desktop.language_service(root.clone()).unwrap();
        desktop.reset_analyzer();
        let (_, next) = desktop.language_service(root).unwrap();
        assert!(!Arc::ptr_eq(&previous, &next));
        let active = desktop.active_workspace().unwrap();
        assert_eq!(active["project"]["name"], "reload_test");
        assert_eq!(active["tasks"], json!([]));
        assert_eq!(active["agentBusy"], false);
        assert!(Desktop::default().active_workspace().is_none());
        Ok(())
    }
}
