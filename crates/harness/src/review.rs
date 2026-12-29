//! Markdown changes stay outside the checkout until the desktop approves a specific revision.
use crate::{branches, runner::archive, workspace};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub path: String,
    pub created: bool,
}

#[derive(Serialize, Deserialize)]
struct Pending {
    root: PathBuf,
    #[serde(flatten)]
    entry: Entry,
    before: Option<String>,
    after: String,
}

#[derive(Serialize)]
pub struct Preview {
    pub before: Option<String>,
    pub after: String,
    pub conflict: bool,
}

fn directory(root: &Path) -> Result<PathBuf> {
    Ok(archive(root)?.join("document-reviews"))
}

fn record(root: &Path, relative: &str) -> Result<PathBuf> {
    let mut name = DefaultHasher::new();
    // Never use a caller-supplied path as a filename in the application data directory.
    if cfg!(windows) {
        relative.to_lowercase().hash(&mut name);
    } else {
        relative.hash(&mut name);
    }
    Ok(directory(root)?.join(format!("{:016x}.json", name.finish())))
}

fn load(root: &Path, relative: &str, id: &str) -> Result<Pending> {
    let file = record(root, relative)?;
    let pending: Pending =
        serde_json::from_slice(&fs::read(&file).context("找不到待审阅修改，请刷新文档")?)?;
    ensure!(
        pending.root == root
            && pending.entry.id == id
            && pending.entry.path == relative
            && workspace::markdown(Path::new(relative))
            && pending.entry.created == pending.before.is_none()
            && pending.after.len() <= 1024 * 1024,
        "修改建议已变化或不属于此工作区，请重新审阅"
    );
    Ok(pending)
}

