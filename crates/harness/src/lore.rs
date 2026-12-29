//! Local Lore workspaces. The desktop and embedded agents share the offline CLI boundary.
pub mod merge;

use crate::{branches, workspace};
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const IGNORE: &str = include_str!("../templates/loreignore");
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;
const MAX_DIFF: usize = 1024 * 1024;

#[derive(Serialize, Default)]
pub struct Status {
    pub available: bool,
    pub enabled: bool,
    pub repository: String,
    pub branch: String,
    pub revision: String,
    pub changes: Vec<Change>,
    pub history: Vec<Entry>,
    pub blocked: Option<String>,
    #[serde(skip)]
    staged_files: HashSet<String>,
    #[serde(skip)]
    local_revision: String,
    #[serde(skip)]
    dirty: bool,
}

#[derive(Serialize)]
pub struct Change {
    pub path: String,
    action: String,
    staged: bool,
}

#[derive(Serialize)]
pub struct Entry {
    pub(crate) revision: String,
    number: u64,
    message: String,
    #[serde(skip)]
    parent: String,
}

fn executable() -> Option<PathBuf> {
    #[cfg(windows)]
    if let Some(dir) = env::var_os("LOCALAPPDATA") {
        let file = PathBuf::from(dir).join("BevyHarness/tools/lore-0.16.0/lore.exe");
        if file.is_file() {
            return Some(file);
        }
    }
    // Never search the game's current directory for a program.
    env::split_paths(&env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(format!("lore{}", env::consts::EXE_SUFFIX)))
        .find(|p| p.is_file())
}

pub fn available() -> bool {
    executable().is_some()
}

