//! One embedded Agent turn. Never expose a history, repository path or raw CLI error.
use crate::{lore, workspace};
use anyhow::{Context, Result, anyhow, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, path::Path};

pub struct Session {
    repository: String,
    branch: String,
    revision: String,
    // A missing entry is untouched. None permanently excludes a dirty or
    // externally changed file. Some holds exactly the last successful write.
    edits: Option<HashMap<String, Option<String>>>,
}

fn readable(root: &Path, relative: &str) -> bool {
    let path = Path::new(relative);
    !relative.starts_with('.')
        && (workspace::text_path(path).is_ok()
            || path.file_name().is_some_and(|s| s == "Cargo.lock"))
        && !relative.split(['/', '.', '-', '_']).any(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "password"
                    | "token"
                    | "tokens"
                    | "credential"
                    | "credentials"
                    | "secret"
                    | "secrets"
                    | "apikey"
            )
        })
        && lore::allowed(root, relative)
}

// An ignored, untracked user file is absent from 'status --scan' too.
fn clean_file(root: &Path, path: &str, revision: &str) -> bool {
    lore::run(
        root,
        &[
            "file",
            "info",
            "--revision",
            revision,
            "--local",
            "--",
            path,
        ],
    )
    .is_ok_and(|events| {
        events.iter().any(|event| {
            let data = &event["data"];
            event["tagName"] == "fileInfo"
                && data["path"] == path
                && data["isFile"] == true
                && data["flagAdded"] == false
                && data["flagModified"] == false
                && data["flagDeleted"] == false
                && data["flagConflict"] == false
        })
    })
}

impl Session {
    pub(super) fn open(root: &Path, isolated_edit: bool) -> Option<Self> {
        let state = lore::scan(root, true).ok()?;
        let writable = isolated_edit
            && state.blocked.is_none()
            && state
                .branch
                .strip_prefix("agent-")
                .is_some_and(|s| !s.is_empty());
        Some(Self {
            repository: state.repository,
            branch: state.branch,
            revision: state.revision,
            edits: writable.then(|| state.changes.into_iter().map(|c| (c.path, None)).collect()),
        })
    }

    pub(super) fn tools(&self, edit: bool) -> Vec<Value> {
        let mut tools = vec![super::tool(
            "bevy_lore",
            "Read the current local branch, revision and text file changes (200 per page). Pass a changed path for its current diff.",
            json!({"path":{"type":"string"},"offset":{"type":"integer","minimum":0}}),
            &[],
        )];
        if edit && self.edits.is_some() {
            tools.push(super::tool(
                "bevy_checkpoint",
                "Only when explicitly requested by the user this turn, create a local checkpoint of listed files originally clean and written only by bevy_edit in this isolated workspace. Never push or merge.",
                json!({"paths":{"type":"array","minItems":1,"maxItems":4096,"uniqueItems":true,"items":{"type":"string"}}}),
                &["paths"],
            ));
        }
        tools
    }

    fn same_branch(&self, state: &lore::Status) -> bool {
        self.repository == state.repository && self.branch == state.branch
    }

