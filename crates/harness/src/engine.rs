//! Resolve the shared or project checkout without accepting a remote or path from the UI.
use crate::project::{Project, command};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, Formatted, Item, Value};

pub const PROJECT_ENGINE: &str = ".bevy-harness/bevy";

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EngineMode {
    #[default]
    Shared,
    Project,
}

#[derive(Clone, Debug)]
pub struct Engine {
    pub path: PathBuf,
    pub development: bool,
}

#[derive(Serialize)]
pub struct EngineStatus {
    pub path: PathBuf,
    pub development: bool,
    pub ready: bool,
}

impl Engine {
    pub fn shared(harness_root: &Path) -> Self {
        Self {
            path: harness_root
                .join("engines")
                .join(ENGINE_BRANCH)
                .join("bevy"),
            development: false,
        }
    }

    fn project(root: &Path) -> Self {
        Self {
            path: root.join(".bevy-harness").join("bevy"),
            development: false,
        }
    }

    pub fn status(&self) -> EngineStatus {
        EngineStatus {
            path: self.path.clone(),
            development: self.development,
            ready: if self.development {
                self.path.join("Cargo.toml").is_file()
            } else {
                is_harness_checkout(&self.path)
            },
        }
    }

    pub fn prepare(&self) -> Result<()> {
        if self.status().ready {
            return Ok(());
        }
        ensure!(!self.development, "未找到联调用的 Bevy 源码");
        let parent = self.path.parent().context("无法确定引擎位置")?;
        fs::create_dir_all(parent).with_context(|| {
            format!(
                "无法创建引擎目录，请检查写入权限或切换位置。{}",
                parent.display()
            )
        })?;
        download_engine(parent)?;
        Ok(())
    }

    pub(crate) fn for_game(&self, root: &Path, mode: EngineMode) -> Result<String> {
        let engine = match mode {
            EngineMode::Shared => self.clone(),
            EngineMode::Project => {
                let private = Self::project(root);
                let parent = private.path.parent().unwrap();
                ensure!(
                    !parent.is_symlink() && !private.path.is_symlink(),
                    "项目引擎目录不能是符号链接"
                );
                fs::create_dir_all(parent).context("无法创建项目引擎目录")?;
                // Keep the nested checkout out of Git without editing a game's own ignore rules.
                match fs::File::create_new(parent.join(".gitignore")) {
                    Ok(mut file) => file.write_all(b"/bevy/\n/.gitignore\n")?,
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                    Err(e) => return Err(e.into()),
                }
                private
            }
        };
        engine.prepare()?;
        let text = fs::read_to_string(engine.path.join("Cargo.toml"))
            .context("未找到 Bevy 的 Cargo.toml")?;
        let manifest =
            toml::from_str::<toml::Table>(&text).context("无法读取 Bevy 的 Cargo.toml")?;
        ensure!(
            manifest
                .get("package")
                .and_then(|p| p.get("name"))
                .and_then(toml::Value::as_str)
                == Some("bevy")
                && manifest
                    .get("features")
                    .and_then(|f| f.get("bevy_harness"))
                    .is_some(),
            "引擎目录缺少 Bevy 包或 bevy_harness 特性"
        );
        dependency_path(root, &engine.path)
    }
}

const ENGINE_URL: &str = "https://github.com/qiboda/bevy.git";
const ENGINE_BRANCH: &str = "harness";

fn is_harness_checkout(dir: &Path) -> bool {
    let matches = |args: &[&str], expected: &str| {
        command("git", dir).args(args).output().is_ok_and(|o| {
            o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == expected
        })
    };
    dir.join("Cargo.toml").is_file()
        && dir.join(".git").is_dir()
        && matches(
            &["config", "--local", "--get", "remote.origin.url"],
            ENGINE_URL,
        )
        && matches(&["branch", "--show-current"], ENGINE_BRANCH)
}

