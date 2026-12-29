use anyhow::{Context, Result};
use bevy_harness_core::lore::{self, Status};
use std::{env, fs, path::Path, process::Command};

fn put(root: &Path, path: &str, text: &str) -> Result<()> {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap())?;
    fs::write(file, text)?;
    Ok(())
}

#[test]
fn invalid_requests_leave_unversioned_projects_untouched() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = temp.path();
    let file = "src/main.rs".to_owned();
    put(root, &file, "fn main() {}")?;
    assert!(!lore::status(root)?.enabled);
    assert!(lore::init(root).is_err()); // No Cargo.toml
    assert!(lore::diff(root, Some(&file), None).is_err());
    for message in ["  ", "first\nsecond", &"界".repeat(241)] {
        assert!(lore::commit(root, "", std::slice::from_ref(&file), message).is_err());
    }
    assert!(lore::commit(root, "", &[], "空选择").is_err());
    assert!(lore::commit(root, "", &[file.clone(), file.clone()], "重复路径").is_err());
    assert_eq!(fs::read_to_string(root.join(file))?, "fn main() {}");
    assert!(!root.join(".lore").exists());
    assert!(!root.join(".loreignore").exists());
    Ok(())
}

#[test]
fn initialization_preserves_protected_directories_and_existing_metadata() -> Result<()> {
    for marker in [
        "crates/bevy_ecs/Cargo.toml",
        "src-tauri/tauri.conf.json",
        ".lore/config.toml",
        ".loreignore/keep",
    ] {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        put(root, "Cargo.toml", "[workspace]")?;
        put(root, marker, "keep")?;
        assert!(lore::init(root).is_err());
        assert_eq!(fs::read_to_string(root.join(marker))?, "keep");
        assert!(!root.join(".lore/id").exists());
        assert!(!root.join(".loreignore").is_file());
    }
    Ok(())
}

// Create the one state the public API intentionally doesn't expose: another
// tool has staged a file, but the user hasn't committed it yet.
fn stage_externally(root: &Path, path: &str) -> Result<()> {
    let installed = env::var_os("LOCALAPPDATA")
        .map(|dir| Path::new(&dir).join("BevyHarness/tools/lore-0.16.0/lore.exe"));
    let exe = installed
        .into_iter()
        .chain(
            env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .map(|p| p.join(format!("lore{}", env::consts::EXE_SUFFIX))),
        )
        .find(|p| p.is_file())
        .context("请先安装 Lore CLI 0.16.0")?;
    let output = Command::new(exe)
        .current_dir(root)
        .env_remove("LORE_IDENTITY_TOKEN")
        .env_remove("LORE_ACCESS_TOKEN")
        .env_remove("BEVY_HARNESS_API_KEY")
        .args(["--offline", "--non-interactive", "stage", "--", path])
        .output()?;
    assert!(output.status.success());
    Ok(())
}

fn paths(status: &Status) -> Vec<&str> {
    status.changes.iter().map(|c| c.path.as_str()).collect()
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_local_checkpoints() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let root = &temp.path().join("游戏 项目");
    let asset = "assets/角色 状态.txt";
    let source = "src/main.rs";
    put(
        root,
        "Cargo.toml",
        "[package]\nname='demo'\nversion='0.1.0'\n[workspace]\n",
    )?;
    put(root, source, "fn main() {}\n")?;
    put(root, asset, "待机\n")?;
    put(root, ".loreignore", "local-only/\n")?;
    put(root, ".gitignore", "/target/\n")?;
    let excluded = [
        ".git/HEAD",
        ".env",
        "credentials.toml",
        "credentials/file",
        "cert.pem",
        ".bevy-harness/bevy/Cargo.toml",
        "dist/file",
        "target/debug/game",
        "node_modules/dep",
        "local-only/private.txt",
    ];
    for path in excluded {
        put(root, path, "")?;
    }
    let start = lore::init(root)?;
    assert!(start.enabled && start.available);
    assert!(start.history.is_empty());
    assert_eq!(
        paths(&start),
        [".gitignore", ".loreignore", "Cargo.toml", asset, source]
    );
    assert_eq!(
        fs::read_to_string(root.join(".loreignore"))?,
        "local-only/\n"
    );
    assert!(lore::init(root).is_err());
    put(root, "nested/Cargo.toml", "[workspace]")?;
    assert!(lore::init(&root.join("nested")).is_err());
    assert!(!root.join("nested/.loreignore").exists());
    fs::remove_file(root.join("nested/Cargo.toml"))?;
    for path in ["../other", ".env", "credentials.toml", "target/debug/game"] {
        assert!(lore::diff(root, Some(path), None).is_err());
        assert!(lore::commit(root, &start.revision, &[path.into()], "非法路径").is_err());
    }
    let selection = start
        .changes
        .into_iter()
        .map(|c| c.path)
        .collect::<Vec<_>>();
    let first = lore::commit(root, &start.revision, &selection, "游戏初始版本")?;
    assert!(first.changes.is_empty());
    assert_eq!(first.repository, start.repository);
    assert_eq!(first.history.len(), 1);
    let files = lore::diff(root, None, Some(&first.revision))?;
    assert!(files.contains("+ Cargo.toml") && files.contains(asset));
    for path in excluded {
        assert!(!files.contains(path));
        assert!(root.join(path).is_file());
    }

    put(root, asset, "奔跑中\n")?;
    put(root, source, "fn main() { /* pending */ }\n")?;
    let diff = lore::diff(root, Some(asset), None)?;
    assert!(diff.contains("-待机") && diff.contains("+奔跑中"));
    let second = lore::commit(root, &first.revision, &[asset.into()], "更新角色动作")?;
    assert_ne!(first.revision, second.revision);
    assert_eq!(paths(&second), [source]);
    let history = serde_json::to_value(&second.history)?;
    assert_eq!(history[0]["revision"], second.revision);
    assert_eq!(history[0]["message"], "更新角色动作");
    assert_eq!(history[1]["revision"], first.revision);
    let diff = lore::diff(root, None, Some(&second.revision))?;
    assert!(diff.contains("-待机") && diff.contains("+奔跑中") && !diff.contains(source));
    assert!(lore::diff(root, None, Some("unknown")).is_err());
    assert!(lore::commit(root, &first.revision, &[source.into()], "过期版本").is_err());

    stage_externally(root, source)?;
    put(root, asset, "暂停\n")?;
    let blocked = lore::status(root)?;
    assert!(blocked.blocked.is_some());
    assert!(lore::commit(root, &second.revision, &[asset.into()], "已有暂存").is_err());
    let final_state = lore::status(root)?;
    assert_eq!(final_state.revision, second.revision);
    assert_eq!(paths(&final_state), [asset, source]);
    let changes = serde_json::to_value(&final_state.changes)?;
    assert_eq!(changes[0]["staged"], false);
    assert_eq!(changes[1]["staged"], true);
    assert_eq!(fs::read_to_string(root.join(asset))?, "暂停\n");
    Ok(())
}
