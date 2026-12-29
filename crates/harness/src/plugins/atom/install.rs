//! An explicit user action, never part of project discovery or plugin activation.
use crate::{
    branches,
    project::Project,
    workspace::{persist, resolve, snapshot},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use std::{
    env, fs,
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, InlineTable, Item, Table, value};

#[cfg(test)]
mod tests;

const DIRECTORY: &str = "plugins/atom";
const CRATES: &[&str] = &[
    "atom_ability",
    "atom_ability_core",
    "atom_ability_macros",
    "atom_data",
    "atom_data_macros",
    "atom_layertag",
];
const EXTRA: &[(&str, &str)] = &[
    (
        "src/atom_plugin.rs",
        include_str!("../../../templates/atom_plugin.rs"),
    ),
    (
        "assets/datatables/LayerTagConfig.json",
        include_str!("../../../templates/atom_assets/datatables/LayerTagConfig.json"),
    ),
    (
        "assets/data/ability_graphs/pulse.ability",
        include_str!("../../../templates/atom_assets/data/ability_graphs/pulse.ability"),
    ),
    (
        "assets/data/buffs/pulse.buff",
        include_str!("../../../templates/atom_assets/data/buffs/pulse.buff"),
    ),
];
const MAIN: &str = "src/main.rs";
const MANIFEST: &str = "Cargo.toml";

#[derive(Serialize)]
pub struct Status {
    state: &'static str,
    automatic: bool,
    message: String,
    source: Option<PathBuf>,
}

fn source() -> Option<PathBuf> {
    if let Some(root) = env::var_os("BEVY_HARNESS_ATOM_ROOT") {
        return Some(root.into());
    }
    #[cfg(debug_assertions)]
    return Some(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)?
            .join("atom"),
    );
    #[cfg(not(debug_assertions))]
    None
}

fn read(root: &Path, path: &str) -> Result<String> {
    snapshot(&resolve(root, path)?)?.with_context(|| format!("未找到 {path}"))
}

// Only the two original entry points can be rewritten. Preserve BOM and line endings.
fn register(main: &str) -> Option<String> {
    let plain = main.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let templates = [
        include_str!("../../../templates/game_2d.rs"),
        include_str!("../../../templates/game_3d.rs"),
    ];
    if !templates
        .iter()
        .any(|src| plain == src.replace("\r\n", "\n"))
    {
        return None;
    }
    let nl = if main.contains("\r\n") { "\r\n" } else { "\n" };
    let entry = main.replacen(
        "fn main()",
        &format!("mod atom_plugin;{nl}{nl}fn main()"),
        1,
    );
    let plugins = ".add_plugins((atom_plugin::AtomPlugin, atom_plugin::pulse_demo::<Player>))";
    Some(entry.replacen(
        ".add_plugins(DefaultPlugins)",
        &format!(".add_plugins(DefaultPlugins){nl}        {plugins}"),
        1,
    ))
}

fn dependency(path: &str) -> InlineTable {
    let mut dep = InlineTable::new();
    dep.insert("path", path.into());
    dep
}