fn download_engine(parent: &Path) -> Result<PathBuf> {
    ensure!(
        parent.is_absolute() && parent.is_dir(),
        "请选择已存在的存放目录"
    );
    let dest = parent.join("bevy");
    ensure!(
        !dest.try_exists()?,
        "引擎目录已有内容，无法确认为 qiboda/bevy 的 harness 分支。请检查 {}",
        dest.display()
    );
    let temp = tempfile::Builder::new()
        .prefix(".bevy-download-")
        .tempdir_in(parent)
        .context("无法创建临时下载目录")?;
    let result = command("git", temp.path())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .args([
            "-c",
            "http.lowSpeedLimit=1024",
            "-c",
            "http.lowSpeedTime=90",
            "clone",
            "--depth=1",
            "--single-branch",
            "--branch",
            ENGINE_BRANCH,
            ENGINE_URL,
            ".",
        ])
        .output()
        .context("无法启动 Git，请先安装 Git 并检查 PATH")?;
    ensure!(
        result.status.success(),
        "下载失败，请检查 GitHub 连接后重试。\n{}",
        String::from_utf8_lossy(&result.stderr).trim()
    );
    ensure!(
        is_harness_checkout(temp.path())
            && Project::load(temp.path(), None)?
                .targets
                .iter()
                .any(|t| t.package == "bevy" && t.harness.is_some()),
        "下载的引擎缺少 bevy_harness 特性"
    );
    ensure!(!dest.try_exists()?, "这里已有 bevy 目录，未覆盖原文件");
    fs::rename(temp.path(), &dest).context("无法保存引擎")?;
    Ok(dest)
}

