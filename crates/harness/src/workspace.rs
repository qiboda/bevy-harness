use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;

// The embedded agent only needs project files. Do not follow links out of
// the selected Cargo workspace or include dotfiles and build output.
pub(crate) fn resolve(root: &Path, relative: &str) -> Result<PathBuf> {
    let base = root.canonicalize()?;
    let mut path = base.clone();
    for part in Path::new(relative).components() {
        let Component::Normal(part) = part else {
            anyhow::bail!("请使用工作区相对路径")
        };
        let name = part.to_string_lossy();
        ensure!(
            !name.starts_with('.')
                && !name.contains(':')
                && !matches!(
                    name.to_ascii_lowercase().as_str(),
                    "target" | "node_modules"
                ),
            "不支持此路径"
        );
        path.push(part);
        if path.try_exists()? {
            ensure!(
                !path.symlink_metadata()?.is_symlink() && path.canonicalize()?.starts_with(&base),
                "禁止工作区外路径或符号链接"
            );
        }
    }
    Ok(path)
}
fn text_path(path: &Path) -> Result<()> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    ensure!(
        matches!(
            ext,
            "rs" | "toml"
                | "ron"
                | "wgsl"
                | "glsl"
                | "vert"
                | "frag"
                | "md"
                | "txt"
                | "json"
                | "yaml"
                | "yml"
                | "csv"
                | "scn"
        ),
        "仅支持项目源码、着色器和文本资源"
    );
    Ok(())
}
fn read(path: &Path) -> Result<String> {
    if path.file_name().is_none_or(|name| name != "Cargo.lock") {
        text_path(path)?;
    }
    let meta = fs::metadata(path)?;
    ensure!(
        meta.is_file() && meta.len() <= 1024 * 1024,
        "只能读取不超过 1 MiB 的文本文件"
    );
    Ok(fs::read_to_string(path)?)
}

pub fn list(root: &Path, args: &Value) -> Result<Value> {
    let relative = args["path"].as_str().unwrap_or("");
    let base = resolve(root, relative)?;
    let mut entries = vec![];
    for item in fs::read_dir(&base)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || matches!(name.as_str(), "target" | "node_modules") {
            continue;
        }
        let kind = item.file_type()?;
        if kind.is_dir() || kind.is_file() {
            entries.push(if kind.is_dir() {
                format!("{name}/")
            } else {
                name
            });
        }
    }
    entries.sort();
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    Ok(
        json!({"path":relative,"total":entries.len(),"entries":entries.into_iter().skip(offset).take(200).collect::<Vec<_>>()}),
    )
}

pub fn source(root: &Path, args: &Value) -> Result<Value> {
    let relative = args["path"].as_str().context("path required")?;
    let text = read(&resolve(root, relative)?)?;
    let start = args["line"].as_u64().unwrap_or(1).max(1) as usize;
    let slice = text
        .split('\n')
        .skip(start - 1)
        .take(300)
        .collect::<Vec<_>>()
        .join("\n");
    Ok(json!({"path":relative,"line":start,"total":text.split('\n').count(),"text":slice}))
}

pub fn edit(root: &Path, args: &Value) -> Result<Value> {
    let relative = args["path"].as_str().context("path required")?;
    let path = resolve(root, relative)?;
    text_path(&path)?;
    let before = args["before"].as_str().context("before required")?;
    let after = args["after"].as_str().context("after required")?;
    let new = if before.is_empty() {
        ensure!(!path.try_exists()?, "新建文件时路径必须不存在");
        after.to_owned()
    } else {
        let current = read(&path)?;
        ensure!(
            current.matches(before).count() == 1,
            "原文必须恰好出现一次，请重新读取文件"
        );
        current.replacen(before, after, 1)
    };
    ensure!(new.len() <= 1024 * 1024, "文件超过 1 MiB");
    let parent = path.parent().context("missing parent")?;
    fs::create_dir_all(parent)?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(new.as_bytes())?;
    if before.is_empty() {
        tmp.persist_noclobber(&path)?;
    } else {
        tmp.as_file()
            .set_permissions(fs::metadata(&path)?.permissions())?;
        tmp.persist(&path)?;
    }
    Ok(json!({"path":relative,"bytes":new.len(),"created":before.is_empty()}))
}

#[test]
fn scoped_edits_preserve_original_on_ambiguous_match() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("Cargo.lock"), "version = 4").unwrap();
    assert_eq!(
        source(root, &json!({"path":"Cargo.lock"})).unwrap()["text"],
        "version = 4"
    );
    assert!(edit(root, &json!({"path":"Cargo.lock","before":"4","after":"3"})).is_err());
    let create = json!({"path":"src/hero.rs","before":"","after":"abc abc"});
    edit(root, &create).unwrap();
    assert!(edit(root, &create).is_err());
    assert!(
        edit(
            root,
            &json!({"path":"src/hero.rs","before":"abc","after":"xyz"})
        )
        .is_err()
    );
    assert_eq!(read(&root.join("src/hero.rs")).unwrap(), "abc abc");
    edit(
        root,
        &json!({"path":"src/hero.rs","before":"abc abc","after":"ok"}),
    )
    .unwrap();
    for path in [
        "../secret.rs",
        ".git/config",
        "/tmp/secret.rs",
        "target/x.rs",
    ] {
        assert!(resolve(root, path).is_err());
    }
}