// Every runtime crate inherits the same checkout. Keep the game's features and comments.
fn game_manifest(mut doc: DocumentMut, before: &str) -> Result<String> {
    let deps = doc
        .get_mut("dependencies")
        .and_then(Item::as_table_mut)
        .context("需要在根包 [dependencies] 中声明 bevy.path")?;
    for name in CRATES {
        ensure!(!deps.contains_key(name), "已有 {name} 依赖，请检查现有接入");
    }
    let engine = deps.get_mut("bevy").context("游戏需直接声明 bevy.path")?;
    let bevy = engine.as_table_like().context("游戏需直接依赖本地 Bevy")?;
    ensure!(
        bevy.get("path").and_then(Item::as_str).is_some()
            && bevy
                .iter()
                .all(|(k, _)| matches!(k, "path" | "features" | "default-features")),
        "请使用仅指定本地路径和特性的 Bevy 依赖"
    );
    let mut inherited = InlineTable::new();
    inherited.insert("workspace", true.into());
    let engine = std::mem::replace(engine, value(inherited));
    for name in ["atom_ability", "atom_data"] {
        deps.insert(name, value(dependency(&format!("{DIRECTORY}/{name}"))));
    }
    if let Some(json) = deps.get("serde_json") {
        ensure!(
            json.get("optional").and_then(Item::as_bool) != Some(true),
            "serde_json 不能是可选依赖"
        );
    } else {
        deps.insert("serde_json", value("1"));
    }
    let workspace = doc
        .entry("workspace")
        .or_insert(Item::Table(Table::new()))
        .as_table_mut()
        .context("不支持内联 workspace 表")?;
    let common = workspace
        .entry("dependencies")
        .or_insert(Item::Table(Table::new()))
        .as_table_mut()
        .context("不支持内联工作区依赖")?;
    ensure!(
        !common.contains_key("bevy"),
        "工作区已单独指定 Bevy，请先核对引擎依赖"
    );
    common.insert("bevy", engine);
    let mut text = doc.to_string();
    if before.contains("\r\n") {
        text = text.replace('\n', "\r\n");
    }
    Ok(text)
}

struct Plan {
    status: Status,
    manifest: String,
    after: String,
    main: String,
    registered: Option<String>,
}

fn inspect(project: &Project, key: &str, atom: Option<PathBuf>) -> Result<Plan> {
    let target = project.target(key)?;
    let root = &project.root;
    let manifest = read(root, MANIFEST)?;
    let doc = manifest.parse::<DocumentMut>()?;
    ensure!(
        target.package_dir == *root
            && target.kind == "bin"
            && target.path == Path::new(MAIN)
            && doc
                .get("package")
                .and_then(|p| p.get("name"))
                .and_then(Item::as_str)
                == Some(&target.package)
            && target.package != "bevy",
        "接入游戏时，请选择工作区根包的 src/main.rs 程序目标。"
    );
    let main = read(root, MAIN)?;
    let deps = doc.get("dependencies");
    if ["atom_ability", "atom_data"]
        .iter()
        .all(|k| deps.is_some_and(|d| d.get(k).is_some()))
    {
        let managed = deps
            .and_then(|d| d.get("atom_ability"))
            .and_then(|a| a.get("path"))
            .and_then(Item::as_str)
            == Some("plugins/atom/atom_ability")
            && resolve(root, "src/atom_plugin.rs")?.is_file();
        return Ok(Plan {
            status: Status {
                state: "installed",
                automatic: managed && main.contains("atom_plugin::pulse_demo::<Player>"),
                message: "游戏已声明 atom_ability 和 atom_data 依赖。".into(),
                source: managed.then(|| root.join(DIRECTORY)),
            },
            manifest,
            after: String::new(),
            main,
            registered: None,
        });
    }
    ensure!(
        target.harness.is_some(),
        "接入需要带 bevy_harness 特性的本地引擎。"
    );
    let after = game_manifest(doc, &manifest)?;
    for path in [DIRECTORY, "src/atom_plugin/mod.rs"]
        .into_iter()
        .chain(EXTRA.iter().map(|e| e.0))
    {
        ensure!(
            !resolve(root, path)?.try_exists()?,
            "{path} 已存在，无法接入，已保留原文件。"
        );
    }
    let source = atom
        .filter(|p| {
            p.is_absolute()
                && CRATES
                    .iter()
                    .all(|name| p.join(format!("crates/{name}/src/lib.rs")).is_file())
        })
        .context("找不到完整的 ATOM 源码。请设置 BEVY_HARNESS_ATOM_ROOT 后重新启动工作台。")?;
    let registered = register(&main);
    Ok(Plan {
        status: Status {
            state: "available",
            automatic: registered.is_some(),
            message: "可将 ATOM 技能和数据表一起接入当前游戏。".into(),
            source: Some(source),
        },
        manifest,
        after,
        main,
        registered,
    })
}

