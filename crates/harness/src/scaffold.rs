//! Creation of standalone game projects. Never invoke cargo new in a parent workspace.
use crate::{
    engine::{Engine, EngineMode},
    project::Project,
};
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

pub fn create_game(
    parent: &Path,
    name: &str,
    template: Template,
    shared: &Engine,
    mode: EngineMode,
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
    // Stage next to the destination so relative path dependencies resolve identically.
    // Validate with offline Cargo metadata before making the project visible.
    let staged = tempfile::Builder::new()
        .prefix(".bevy-harness-")
        .tempdir_in(parent)
        .context("无法在所选目录创建项目")?;
    let dir = staged.path();
    let path = shared.for_game(dir, mode)?;
    let bevy = toml::Value::String(path);
    let manifest = format!(
        r#"[package]
name = "{name}"
version = "0.1.0"
edition = "2024"

[workspace]
exclude = [".bevy-harness"]

[dependencies]
bevy = {{ path = {bevy} }}

[profile.dev]
debug = 0
"#
    );
    let source = match template {
        Template::Game2d => include_str!("../templates/game_2d.rs"),
        Template::Game3d => include_str!("../templates/game_3d.rs"),
    };

    fs::create_dir(dir.join("src"))?;
    fs::create_dir(dir.join("assets"))?;
    fs::write(dir.join("Cargo.toml"), manifest)?;
    fs::write(dir.join("src/main.rs"), source)?;
    fs::write(dir.join(".gitignore"), "/target/\n/.lore/\n")?;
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
        let engine = Engine {
            path: engine,
            development: true,
        };
        let game = create_game(
            parent,
            "first-game",
            Template::Game2d,
            &engine,
            EngineMode::Shared,
        )
        .unwrap();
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
        let game = create_game(
            parent,
            "scene_3d",
            Template::Game3d,
            &engine,
            EngineMode::Shared,
        )
        .unwrap();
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
        let bad_engine = Engine {
            path: taken.clone(),
            development: true,
        };
        for bad in [
            "", "taken", "..", "x/y", "z\\game", "C:escape", "0game", "NUL", "CoM1", "bevy",
        ] {
            assert!(
                create_game(p, bad, Template::Game2d, &bad_engine, EngineMode::Shared).is_err()
            );
        }
        assert!(create_game(p, "game", Template::Game3d, &bad_engine, EngineMode::Shared).is_err());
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
        let shared = Engine::shared(root.path());
        let game = create_game(
            root.path(),
            "first_game",
            Template::Game3d,
            &shared,
            EngineMode::Project,
        )
        .unwrap();
        assert!(!shared.path.exists());
        let project = Project::load(&game, None).unwrap();
        assert_eq!(
            project
                .target("first_game/bin/first_game")
                .unwrap()
                .harness
                .as_deref(),
            Some("bevy/bevy_harness")
        );
        let private = game.join(crate::engine::PROJECT_ENGINE);
        assert!(private.join(".git").is_dir());
        assert_eq!(project.targets.len(), 1);
        assert!(
            fs::read_to_string(game.join("Cargo.toml"))
                .unwrap()
                .contains(".bevy-harness/bevy")
        );
        let root_shared = Engine {
            path: private,
            development: false,
        };
        let second = create_game(
            root.path(),
            "second_game",
            Template::Game2d,
            &root_shared,
            EngineMode::Shared,
        )
        .unwrap();
        assert!(!second.join(".bevy-harness").exists());
        assert!(
            Project::load(&second, None).unwrap().targets[0]
                .harness
                .is_some()
        );
    }
}
