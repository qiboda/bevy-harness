//! Read-only Markdown and local illustrations for the current game workspace.
use crate::{assets, workspace::resolve};
use anyhow::{Result, ensure};
use serde::Serialize;
use std::{fs, io::Read, path::Path};

const MIB: usize = 1024 * 1024;
const MAX_NOTES: usize = 512;

#[derive(Serialize, Default)]
pub struct Catalog {
    notes: Vec<Note>,
    truncated: bool,
}

#[derive(Serialize)]
struct Note {
    path: String,
    text: String,
}

fn visible(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['\\', ':', '\0'])
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "target" | "node_modules" | "engines" | "dist" | "vendor"
        )
}

pub fn list(root: &Path) -> Result<Catalog> {
    let mut catalog = Catalog::default();
    let mut folders = vec![String::new()];
    let mut remaining = 8 * MIB;
    let mut budget = 24_000;
    'scan: while let Some(folder) = folders.pop() {
        let dir = resolve(root, &folder)?;
        let mut children = vec![];
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) if folder.is_empty() => return Err(e.into()),
            Err(_) => {
                catalog.truncated = true;
                continue;
            }
        };
        for entry in entries {
            if budget == 0 || catalog.notes.len() == MAX_NOTES {
                catalog.truncated = true;
                break 'scan;
            }
            budget -= 1;
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|s| visible(s)) else {
                continue;
            };
            let meta = entry.metadata()?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            let path = format!("{folder}{name}");
            if meta.is_dir() {
                children.push(format!("{path}/"));
            } else if meta.is_file() && name.to_ascii_lowercase().ends_with(".md") {
                let limit = remaining.min(MIB);
                if meta.len() > limit as u64 {
                    catalog.truncated = true;
                    continue;
                }
                let mut text = String::new();
                let result = fs::File::open(resolve(root, &path)?)
                    .and_then(|file| file.take(limit as u64 + 1).read_to_string(&mut text));
                if result.is_err() || text.len() > limit {
                    catalog.truncated = true;
                    continue;
                }
                remaining -= text.len();
                catalog.notes.push(Note { path, text });
            }
        }
        // Visit game documents before large asset trees, even in a monorepo.
        children.sort_by_cached_key(|s| {
            let name = s.to_ascii_lowercase();
            (!matches!(name.as_str(), "docs/" | "foam/"), name)
        });
        folders.extend(children.into_iter().rev());
    }
    catalog.notes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(catalog)
}

pub fn image(root: &Path, path: &str) -> Result<Vec<u8>> {
    ensure!(
        path.split('/').all(visible)
            && matches!(
                path.rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif"
            ),
        "仅支持工作区内的文档图片"
    );
    assets::read_file(root, Path::new(""), path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_read_only_preview() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        assert!(list(root)?.notes.is_empty());
        for dir in [
            ".git",
            ".bevy-harness",
            "target",
            "node_modules",
            "docs/系统",
        ] {
            fs::create_dir_all(root.join(dir))?;
            fs::write(root.join(dir).join("角色.md"), "# 角色\n[[战斗]]")?;
        }
        fs::write(root.join("README.MD"), "[[角色]]")?;
        fs::write(root.join("docs/invalid.md"), [255])?;
        fs::write(root.join("docs/large.md"), vec![b'a'; MIB + 1])?;
        fs::write(root.join("docs/map.png"), b"map")?;
        let result = list(root)?;
        assert!(result.truncated);
        assert_eq!(result.notes.len(), 2);
        assert!(
            result
                .notes
                .iter()
                .any(|n| n.path == "docs/系统/角色.md" && n.text.contains("[[战斗]]"))
        );
        assert_eq!(image(root, "docs/map.png")?, b"map");
        for bad in [
            "../map.png",
            "docs/../docs/map.png",
            ".git/a.png",
            "docs/invalid.md",
            "docs/map.png:stream",
            "/docs/map.png",
            "target/a.jpg",
        ] {
            assert!(image(root, bad).is_err());
        }
        Ok(())
    }
}
