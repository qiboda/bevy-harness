//! The workbench validates the same manifest schema for all plugins.
pub mod atom;
use crate::workspace::resolve;
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{fs, io::Read, path::Path};

const DIRECTORY: &str = "harness-plugins";
const MAX_ENTRIES: usize = 256;
const MAX_FILES: usize = 32;
const MAX_BYTES: usize = 32 * 1024;

#[derive(Default, Serialize)]
pub struct PluginCatalog {
    files: Vec<Manifest>,
    errors: Vec<String>,
}

#[derive(Serialize)]
struct Manifest {
    name: String,
    text: String,
}

pub fn list(root: &Path) -> PluginCatalog {
    let mut catalog = PluginCatalog::default();
    if let Err(error) = scan(root, &mut catalog) {
        catalog.errors.push(format!("{DIRECTORY} · {error}"));
    }
    catalog
}

fn scan(root: &Path, catalog: &mut PluginCatalog) -> Result<()> {
    let dir = resolve(root, DIRECTORY).context("无法访问插件目录，请使用项目内的普通目录")?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => anyhow::bail!("无法读取插件目录，请检查目录类型和权限"),
    };
    let mut names = Vec::new();
    for (index, entry) in entries.enumerate() {
        if index == MAX_ENTRIES {
            catalog
                .errors
                .push(format!("插件目录只扫描前 {MAX_ENTRIES} 个条目"));
            break;
        }
        let Ok(entry) = entry else {
            catalog.errors.push("无法读取插件目录中的条目".into());
            continue;
        };
        let name = entry.file_name();
        if Path::new(&name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            match name.into_string() {
                Ok(name) => names.push(name),
                Err(_) => catalog.errors.push("插件文件名需要使用 UTF-8 编码".into()),
            }
        }
    }
    names.sort_unstable();
    if names.len() > MAX_FILES {
        catalog
            .errors
            .push(format!("仅按文件名读取前 {MAX_FILES} 份插件清单"));
        names.truncate(MAX_FILES);
    }
    for name in names {
        match read_manifest(root, &name) {
            Ok(text) => catalog.files.push(Manifest { name, text }),
            Err(error) => catalog.errors.push(format!("{name} · {error}")),
        }
    }
    Ok(())
}

fn read_manifest(root: &Path, name: &str) -> Result<String> {
    let path = resolve(root, &format!("{DIRECTORY}/{name}"))
        .context("路径不可用，不支持链接或重解析点")?;
    let meta = path.symlink_metadata().context("无法检查插件文件")?;
    ensure!(meta.is_file(), "插件清单必须是普通文件");
    ensure!(meta.len() <= MAX_BYTES as u64, "插件清单超过 32 KiB");
    let mut text = String::new();
    fs::File::open(path)
        .context("无法打开插件清单")?
        .take(MAX_BYTES as u64 + 1)
        .read_to_string(&mut text)
        .context("无法读取插件清单，请使用 UTF-8 编码")?;
    ensure!(text.len() <= MAX_BYTES, "插件清单超过 32 KiB");
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_is_read_only_shallow_and_sorted() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let dir = root.join(DIRECTORY);
        let empty = list(root);
        assert!(empty.errors.is_empty() && empty.files.is_empty());
        assert!(!dir.exists());
        fs::create_dir_all(dir.join("nested"))?;
        fs::write(dir.join("nested/ignored.json"), "{}")?;
        fs::write(dir.join("ignored.js"), "")?;
        fs::write(dir.join("示例.JSON"), "\u{feff}{}")?;
        fs::write(dir.join("a.json"), "{")?;
        let catalog = list(root);
        assert!(catalog.errors.is_empty());
        assert_eq!(catalog.files.len(), 2);
        assert_eq!(catalog.files[0].name, "a.json");
        assert_eq!(catalog.files[0].text, "{");
        assert_eq!(catalog.files[1].name, "示例.JSON");
        assert_eq!(catalog.files[1].text, "{}");
        Ok(())
    }

    #[test]
    fn unreadable_manifests_do_not_hide_other_plugins() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join(DIRECTORY);
        fs::create_dir_all(dir.join("a.json"))?;
        fs::write(dir.join("b.json"), [255])?;
        fs::write(dir.join("c.json"), vec![b'x'; MAX_BYTES + 1])?;
        fs::write(dir.join("d.json"), vec![b'x'; MAX_BYTES])?;
        let catalog = list(tmp.path());
        assert_eq!(catalog.files.len(), 1);
        assert_eq!(catalog.files[0].name, "d.json");
        assert_eq!(catalog.errors.len(), 3);
        assert!(catalog.errors[0].contains("普通文件"));
        assert!(catalog.errors[1].contains("UTF-8"));
        assert!(catalog.errors[2].contains("32 KiB"));
        Ok(())
    }

    #[test]
    fn discovery_bounds_directory_and_file_counts() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join(DIRECTORY);
        fs::create_dir(&dir)?;
        for n in (0..=MAX_FILES).rev() {
            fs::write(dir.join(format!("{n:03}.json")), "{}")?;
        }
        let catalog = list(tmp.path());
        assert_eq!(catalog.files.len(), MAX_FILES);
        assert_eq!(catalog.files[0].name, "000.json");
        assert_eq!(catalog.errors.len(), 1);
        for n in MAX_FILES + 1..=MAX_ENTRIES {
            fs::write(dir.join(format!("{n:03}.json")), "{}")?;
        }
        let catalog = list(tmp.path());
        assert_eq!(catalog.files.len(), MAX_FILES);
        assert_eq!(catalog.errors.len(), 2);
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn links_cannot_redirect_discovery() -> Result<()> {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir()?;
        let outside = tempfile::tempdir()?;
        let file = outside.path().join("other.json");
        fs::write(&file, "{}")?;
        let dir = tmp.path().join(DIRECTORY);
        symlink(outside.path(), &dir)?;
        assert!(list(tmp.path()).files.is_empty());
        fs::remove_file(&dir)?;
        fs::create_dir(&dir)?;
        symlink(file, dir.join("other.json"))?;
        let catalog = list(tmp.path());
        assert!(catalog.files.is_empty());
        assert_eq!(catalog.errors.len(), 1);
        Ok(())
    }
}