    pub(super) fn query(&self, root: &Path, args: Value) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Query {
            path: Option<String>,
            #[serde(default)]
            offset: usize,
        }
        let Query { path, offset } = serde_json::from_value(args)?;
        let mut state =
            lore::scan(root, true).map_err(|_| anyhow!("当前工作区的 Lore 状态不可用"))?;
        ensure!(self.same_branch(&state), "本轮工作区或分支已变化");
        let mut result = json!({"branch":state.branch,"revision":state.revision});
        if let Some(path) = path {
            ensure!(
                offset == 0 && readable(root, &path),
                "仅能查看当前项目的文本变更"
            );
            let diff = lore::diff(root, Some(&path), None)
                .map_err(|_| anyhow!("无法读取该文件的当前差异"))?;
            let end = diff.floor_char_boundary(64 * 1024);
            result["path"] = json!(path);
            result["diff"] = json!(&diff[..end]);
            result["truncated"] = json!(end < diff.len());
        } else {
            state.changes.retain(|c| readable(root, &c.path));
            result["total"] = json!(state.changes.len());
            result["offset"] = json!(offset);
            result["changes"] = json!(
                state
                    .changes
                    .into_iter()
                    .skip(offset)
                    .take(200)
                    .collect::<Vec<_>>()
            );
        }
        Ok(result)
    }

    // Markdown must continue through the document review workflow.
    pub(super) fn tracks(&self, args: &Value) -> bool {
        self.edits.is_some()
            && args["path"]
                .as_str()
                .is_some_and(|s| !workspace::markdown(Path::new(s)))
    }

    pub(super) fn edit(&mut self, root: &Path, args: &Value) -> Result<Value> {
        let path = args["path"]
            .as_str()
            .context("path required")?
            .replace(std::path::MAIN_SEPARATOR, "/");
        let edits = self.edits.as_ref().context("未启用工作区检查点")?;
        let (result, written) = workspace::edit_tracked(root, args, |before| {
            if let Some(previous) = edits.get(&path) {
                return previous.as_deref().is_some_and(|s| Some(s) == before);
            }
            // The user may have changed the file since this turn began.
            readable(root, &path)
                && lore::scan(root, true).is_ok_and(|state| {
                    self.same_branch(&state)
                        && state.revision == self.revision
                        && state.blocked.is_none()
                        && !state.changes.iter().any(|c| c.path == path)
                })
                && (before.is_none() || clean_file(root, &path, &self.revision))
        })?;
        self.edits.as_mut().unwrap().insert(path, written);
        Ok(result)
    }

    pub(super) fn checkpoint(&mut self, root: &Path, args: Value) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            paths: Vec<String>,
        }
        let Request { paths } = serde_json::from_value(args)?;
        let edits = self
            .edits
            .as_ref()
            .context("仅可在独立工作区的 Agent 分支创建检查点")?;
        ensure!(
            paths
                .iter()
                .all(|p| edits.get(p).is_some_and(Option::is_some)),
            "只能提交本轮通过 bevy_edit 修改的原本干净的文本文件"
        );
        let next = lore::commit_checked(
            root,
            &self.revision,
            &paths,
            "Agent 工作区检查点",
            |state| {
                ensure!(self.same_branch(state), "工作区或分支已变化");
                for p in &paths {
                    ensure!(
                        readable(root, p)
                            && workspace::snapshot(&workspace::resolve(root, p)?)? == edits[p],
                        "文件已被外部修改"
                    );
                }
                Ok(())
            },
        )
        .map_err(|_| anyhow!("工作区、暂存或文件内容已变化，或 Lore 操作失败。请在版本页核对。"))?;
        self.revision = next.revision;
        let edits = self.edits.as_mut().unwrap();
        for p in &paths {
            edits.remove(p);
        }
        Ok(json!({"branch":self.branch,"revision":self.revision,"paths":paths}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn lore_only_shows_public_project_text() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        assert!(Session::open(root, true).is_none());
        for name in [
            "src/game.rs",
            "Cargo.toml",
            "assets/火焰.wgsl",
            "Cargo.lock",
        ] {
            assert!(readable(root, name), "{name}");
        }
        for name in [
            "target/game.rs",
            "../other/notes.md",
            ".gitignore",
            ".loreignore",
            ".lore/config.toml",
            "src/.private/readme.md",
            "credentials.json",
            "secrets/data.yml",
            "assets/model.glb",
            "profile/access_token.txt",
            "shared/private.key",
            "C:/game.rs",
        ] {
            assert!(!readable(root, name), "{name}");
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires Lore CLI 0.16.0 on PATH"]
    fn lore_agent_checkpoint_keeps_user_changes_out() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        lore::run(root, &["repository", "create", "agent-test"])?;
        let files = ["game.rs", "dirty.rs", "outside.rs", "late.rs"].map(String::from);
        for file in &files {
            fs::write(root.join(file), "original")?;
        }
        let initial = lore::scan(root, true)?;
        let base = lore::commit(root, &initial.revision, &files, "private description")?;
        assert_eq!(Session::open(root, true).unwrap().tools(true).len(), 1);
        lore::run(root, &["branch", "create", "agent-test"])?;
        fs::write(root.join("dirty.rs"), "user")?;
        fs::write(root.join(".gitignore"), "target/")?;
        fs::write(root.join(".loreignore"), "ignored.rs\n")?;
        fs::write(root.join("ignored.rs"), "user")?;
        assert!(!clean_file(root, "ignored.rs", &base.revision));
        fs::write(root.join("credentials.toml"), "")?;
        let mut main = Session::open(root, false).unwrap();
        assert_eq!(main.tools(true).len(), 1);
        assert!(
            main.checkpoint(root, json!({"paths":["dirty.rs"]}))
                .is_err()
        );
        let mut turn = Session::open(root, true).unwrap();
        assert_eq!(turn.tools(false).len(), 1);
        assert_eq!(turn.tools(true).len(), 2);
        assert!(!turn.tracks(&json!({"path":"notes.MD"})));
        let summary = turn.query(root, json!({}))?;
        assert_eq!(summary["branch"], "agent-test");
        assert_eq!(summary["total"], 1);
        assert_eq!(summary["changes"][0]["path"], "dirty.rs");
        assert!(!summary.to_string().contains("private description"));
        assert!(summary.get("history").is_none());
        assert!(turn.query(root, json!({"revision":base.revision})).is_err());
        assert!(
            turn.query(root, json!({"path":"credentials.toml"}))
                .is_err()
        );
        assert!(
            turn.query(root, json!({"path":"dirty.rs"}))?["diff"]
                .as_str()
                .unwrap()
                .contains("user")
        );

        fs::write(root.join("late.rs"), "late change")?;
        for (path, before) in [
            ("dirty.rs", "user"),
            ("ignored.rs", "user"),
            ("late.rs", "late change"),
            ("outside.rs", "original"),
            ("game.rs", "original"),
            ("src/new.rs", ""),
        ] {
            turn.edit(root, &json!({"path":path, "before":before,"after":"first"}))?;
        }
        fs::write(root.join("outside.rs"), "external")?;
        fs::write(root.join(".loreignore"), "")?;
        let attempt = |path: &str| json!({"paths":[path]});
        for path in [
            "outside.rs",
            "dirty.rs",
            "ignored.rs",
            "late.rs",
            "notes.md",
            "../other.rs",
        ] {
            assert!(turn.checkpoint(root, attempt(path)).is_err(), "{path}");
        }
        // A follow-up replacement must not reclassify an external change as ours.
        turn.edit(
            root,
            &json!({"path":"outside.rs","before":"external","after":"second"}),
        )?;
        assert!(turn.checkpoint(root, attempt("outside.rs")).is_err());
        turn.edit(
            root,
            &json!({"path":"game.rs","before":"first","after":"second"}),
        )?;
        assert!(
            turn.checkpoint(root, json!({"paths":["game.rs"],"message":"custom"}))
                .is_err()
        );
        assert!(
            turn.checkpoint(root, json!({"paths":["game.rs","late.rs"]}))
                .is_err()
        );
        assert_eq!(lore::scan(root, true)?.revision, base.revision);
        let result = turn.checkpoint(root, json!({"paths":["game.rs","src/new.rs"]}))?;
        assert_ne!(result["revision"], base.revision);
        let summary = turn.query(root, json!({}))?;
        assert_eq!(summary["total"], 4);
        assert_eq!(summary["revision"], result["revision"]);
        assert!(turn.checkpoint(root, attempt("game.rs")).is_err());
        let mut next = Session::open(root, true).unwrap();
        assert!(next.checkpoint(root, attempt("outside.rs")).is_err());
        Ok(())
    }
}