pub fn list(root: &Path) -> Result<Vec<Entry>> {
    let root = root.canonicalize()?;
    let dir = directory(&root)?;
    if !dir.try_exists()? {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for file in fs::read_dir(dir)? {
        let file = file?;
        if !file.file_type()?.is_file() || file.path().extension().is_none_or(|e| e != "json") {
            continue;
        }
        // The overview does not send the document bodies to the WebView.
        let bytes = match fs::read(file.path()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            result => result?,
        };
        let entry: Entry = serde_json::from_slice(&bytes)?;
        ensure!(
            record(&root, &entry.path)? == file.path(),
            "文档审阅记录与路径不匹配"
        );
        entries.push(entry);
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

fn unchanged(root: &Path, change: &Pending) -> Result<PathBuf> {
    let path = workspace::resolve(root, &change.entry.path)?;
    ensure!(
        workspace::snapshot(&path)? == change.before,
        "文档已在外部变更，未覆盖当前文件。请拒绝旧建议后重新生成。"
    );
    Ok(path)
}

pub fn preview(root: &Path, relative: &str, id: &str) -> Result<Preview> {
    let root = root.canonicalize()?;
    let change = load(&root, relative, id)?;
    Ok(Preview {
        conflict: unchanged(&root, &change).is_err(),
        before: change.before,
        after: change.after,
    })
}

pub fn decide(root: &Path, relative: &str, id: &str, accept: bool) -> Result<()> {
    let root = root.canonicalize()?;
    let _lease = branches::edit_lease(&root)?;
    let change = load(&root, relative, id)?;
    if accept {
        let path = unchanged(&root, &change)?;
        workspace::persist(&path, change.before.as_deref(), &change.after)?;
    }
    fs::remove_file(record(&root, relative)?)?;
    Ok(())
}

/// One MCP process per turn. Only this turn can reread and refine its own proposals.
#[derive(Default)]
pub struct Drafts {
    pub only: bool,
    owned: HashMap<PathBuf, String>,
}

impl Drafts {
    fn location(root: &Path, args: &Value) -> Result<(PathBuf, String)> {
        let path = workspace::resolve(root, args["path"].as_str().context("path required")?)?;
        let relative = path
            .strip_prefix(root)?
            .to_str()
            .context("无效文档路径")?
            .replace('\\', "/");
        Ok((path, relative))
    }

    pub(crate) fn read(&self, root: &Path, args: &Value) -> Result<Value> {
        if !self.owned.is_empty() {
            let root = root.canonicalize()?;
            let (_, relative) = Self::location(&root, args)?;
            if let Some(id) = self.owned.get(&record(&root, &relative)?) {
                let change = load(&root, &relative, id)?;
                let mut result = workspace::lines(&relative, &change.after, args);
                result["pendingReview"] = json!(true);
                return Ok(result);
            }
        }
        workspace::source(root, args)
    }

    pub(crate) fn edit(&mut self, root: &Path, args: &Value) -> Result<Value> {
        let root = root.canonicalize()?;
        let (path, relative) = Self::location(&root, args)?;
        if !workspace::markdown(&path) {
            ensure!(!self.only, "文档 Agent 只能提议修改 Markdown 文档");
            return workspace::edit(&root, args);
        }
        let file = record(&root, &relative)?;
        let (before, after) = if let Some(id) = self.owned.get(&file) {
            let previous = load(&root, &relative, id)?;
            (
                previous.before,
                workspace::replacement(Some(&previous.after), args)?,
            )
        } else {
            ensure!(
                !file.try_exists()?,
                "此文档已有待审阅修改，请先在文档页接受或拒绝"
            );
            let before = workspace::snapshot(&path)?;
            let after = workspace::replacement(before.as_deref(), args)?;
            (before, after)
        };
        if before.as_ref() == Some(&after) {
            if self.owned.contains_key(&file) {
                fs::remove_file(&file)?;
                self.owned.remove(&file);
            }
            return Ok(json!({"path":relative,"unchanged":true,"pendingReview":false}));
        }
        let entry = Entry {
            id: Uuid::new_v4().simple().to_string(),
            path: relative,
            created: before.is_none(),
        };
        let dir = directory(&root)?;
        fs::create_dir_all(&dir)?;
        let change = Pending {
            root,
            entry,
            before,
            after,
        };
        let mut temp = NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(&mut temp, &change)?;
        if self.owned.contains_key(&file) {
            temp.persist(&file)?;
        } else {
            temp.persist_noclobber(&file)?;
        }
        self.owned.insert(file, change.entry.id);
        Ok(
            json!({"path":change.entry.path,"bytes":change.after.len(),"pendingReview":true,"saved":false}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_approved_revision_replaces_the_exact_original() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let path = "规则.MD";
        let original = "\u{feff}---\r\ntitle: 技能\r\n---\r\n原文\r\n";
        fs::write(root.join(path), original)?;
        let mut turn = Drafts::default();
        let edit = json!({"path":path,"before":"原文","after":"草稿"});
        assert_eq!(turn.edit(root, &edit)?["pendingReview"], true);
        let old = list(root)?.pop().unwrap();
        let read = json!({"path":path});
        assert_eq!(
            turn.read(root, &read)?["text"],
            original.replace("原文", "草稿")
        );
        assert_eq!(Drafts::default().read(root, &read)?["text"], original);
        assert!(Drafts::default().edit(root, &edit).is_err());
        turn.edit(root, &json!({"path":path,"before":"草稿","after":"定稿"}))?;
        let mut entries = list(root)?;
        assert_eq!(entries.len(), 1);
        let change = entries.pop().unwrap();
        let view = preview(root, path, &change.id)?;
        assert_eq!(view.before.as_deref(), Some(original));
        assert_eq!(view.after, original.replace("原文", "定稿"));
        assert!(!view.conflict);
        assert!(!change.created);
        assert!(decide(root, path, &old.id, true).is_err());
        assert!(decide(root, "../规则.MD", &change.id, true).is_err());
        let lease = branches::edit_lease(root)?;
        assert!(decide(root, path, &change.id, true).is_err());
        drop(lease);
        assert_eq!(fs::read_to_string(root.join(path))?, original);
        decide(root, path, &change.id, true)?;
        assert_eq!(fs::read_to_string(root.join(path))?, view.after);
        assert!(list(root)?.is_empty());
        assert!(decide(root, path, &change.id, true).is_err());
        Ok(())
    }

    #[test]
    fn new_files_are_virtual_until_approved_and_never_clobber_external_changes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let mut turn = Drafts {
            only: true,
            ..Default::default()
        };
        for path in [
            "../escape.md",
            ".git/test.md",
            "target/x.md",
            "src/main.rs",
            "Cargo.toml",
        ] {
            assert!(
                turn.edit(root, &json!({"path":path,"before":"","after":"x"}))
                    .is_err()
            );
        }
        let path = "docs/新建.md";
        let create = json!({"path":path,"before":"","after":"初稿"});
        turn.edit(root, &create)?;
        assert!(turn.edit(root, &create).is_err());
        let entry = list(root)?.pop().unwrap();
        assert!(entry.created);
        assert!(preview(root, path, &entry.id)?.before.is_none());
        decide(root, path, &entry.id, false)?;
        assert!(!root.join("docs").exists());
        Drafts::default().edit(root, &create)?;
        let entry = list(root)?.pop().unwrap();
        fs::create_dir(root.join("docs"))?;
        fs::write(root.join(path), "外部新建")?;
        assert!(preview(root, path, &entry.id)?.conflict);
        assert!(decide(root, path, &entry.id, true).is_err());
        decide(root, path, &entry.id, false)?;
        assert_eq!(fs::read_to_string(root.join(path))?, "外部新建");

        let mut turn = Drafts::default();
        turn.edit(
            root,
            &json!({"path":path,"before":"外部新建","after":"建议"}),
        )?;
        turn.edit(
            root,
            &json!({"path":"docs/index.md","before":"","after":"总览"}),
        )?;
        let entries = list(root)?;
        assert_eq!(entries.len(), 2);
        for entry in entries {
            if entry.created {
                decide(root, &entry.path, &entry.id, true)?;
                assert_eq!(fs::read_to_string(root.join(&entry.path))?, "总览");
            } else {
                fs::write(root.join(path), "外部又改了")?;
                assert!(decide(root, path, &entry.id, true).is_err());
                assert_eq!(fs::read_to_string(root.join(path))?, "外部又改了");
                decide(root, path, &entry.id, false)?;
            }
        }
        assert!(list(root)?.is_empty());
        Ok(())
    }

    #[test]
    fn reverting_a_proposal_removes_it_without_writing() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::write(root.join("a.md"), "abc")?;
        let mut turn = Drafts::default();
        turn.edit(root, &json!({"path":"a.md","before":"a","after":"x"}))?;
        turn.edit(root, &json!({"path":"a.md","before":"x","after":"a"}))?;
        assert!(list(root)?.is_empty());
        assert_eq!(fs::read_to_string(root.join("a.md"))?, "abc");
        Ok(())
    }
}
