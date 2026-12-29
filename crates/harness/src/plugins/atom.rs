//! Read only the current package's data assets. The game owns row types and indexes.
mod install;
use crate::{assets, project::Project};
use anyhow::{Context, Result, ensure};
pub use install::{Status, install, status};
use serde_json::{Map, Value};
use std::{path::PathBuf, sync::OnceLock};

// 内置 Agent 每轮独占一个 MCP 进程。源码位置只供安装器查询，不写入子进程环境。
pub(super) static AGENT_SOURCE: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn set_agent_source(path: PathBuf) -> Result<()> {
    ensure!(path.is_absolute(), "ATOM 源码目录需要绝对路径");
    ensure!(AGENT_SOURCE.set(path).is_ok(), "ATOM 源码目录已设置");
    Ok(())
}

pub fn table(
    project: &Project,
    target: Option<&str>,
    path: &str,
) -> Result<Vec<Map<String, Value>>> {
    ensure!(
        path.starts_with("datatables/"),
        "仅支持 assets/datatables/ 内的数据表"
    );
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "json" | "toml" | "ron"),
        "仅支持 JSON、RON 和 TOML 表"
    );
    let bytes = assets::read(project, target, path)?;
    let text = std::str::from_utf8(&bytes)?.trim_start_matches('\u{feff}');
    let mut data: Value = match ext.as_str() {
        "json" => serde_json::from_str(text).context("无法解析 JSON 表")?,
        "toml" => toml::from_str(text).context("无法解析 TOML 表")?,
        "ron" => ron::from_str(text).context("无法解析 RON 表")?,
        _ => unreachable!(),
    };
    if let Some(map) = data.as_object_mut() {
        data = map.remove("rows").context("数据表缺少 rows 字段")?;
    }
    let Value::Array(mut rows) = data else {
        anyhow::bail!("数据表需要行数组或含 rows 数组的对象");
    };
    for row in &mut rows {
        preserve_ids(row);
    }
    rows.into_iter()
        .enumerate()
        .map(|(i, row)| match row {
            Value::Object(row) => Ok(row),
            _ => anyhow::bail!("第 {} 行不是字段对象", i + 1),
        })
        .collect()
}

// JavaScript numbers cannot faithfully represent all u64/i64 primary keys.
fn preserve_ids(value: &mut Value) {
    const MAX_SAFE: u64 = (1 << 53) - 1;
    match value {
        Value::Number(n)
            if n.as_u64().is_some_and(|u| u > MAX_SAFE)
                || n.as_i64().is_some_and(|i| i.unsigned_abs() > MAX_SAFE) =>
        {
            *value = Value::String(n.to_string())
        }
        Value::Object(o) => o.values_mut().for_each(preserve_ids),
        Value::Array(a) => a.iter_mut().for_each(preserve_ids),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn atom_assets_follow_the_selected_package_and_data_table_layout() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        fs::write(
            root.join("Cargo.toml"),
            "[workspace]\nmembers=['game']\nresolver='3'",
        )?;
        fs::create_dir_all(root.join("game/src"))?;
        fs::write(
            root.join("game/Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\nedition='2024'",
        )?;
        fs::write(root.join("game/src/main.rs"), "fn main() {}")?;
        let project = Project::load(root, None)?;
        let target = Some("game/bin/game");
        let dir = root.join("game/assets");
        fs::create_dir_all(dir.join("datatables"))?;
        for (ext, text) in [
            ("json", "\u{feff}[{\"id\":1,\"name\":\"光\"}]"),
            ("ron", "[(id: 1, name: \"光\"),]"),
            ("toml", "rows = [{id=1, name='光'}]"),
        ] {
            let file = format!("datatables/items.{ext}");
            fs::write(dir.join(&file), text)?;
            let rows = table(&project, target, &file)?;
            assert_eq!(rows[0]["name"], "光");
            assert!(table(&project, None, &file).is_err());
        }
        fs::write(
            dir.join("datatables/ids.json"),
            r#"{"rows":[{"id":9007199254740993,"keys":[-9007199254740993,2]}]}"#,
        )?;
        let ids = table(&project, target, "datatables/ids.json")?;
        assert_eq!(ids[0]["id"], "9007199254740993");
        assert_eq!(ids[0]["keys"], serde_json::json!(["-9007199254740993", 2]));
        for ext in ["ability", "buff"] {
            let file = format!("sample.{ext}");
            fs::write(dir.join(&file), "entry")?;
            assert_eq!(assets::read(&project, target, &file)?, b"entry");
        }
        for text in ["{}", "[1]", "{\"rows\":false}", "invalid"] {
            fs::write(dir.join("datatables/x.json"), text)?;
            assert!(table(&project, target, "datatables/x.json").is_err());
        }
        fs::write(dir.join("outside.json"), "[]")?;
        for file in ["outside.json", "datatables/../outside.json"] {
            assert!(table(&project, target, file).is_err());
        }
        Ok(())
    }
}
