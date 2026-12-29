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
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            ensure!(meta.file_attributes() & 0x400 == 0, "禁止使用重解析点");
        }
        ensure!(
            !meta.is_symlink() && path.canonicalize()?.starts_with(&base),
            "禁止工作区外路径或符号链接"
        );
    }
    Ok(path)
}
pub(crate) fn markdown(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

pub(crate) fn text_path(path: &Path) -> Result<()> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    ensure!(
        markdown(path)
            || matches!(
                ext,
                "rs" | "toml"
                    | "ron"
                    | "wgsl"
                    | "glsl"
                    | "vert"
                    | "frag"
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
    // Asset references can be inspected as text without enabling writes to them.
    let asset = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("wesl") || ext.eq_ignore_ascii_case("gltf"));
    if !asset && path.file_name().is_none_or(|name| name != "Cargo.lock") {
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
    Ok(lines(relative, &text, args))
}

pub(crate) fn lines(relative: &str, text: &str, args: &Value) -> Value {
    let start = args["line"].as_u64().unwrap_or(1).max(1) as usize;
    let slice = text
        .split('\n')
        .skip(start - 1)
        .take(300)
        .collect::<Vec<_>>()
        .join("\n");
    json!({"path":relative,"line":start,"total":text.split('\n').count(),"text":slice})
}

pub(crate) fn snapshot(path: &Path) -> Result<Option<String>> {
    if path.try_exists()? {
        Ok(Some(read(path)?))
    } else {
        Ok(None)
    }
}

pub(crate) fn replacement(current: Option<&str>, args: &Value) -> Result<String> {
    let before = args["before"].as_str().context("before required")?;
    let after = args["after"].as_str().context("after required")?;
    let new = if before.is_empty() {
        ensure!(current.is_none(), "新建文件时路径必须不存在");
        after.to_owned()
    } else {
        let current = current.context("文件不存在，无法替换原文")?;
        ensure!(
            current.matches(before).count() == 1,
            "原文必须恰好出现一次，请重新读取文件"
        );
        current.replacen(before, after, 1)
    };
    ensure!(new.len() <= 1024 * 1024, "文件超过 1 MiB");
    Ok(new)
}

pub(crate) fn persist(path: &Path, original: Option<&str>, new: &str) -> Result<()> {
    let parent = path.parent().context("missing parent")?;
    if original.is_none() {
        ensure!(!path.try_exists()?, "文件已存在，未覆盖新文件");
    }
    fs::create_dir_all(parent)?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(new.as_bytes())?;
    if let Some(original) = original {
        tmp.as_file()
            .set_permissions(fs::metadata(path)?.permissions())?;
        ensure!(read(path)? == original, "文件已在外部修改，未覆盖当前内容");
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    Ok(())
}

pub fn edit(root: &Path, args: &Value) -> Result<Value> {
    Ok(edit_tracked(root, args, |_| false)?.0)
}

// Inspect the exact original used for replacement. Return the written bytes to
// the caller only after persistence succeeds, without rereading a mutable file.
pub(crate) fn edit_tracked(
    root: &Path,
    args: &Value,
    track: impl FnOnce(Option<&str>) -> bool,
) -> Result<(Value, Option<String>)> {
    let relative = args["path"].as_str().context("path required")?;
    let path = resolve(root, relative)?;
    text_path(&path)?;
    ensure!(!markdown(&path), "Markdown 修改必须先在文档页审阅");
    let original = snapshot(&path)?;
    let new = replacement(original.as_deref(), args)?;
    let retain = track(original.as_deref());
    persist(&path, original.as_deref(), &new)?;
    let result = json!({"path":relative,"bytes":new.len(),"created":original.is_none()});
    Ok((result, retain.then_some(new)))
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
    for path in ["lamp.gltf", "lamp.WESL"] {
        fs::write(root.join(path), "sample").unwrap();
        assert_eq!(
            source(root, &json!({"path":path})).unwrap()["text"],
            "sample"
        );
        assert!(edit(root, &json!({"path":path,"before":"sample","after":"new"})).is_err());
    }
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
