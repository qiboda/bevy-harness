//! Agent workspaces are separate branches and instances of the game's local Lore repository.
use crate::{engine::PROJECT_ENGINE, lore, project::Project, regression, runner::archive};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
};

#[derive(Serialize)]
pub struct CopyInfo {
    pub key: String,
    pub root: PathBuf,
}

/// Displayed before creation. Only compare this with a fresh local scan, never
/// use identifiers provided by the WebView as arguments to Lore.
#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub struct WorkspaceBase {
    repository: String,
    branch: String,
    revision: String,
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
        .context("此工作区已有 Agent 正在编辑，请使用其他工作区")?;
    Ok(lease)
}

fn destination(root: &Path, key: &str) -> Result<CopyInfo> {
    ensure!(
        !key.is_empty()
            && key.len() <= 36
            && key
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_')),
        "工作区名称可使用 1 到 36 个小写字母、数字、连字符或下划线"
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
            "工作区不支持重解析点 · {}",
            path.display()
        );
    }
    ensure!(
        m.is_file() || m.is_dir(),
        "工作区不支持链接或特殊文件 · {}",
        path.display()
    );
    Ok(m)
}

// A project-local engine lives outside Lore. Never use this for the game itself.
fn copy_engine_sources(from: &Path, to: &Path) -> Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        let file = name.to_string_lossy();
        if file.starts_with('.') {
            continue;
        }
        let meta = plain(&entry.path())?;
        if !lore::allowed(from, &file) {
            continue;
        }
        let dest = to.join(name);
        if meta.is_dir() {
            fs::create_dir(&dest)?;
            copy_engine_sources(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), dest)?;
        }
    }
    Ok(())
}

fn checked(root: &Path, base: &Project) -> Result<Project> {
    ensure!(
        plain(root)?.is_dir() && plain(&root.join("Cargo.toml"))?.is_file(),
        "无效的 Agent 工作区"
    );
    let project = Project::load(root, Some(base.toolchain))?;
    ensure!(
        project.root.canonicalize()? == root.canonicalize()?
            && project
                .targets
                .iter()
                .all(|t| t.path.is_relative() && t.package_dir.starts_with(&project.root)),
        "Agent 工作区包含其他工作区的目标"
    );
    Ok(project)
}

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
        copy_engine_sources(&engine, &dest)?;
    }
    Ok(())
}

pub(crate) fn check_lore_store(root: &Path) -> Result<()> {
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
        "工作区仅支持 Lore 本机默认共享存储，其他仓库请用 Lore 管理实例"
    );
    Ok(())
}

fn starting_point(root: &Path, selected: Option<&str>) -> Result<WorkspaceBase> {
    ensure!(
        lore::available(),
        "请先在工作台根目录运行 npm run lore:install 安装 Lore CLI"
    );
    ensure!(
        root.join(".lore").try_exists()?,
        "请先在「版本」页为主项目启用本机 Lore 并创建检查点"
    );
    check_lore_store(root)?;
    let source = if selected.is_some() {
        lore::status(root)?
    } else {
        lore::scan(root, true)?
    };
    ensure!(
        source.available && source.enabled,
        "主项目的 Lore 仓库不可用"
    );
    if let Some(reason) = source.blocked {
        anyhow::bail!("{reason}");
    }
    let revision = match selected {
        Some(id) => {
            source
                .history
                .into_iter()
                .find(|row| row.revision == id)
                .context("检查点不在此分支的近期历史中，请刷新版本页")?
                .revision
        }
        None => {
            ensure!(
                !source.revision.trim_matches('0').is_empty(),
                "主项目尚无检查点。请先在「版本」页保存首个 Lore 检查点。"
            );
            ensure!(
                source.changes.is_empty(),
                "主项目有 {} 项未保存的变更。请先在「版本」页创建检查点，或从历史检查点恢复到新工作区。",
                source.changes.len()
            );
            source.revision
        }
    };
    Ok(WorkspaceBase {
        repository: source.repository,
        branch: source.branch,
        revision,
    })
}

pub fn workspace_base(base: &Project) -> Result<WorkspaceBase> {
    starting_point(&base.root, None)
}

