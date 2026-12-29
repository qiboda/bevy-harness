//! Review branch tips, then merge in a disposable instance. Only the final,
//! checked, non-forcing switch touches files in the main working tree.
use super::{MAX_DIFF, Status, allowed, checkpoint_message, missing, ordinary, run, scan};
use crate::{branches, project::Project};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::Read,
    path::Path,
};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Tip {
    pub branch: String,
    pub revision: String,
}

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Expected {
    pub source: Tip,
    pub target: Tip,
    pub base_revision: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeFile {
    pub path: String,
    pub action: String,
    pub patch: String,
    pub conflict: bool,
    pub mine_deleted: bool,
    pub auto_merged: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub source: Tip,
    pub target: Tip,
    pub base_revision: String,
    pub files: Vec<MergeFile>,
    pub blocked: Option<String>,
}

impl Preview {
    pub fn expected(&self) -> Expected {
        Expected {
            source: self.source.clone(),
            target: self.target.clone(),
            base_revision: self.base_revision.clone(),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Mine,
    Theirs,
}

#[derive(Debug, Deserialize)]
pub struct Resolution {
    pub path: String,
    pub choice: Choice,
}

fn event<'a>(events: &'a [Value], name: &str) -> Result<&'a Value> {
    events
        .iter()
        .find(|e| e["tagName"] == name)
        .map(|e| &e["data"])
        .with_context(|| format!("Lore 未返回 {name}，请检查 CLI 版本"))
}

fn read_tip(root: &Path, label: &str) -> Result<Status> {
    ensure!(
        root.join(".lore").try_exists()?,
        "{label}没有 Lore 分支，请使用从主项目创建的 Lore 工作区"
    );
    branches::check_lore_store(root)?;
    let status = scan(root, true)?;
    ensure!(
        !status.revision.trim_matches('0').is_empty(),
        "{label}尚无检查点"
    );
    ensure!(
        status.local_revision == status.revision,
        "{label}未同步到本机分支的最新检查点，请先在 Lore 中同步"
    );
    Ok(status)
}

fn blocked(status: &Status, label: &str) -> Option<String> {
    if let Some(reason) = &status.blocked {
        Some(format!("{label} · {reason}"))
    } else if status.dirty {
        Some(format!("{label}有未保存的变更，请先创建检查点再重新对比。"))
    } else {
        None
    }
}

pub fn compare(base: &Project, key: &str) -> Result<Preview> {
    let source = branches::resolve(base, key)?;
    inspect(&base.root, &source.root, key).map(|(_, preview)| preview)
}

fn inspect(root: &Path, from: &Path, key: &str) -> Result<(String, Preview)> {
    let target = read_tip(root, "主项目")?;
    let source = read_tip(from, "来源工作区")?;
    ensure!(
        target.repository == source.repository
            && !target.repository.is_empty()
            && target.branch != source.branch
            && source
                .branch
                .strip_prefix(&format!("agent-{key}-"))
                .is_some_and(|id| id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit())),
        "请选择由此项目创建的独立 Lore 分支"
    );
    let events = run(
        root,
        &[
            "branch",
            "diff",
            "--source",
            &source.branch,
            "--auto-resolve",
            "--file-diff",
            "--",
            &target.branch,
        ],
    )?;
    let diff = event(&events, "branchDiffBegin")?;
    ensure!(
        diff["sourceBranchName"] == source.branch
            && diff["sourceRevision"] == source.revision
            && diff["targetBranchName"] == target.branch
            && diff["targetRevision"] == target.revision,
        "分支版本已变化，请重新对比"
    );
    let base_revision = diff["baseRevision"]
        .as_str()
        .context("无法确认共同祖先")?
        .to_string();
    event(&events, "branchDiffEnd")?;
    let mut reason = blocked(&target, "主项目").or_else(|| blocked(&source, "来源工作区"));
    let files = parse_files(root, from, &events, &mut reason)?;
    Ok((
        target.repository,
        Preview {
            source: Tip {
                branch: source.branch,
                revision: source.revision,
            },
            target: Tip {
                branch: target.branch,
                revision: target.revision,
            },
            base_revision,
            files,
            blocked: reason,
        },
    ))
}

