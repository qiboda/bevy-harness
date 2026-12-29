//! Independent sibling copies retain relative path dependencies without touching user Git state.
use crate::{engine::PROJECT_ENGINE, lore, project::Project, regression, runner::archive};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
};

#[derive(Serialize)]
pub struct CopyInfo {
    pub key: String,
    pub root: PathBuf,
}

// Only one agent can own write access to a given checkout, even across desktops.
pub fn edit_lease(root: &Path) -> Result<File> {
    let dir = archive(&root.canonicalize()?)?;
    fs::create_dir_all(&dir)?;
    let lease = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("editor.lock"))?;
    lease
        .try_lock()
        .context("此工作区已有 Agent 正在编辑，请使用独立副本")?;
    Ok(lease)
}

fn destination(root: &Path, key: &str) -> Result<CopyInfo> {
    ensure!(
        !key.is_empty()
            && key.len() <= 36
            && key
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_')),
        "副本名称可使用 1 到 36 个小写字母、数字、连字符或下划线"
    );
    let mut name = root.file_name().context("项目需要有父目录")?.to_owned();
    name.push(format!("-agent-{key}"));
    Ok(CopyInfo {
        key: key.into(),
        root: root.with_file_name(name),
    })
}

fn plain(path: &Path) -> Result<fs::Metadata> {
    let m = path.symlink_metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            m.file_attributes() & 0x400 == 0,
            "副本不支持重解析点 · {}",
            path.display()
        );
    }
    ensure!(
        m.is_file() || m.is_dir(),
        "副本不支持链接或特殊文件 · {}",
        path.display()
    );
    Ok(m)
}

fn copy_tree(from: &Path, to: &Path, engine: bool) -> Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if lower.starts_with('.') && lower != ".bevy-harness"
            || matches!(
                lower.as_str(),
                "target" | "node_modules" | "dist" | "engines" | "credentials" | "credentials.toml"
            )
            || lower.ends_with(".pem")
            || lower.ends_with(".key")
        {
            continue;
        }
        let meta = plain(&entry.path())?;
        if engine && !lore::allowed(from, &name.to_string_lossy()) {
            continue;
        }
        let dest = to.join(name);
        if meta.is_dir() {
            fs::create_dir(&dest)?;
            copy_tree(&entry.path(), &dest, engine)?;
        } else {
            fs::copy(entry.path(), dest)?;
        }
    }
    Ok(())
}

fn checked(root: &Path, base: &Project) -> Result<Project> {
    ensure!(
        plain(root)?.is_dir() && plain(&root.join("Cargo.toml"))?.is_file(),
        "无效的项目副本"
    );
    let project = Project::load(root, Some(base.toolchain))?;
    ensure!(
        project.root.canonicalize()? == root.canonicalize()?
            && project
                .targets
                .iter()
                .all(|t| t.path.is_relative() && t.package_dir.starts_with(&project.root)),
        "副本包含其他工作区的目标"
    );
    Ok(project)
}

// The nested engine is deliberately outside the game's history. Only copy its
// source tree, with the same link and cache checks as a plain workspace copy.
fn copy_private_engine(root: &Path, stage: &Path) -> Result<()> {
    let parent = root.join(".bevy-harness");
    if !parent.try_exists()? {
        return Ok(());
    }
    ensure!(plain(&parent)?.is_dir(), "无效的项目引擎目录");
    let engine = root.join(PROJECT_ENGINE);
    if engine.try_exists()? {
        ensure!(plain(&engine)?.is_dir(), "无效的项目引擎目录");
        let dest = stage.join(PROJECT_ENGINE);
        fs::create_dir(stage.join(".bevy-harness"))?;
        fs::create_dir(&dest)?;
        copy_tree(&engine, &dest, true)?;
    }
    Ok(())
}

fn check_lore_store(root: &Path) -> Result<()> {
    let dir = root.join(".lore");
    let path = dir.join("config.toml");
    ensure!(
        plain(&dir)?.is_dir() && plain(&path)?.is_file(),
        "无效的 Lore 配置"
    );
    let config = fs::read_to_string(path)?
        .parse::<toml::Table>()
        .map_err(|_| anyhow::anyhow!("无法读取 Lore 配置"))?;
    let shared = config
        .get("shared_store_to_use")
        .and_then(toml::Value::as_table);
    ensure!(
        config.get("remote_url").and_then(toml::Value::as_str) == Some("")
            && shared.is_some_and(|s| s.get("use_shared_store").and_then(toml::Value::as_bool)
                == Some(true)
                && !s.contains_key("shared_store_path")),
        "独立副本仅支持 Lore 本机默认共享存储，其他仓库请用 Lore 管理实例"
    );
    Ok(())
}