pub fn status(project: &Project, key: &str) -> Status {
    match inspect(project, key, source()) {
        Ok(plan) => plan.status,
        Err(e) => Status {
            state: "unavailable",
            automatic: false,
            message: e.to_string(),
            source: None,
        },
    }
}

// Use a fixed dependency set. Never carry over ATOM's other engine, build scripts,
// submodules, examples, per-machine configuration or development dependencies.
fn runtime_manifest(name: &str) -> String {
    let deps = match name {
        "atom_ability" => {
            r#"atom_ability_core = { path = "../atom_ability_core", features = ["bevy"] }
atom_ability_macros = { path = "../atom_ability_macros" }
atom_data = { path = "../atom_data" }
atom_layertag = { path = "../atom_layertag" }
bevy = { workspace = true, features = ["std", "bevy_asset", "bevy_scene", "bevy_log", "serialize", "keyboard"] }
once_cell = "1.20"
paste = "1"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
uuid = "1.24""#
        }
        "atom_ability_core" => {
            r#"bevy = { workspace = true, optional = true }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
smallvec = "1.13""#
        }
        "atom_data" => {
            r#"atom_data_macros = { path = "../atom_data_macros" }
bevy.workspace = true
serde = { version = "1", features = ["derive"] }"#
        }
        "atom_layertag" => "bevy.workspace = true",
        "atom_data_macros" | "atom_ability_macros" => {
            r#"proc-macro2 = "1"
quote = "1"
syn = { version = "2", features = ["full", "extra-traits"] }"#
        }
        _ => unreachable!(),
    };
    let proc_macro = name.ends_with("_macros");
    format!(
        r#"[package]
name = "{name}"
version = "0.1.0"
edition = "2024"
publish = false
license = "MIT OR Apache-2.0"
build = false

[lib]
proc-macro = {proc_macro}
doctest = false

[dependencies]
{deps}
"#
    )
}

struct Change {
    path: String,
    before: Option<String>,
    after: String,
}

fn sources(atom: &Path) -> Result<Vec<Change>> {
    let mut files = Vec::new();
    let mut total = 0;
    let mut entries = 0;
    for name in CRATES {
        let krate = format!("crates/{name}");
        let manifest = read(atom, &format!("{krate}/Cargo.toml"))?.parse::<DocumentMut>()?;
        ensure!(
            manifest
                .get("package")
                .and_then(|p| p.get("name"))
                .and_then(Item::as_str)
                == Some(*name),
            "ATOM 包名不匹配 · {name}"
        );
        files.push(Change {
            path: format!("{DIRECTORY}/{name}/Cargo.toml"),
            before: None,
            after: runtime_manifest(name),
        });
        let mut dirs = vec![("src".to_string(), &["rs"][..])];
        // The skill crate runs round-trip tests against its own bundled scripts.
        // Keep these fixtures in the library, separate from the game's active assets.
        const ASSETS: &[(&str, &str, &[&str])] = &[
            ("atom_ability", "assets/data/ability_graphs", &["ability"]),
            ("atom_ability", "assets/data/buffs", &["buff"]),
            ("atom_data", "assets/datatables", &["json", "toml", "ron"]),
        ];
        for &(owner, dir, extensions) in ASSETS {
            if *name == owner && resolve(atom, &format!("{krate}/{dir}"))?.is_dir() {
                dirs.push((dir.to_string(), extensions));
            }
        }
        while let Some((dir, extensions)) = dirs.pop() {
            for entry in fs::read_dir(resolve(atom, &format!("{krate}/{dir}"))?)? {
                entries += 1;
                ensure!(entries <= 2048, "ATOM 源码目录条目过多");
                let file = entry?
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("ATOM 源码路径需要 UTF-8 编码"))?;
                if file.starts_with('.') || matches!(file.as_str(), "target" | "node_modules") {
                    continue;
                }
                let relative = format!("{dir}/{file}");
                let from = resolve(atom, &format!("{krate}/{relative}"))?;
                if from.is_dir() {
                    dirs.push((relative, extensions));
                } else if from
                    .extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|ext| extensions.contains(&ext))
                {
                    let after = if dir.starts_with("assets/") {
                        String::from_utf8(crate::assets::read_file(
                            atom,
                            Path::new(&krate),
                            &relative,
                        )?)?
                    } else {
                        snapshot(&from)?.context("ATOM 源文件已移除")?
                    };
                    total += after.len();
                    ensure!(total <= 16 * 1024 * 1024, "ATOM 源码超过 16 MiB");
                    files.push(Change {
                        path: format!("{DIRECTORY}/{name}/{relative}"),
                        before: None,
                        after,
                    });
                }
            }
        }
    }
    Ok(files)
}