fn parse_files(
    root: &Path,
    from: &Path,
    events: &[Value],
    reason: &mut Option<String>,
) -> Result<Vec<MergeFile>> {
    let mut files = BTreeMap::new();
    let mut directories = Vec::new();
    let mut counts = [0_u64; 2];
    let mut bytes = 0;
    for e in events {
        let d = &e["data"];
        let conflict = e["tagName"] == "branchDiffConflict";
        if conflict || e["tagName"] == "branchDiffChange" {
            counts[usize::from(conflict)] += 1;
            let change = if conflict {
                &d["sourceChange"]
            } else {
                &d["change"]
            };
            let raw = change["path"].as_str().context("缺少 Lore 分支文件路径")?;
            let path = raw.strip_suffix('/').unwrap_or(raw);
            ensure!(
                allowed(root, path)
                    && allowed(from, path)
                    && change["fromPath"] == ""
                    && (!conflict
                        || (d["targetChange"]["path"] == raw
                            && d["targetChange"]["fromPath"] == "")),
                "差异包含不支持的路径或移动，请在 Lore 中处理"
            );
            if raw.ends_with('/') {
                ensure!(!conflict, "目录冲突请在 Lore 中处理");
                directories.push(raw);
                continue;
            }
            let mine_deleted = conflict && d["targetChange"]["action"] == "delete";
            let action = match change["action"].as_str() {
                Some("delete") => "delete",
                Some("add" | "keep")
                    if mine_deleted || (!conflict && change["action"] == "add") =>
                {
                    "add"
                }
                Some("add" | "keep") => "modify",
                _ => bail!("Lore 变更类型不支持，请在 Lore 中处理"),
            };
            if action == "add" && !missing(&root.join(path)) {
                reason.get_or_insert_with(|| {
                    format!("主项目已存在同名路径 {path}，请先检查本地文件。")
                });
            }
            let file = MergeFile {
                path: path.into(),
                action: action.into(),
                patch: String::new(),
                conflict,
                mine_deleted,
                auto_merged: change["automerged"] == true,
            };
            ensure!(
                files.insert(raw, file).is_none() && files.len() <= 4096,
                "合并文件重复或超过 4096 项"
            );
        } else if e["tagName"] == "fileDiff" {
            let path = d["path"].as_str().context("缺少 Lore 差异路径")?;
            if path.ends_with('/') {
                continue;
            }
            let file = files.get_mut(path).context("Lore 差异路径与文件列表不符")?;
            let patch = d["patch"].as_str().context("缺少 Lore 差异")?;
            bytes += patch.len();
            ensure!(bytes <= MAX_DIFF, "对比内容超过 1 MiB，请在 Lore 中处理");
            if patch.trim() != "Binary files differ" {
                file.patch.push_str(patch);
            }
        }
    }
    ensure!(
        event(events, "branchDiffChangeBegin")?["changesCount"] == counts[0]
            && event(events, "branchDiffConflictBegin")?["conflictsCount"] == counts[1],
        "分支差异不完整，请重新对比"
    );
    ensure!(
        directories.into_iter().all(|dir| files
            .range(dir..)
            .next()
            .is_some_and(|(path, _)| path.starts_with(dir))),
        "空目录变更请在 Lore 中处理"
    );
    Ok(files.into_values().collect())
}

fn check_sync(events: &[Value], root: &Path, reviewed: Option<&HashSet<&str>>) -> Result<()> {
    for e in events.iter().filter(|e| e["tagName"] == "revisionSyncFile") {
        let d = &e["data"];
        let path = d["path"].as_str().context("缺少同步路径")?;
        let dir = d["flagFile"] == 0;
        ensure!(
            allowed(root, path) && (dir || d["flagFile"] == 1),
            "检查点包含不支持的同步路径"
        );
        if let Some(reviewed) = reviewed {
            ensure!(
                if dir {
                    let prefix = format!("{path}/");
                    reviewed.iter().any(|p| p.starts_with(&prefix))
                } else {
                    reviewed.contains(path)
                },
                "Lore 同步范围与已确认的文件不一致"
            );
        }
    }
    Ok(())
}

fn switch(root: &Path, tip: &Tip, reviewed: Option<&HashSet<&str>>) -> Result<()> {
    let args = [
        "--dry-run",
        "branch",
        "switch",
        "--",
        &tip.branch,
        &tip.revision,
    ];
    check_sync(&run(root, &args)?, root, reviewed)?;
    run(root, &args[1..])?;
    Ok(())
}

fn verify_tip(root: &Path, label: &str, repository: &str, tip: &Tip) -> Result<()> {
    let status = read_tip(root, label)?;
    ensure!(
        status.repository == repository
            && status.branch == tip.branch
            && status.revision == tip.revision
            && blocked(&status, label).is_none(),
        "{label}已变化，请重新对比"
    );
    Ok(())
}

// Lore omits matching edits from branch diff, but may still stage them. Only
// accept an unlisted file when the merged bytes are identical to the target.
fn unchanged(root: &Path, stage: &Path, path: &str) -> Result<bool> {
    ensure!(
        allowed(root, path) && allowed(stage, path),
        "不支持的合并路径"
    );
    let a = root.join(path);
    let b = stage.join(path);
    if !ordinary(&a, false) || !ordinary(&b, false) {
        return Ok(missing(&a) && missing(&b));
    }
    let mut a = File::open(a)?;
    let mut b = File::open(b)?;
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = ([0; 8192], [0; 8192]);
    loop {
        let count = a.read(&mut left)?;
        if count == 0 {
            return Ok(b.read(&mut right)? == 0);
        }
        b.read_exact(&mut right[..count])?;
        if left[..count] != right[..count] {
            return Ok(false);
        }
    }
}