fn create_lore_copy(
    base: &Project,
    info: &CopyInfo,
    stage: &Path,
    selected: Option<&str>,
) -> Result<()> {
    check_lore_store(&base.root)?;
    let source = lore::status(&base.root)?;
    ensure!(source.available, "请先安装 Lore CLI，再创建独立副本");
    if let Some(reason) = source.blocked {
        anyhow::bail!("{reason}");
    }
    let revision = match selected {
        Some(id) => {
            &source
                .history
                .iter()
                .find(|row| row.revision == id)
                .context("检查点不在此分支的近期历史中，请刷新版本页")?
                .revision
        }
        None => {
            ensure!(
                source.changes.is_empty() && !source.revision.trim_matches('0').is_empty(),
                "请先为主项目的改动创建 Lore 检查点，再创建独立副本"
            );
            &source.revision
        }
    };
    let parent = stage.parent().context("副本需要有父目录")?;
    let from = stage.to_str().context("无效的临时目录")?;
    let to = info.root.to_str().context("无效的副本路径")?;
    // 'instance clone' includes untracked credentials, build output and engine
    // metadata. A new instance in the same offline store can instead materialize
    // exactly the files at the selected checkpoint.
    lore::run(
        stage,
        &[
            "repository",
            "create",
            "--use-shared-store",
            "--id",
            &source.repository,
            "harness-agent",
        ],
    )?;
    let publish = || -> Result<()> {
        let switch = [
            "--dry-run",
            "branch",
            "switch",
            "--",
            &source.branch,
            revision,
        ];
        let preview = lore::run(stage, &switch)?;
        let mut manifest = false;
        for entry in preview
            .iter()
            .filter(|e| e["tagName"] == "revisionSyncFile")
        {
            let path = entry["data"]["path"]
                .as_str()
                .context("无效的 Lore 文件路径")?;
            ensure!(
                lore::allowed(&base.root, path),
                "检查点包含不允许复制的路径"
            );
            manifest |= path == "Cargo.toml";
        }
        ensure!(manifest, "请先将 Cargo.toml 保存到 Lore 检查点");
        lore::run(stage, &switch[1..])?;
        copy_private_engine(&base.root, stage)?;
        checked(stage, base)?;
        let branch = format!(
            "agent-{}-{:08x}",
            info.key,
            uuid::Uuid::new_v4().as_fields().0
        );
        lore::run(stage, &["branch", "create", &branch])?;
        let copy = lore::status(stage)?;
        ensure!(
            copy.repository == source.repository
                && copy.revision == *revision
                && copy.branch == branch,
            "Lore 实例与目标分支或检查点不匹配"
        );
        ensure!(!info.root.try_exists()?, "副本目录已被占用");
        // Lore must update the registry as it moves the instance. On Windows
        // this command must run outside the directory it is moving.
        lore::run(
            parent,
            &["--repository", from, "repository", "instance", "move", to],
        )?;
        Ok(())
    };
    let result = publish();
    if result.is_err()
        && plain(stage).is_ok_and(|m| m.is_dir())
        && plain(&stage.join(".lore")).is_ok_and(|m| m.is_dir())
        && plain(&stage.join(".lore/instance")).is_ok_and(|m| m.is_file())
    {
        // Deregister just this temporary instance, never the destination.
        let _ = lore::run(
            parent,
            &["--repository", from, "repository", "instance", "delete"],
        );
    }
    result
}

pub fn create(base: &Project, key: &str) -> Result<CopyInfo> {
    create_copy(base, key, None)
}

/// Restore a selected checkpoint to a fresh sibling. Never check out over local edits.
pub fn from_checkpoint(base: &Project, key: &str, revision: &str) -> Result<CopyInfo> {
    create_copy(base, key, Some(revision))
}

fn create_copy(base: &Project, key: &str, revision: Option<&str>) -> Result<CopyInfo> {
    let info = destination(&base.root, key)?;
    let _lease = edit_lease(&base.root)?;
    let registry = archive(&base.root)?.join("copies");
    fs::create_dir_all(&registry)?;
    let record = registry.join(key);
    ensure!(
        !info.root.try_exists()? && !record.try_exists()?,
        "此副本名称已被占用"
    );
    let stage = tempfile::Builder::new()
        .prefix(".harness-copy-")
        .tempdir_in(base.root.parent().unwrap())?;
    let marker = base.root.join(".lore");
    if revision.is_some() || marker.try_exists()? || marker.is_symlink() {
        create_lore_copy(base, &info, stage.path(), revision)?;
    } else {
        copy_tree(&base.root, stage.path(), false)?;
        checked(stage.path(), base)?;
        ensure!(!info.root.try_exists()?, "副本目录已被占用");
        fs::rename(stage.path(), &info.root)?;
    }
    // Never clean up a published copy. It may already contain work by the user.
    let copy = checked(&info.root, base)?;
    fs::write(record, b"1")?;
    regression::copy_to(&base.root, &copy.root)?;
    Ok(info)
}

pub fn resolve(base: &Project, key: &str) -> Result<CopyInfo> {
    let info = destination(&base.root, key)?;
    ensure!(
        archive(&base.root)?.join("copies").join(key).is_file() && plain(&info.root)?.is_dir(),
        "项目副本不可用"
    );
    Ok(info)
}