fn create_lore_instance(
    base: &Project,
    info: &CopyInfo,
    stage: &Path,
    source: &WorkspaceBase,
) -> Result<()> {
    let revision = source.revision.as_str();
    let parent = stage.parent().context("工作区需要有父目录")?;
    let from = stage.to_str().context("无效的临时目录")?;
    let to = info.root.to_str().context("无效的工作区路径")?;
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
                && copy.revision == revision
                && copy.branch == branch,
            "Lore 实例与目标分支或检查点不匹配"
        );
        ensure!(!info.root.try_exists()?, "工作区目录已被占用");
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
    create_workspace(base, key, None, None)
}

pub fn create_at(base: &Project, key: &str, expected: &WorkspaceBase) -> Result<CopyInfo> {
    create_workspace(base, key, None, Some(expected))
}

/// Restore a selected checkpoint to a fresh sibling. Never check out over local edits.
pub fn from_checkpoint(base: &Project, key: &str, revision: &str) -> Result<CopyInfo> {
    create_workspace(base, key, Some(revision), None)
}

fn create_workspace(
    base: &Project,
    key: &str,
    revision: Option<&str>,
    expected: Option<&WorkspaceBase>,
) -> Result<CopyInfo> {
    let info = destination(&base.root, key)?;
    let _lease = edit_lease(&base.root)?;
    let registry = archive(&base.root)?.join("copies");
    let record = registry.join(key);
    ensure!(
        !info.root.try_exists()? && !info.root.is_symlink() && !record.try_exists()?,
        "此工作区名称已被占用"
    );
    let source = starting_point(&base.root, revision)?;
    ensure!(
        expected.is_none_or(|seen| *seen == source),
        "主项目的 Lore 仓库、分支或检查点已变化，请重新检查后再创建"
    );
    fs::create_dir_all(&registry)?;
    let stage = tempfile::Builder::new()
        .prefix(".harness-workspace-")
        .tempdir_in(base.root.parent().unwrap())?;
    create_lore_instance(base, &info, stage.path(), &source)?;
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
        "Agent 工作区不可用"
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
    fn registered_legacy_workspace_remains_accessible_without_lore() -> Result<()> {
        let parent = tempfile::tempdir()?;
        let root = parent.path().join("game");
        let sibling = root.with_file_name("game-agent-legacy");
        for dir in [&root, &sibling] {
            fs::create_dir_all(dir.join("src"))?;
            fs::write(
                dir.join("Cargo.toml"),
                "[package]\nname='game'\nversion='0.1.0'\n[workspace]\n",
            )?;
            fs::write(dir.join("src/main.rs"), "fn main() {}")?;
        }
        let base = Project::load(&root, None)?;
        assert!(open(&base, "legacy").is_err());
        let registry = archive(&base.root)?.join("copies");
        fs::create_dir_all(&registry)?;
        fs::write(registry.join("legacy"), b"1")?;
        let source = sibling.join("src/main.rs");
        fs::write(&source, "fn main() { /* local edits */ }")?;
        assert_eq!(list(&base)?.len(), 1);
        assert_eq!(
            open(&base, "legacy")?.root.canonicalize()?,
            sibling.canonicalize()?
        );
        assert!(create(&base, "legacy").is_err());
        assert!(!sibling.join(".lore").exists());
        assert!(fs::read_to_string(source)?.contains("local edits"));
        Ok(())
    }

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
        let empty = lore::init(&root)?;
        assert!(
            workspace_base(&base)
                .unwrap_err()
                .to_string()
                .contains("尚无检查点")
        );
        let files = empty
            .changes
            .iter()
            .map(|c| c.path.clone())
            .collect::<Vec<_>>();
        let initial = lore::commit(&root, &empty.revision, &files, "初始版本")?;
        let preview = workspace_base(&base)?;
        assert_eq!(preview.branch, initial.branch);
        assert_eq!(preview.revision, initial.revision);
        fs::write(&source, "fn main() { /* work in progress */ }")?;
        assert!(create(&base, "player").is_err());
        assert!(create_at(&base, "player", &preview).is_err());
        assert!(!root.with_file_name("demo-agent-player").exists());
        assert!(fs::read_to_string(&source)?.contains("in progress"));
        fs::write(&source, "fn main() {}")?;
        for name in ["target", "credentials", ".git"] {
            fs::create_dir(root.join(name))?;
            fs::write(root.join(name).join("skip"), "")?;
        }
        let copy = create_at(&base, "player", &preview)?;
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
        let error = create_at(&base, "stale", &preview)
            .err()
            .context("接受了过期的工作区起点")?;
        assert!(error.to_string().contains("已变化"));
        assert!(!root.with_file_name("demo-agent-stale").exists());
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