fn stage_merge(
    root: &Path,
    stage: &Path,
    preview: &Preview,
    resolutions: &[Resolution],
    reviewed: &HashSet<&str>,
) -> Result<()> {
    let events = run(
        stage,
        &[
            "branch",
            "merge",
            "start",
            "--ignore-links",
            "--no-commit",
            "--",
            &preview.source.branch,
        ],
    )?;
    ensure!(
        event(&events, "branchMergeStartBegin")?["revision"] == preview.source.revision,
        "来源分支已更新，请重新对比"
    );
    check_sync(&events, stage, None)?;
    let conflicts = events
        .iter()
        .filter(|e| e["tagName"] == "branchMergeConflictFile")
        .map(|e| e["data"]["path"].as_str().context("无效的冲突文件"))
        .collect::<Result<HashSet<_>>>()?;
    ensure!(
        conflicts.len() == resolutions.len()
            && resolutions
                .iter()
                .all(|r| conflicts.contains(r.path.as_str())),
        "实际冲突与预览不一致，请重新对比"
    );
    for (choice, name) in [(Choice::Mine, "mine"), (Choice::Theirs, "theirs")] {
        let paths: Vec<_> = resolutions
            .iter()
            .filter(|r| r.choice == choice)
            .map(|r| r.path.as_str())
            .collect();
        for chunk in paths.chunks(32) {
            let mut args = vec!["branch", "merge", "resolve", name, "--"];
            args.extend_from_slice(chunk);
            run(stage, &args)?;
        }
    }
    let status = run(stage, &["status", "--scan"])?;
    let revisions = event(&status, "repositoryStatusRevision")?;
    ensure!(
        revisions["revision"] == preview.target.revision
            && revisions["branchName"] == preview.target.branch
            && revisions["revisionMerged"] == preview.source.revision,
        "合并版本与预览不符"
    );
    let mut staged = HashSet::new();
    let mut removed = HashSet::new();
    for e in status
        .iter()
        .filter(|e| e["tagName"] == "repositoryStatusFile")
    {
        let d = &e["data"];
        let path = d["path"].as_str().context("缺少合并路径")?;
        ensure!(
            d["flagConflictUnresolved"] == false && d["flagStaged"] == true && allowed(stage, path),
            "合并存在未解决的文件，请重新对比"
        );
        if d["type"] == "directory" {
            if d["action"] == "delete" {
                removed.insert(path);
            }
        } else {
            ensure!(d["type"] == "file", "仅支持合并普通文件");
            ensure!(
                reviewed.contains(path) || unchanged(root, stage, path)?,
                "暂存包含预览以外的改动，请重新对比"
            );
            staged.insert(path);
        }
    }
    // A deleted directory is listed once in status, without its children.
    for file in &preview.files {
        ensure!(
            staged.contains(file.path.as_str())
                || (file.action == "delete"
                    && file
                        .path
                        .match_indices('/')
                        .any(|(i, _)| removed.contains(&file.path[..i]))),
            "实际合并文件与预览不一致，请重新对比"
        );
    }
    Ok(())
}

