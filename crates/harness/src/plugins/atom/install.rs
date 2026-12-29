//! 在工作台确认后才写入。预览、MCP 和实际安装共用一份计划。
use crate::{
    branches,
    project::Project,
    workspace::{persist, resolve, snapshot},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    env, fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, InlineTable, Item, Table, value};

mod catalog;
use catalog::{Catalog, Plugin};
#[cfg(test)]
mod tests;

const DIRECTORY: &str = "plugins/atom";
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

#[derive(Serialize, Default)]
pub struct Status {
    state: &'static str,
    automatic: bool,
    message: String,
    source: Option<PathBuf>,
    version: String,
    entry: String,
    requires: Vec<String>,
    crates: Vec<String>,
    files: Vec<String>,
    token: String,
}

fn source() -> Option<PathBuf> {
    if let Some(root) = super::AGENT_SOURCE.get() {
        return Some(root.clone());
    }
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

const GAME_2D: &str = include_str!("../../../templates/game_2d.rs");
const GAME_3D: &str = include_str!("../../../templates/game_3d.rs");
const TERRAIN: &str = include_str!("../../../templates/game_terrain.rs");

/// 只识别原版模板和工作台自己生成的组合。自定义源码一律交给用户手动注册。
fn template(base: &str, data: bool, ability: bool) -> String {
    let plain = base.replace("\r\n", "\n");
    if ability {
        plain.replacen("fn main()", "mod atom_plugin;\n\nfn main()", 1).replacen(
            ".add_plugins(DefaultPlugins)",
            ".add_plugins(DefaultPlugins)\n        .add_plugins((atom_plugin::AtomPlugin, atom_plugin::pulse_demo::<Player>))", 1,
        )
    } else if data {
        plain.replacen(
            ".add_plugins(DefaultPlugins)",
            ".add_plugins(DefaultPlugins)\n        .add_plugins(atom_data::DataRegistryPlugin)",
            1,
        )
    } else {
        plain
    }
}

fn register(main: &str, deps: &Table, plugin: &str) -> Result<Option<String>> {
    let plain = main.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let data = deps.contains_key("atom_data");
    let ability = deps.contains_key("atom_ability");
    for base in [GAME_2D, GAME_3D, TERRAIN] {
        if template(base, data, ability) != plain {
            continue;
        }
        ensure!(
            base != GAME_2D || plugin != "terrain",
            "体素地形需要 3D 游戏，请选择 3D 模板"
        );
        let next = if plugin == "terrain" { TERRAIN } else { base };
        let mut text = template(
            next,
            data || plugin == "data",
            ability || plugin == "ability",
        );
        if main.starts_with('\u{feff}') {
            text.insert(0, '\u{feff}');
        }
        if main.contains("\r\n") {
            text = text.replace('\n', "\r\n");
        }
        return Ok(Some(text));
    }
    Ok(None)
}

fn dependency(path: &str) -> InlineTable {
    let mut dep = InlineTable::new();
    dep.insert("path", path.into());
    dep
}

fn game_manifest(mut doc: DocumentMut, before: &str, selected: &[&Plugin]) -> Result<String> {
    let deps = doc
        .get_mut("dependencies")
        .and_then(Item::as_table_mut)
        .context("游戏需直接依赖本地 Bevy")?;
    let engine = deps.get_mut("bevy").context("缺少 Bevy 游戏依赖")?;
    let inherited = engine.get("workspace").and_then(Item::as_bool) == Some(true);
    let original = if inherited {
        ensure!(
            engine
                .as_table_like()
                .is_some_and(|t| t.iter().all(|(k, _)| matches!(k, "workspace" | "features"))),
            "请检查游戏的 Bevy 继承配置"
        );
        None
    } else {
        let mut inherit = InlineTable::new();
        inherit.insert("workspace", true.into());
        Some(std::mem::replace(engine, value(inherit)))
    };
    for plugin in selected {
        let name = &plugin.crates[0];
        deps.insert(name, value(dependency(&format!("{DIRECTORY}/{name}"))));
        if name == "atom_ability" {
            if let Some(json) = deps.get("serde_json") {
                ensure!(
                    json.get("optional").and_then(Item::as_bool) != Some(true)
                        && json
                            .get("package")
                            .is_none_or(|p| p.as_str() == Some("serde_json")),
                    "请使用非可选的 serde_json 依赖"
                );
            } else {
                deps.insert("serde_json", value("1"));
            }
        }
    }
    let common = doc
        .entry("workspace")
        .or_insert(Item::Table(Table::new()))
        .as_table_mut()
        .context("不支持内联 workspace 表")?
        .entry("dependencies")
        .or_insert(Item::Table(Table::new()))
        .as_table_mut()
        .context("不支持内联工作区依赖")?;
    if let Some(engine) = original {
        ensure!(
            !common.contains_key("bevy"),
            "工作区已单独指定 Bevy，请先核对引擎依赖"
        );
        common.insert("bevy", engine);
    }
    let bevy = common
        .get("bevy")
        .and_then(Item::as_table_like)
        .context("缺少共享的 Bevy 依赖")?;
    ensure!(
        bevy.get("path").and_then(Item::as_str).is_some()
            && bevy
                .iter()
                .all(|(k, _)| matches!(k, "path" | "features" | "default-features")),
        "请使用仅指定本地路径和特性的 Bevy 依赖"
    );
    let mut text = doc.to_string();
    if before.contains("\r\n") {
        text = text.replace('\n', "\r\n");
    }
    Ok(text)
}

#[derive(Hash)]
struct Change {
    path: String,
    before: Option<String>,
    after: String,
}

impl Change {
    fn new(path: String, after: String) -> Self {
        Self {
            path,
            before: None,
            after,
        }
    }
}

struct Plan {
    status: Status,
    changes: Vec<Change>,
    fresh: bool,
}

fn installed_version(root: &Path, name: &str) -> Result<String> {
    let dir = format!("{DIRECTORY}/{name}");
    let local: toml::Table = toml::from_str(&read(root, &format!("{dir}/{MANIFEST}"))?)?;
    let pkg = local.get("package").context("缺少已安装包信息")?;
    ensure!(
        pkg.get("name").and_then(toml::Value::as_str) == Some(name)
            && resolve(root, &format!("{dir}/src/lib.rs"))?.is_file(),
        "已接入的依赖不完整 · {name}"
    );
    Ok(pkg
        .get("version")
        .and_then(toml::Value::as_str)
        .context("缺少已安装版本")?
        .to_owned())
}

fn check_local(root: &Path, deps: &Table, plugin: &Plugin) -> Result<()> {
    let name = &plugin.crates[0];
    let existing = deps
        .get(name)
        .with_context(|| format!("游戏缺少直接依赖 · {name}"))?;
    ensure!(
        existing.get("path").and_then(Item::as_str) == Some(&format!("{DIRECTORY}/{name}"))
            && existing.get("optional").and_then(Item::as_bool) != Some(true)
            && existing
                .get("package")
                .is_none_or(|p| p.as_str() == Some(name)),
        "已声明其他来源的 {name}，请先核对依赖"
    );
    for dep in &plugin.crates {
        ensure!(
            installed_version(root, dep)? == plugin.version,
            "已接入的依赖版本不一致 · {dep}"
        );
    }
    Ok(())
}

fn inspect(project: &Project, key: &str, id: &str, atom: Option<PathBuf>) -> Result<Plan> {
    ensure!(
        matches!(id, "ability" | "data" | "terrain"),
        "未知 ATOM 插件"
    );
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
    let deps = doc
        .get("dependencies")
        .and_then(Item::as_table)
        .context("缺少游戏依赖")?;
    let package = format!("atom_{id}");
    let directory = resolve(root, DIRECTORY)?;
    if let Some(dep) = deps.get(&package) {
        let managed =
            dep.get("path").and_then(Item::as_str) == Some(&format!("{DIRECTORY}/{package}"));
        let mut status = Status {
            state: "installed",
            message: format!("游戏已声明 {package} 依赖。"),
            ..Default::default()
        };
        if managed {
            status.version = installed_version(root, &package)?;
            status.source = Some(root.join(DIRECTORY));
            status.automatic = match id {
                "ability" => main.contains("atom_plugin::pulse_demo::<Player>"),
                "data" => {
                    main.contains("atom_data::DataRegistryPlugin")
                        || main.contains("atom_plugin::AtomPlugin")
                }
                _ => main.contains("ResidentTerrainPlugin"),
            };
            // 脱离 ATOM 源目录后，仍能检查模板直接使用的依赖及示例文件。
            if id == "ability" && status.automatic {
                for name in ["atom_data", "serde_json"] {
                    ensure!(
                        deps.get(name)
                            .is_some_and(
                                |dep| dep.get("optional").and_then(Item::as_bool) != Some(true)
                            ),
                        "技能示例缺少直接依赖 · {name}"
                    );
                }
                for (file, _) in EXTRA {
                    ensure!(resolve(root, file)?.is_file(), "技能示例缺少文件 · {file}");
                }
            }
            if let Some(source) = atom.as_ref()
                && let Ok(cat) = Catalog::load(source)
                && let Some(plugin) = cat.plugins.get(id)
            {
                status.entry.clone_from(&plugin.entry);
                status.requires.clone_from(&plugin.requires);
                if plugin.version == status.version {
                    for part in cat.ordered(id)? {
                        check_local(root, deps, part)?;
                    }
                } else {
                    status.message = format!(
                        "已接入 {package}。本地源版本为 {}，保留游戏现有版本。",
                        plugin.version
                    );
                }
            }
        }
        return Ok(Plan {
            status,
            changes: vec![],
            fresh: false,
        });
    }

    ensure!(
        target.harness.is_some(),
        "接入需要带 bevy_harness 特性的本地引擎。"
    );
    let registered = register(&main, deps, id)?;
    let atom = atom
        .filter(|p| p.is_absolute())
        .context("请设置 BEVY_HARNESS_ATOM_ROOT 指向 ATOM 根目录")?;
    let catalog = Catalog::load(&atom)?;
    let all = catalog.ordered(id)?;
    let plugin = &catalog.plugins[id];
    let mut selected = vec![];
    let mut available = BTreeSet::new();
    let mut crates = vec![];
    for part in all {
        let name = &part.crates[0];
        available.extend(part.crates.iter().map(String::as_str));
        if deps.contains_key(name) {
            check_local(root, deps, part)?;
            continue;
        }
        for dep in &part.crates {
            ensure!(
                !deps.contains_key(dep)
                    && !resolve(root, &format!("{DIRECTORY}/{dep}"))?.try_exists()?,
                "{dep} 已存在，已保留原文件"
            );
            crates.push(dep.clone());
        }
        selected.push(part);
    }
    let after = game_manifest(doc, &manifest, &selected)?;
    let mut changes = catalog::sources(&atom, &selected, &available)?;
    let mut files = vec![];
    if id == "ability" {
        for path in std::iter::once("src/atom_plugin/mod.rs").chain(EXTRA.iter().map(|e| e.0)) {
            ensure!(
                !resolve(root, path)?.try_exists()?,
                "{path} 已存在，无法接入，已保留原文件。"
            );
        }
        for (path, text) in EXTRA {
            files.push((*path).to_owned());
            changes.push(Change::new((*path).to_owned(), (*text).to_owned()));
        }
    }
    let automatic = registered.is_some();
    let mut hasher = DefaultHasher::new();
    main.hash(&mut hasher);
    if let Some(after) = registered {
        files.push(MAIN.into());
        changes.push(Change {
            path: MAIN.into(),
            before: Some(main),
            after,
        });
    }
    files.push(MANIFEST.into());
    changes.push(Change {
        path: MANIFEST.into(),
        before: Some(manifest),
        after,
    });
    let fresh = !directory.try_exists()?;
    // 预览标识只用来识别过期的计划。写入时仍检查路径、旧内容和工作区锁。
    (
        root,
        key,
        id,
        &atom,
        &changes,
        fresh,
        &plugin.entry,
        &plugin.requires,
    )
        .hash(&mut hasher);
    let status = Status {
        state: "available",
        automatic,
        message: format!("可以接入 {package}，将新增 {} 个库。", crates.len()),
        source: Some(atom),
        version: plugin.version.clone(),
        entry: plugin.entry.clone(),
        requires: plugin.requires.clone(),
        crates,
        files,
        token: format!("{:016x}", hasher.finish()),
    };
    Ok(Plan {
        status,
        changes,
        fresh,
    })
}

pub fn status(project: &Project, key: &str, id: &str) -> Status {
    match inspect(project, key, id, source()) {
        Ok(plan) => plan.status,
        Err(e) => Status {
            state: "unavailable",
            message: e.to_string(),
            ..Default::default()
        },
    }
}

pub fn install(
    project: &Project,
    key: &str,
    id: &str,
    automatic: bool,
    token: &str,
) -> Result<Project> {
    let _lease = branches::edit_lease(&project.root)?;
    let plan = inspect(project, key, id, source())?;
    ensure!(
        plan.status.token == token,
        "接入计划已变化，请重新检查并确认。"
    );
    apply(project, plan, automatic)
}

fn apply(project: &Project, plan: Plan, automatic: bool) -> Result<Project> {
    ensure!(
        plan.status.state == "available" && plan.status.automatic == automatic,
        "接入条件已改变，请重新检查项目"
    );
    let Plan {
        status,
        changes,
        fresh,
    } = plan;
    let changes = &changes;
    let root = &project.root;
    let mut written = 0;
    let mut created = Vec::new();
    let result = (|| {
        // 首次安装独占总目录，增量安装独占本次新增包的目录。
        let destination = resolve(root, DIRECTORY)?;
        let parent = destination.parent().context("缺少插件目录")?;
        if !parent.try_exists()? {
            fs::create_dir(parent)?;
            created.push(parent.to_owned());
        }
        if fresh {
            fs::create_dir(&destination).context("无法新建 plugins/atom 目录")?;
            created.push(destination);
        }
        for name in &status.crates {
            let dir = resolve(root, &format!("{DIRECTORY}/{name}"))?;
            fs::create_dir(&dir).with_context(|| format!("无法新建 {name} 目录"))?;
            created.push(dir);
        }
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
                && status
                    .crates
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
        // 回滚只处理本次创建的目录和未被并发修改的文件。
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