// Relative paths keep a project-local checkout portable. Shared games on the
// same drive can also move together with the workbench without needing edits.
fn dependency_path(root: &Path, engine: &Path) -> Result<String> {
    ensure!(
        root.is_absolute() && engine.is_absolute(),
        "无法确定引擎的完整路径"
    );
    let mut up = PathBuf::new();
    let mut path = engine.to_owned();
    for ancestor in root.ancestors() {
        if let Ok(tail) = engine.strip_prefix(ancestor) {
            path = up.join(tail);
            break;
        }
        up.push("..");
    }
    Ok(path
        .to_str()
        .context("Bevy 路径不是有效的 UTF-8")?
        .replace('\\', "/"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineOptions {
    pub(crate) current: Option<EngineMode>,
    current_path: String,
    shared: EngineStatus,
    pub(crate) project: EngineStatus,
}

/// A failed Cargo scan may still have a repairable direct path dependency.
/// Only an explicit switch can write the manifest, including in this case.
#[derive(Clone)]
pub struct Game {
    root: PathBuf,
    name: Option<String>,
    toolchain: Option<crate::project::Toolchain>,
}

impl From<&Project> for Game {
    fn from(project: &Project) -> Self {
        Self {
            root: project.root.clone(),
            name: Some(project.name.clone()),
            toolchain: Some(project.toolchain),
        }
    }
}

impl Game {
    pub fn missing(root: PathBuf, toolchain: Option<crate::project::Toolchain>) -> Self {
        Self {
            root,
            name: None,
            toolchain,
        }
    }

    fn read_manifest(&self) -> Result<(String, DocumentMut)> {
        let file = self.root.join("Cargo.toml");
        ensure!(!file.is_symlink(), "无法自动修改符号链接指向的 Cargo.toml");
        let original = fs::read_to_string(&file)?;
        let doc = original.parse::<DocumentMut>()?;
        let package = doc
            .get("package")
            .and_then(|p| p.get("name"))
            .and_then(Item::as_str);
        ensure!(
            package.is_some()
                && self
                    .name
                    .as_deref()
                    .is_none_or(|name| package == Some(name))
                && package != Some("bevy"),
            "仅支持切换工作区根包的引擎。未修改 Cargo.toml。"
        );
        Ok((original, doc))
    }

    fn bevy_path<'a>(&self, doc: &'a mut DocumentMut) -> Result<&'a mut Formatted<String>> {
        const UNSUPPORTED: &str = "仅支持根包的 bevy.path 或 ATOM 游戏共用的 workspace.dependencies.bevy.path。未修改 Cargo.toml。";
        let deps = doc.get("dependencies").context(UNSUPPORTED)?;
        let bevy = deps.get("bevy").context(UNSUPPORTED)?;
        // 只有已知的 ATOM 布局才允许修改工作区共用的引擎路径。
        let source = if let Some(inherit) = bevy.get("workspace") {
            ensure!(
                inherit.as_bool() == Some(true)
                    && ["path", "git", "version", "package", "registry"]
                        .iter()
                        .all(|key| bevy.get(*key).is_none()),
                UNSUPPORTED
            );
            // 数据表和地形可单独安装，技能必须同时声明数据表。组合时逐一核对路径与包名。
            ensure!(
                deps.get("atom_data").is_some()
                    || (deps.get("atom_terrain").is_some() && deps.get("atom_ability").is_none()),
                UNSUPPORTED
            );
            let plugins: [(&str, &[&str]); 3] = [
                ("atom_ability", &["plugins/atom/atom_ability"]),
                ("atom_data", &["plugins/atom/atom_data"]),
                (
                    "atom_terrain",
                    &["plugins/atom/atom_terrain", "plugins/atom_terrain"],
                ),
            ];
            for (name, paths) in plugins {
                let Some(plugin) = deps.get(name) else {
                    continue;
                };
                ensure!(
                    plugin
                        .get("path")
                        .and_then(Item::as_str)
                        .is_some_and(|path| paths.contains(&path))
                        && plugin
                            .get("package")
                            .is_none_or(|p| p.as_str() == Some(name)),
                    UNSUPPORTED
                );
            }
            doc.get_mut("workspace").context(UNSUPPORTED)?
        } else {
            doc.as_item_mut()
        };
        let dep = source
            .get_mut("dependencies")
            .and_then(|d| d.get_mut("bevy"))
            .context(UNSUPPORTED)?;
        ensure!(
            dep.get("package")
                .is_none_or(|p| p.as_str() == Some("bevy"))
                && dep.get("workspace").is_none(),
            UNSUPPORTED
        );
        let Some(Value::String(path)) = dep.get_mut("path").and_then(Item::as_value_mut) else {
            anyhow::bail!(UNSUPPORTED);
        };
        if self.name.is_none() {
            ensure!(
                self.root.is_absolute()
                    && !self
                        .root
                        .join(path.value())
                        .join("Cargo.toml")
                        .try_exists()?,
                "当前路径已可用，请重新打开项目"
            );
        }
        Ok(path)
    }

    pub fn options(&self, shared: &Engine) -> Result<EngineOptions> {
        let (_, mut doc) = self.read_manifest()?;
        let path = self.bevy_path(&mut doc)?.value().as_str();
        let private = Engine::project(&self.root);
        let matches = |target: &Path| {
            let current = self.root.join(path);
            current == target
                || dependency_path(&self.root, target)
                    .is_ok_and(|s| Path::new(&s) == Path::new(path))
                || current
                    .canonicalize()
                    .is_ok_and(|p| target.canonicalize().is_ok_and(|t| t == p))
        };
        let current = if matches(&private.path) {
            Some(EngineMode::Project)
        } else if matches(&shared.path) {
            Some(EngineMode::Shared)
        } else {
            None
        };
        Ok(EngineOptions {
            current,
            current_path: path.to_owned(),
            shared: shared.status(),
            project: private.status(),
        })
    }
}

/// Prepare the new checkout before taking the desktop's active-project lock.
pub struct EngineSwitch {
    game: Game,
    before: String,
    after: String,
}

impl EngineSwitch {
    pub fn prepare(game: &Game, shared: &Engine, mode: EngineMode) -> Result<Self> {
        let (before, mut doc) = game.read_manifest()?;
        if mode == EngineMode::Project {
            // Otherwise Cargo tries to add Bevy's own workspace to the game's workspace.
            let workspace = doc
                .entry("workspace")
                .or_insert(Item::Table(toml_edit::Table::new()));
            let exclude = workspace
                .as_table_mut()
                .context("不支持内联 workspace 表")?
                .entry("exclude")
                .or_insert(toml_edit::value(toml_edit::Array::new()))
                .as_array_mut()
                .context("workspace.exclude 需要为数组")?;
            if !exclude
                .iter()
                .any(|v| matches!(v.as_str(), Some(".bevy-harness" | PROJECT_ENGINE)))
            {
                exclude.push(".bevy-harness");
            }
        }
        let old = game.bevy_path(&mut doc)?;
        let mut new = Formatted::new(shared.for_game(&game.root, mode)?);
        *new.decor_mut() = old.decor().clone();
        *old = new;
        let mut after = doc.to_string();
        if before.contains("\r\n") {
            after = after.replace('\n', "\r\n");
        }
        Ok(Self {
            game: game.clone(),
            before,
            after,
        })
    }

    pub fn apply(self) -> Result<Project> {
        let file = self.game.root.join("Cargo.toml");
        let replace = |expected: &str, text: &str| -> Result<()> {
            let mut tmp = tempfile::NamedTempFile::new_in(&self.game.root)?;
            tmp.write_all(text.as_bytes())?;
            tmp.as_file()
                .set_permissions(file.metadata()?.permissions())?;
            ensure!(
                !file.is_symlink() && fs::read_to_string(&file)? == expected,
                "Cargo.toml 已被其他程序修改，已保留现有内容。请重新扫描后重试。"
            );
            tmp.persist(&file).context("无法保存 Cargo.toml")?;
            Ok(())
        };
        let changed = self.before != self.after;
        if changed {
            replace(&self.before, &self.after)?;
        }
        let result = Project::load(&self.game.root, self.game.toolchain);
        if changed && result.is_err() {
            replace(&self.after, &self.before).context("验证失败，无法自动还原 Cargo.toml")?;
        }
        result.context("引擎切换验证失败")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scaffold::{Template, create_game};

    fn checkout(path: &Path) -> Result<()> {
        fs::create_dir_all(path.join("src"))?;
        fs::write(path.join("src/lib.rs"), "")?;
        fs::write(
            path.join("Cargo.toml"),
            "[package]\nname='bevy'\nversion='0.1.0'\n[workspace]\n[features]\nbevy_harness=[]\n",
        )?;
        for args in [
            vec!["init", "-b", ENGINE_BRANCH],
            vec!["remote", "add", "origin", ENGINE_URL],
        ] {
            ensure!(
                command("git", path).args(args).output()?.status.success(),
                "git fixture"
            );
        }
        Ok(())
    }

    #[test]
    fn two_games_share_by_default_and_one_can_switch_both_ways() -> Result<()> {
        let root = tempfile::tempdir()?;
        let shared = Engine::shared(&root.path().join("bevy-harness"));
        checkout(&shared.path)?;
        let games = root.path().join("demo games");
        fs::create_dir(&games)?;
        let first = create_game(
            &games,
            "sky",
            Template::Game2d,
            &shared,
            EngineMode::default(),
        )?;
        let second = create_game(
            &games,
            "stars",
            Template::Game3d,
            &shared,
            EngineMode::default(),
        )?;
        let second_file = second.join("Cargo.toml");
        let untouched = fs::read_to_string(&second_file)?;
        assert!(untouched.contains("../../bevy-harness/engines/harness/bevy"));
        assert!(!first.join(".bevy-harness").exists() && !second.join(".bevy-harness").exists());
        let path = first.join("Cargo.toml");
        // Exercise previous versions' manifests, preserving custom features, excludes and comments.
        let original = fs::read_to_string(&path)?
            .replace(r#"exclude = [".bevy-harness"]"#, r#"exclude = ["tools"]"#)
            .replace("bevy = { path", "bevy = { features = [], path")
            .replace("bevy\" }", "bevy\" } # my game")
            .replace('\n', "\r\n");
        fs::write(&path, &original)?;
        let project = Project::load(&first, None)?;
        assert_eq!(
            Game::from(&project).options(&shared)?.current,
            Some(EngineMode::Shared)
        );
        let private = Engine::project(&first);
        checkout(&private.path)?;
        let keep = private.path.join("my-changes");
        fs::write(&keep, "keep")?;
        for mode in [EngineMode::Project, EngineMode::Shared, EngineMode::Project] {
            let switched = EngineSwitch::prepare(&Game::from(&project), &shared, mode)?.apply()?;
            assert_eq!(switched.targets.len(), 1);
            assert!(switched.targets[0].harness.is_some());
            assert_eq!(Game::from(&switched).options(&shared)?.current, Some(mode));
            let manifest = fs::read_to_string(&path)?;
            assert!(manifest.contains("features = []") && manifest.contains("# my game\r\n"));
            assert!(manifest.contains("tools") && !manifest.contains("\r\r\n"));
            assert_eq!(fs::read_to_string(&keep)?, "keep");
            assert_eq!(fs::read_to_string(&second_file)?, untouched);
        }
        assert!(fs::read_to_string(path)?.contains(r#"path = ".bevy-harness/bevy""#));
        Ok(())
    }

    #[test]
    fn inherited_bevy_path_requires_a_supported_atom_plugin_combination() -> Result<()> {
        let game = Game {
            root: PathBuf::new(),
            name: Some("pulse".into()),
            toolchain: None,
        };
        let manifest = |plugins: &[&str]| {
            format!(
                "[workspace.dependencies]\nbevy = {{ path = '../bevy' }}\n[dependencies]\nbevy.workspace = true\n{}",
                plugins.join("\n")
            )
            .parse::<DocumentMut>()
        };
        const DATA: &str = "atom_data = { path = 'plugins/atom/atom_data' }";
        const ABILITY: &str = "atom_ability = { path = 'plugins/atom/atom_ability' }";
        const TERRAIN: &str = "atom_terrain = { path = 'plugins/atom/atom_terrain' }";
        const LEGACY: &str =
            "atom_terrain = { path = 'plugins/atom_terrain', package = 'atom_terrain' }";
        for plugins in [
            &[DATA][..],
            &[DATA, ABILITY],
            &[TERRAIN],
            &[LEGACY],
            &[DATA, TERRAIN],
            &[DATA, LEGACY],
            &[DATA, ABILITY, TERRAIN],
            &[DATA, ABILITY, LEGACY],
        ] {
            let mut doc = manifest(plugins)?;
            assert_eq!(game.bevy_path(&mut doc)?.value(), "../bevy");
        }
        for plugins in [
            &[][..],
            &[ABILITY],
            &[ABILITY, TERRAIN],
            &[DATA, "atom_terrain = { path = 'other/atom_terrain' }"],
            &[
                DATA,
                "atom_terrain = { path = 'plugins/atom_terrain', package = 'other' }",
            ],
            &[TERRAIN, "atom_data = '1'"],
            &[
                DATA,
                TERRAIN,
                "atom_ability = { path = 'other/atom_ability' }",
            ],
        ] {
            let mut doc = manifest(plugins)?;
            assert!(game.bevy_path(&mut doc).is_err(), "{plugins:?}");
        }
        Ok(())
    }

    #[test]
    fn atom_game_repairs_and_switches_only_the_inherited_bevy_path() -> Result<()> {
        let root = tempfile::tempdir()?;
        let shared = Engine::shared(root.path());
        checkout(&shared.path)?;
        let game = root.path().join("pulse");
        fs::create_dir_all(game.join("src"))?;
        fs::write(game.join("src/main.rs"), "fn main() {}")?;
        for name in ["atom_ability", "atom_data"] {
            let plugin = game.join("plugins/atom").join(name);
            fs::create_dir_all(plugin.join("src"))?;
            fs::write(plugin.join("src/lib.rs"), "")?;
            fs::write(
                plugin.join("Cargo.toml"),
                format!(
                    "[package]\nname='{name}'\nversion='0.1.0'\nedition='2024'\n[dependencies]\nbevy.workspace=true\n"
                ),
            )?;
        }
        let file = game.join("Cargo.toml");
        let original = r#"[package]
name = "pulse"
version = "0.1.0"
edition = "2024"

[workspace]
exclude = ["tools"] # keep this

[workspace.dependencies]
bevy = { features = [], path = "../missing/bevy" } # shared by the game and plugins

[dependencies]
bevy = { workspace = true } # keep inheritance
atom_ability = { path = "plugins/atom/atom_ability" }
atom_data = { path = "plugins/atom/atom_data" }
"#
        .replace('\n', "\r\n");
        let moved = Game::missing(game.clone(), None);
        // An unrelated workspace with its own shared dependency must remain untouched.
        for other in [
            original.replace("plugins/atom/atom_ability", "other/atom_ability"),
            original.replace("plugins/atom/atom_data", "other/atom_data"),
            original.replace("workspace = true", "version = '1'"),
            original.replace("features = []", "package = 'other'"),
        ] {
            fs::write(&file, &other)?;
            assert!(moved.options(&shared).is_err());
            assert!(EngineSwitch::prepare(&moved, &shared, EngineMode::Shared).is_err());
            assert_eq!(fs::read_to_string(&file)?, other);
        }
        fs::write(&file, &original)?;
        assert_eq!(moved.options(&shared)?.current_path, "../missing/bevy");
        assert_eq!(fs::read_to_string(&file)?, original);
        let project = EngineSwitch::prepare(&moved, &shared, EngineMode::Shared)?.apply()?;
        let repaired = original.replace("../missing/bevy", "../engines/harness/bevy");
        assert_eq!(fs::read_to_string(&file)?, repaired);
        assert!(moved.options(&shared).is_err());
        let loaded = Game::from(&project);
        assert_eq!(loaded.options(&shared)?.current, Some(EngineMode::Shared));
        checkout(&Engine::project(&game).path)?;
        for mode in [EngineMode::Project, EngineMode::Shared] {
            let switched = EngineSwitch::prepare(&loaded, &shared, mode)?.apply()?;
            assert_eq!(Game::from(&switched).options(&shared)?.current, Some(mode));
            assert_eq!(switched.targets.len(), 3);
            assert!(switched.targets.iter().all(|t| t.harness.is_some()));
            let path = if mode == EngineMode::Project {
                PROJECT_ENGINE
            } else {
                "../engines/harness/bevy"
            };
            let expected = original
                .replace("../missing/bevy", path)
                .replace(r#"["tools"]"#, r#"["tools", ".bevy-harness"]"#);
            assert_eq!(fs::read_to_string(&file)?, expected);
        }
        Ok(())
    }

    #[test]
    fn switching_preserves_user_changes_and_rejects_unmanaged_directories() -> Result<()> {
        let root = tempfile::tempdir()?;
        let shared = Engine::shared(root.path());
        checkout(&shared.path)?;
        let game = create_game(
            root.path(),
            "sky",
            Template::Game2d,
            &shared,
            EngineMode::Shared,
        )?;
        let p = Project::load(&game, None)?;
        let path = game.join("Cargo.toml");
        let private = Engine::project(&game);
        let original = fs::read_to_string(&path)?;
        fs::create_dir_all(&private.path)?;
        fs::write(private.path.join("keep"), "mine")?;
        assert!(EngineSwitch::prepare(&Game::from(&p), &shared, EngineMode::Project).is_err());
        assert_eq!(fs::read_to_string(private.path.join("keep"))?, "mine");
        assert_eq!(fs::read_to_string(&path)?, original);
        checkout(&private.path)?;
        let change = EngineSwitch::prepare(&Game::from(&p), &shared, EngineMode::Project)?;
        let updated = format!("{original}\n# external edit");
        fs::write(&path, &updated)?;
        assert!(change.apply().is_err());
        assert_eq!(fs::read_to_string(&path)?, updated);
        let invalid = EngineSwitch {
            game: Game::from(&p),
            before: updated.clone(),
            after: "broken = [".into(),
        };
        assert!(invalid.apply().is_err());
        assert_eq!(fs::read_to_string(&path)?, updated);
        fs::write(
            &path,
            "[workspace]\n[workspace.dependencies]\nbevy = {path='../bevy'}\n",
        )?;
        assert!(EngineSwitch::prepare(&Game::from(&p), &shared, EngineMode::Project).is_err());
        Ok(())
    }

    #[test]
    fn moved_games_can_repair_missing_paths_without_modifying_them_on_open() -> Result<()> {
        let root = tempfile::tempdir()?;
        let shared = Engine::shared(root.path());
        checkout(&shared.path)?;
        let game = create_game(
            root.path(),
            "lost",
            Template::Game2d,
            &shared,
            EngineMode::Shared,
        )?;
        let file = game.join("Cargo.toml");
        let before =
            fs::read_to_string(&file)?.replace("../engines/harness/bevy", "../missing/bevy");
        fs::write(&file, &before)?;
        let moved = Game::missing(game, None);
        assert!(moved.options(&shared)?.current.is_none());
        assert_eq!(fs::read_to_string(&file)?, before);
        let loaded = EngineSwitch::prepare(&moved, &shared, EngineMode::Shared)?.apply()?;
        assert!(loaded.targets[0].harness.is_some());
        assert!(moved.options(&shared).is_err());
        Ok(())
    }
}