pub fn apply(
    base: &Project,
    key: &str,
    expected: &Expected,
    resolutions: &[Resolution],
    message: &str,
) -> Result<String> {
    let message = checkpoint_message(message)?;
    let root = &base.root;
    let source = branches::resolve(base, key)?;
    let _target_lock = branches::edit_lease(root)?;
    let _source_lock = branches::edit_lease(&source.root)?;
    let (repository, preview) = inspect(root, &source.root, key)?;
    ensure!(&preview.expected() == expected, "检查点已变化，请重新对比");
    if let Some(reason) = &preview.blocked {
        bail!("{reason}")
    }
    ensure!(!preview.files.is_empty(), "没有可合并的变更");
    let mut pending: HashSet<_> = preview
        .files
        .iter()
        .filter(|f| f.conflict)
        .map(|f| f.path.as_str())
        .collect();
    ensure!(
        resolutions.len() == pending.len()
            && resolutions.iter().all(|r| pending.remove(r.path.as_str())),
        "请为每个冲突文件各选择一次解决方式"
    );
    let reviewed: HashSet<_> = preview.files.iter().map(|f| f.path.as_str()).collect();
    let parent = root.parent().context("项目需要有父目录")?;
    let temp = tempfile::Builder::new()
        .prefix(".harness-merge-")
        .tempdir_in(parent)?;
    let stage = temp.path();
    let dir = stage.to_str().context("临时目录路径无效")?;
    run(
        stage,
        &[
            "repository",
            "create",
            "--use-shared-store",
            "--id",
            &repository,
            "harness-merge",
        ],
    )?;
    let result = (|| -> Result<String> {
        switch(stage, &preview.target, None)?;
        stage_merge(root, stage, &preview, resolutions, &reviewed)?;
        verify_tip(&source.root, "来源工作区", &repository, &preview.source)?;
        verify_tip(root, "主项目", &repository, &preview.target)?;
        let events = run(stage, &["commit", "--", message])?;
        let data = event(&events, "revisionCommitRevision")?;
        let revision = data["revision"]
            .as_str()
            .context("未返回合并检查点，请核对 Lore 历史")?;
        ensure!(
            data["repository"] == repository
                && data["parent"] == preview.target.revision
                && data["parentOther"] == preview.source.revision,
            "请在 Lore 中核对合并检查点 {revision} 的父版本"
        );
        Ok(revision.into())
    })();
    // Lore's instance registry is separate from the temporary directory.
    if ordinary(&stage.join(".lore/instance"), false) {
        let _ = run(
            parent,
            &["--repository", dir, "repository", "instance", "delete"],
        );
    }
    let revision = result?;
    let next = Tip {
        branch: preview.target.branch.clone(),
        revision,
    };
    let sync = || -> Result<()> {
        let before = scan(root, true)?;
        ensure!(
            before.repository == repository
                && before.branch == next.branch
                && before.revision == preview.target.revision
                && before.local_revision == next.revision
                && blocked(&before, "主项目").is_none(),
            "主项目已变化"
        );
        switch(root, &next, Some(&reviewed))?;
        verify_tip(root, "主项目", &repository, &next)
    };
    sync().with_context(|| {
        format!(
            "已创建合并检查点 {}，主项目同步未完成，请在 Lore 中检查并同步",
            next.revision
        )
    })?;
    Ok(next.revision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lore;
    use serde_json::json;
    use std::fs;

    #[test]
    fn reject_incomplete_or_unsafe_diff_events() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let events = [
            json!({"tagName":"branchDiffChangeBegin", "data":{"changesCount":1}}),
            json!({"tagName":"branchDiffConflictBegin", "data":{"conflictsCount":0}}),
            json!({"tagName":"branchDiffChange", "data":{"change":{"action":"add", "path":"level.txt", "fromPath":""}}}),
            json!({"tagName":"fileDiff", "data":{"path":"level.txt", "patch":"+level"}}),
        ];
        let parse = |input: &[Value]| parse_files(root, root, input, &mut None);
        assert_eq!(parse(&events)?[0].patch, "+level");
        assert!(parse(&events[..2]).is_err());
        for path in [
            "../other",
            ".lore/config.toml",
            "credentials.json",
            "target/x",
            "src/.env",
        ] {
            let mut invalid = events.clone();
            invalid[2]["data"]["change"]["path"] = json!(path);
            invalid[3]["data"]["path"] = json!(path);
            assert!(parse(&invalid).is_err());
        }
        let mut unrelated = events;
        unrelated[3]["data"]["path"] = json!("other.txt");
        assert!(parse(&unrelated).is_err());
        Ok(())
    }

    #[test]
    #[ignore = "需要本机 Lore CLI 0.16.0"]
    fn lore_merge_accepts_a_staged_directory_deletion() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("game");
        fs::create_dir_all(root.join("src"))?;
        fs::create_dir(root.join("maps"))?;
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\n[workspace]\n",
        )?;
        fs::write(root.join("src/main.rs"), "fn main() {}\n")?;
        fs::write(root.join("maps/old.txt"), "forest")?;
        let base = Project::load(&root, None)?;
        lore::initialize_game(&base.root)?;
        let source = branches::create(&base, "levels")?.root;
        // External Lore can stage a directory as a single deletion.
        fs::rename(source.join("maps"), source.join("zones"))?;
        run(&source, &["stage", "--scan", "."])?;
        run(&source, &["commit", "--", "调整目录"])?;
        let preview = compare(&base, "levels")?;
        assert_eq!(preview.files.len(), 2);
        apply(&base, "levels", &preview.expected(), &[], "更新地图")?;
        assert!(!root.join("maps/old.txt").try_exists()?);
        assert_eq!(fs::read_to_string(root.join("zones/old.txt"))?, "forest");
        let instances = run(&root, &["repository", "instance", "list"])?;
        assert_eq!(
            instances
                .iter()
                .filter(|e| e["tagName"] == "repositoryInstance")
                .count(),
            2
        );
        Ok(())
    }
}
