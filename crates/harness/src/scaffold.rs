//! Creation of standalone game projects. Never invoke cargo new in a parent workspace.
use crate::project::{Project, command};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Deserialize)]
pub enum Template {
    #[serde(rename = "2d")]
    Game2d,
    #[serde(rename = "3d")]
    Game3d,
}

const ENGINE_URL: &str = "https://github.com/qiboda/bevy.git";
const ENGINE_BRANCH: &str = "harness";

pub fn is_harness_checkout(dir: &Path) -> bool {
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

pub fn download_engine(parent: &Path) -> Result<PathBuf> {
    ensure!(
        parent.is_absolute() && parent.is_dir(),
        "请选择已存在的存放目录"
    );
    let dest = parent.join("bevy");
    ensure!(
        !dest.try_exists()?,
        "缓存目录已被占用，未覆盖已有内容。请检查 {}",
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

fn dependency(parent: &Path, dir: &Path) -> Result<String> {
    ensure!(dir.is_absolute(), "请选择本地 Bevy 源码目录");
    let text = fs::read_to_string(dir.join("Cargo.toml")).context("未找到 Bevy 的 Cargo.toml")?;
    let manifest = toml::from_str::<toml::Table>(&text).context("无法读取 Bevy 的 Cargo.toml")?;
    ensure!(
        manifest
            .get("package")
            .and_then(|pkg| pkg.get("name"))
            .and_then(toml::Value::as_str)
            == Some("bevy"),
        "引擎目录缺少 Bevy 包"
    );
    let path = match dir.strip_prefix(parent) {
        Ok(relative) => Path::new("..").join(relative),
        Err(_) => dir.to_owned(),
    };
    let value = path
        .to_str()
        .context("Bevy 路径不是有效的 UTF-8")?
        .replace('\\', "/");
    Ok(format!("{{ path = {} }}", toml::Value::String(value)))
}

pub fn create_game(
    parent: &Path,
    name: &str,
    template: Template,
    engine: &Path,
) -> Result<PathBuf> {
    ensure!(
        parent.is_absolute() && parent.is_dir(),
        "请选择已存在的项目存放目录"
    );
    ensure!(
        name.starts_with(|c: char| c.is_ascii_alphabetic())
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            && name.len() <= 64,
        "项目名须以英文字母开头，最多 64 个字符，只能包含英文字母、数字、连字符和下划线"
    );
    let lower = name.to_ascii_lowercase();
    ensure!(
        !matches!(
            lower.as_str(),
            "bevy"
                | "con"
                | "prn"
                | "aux"
                | "nul"
                | "test"
                | "build"
                | "deps"
                | "examples"
                | "incremental"
        ) && !matches!(
            lower.as_bytes(),
            [b'c', b'o', b'm', b'1'..=b'9'] | [b'l', b'p', b't', b'1'..=b'9']
        ),
        "该名称与引擎、构建产物或系统保留名冲突，请更换项目名"
    );
    let dest = parent.join(name);
    ensure!(
        !dest.try_exists()?,
        "项目目录已存在，请更换项目名或打开已有项目"
    );
    let bevy = dependency(parent, engine)?;
    let manifest = format!(
        r#"[package]
name = "{name}"
version = "0.1.0"
edition = "2024"

[workspace]

[dependencies]
bevy = {bevy}

[profile.dev]
debug = 0
"#
    );
    let source = match template {
        Template::Game2d => include_str!("../templates/game_2d.rs"),
        Template::Game3d => include_str!("../templates/game_3d.rs"),
    };

    // Stage next to the destination so relative path dependencies resolve identically.
    // Validate with offline Cargo metadata before making the project visible.
    let staged = tempfile::Builder::new()
        .prefix(".bevy-harness-")
        .tempdir_in(parent)
        .context("无法在所选目录创建项目")?;
    let dir = staged.path();
    fs::create_dir(dir.join("src"))?;
    fs::create_dir(dir.join("assets"))?;
    fs::write(dir.join("Cargo.toml"), manifest)?;
    fs::write(dir.join("src/main.rs"), source)?;
    fs::write(dir.join(".gitignore"), "/target/\n")?;
    Project::load(dir, None).context("无法验证新项目，请检查项目名和 Rust 工具链")?;
    ensure!(!dest.try_exists()?, "项目目录已存在，已取消创建");
    fs::rename(dir, &dest).context("无法保存项目，请检查目录权限和项目名")?;
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn creates_standalone_games_and_detects_local_harness() {
        let root = tempdir().unwrap();
        let parent = root.path();
        fs::write(parent.join("Cargo.toml"), "[workspace]\n").unwrap();
        let engine = parent.join("engine with space");
        fs::create_dir_all(engine.join("src")).unwrap();
        fs::write(engine.join("src/lib.rs"), "").unwrap();
        fs::write(
            engine.join("Cargo.toml"),
            "[package]\nname='bevy'\nversion='0.1.0'\n[features]\nbevy_harness=[]\n",
        )
        .unwrap();
        let game = create_game(parent, "first-game", Template::Game2d, &engine).unwrap();
        let project = Project::load(&game, None).unwrap();
        let t = project.target("first-game/bin/first-game").unwrap();
        assert_eq!(t.harness.as_deref(), Some("bevy/bevy_harness"));
        assert!(project.source(&t.key).unwrap().contains("Camera2d"));
        assert!(game.join("assets").is_dir());
        assert!(
            fs::read_to_string(game.join("Cargo.toml"))
                .unwrap()
                .contains("../engine with space")
        );
        let game = create_game(parent, "scene_3d", Template::Game3d, &engine).unwrap();
        let project = Project::load(&game, None).unwrap();
        assert!(
            project
                .source("scene_3d/bin/scene_3d")
                .unwrap()
                .contains("Camera3d")
        );
        assert!(
            fs::read_to_string(game.join("Cargo.toml"))
                .unwrap()
                .contains("../engine with space")
        );
        assert_eq!(
            fs::read_to_string(parent.join("Cargo.toml")).unwrap(),
            "[workspace]\n"
        );
    }

    #[test]
    fn rejects_invalid_paths_and_never_replaces_an_existing_directory() {
        let root = tempdir().unwrap();
        let p = root.path();
        let taken = p.join("taken");
        fs::create_dir(&taken).unwrap();
        fs::write(taken.join("Cargo.toml"), "unchanged").unwrap();
        for bad in [
            "", "taken", "..", "x/y", "z\\game", "C:escape", "0game", "NUL", "CoM1", "bevy",
        ] {
            assert!(create_game(p, bad, Template::Game2d, &taken).is_err());
        }
        assert!(create_game(p, "game", Template::Game3d, &taken).is_err());
        assert_eq!(
            fs::read_to_string(taken.join("Cargo.toml")).unwrap(),
            "unchanged"
        );
        assert_eq!(fs::read_dir(p).unwrap().count(), 1);
    }

    #[test]
    #[ignore = "downloads the public harness branch from GitHub"]
    fn download_and_use_engine() {
        let root = tempdir().unwrap();
        let engine = download_engine(root.path()).unwrap();
        assert!(is_harness_checkout(&engine));
        assert!(download_engine(root.path()).is_err());
        let game = create_game(root.path(), "first_game", Template::Game3d, &engine).unwrap();
        let p = Project::load(&game, None).unwrap();
        assert_eq!(
            p.target("first_game/bin/first_game")
                .unwrap()
                .harness
                .as_deref(),
            Some("bevy/bevy_harness")
        );
    }
}
