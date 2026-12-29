//! 游戏插件清单只描述受支持的源码与资产。注册入口由内置适配器生成，不执行清单文本。
use super::{Change, DIRECTORY, MANIFEST, read, resolve, snapshot};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};
use toml::{Table, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Catalog {
    schema: u32,
    pub plugins: BTreeMap<String, Plugin>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plugin {
    pub version: String,
    pub entry: String,
    pub requires: Vec<String>,
    pub crates: Vec<String>,
    features: Vec<String>,
    sources: Vec<String>,
    assets: Vec<String>,
    // 两项均只用于本地开发文档。工作台不执行来自项目的命令。
    #[serde(rename = "example")]
    _example: String,
    #[serde(rename = "test")]
    _test: String,
}

impl Catalog {
    pub fn load(root: &Path) -> Result<Self> {
        let text = read(root, "plugins/catalog.toml")?;
        ensure!(text.len() <= 32768, "ATOM 插件清单过大");
        let cat: Self = toml::from_str(&text).context("ATOM 插件清单格式错误")?;
        ensure!(cat.schema == 1, "不支持的 ATOM 插件清单版本");
        let mut names = BTreeSet::new();
        for (id, plugin) in &cat.plugins {
            // 清单不能把已编译的适配器指向另一个注册入口。
            match id.as_str() {
                "terrain" => ensure!(
                    plugin.entry == "atom_terrain::ResidentTerrainPlugin"
                        && plugin.sources.iter().any(|s| s == "wgsl"),
                    "地形需要 ResidentTerrainPlugin 和 WGSL 源码"
                ),
                "ability" => ensure!(
                    plugin.entry == "atom_ability::AbilitySubsystemPlugin"
                        && plugin.requires.iter().any(|s| s == "data"),
                    "技能需要 AbilitySubsystemPlugin 和数据表插件"
                ),
                "data" => ensure!(
                    plugin.entry == "atom_data::DataRegistryPlugin",
                    "数据表需要 DataRegistryPlugin"
                ),
                _ => {}
            }
            let valid = |name: &str| {
                name.starts_with("atom_")
                    && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            };
            ensure!(
                plugin.crates.first() == Some(&format!("atom_{id}"))
                    && plugin
                        .crates
                        .iter()
                        .all(|name| valid(name) && names.insert(name))
                    && plugin.entry.starts_with(&format!("atom_{id}::"))
                    && plugin.sources.iter().any(|s| s == "rs")
                    && plugin
                        .sources
                        .iter()
                        .all(|s| matches!(s.as_str(), "rs" | "wgsl"))
                    && plugin.assets.iter().all(|s| matches!(
                        s.as_str(),
                        "datatables" | "data/ability_graphs" | "data/buffs"
                    ))
                    && plugin
                        .features
                        .iter()
                        .all(|s| s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')),
                "ATOM 插件定义无效或包名重复 · {id}"
            );
        }
        Ok(cat)
    }

    /// 根据依赖顺序返回一次安装涉及的插件，拒绝循环引用和缺失的依赖。
    pub fn ordered(&self, id: &str) -> Result<Vec<&Plugin>> {
        fn visit<'a>(
            cat: &'a Catalog,
            id: &str,
            active: &mut BTreeSet<String>,
            out: &mut Vec<&'a Plugin>,
        ) -> Result<()> {
            let plugin = cat
                .plugins
                .get(id)
                .with_context(|| format!("清单缺少插件 · {id}"))?;
            if out.iter().any(|p| p.crates[0] == plugin.crates[0]) {
                return Ok(());
            }
            ensure!(active.insert(id.to_owned()), "ATOM 插件循环依赖 · {id}");
            for dep in &plugin.requires {
                visit(cat, dep, active, out)?;
            }
            active.remove(id);
            out.push(plugin);
            Ok(())
        }
        let mut out = Vec::new();
        visit(self, id, &mut BTreeSet::new(), &mut out)?;
        Ok(out)
    }
}

// 从原清单只取正常依赖，展开工作区的版本与特性。所有 Bevy 路径改由游戏提供。
fn runtime_manifest(
    root: &Path,
    workspace: &Table,
    plugin: &Plugin,
    name: &str,
    available: &BTreeSet<&str>,
) -> Result<String> {
    let raw = read(root, &format!("crates/{name}/{MANIFEST}"))?;
    let src: Table = toml::from_str(&raw)?;
    let package = src.get("package").context("缺少包信息")?;
    let version = package.get("version").context("缺少包版本")?;
    let version = if version.get("workspace").and_then(Value::as_bool) == Some(true) {
        workspace
            .get("package")
            .and_then(|p| p.get("version"))
            .and_then(Value::as_str)
    } else {
        version.as_str()
    };
    ensure!(
        package.get("name").and_then(Value::as_str) == Some(name)
            && version == Some(&plugin.version),
        "ATOM 包名或版本与清单不一致 · {name}"
    );
    let mut deps = Table::new();
    for (key, raw) in src
        .get("dependencies")
        .and_then(Value::as_table)
        .context("缺少运行依赖")?
    {
        let mut dep = raw.clone();
        if key == "bevy" {
            let mut bevy = toml::toml! { workspace = true };
            if raw.get("optional").and_then(Value::as_bool) == Some(true) {
                bevy.insert("optional".into(), true.into());
            }
            let mut features = raw
                .get("features")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if name == plugin.crates[0] {
                features.extend(plugin.features.iter().cloned().map(Value::String));
            }
            bevy.insert("features".into(), features.into());
            dep = Value::Table(bevy);
        } else if raw.get("workspace").and_then(Value::as_bool) == Some(true) {
            dep = workspace
                .get("dependencies")
                .and_then(|d| d.get(key))
                .with_context(|| format!("缺少工作区依赖 · {key}"))?
                .clone();
        }
        if let Some(spec) = dep.as_table() {
            ensure!(
                spec.keys().all(|k| matches!(
                    k.as_str(),
                    "version" | "features" | "default-features" | "optional" | "path"
                ) || (key == "bevy" && k == "workspace")),
                "不支持的运行依赖来源 · {key}"
            );
            if let Some(path) = spec.get("path") {
                ensure!(
                    available.contains(key.as_str())
                        && key != name
                        && path.as_str() == Some(&format!("../{key}")),
                    "插件清单未包含该路径依赖 · {key}"
                );
            } else {
                ensure!(
                    key == "bevy" || spec.get("version").is_some(),
                    "缺少依赖版本 · {key}"
                );
            }
        } else {
            ensure!(dep.is_str(), "不支持的运行依赖 · {key}");
        }
        deps.insert(key.clone(), dep);
    }
    let macro_crate = src
        .get("lib")
        .and_then(|lib| lib.get("proc-macro"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut doc = toml::toml! {
        [package]
        edition = "2024"
        publish = false
        license = "MIT OR Apache-2.0"
        build = false
        [lib]
        doctest = false
    };
    let pkg = doc
        .get_mut("package")
        .and_then(Value::as_table_mut)
        .context("缺少输出包信息")?;
    pkg.insert("name".into(), name.into());
    pkg.insert("version".into(), plugin.version.clone().into());
    doc.get_mut("lib")
        .and_then(Value::as_table_mut)
        .context("缺少输出库信息")?
        .insert("proc-macro".into(), macro_crate.into());
    doc.insert("dependencies".into(), deps.into());
    Ok(toml::to_string(&doc)?)
}

pub(super) fn sources(
    root: &Path,
    selected: &[&Plugin],
    available: &BTreeSet<&str>,
) -> Result<Vec<Change>> {
    let manifest: Table = toml::from_str(&read(root, MANIFEST)?)?;
    let workspace = manifest
        .get("workspace")
        .and_then(Value::as_table)
        .context("缺少 ATOM 工作区")?;
    let mut files = vec![];
    let mut total = 0;
    let mut entries = 0;
    for plugin in selected {
        for name in &plugin.crates {
            let krate = format!("crates/{name}");
            let dest = format!("{DIRECTORY}/{name}");
            files.push(Change::new(
                format!("{dest}/{MANIFEST}"),
                runtime_manifest(root, workspace, plugin, name, available)?,
            ));
            let mut dirs = vec!["src".to_owned()];
            if name == &plugin.crates[0] {
                for dir in &plugin.assets {
                    let path = format!("assets/{dir}");
                    if resolve(root, &format!("{krate}/{path}"))?.is_dir() {
                        dirs.push(path);
                    }
                }
            }
            let mut library = false;
            while let Some(dir) = dirs.pop() {
                for entry in fs::read_dir(resolve(root, &format!("{krate}/{dir}"))?)? {
                    entries += 1;
                    ensure!(entries <= 2048, "ATOM 源码目录条目过多");
                    let file = entry?
                        .file_name()
                        .into_string()
                        .map_err(|_| anyhow::anyhow!("ATOM 源码路径需要 UTF-8 编码"))?;
                    if file.starts_with('.') || matches!(file.as_str(), "target" | "node_modules") {
                        continue;
                    }
                    let path = format!("{dir}/{file}");
                    let from = resolve(root, &format!("{krate}/{path}"))?;
                    if from.is_dir() {
                        dirs.push(path);
                        continue;
                    }
                    let ext = from.extension().and_then(|e| e.to_str()).unwrap_or("");
                    let after = if dir.starts_with("assets/") {
                        if !matches!(ext, "ability" | "buff" | "json" | "ron" | "toml") {
                            continue;
                        }
                        String::from_utf8(crate::assets::read_file(
                            root,
                            Path::new(&krate),
                            &path,
                        )?)?
                    } else {
                        if !plugin.sources.iter().any(|s| s == ext) {
                            continue;
                        }
                        snapshot(&from)?.context("ATOM 源文件已移除")?
                    };
                    library |= path == "src/lib.rs";
                    total += after.len();
                    ensure!(total <= 16 * 1024 * 1024, "ATOM 源码超过 16 MiB");
                    files.push(Change::new(format!("{dest}/{path}"), after));
                }
            }
            ensure!(library, "缺少 {name}/src/lib.rs");
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    // 只在计划内查找地形源码用字面量嵌入的着色器，不按源码里的路径读取磁盘。
    for file in files
        .iter()
        .filter(|f| f.path.starts_with("plugins/atom/atom_terrain/src/") && f.path.ends_with(".rs"))
    {
        for part in file.after.split("include_str!(\"").skip(1) {
            let Some((path, _)) = part.split_once('"') else {
                continue;
            };
            if !path.ends_with(".wgsl") {
                continue;
            }
            let mut parts: Vec<_> = file.path.split('/').collect();
            parts.pop();
            for component in path.split('/') {
                match component {
                    "." => {}
                    ".." => {
                        parts.pop();
                    }
                    _ => parts.push(component),
                }
            }
            let target = parts.join("/");
            ensure!(
                files.binary_search_by(|f| f.path.cmp(&target)).is_ok(),
                "地形缺少着色器 · {target}"
            );
        }
    }
    Ok(files)
}