pub fn open(base: &Project, key: &str) -> Result<Project> {
    checked(&resolve(base, key)?.root, base)
}

pub fn list(base: &Project) -> Result<Vec<CopyInfo>> {
    let registry = archive(&base.root)?.join("copies");
    if !registry.try_exists()? {
        return Ok(vec![]);
    }
    let mut rows = fs::read_dir(registry)?
        .flatten()
        .filter_map(|e| resolve(base, e.file_name().to_str()?).ok())
        .collect::<Vec<_>>();
    rows.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_default_local_shared_stores_can_create_agent_instances() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::create_dir(root.join(".lore"))?;
        let config = root.join(".lore/config.toml");
        for (url, shared, extra, valid) in [
            ("", true, "", true),
            ("", false, "", false),
            ("", true, "shared_store_path = 'other'", false),
            ("lore://localhost/game", true, "", false),
        ] {
            fs::write(
                &config,
                format!(
                    "remote_url = '{url}'\n[shared_store_to_use]\nuse_shared_store = {shared}\n{extra}"
                ),
            )?;
            assert_eq!(check_lore_store(root).is_ok(), valid);
        }
        Ok(())
    }

    #[test]
    #[ignore = "需要本机 Lore CLI 0.16.0"]
    fn lore_agent_copy() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("demo");
        fs::create_dir_all(root.join("src"))?;
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname = 'demo'\nversion = '0.1.0'\n[workspace]\nexclude=['.bevy-harness']\n[dependencies]\nbevy = { path = '.bevy-harness/bevy' }\n",
        )?;
        let engine = root.join(PROJECT_ENGINE);
        fs::create_dir_all(engine.join("src"))?;
        fs::write(
            engine.join("Cargo.toml"),
            "[package]\nname='bevy'\nversion='0.1.0'\n[features]\nbevy_harness=[]\n",
        )?;
        fs::write(engine.join("src/lib.rs"), "")?;
        fs::create_dir(engine.join(".git"))?;
        let source = root.join("src/main.rs");
        fs::write(&source, "fn main() {}")?;
        let base = Project::load(&root, None)?;
        let initial = lore::initialize_game(&root)?;
        fs::write(&source, "fn main() { /* work in progress */ }")?;
        assert!(create(&base, "player").is_err());
        assert!(!root.with_file_name("demo-agent-player").exists());
        assert!(fs::read_to_string(&source)?.contains("in progress"));
        fs::write(&source, "fn main() {}")?;
        for name in ["target", "credentials", ".git"] {
            fs::create_dir(root.join(name))?;
            fs::write(root.join(name).join("skip"), "")?;
        }
        let copy = create(&base, "player")?;
        let state = lore::status(&copy.root)?;
        assert_eq!(initial.repository, state.repository);
        assert_eq!(initial.revision, state.revision);
        assert!(state.branch.starts_with("agent-player-"));
        assert!(state.changes.is_empty());
        assert!(open(&base, "player")?.targets[0].harness.is_some());
        for name in ["target", "credentials", ".git", ".bevy-harness/bevy/.git"] {
            assert!(!copy.root.join(name).exists());
        }
        fs::write(copy.root.join("src/main.rs"), "fn main() { /* copy */ }")?;
        assert!(create(&base, "player").is_err());
        let changed = lore::commit(
            &copy.root,
            &state.revision,
            &["src/main.rs".into()],
            "修改玩家",
        )?;
        assert_ne!(initial.revision, changed.revision);
        let main = lore::status(&root)?;
        assert_eq!(initial.revision, main.revision);
        assert_eq!(initial.branch, main.branch);
        assert_eq!(fs::read_to_string(&source)?, "fn main() {}");
        fs::write(&source, "fn main() { /* next */ }")?;
        let next = lore::commit(&root, &main.revision, &["src/main.rs".into()], "主项目更新")?;
        fs::write(&source, "fn main() { /* pending */ }")?;
        assert!(from_checkpoint(&base, "unknown", &changed.revision).is_err());
        let restored = from_checkpoint(&base, "older", &initial.revision)?;
        assert_eq!(
            fs::read_to_string(restored.root.join("src/main.rs"))?,
            "fn main() {}"
        );
        assert_eq!(fs::read_to_string(&source)?, "fn main() { /* pending */ }");
        assert_eq!(lore::status(&root)?.revision, next.revision);
        fs::write(&source, "fn main() { /* next */ }")?;
        // A checkpoint made outside the workbench can contain excluded files.
        fs::write(root.join("secrets.txt"), "")?;
        lore::run(&root, &["stage", "secrets.txt"])?;
        lore::run(&root, &["commit", "external"])?;
        let error = create(&base, "excluded").err().context("未阻止受限路径")?;
        assert!(error.to_string().contains("不允许复制"));
        assert!(!root.with_file_name("demo-agent-excluded").exists());
        let registered = lore::run(&root, &["repository", "instance", "list"])?;
        assert_eq!(
            registered
                .iter()
                .filter(|e| e["tagName"] == "repositoryInstance")
                .count(),
            3
        );
        Ok(())
    }
}