pub fn install(project: &Project, key: &str, automatic: bool) -> Result<Project> {
    let _lease = branches::edit_lease(&project.root)?;
    apply(project, inspect(project, key, source())?, automatic)
}

fn apply(project: &Project, plan: Plan, automatic: bool) -> Result<Project> {
    ensure!(
        plan.status.state == "available" && plan.status.automatic == automatic,
        "接入条件已改变，请重新检查项目"
    );
    let mut changes = sources(plan.status.source.as_deref().context("未找到 ATOM 源码")?)?;
    changes.extend(EXTRA.iter().map(|&(path, text)| Change {
        path: path.into(),
        before: None,
        after: text.into(),
    }));
    if let Some(after) = plan.registered {
        changes.push(Change {
            path: MAIN.into(),
            before: Some(plan.main),
            after,
        });
    }
    changes.push(Change {
        path: MANIFEST.into(),
        before: Some(plan.manifest),
        after: plan.after,
    });
    publish(project, &changes)
}

fn publish(project: &Project, changes: &[Change]) -> Result<Project> {
    let root = &project.root;
    let mut written = 0;
    let mut created = Vec::new();
    let result = (|| {
        // Reserve this directory exclusively, even if it appeared while reading ATOM.
        let destination = resolve(root, DIRECTORY)?;
        let parent = destination.parent().context("缺少插件目录")?;
        if !parent.try_exists()? {
            fs::create_dir(parent)?;
            created.push(parent.to_owned());
        }
        fs::create_dir(&destination).context("无法新建 plugins/atom 目录")?;
        created.push(destination);
        for file in changes {
            let path = resolve(root, &file.path)?;
            let mut dirs = Vec::new();
            for parent in path.ancestors().skip(1) {
                if parent.try_exists()? {
                    break;
                }
                dirs.push(parent.to_owned());
            }
            for dir in dirs.into_iter().rev() {
                fs::create_dir(&dir)?;
                created.push(dir);
            }
            persist(&path, file.before.as_deref(), &file.after)
                .with_context(|| format!("无法写入 {}", file.path))?;
            written += 1;
        }
        let next = Project::load(root, Some(project.toolchain))?;
        ensure!(
            next.root == *root
                && CRATES
                    .iter()
                    .filter(|k| !k.ends_with("_macros"))
                    .all(|k| next
                        .targets
                        .iter()
                        .any(|t| t.package == *k && t.package_dir == root.join(DIRECTORY).join(k))),
            "接入后 Cargo 未能识别本地 ATOM 包"
        );
        Ok(next)
    })();
    if let Err(error) = result {
        // Never remove a pre-existing directory or discard concurrent edits.
        let mut conflicts = Vec::new();
        for file in changes[..written].iter().rev() {
            let undo = || -> Result<()> {
                let path = resolve(root, &file.path)?;
                if let Some(before) = &file.before {
                    persist(&path, Some(&file.after), before)?;
                } else {
                    ensure!(fs::read_to_string(&path)? == file.after, "文件已变化");
                    fs::remove_file(path)?;
                }
                Ok(())
            };
            if undo().is_err() {
                conflicts.push(file.path.as_str());
            }
        }
        for dir in created.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
        if !conflicts.is_empty() {
            bail!(
                "{error:#}，回滚时保留了已变化的文件 · {}",
                conflicts.join("、")
            )
        }
        return Err(error.context("未能接入 ATOM，已回滚"));
    }
    result
}