pub(crate) fn run(root: &Path, args: &[&str]) -> Result<Vec<Value>> {
    let exe = executable().context("未找到 Lore CLI，请运行 npm run lore:install")?;
    let mut cmd = Command::new(exe);
    // Serialize overlapping operations through Lore's lock. The deadline below
    // also covers waiting for an instance held by an external client.
    cmd.current_dir(root)
        .args(["--offline", "--json", "--non-interactive"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (key, _) in env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if [
            "LORE_",
            "BEVY_HARNESS_",
            "OPENAI_",
            "DEEPSEEK_",
            "DSH_",
            "CODEX_",
        ]
        .iter()
        .any(|s| name.starts_with(s))
        {
            cmd.env_remove(key);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().context("无法启动 Lore CLI")?;
    let stdout = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut data = vec![];
        stdout
            .take(MAX_OUTPUT + 1)
            .read_to_end(&mut data)
            .map(|_| data)
    });
    let start = Instant::now();
    let code = loop {
        if let Some(code) = child.try_wait()? {
            break code;
        }
        if start.elapsed() > Duration::from_secs(120) {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Lore 操作超时，请刷新后检查仓库状态")
        }
        thread::sleep(Duration::from_millis(12));
    };
    let data = reader
        .join()
        .map_err(|_| anyhow::anyhow!("Lore 输出中断"))??;
    ensure!(
        data.len() as u64 <= MAX_OUTPUT,
        "Lore 输出过大，请缩小变更范围"
    );
    let events = serde_json::Deserializer::from_slice(&data)
        .into_iter::<Value>()
        .collect::<serde_json::Result<Vec<_>>>()
        .context("无法解析 Lore 事件")?;
    let result = events
        .iter()
        .find(|e| e["tagName"] == "complete")
        .context("Lore 未返回操作结果，请检查 CLI 版本（需要 0.16.0）")?;
    if !code.success() || result["data"]["status"] != 0 {
        let problem = &result["data"]["error"];
        bail!(
            "Lore 操作失败（{}）{}",
            problem["errorCode"],
            problem["message"].as_str().unwrap_or("")
        );
    }
    Ok(events)
}

fn ordinary(path: &Path, directory: bool) -> bool {
    let Ok(m) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if directory { m.is_dir() } else { m.is_file() }
}

fn missing(path: &Path) -> bool {
    path.symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

pub(crate) fn allowed(root: &Path, relative: &str) -> bool {
    if matches!(relative, ".gitignore" | ".loreignore") {
        let path = root.join(relative);
        return ordinary(&path, false) || missing(&path);
    }
    if relative.is_empty()
        || relative.trim() != relative
        || relative.contains(['\\', ':', '\n', '\r', '\0'])
        || relative.split('/').any(|s| {
            let s = s.to_ascii_lowercase();
            s.is_empty()
                || s.starts_with('.')
                || s.ends_with(['.', ' '])
                || matches!(
                    s.as_str(),
                    "credentials" | "engines" | "dist" | "secrets" | "id_rsa" | "id_ed25519"
                )
                || s.starts_with("credentials.")
                || s.starts_with("secrets.")
                || [".pem", ".pfx", ".p12", ".log", ".key"]
                    .iter()
                    .any(|x| s.ends_with(x))
        })
    {
        return false;
    }
    workspace::resolve(root, relative).is_ok()
}

fn require_repo(root: &Path) -> Result<()> {
    let dir = root.join(".lore");
    ensure!(
        ordinary(&dir, true)
            && ordinary(&dir.join("config.toml"), false)
            && ordinary(&dir.join("id"), false),
        "当前项目没有可用的本地 Lore 仓库"
    );
    Ok(())
}

fn history(root: &Path) -> Result<Vec<Entry>> {
    let mut rows = Vec::<Entry>::new();
    for event in run(root, &["history", "40"])? {
        let d = &event["data"];
        match event["tagName"].as_str() {
            Some("revisionHistoryEntry") => rows.push(Entry {
                revision: d["revision"].as_str().context("缺少 Lore 版本")?.into(),
                parent: d["parent"][0].as_str().context("缺少 Lore 父版本")?.into(),
                number: d["revisionNumber"].as_u64().context("缺少 Lore 版本号")?,
                message: String::new(),
            }),
            Some("metadata") if d["key"] == "message" => {
                if let Some(row) = rows.last_mut() {
                    row.message = d["value"]["data"]
                        .as_str()
                        .unwrap_or_default()
                        .chars()
                        .take(500)
                        .collect();
                }
            }
            _ => {}
        }
    }
    Ok(rows)
}

pub(crate) fn scan(root: &Path, refresh: bool) -> Result<Status> {
    require_repo(root)?;
    let mut status = Status {
        available: true,
        enabled: true,
        ..Status::default()
    };
    let args: &[&str] = if refresh {
        &["status", "--scan"]
    } else {
        &["status"]
    };
    for event in run(root, args)? {
        let d = &event["data"];
        match event["tagName"].as_str() {
            Some("repositoryStatusRevision") => {
                status.branch = d["branchName"].as_str().context("缺少 Lore 分支")?.into();
                status.revision = d["revision"].as_str().context("缺少 Lore 版本")?.into();
                status.local_revision = d["revisionLocal"].as_str().unwrap_or_default().into();
                status.repository = d["repository"]
                    .as_str()
                    .context("缺少 Lore 仓库 ID")?
                    .into();
                // Lore retains the second parent after committing a merge.
                if d["revisionMerged"]
                    .as_str()
                    .is_some_and(|s| !s.trim_matches('0').is_empty())
                    && !d["revisionStaged"]
                        .as_str()
                        .is_some_and(|s| !s.is_empty() && s.trim_matches('0').is_empty())
                {
                    status.blocked = Some("请先在 Lore 中完成当前合并".into());
                }
            }
            Some("repositoryStatusFile") => {
                let staged = d["flagStaged"].as_bool().context("缺少暂存信息")?;
                if staged || d["flagConflict"] == true || d["flagMerged"] == true {
                    status.blocked = Some("已有暂存或冲突。请先在 Lore 中处理，再刷新。".into());
                }
                if d["type"] == "directory" {
                    // Newly scaffolded games have an empty, untracked assets/.
                    status.dirty |= d["action"] != "add";
                    continue;
                }
                status.dirty = true;
                let path = d["path"].as_str().context("缺少文件路径")?;
                if staged {
                    status.staged_files.insert(path.to_string());
                }
                if d["type"] != "file" || !allowed(root, path) {
                    continue;
                }
                let action = match d["action"].as_str() {
                    Some("keep") => "modify",
                    Some(a) => a,
                    None => bail!("缺少 Lore 变更类型"),
                };
                status.changes.push(Change {
                    path: path.into(),
                    action: action.into(),
                    staged,
                });
            }
            _ => {}
        }
    }
    ensure!(!status.revision.is_empty(), "无法确认 Lore 仓库状态");
    status.changes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(status)
}

pub fn status(root: &Path) -> Result<Status> {
    let enabled = root.join(".lore").try_exists()?;
    let available = available();
    if !enabled || !available {
        return Ok(Status {
            available,
            enabled,
            blocked: (!enabled && protected(root))
                .then(|| "工作台与引擎使用 Git。请切换到游戏项目管理 Lore 版本。".into()),
            ..Status::default()
        });
    }
    let mut s = scan(root, true)?;
    s.history = history(root)?;
    Ok(s)
}

fn protected(root: &Path) -> bool {
    root.join("crates/bevy_ecs").is_dir() || root.join("src-tauri/tauri.conf.json").exists()
}

pub fn init(root: &Path) -> Result<Status> {
    ensure!(available(), "请先安装 Lore CLI");
    ensure!(
        ordinary(&root.join("Cargo.toml"), false),
        "请先打开游戏项目"
    );
    ensure!(
        !protected(root),
        "工作台和引擎保留 Git，请在游戏项目中启用 Lore"
    );
    ensure!(
        root.ancestors().all(|p| missing(&p.join(".lore"))),
        "工作区或上级目录已有 Lore 仓库，已取消创建"
    );
    let file = root.join(".loreignore");
    if file.symlink_metadata().is_ok() {
        ensure!(ordinary(&file, false), "不支持链接或无效的 .loreignore");
    } else {
        fs::File::create_new(&file)?.write_all(IGNORE.as_bytes())?;
    }
    let name = root
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| {
            s.starts_with(|c: char| c.is_ascii_alphabetic())
                && s.len() <= 64
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .unwrap_or("harness-game");
    run(root, &["repository", "create", "--use-shared-store", name])?;
    status(root)
}

pub fn commit(root: &Path, revision: &str, paths: &[String], message: &str) -> Result<Status> {
    commit_checked(root, revision, paths, message, |_| Ok(()))
}

fn checkpoint_message(message: &str) -> Result<&str> {
    let message = message.trim();
    ensure!(
        !message.is_empty()
            && !message.chars().any(char::is_control)
            && !message.contains(['\u{2028}', '\u{2029}'])
            && message.chars().count() <= 240,
        "请填写 1 到 240 字的单行检查点说明"
    );
    Ok(message)
}

pub(crate) fn commit_checked(
    root: &Path,
    revision: &str,
    paths: &[String],
    message: &str,
    check: impl Fn(&Status) -> Result<()>,
) -> Result<Status> {
    let message = checkpoint_message(message)?;
    let selected = paths.iter().map(String::as_str).collect::<HashSet<_>>();
    ensure!(
        !selected.is_empty() && selected.len() == paths.len() && paths.len() <= 4096,
        "请选取 1 到 4096 个不同的文件"
    );
    let before = scan(root, true)?;
    ensure!(before.revision == revision, "版本已变化，请刷新后重试");
    if let Some(reason) = &before.blocked {
        bail!("{reason}")
    }
    let files = before
        .changes
        .iter()
        .map(|f| f.path.as_str())
        .collect::<HashSet<_>>();
    ensure!(
        selected.is_subset(&files),
        "文件已变化或路径无效，请刷新后重试"
    );
    let mut targets = tempfile::NamedTempFile::new()?;
    for p in paths {
        let path = root.join(p);
        ensure!(
            ordinary(&path, false) || missing(&path),
            "不支持链接、目录或特殊文件"
        );
        let path = path.to_str().context("Lore 路径需为 UTF-8")?;
        ensure!(!path.contains(['\r', '\n']), "文件路径无效");
        writeln!(targets, "{path}")?;
    }
    targets.flush()?;
    check(&before)?;
    run(
        root,
        &[
            "stage",
            "--targets",
            targets.path().to_str().context("临时文件路径无效")?,
        ],
    )?;
    let staged = scan(root, false)?;
    ensure!(
        staged.staged_files.len() == selected.len()
            && selected.iter().all(|p| staged.staged_files.contains(*p))
            && staged.revision == revision
            && staged.repository == before.repository
            && staged.branch == before.branch,
        "暂存内容发生变化，未提交。请在 Lore 中核对暂存。"
    );
    check(&staged)?;
    run(root, &["commit", "--", message]).context("检查点未完成，请先核对 Lore 暂存")?;
    status(root)
}

pub fn initialize_game(root: &Path) -> Result<Status> {
    let _lease = branches::edit_lease(root)?;
    let state = init(root)?;
    let paths = state
        .changes
        .into_iter()
        .map(|c| c.path)
        .collect::<Vec<_>>();
    commit(root, &state.revision, &paths, "游戏项目初始版本")
}

pub fn diff(root: &Path, path: Option<&str>, revision: Option<&str>) -> Result<String> {
    require_repo(root)?;
    let events = match (path, revision) {
        (Some(p), None) => {
            ensure!(
                allowed(root, p) && scan(root, true)?.changes.iter().any(|c| c.path == p),
                "只能查看当前项目的变更文件"
            );
            if fs::metadata(root.join(p)).is_ok_and(|m| m.len() > MAX_DIFF as u64) {
                return Ok("文件超过 1 MiB，已省略文本差异。".into());
            }
            run(root, &["diff", "--", p])?
        }
        (None, Some(rev)) => {
            let row = history(root)?
                .into_iter()
                .find(|e| e.revision == rev)
                .context("版本不在当前历史中")?;
            if row.parent.trim_matches('0').is_empty() {
                run(root, &["revision", "info", "--delta", rev])?
            } else {
                run(
                    root,
                    &[
                        "revision",
                        "diff",
                        &row.parent,
                        "--target",
                        rev,
                        "--file-diff",
                    ],
                )?
            }
        }
        _ => bail!("请选择一个文件或一个检查点"),
    };
    let mut out = String::new();
    for event in events {
        let d = &event["data"];
        let Some(p) = d["path"].as_str() else {
            continue;
        };
        if path.is_some_and(|requested| p != requested) || !allowed(root, p) {
            continue;
        }
        match event["tagName"].as_str() {
            Some("fileDiff") => {
                if let Some(patch) = d["patch"].as_str() {
                    out.push_str(patch);
                    out.push('\n');
                }
            }
            Some("revisionInfoDelta") if d["flagFile"] == true => out.push_str(&format!("+ {p}\n")),
            Some("revisionDiffFile") if d["newIsFile"] == 1 || d["oldIsFile"] == 1 => {
                out.push_str(&format!("diff {p}\n"))
            }
            _ => {}
        }
        if out.len() > MAX_DIFF {
            bail!("差异超过 1 MiB，请使用 Lore CLI 查看")
        }
    }
    if out.trim().is_empty() {
        out = "没有可显示的文本差异，可能是二进制文件。".into()
    }
    Ok(out)
}
