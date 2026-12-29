//! Static, catalog-scoped references. Never execute project code or follow a
//! referenced path: an asset edge can only resolve to a scanned catalog entry.
mod model;
mod rust;
mod shader;
#[cfg(test)]
mod tests;

use super::{Catalog, Entry, MIB, directory, read_raw, scan, visible};
use crate::project::Project;
use anyhow::Result;
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
    time::{Duration, Instant},
};

#[derive(Default, Serialize)]
pub struct DependencyGraph {
    edges: Vec<Edge>,
    materials: Vec<Material>,
    duplicates: Vec<Vec<String>>,
    issues: Vec<Issue>,
    truncated: bool,
}

#[derive(Default, Serialize, Eq, Ord, PartialEq, PartialOrd)]
struct Edge {
    from: String,
    to: String,
    kind: &'static str,
    line: Option<usize>,
    label: Option<String>,
    material: Option<usize>,
    slot: Option<&'static str>,
    missing: bool,
}

impl Edge {
    fn new(from: &str, to: &str, kind: &'static str) -> Self {
        Self {
            from: from.into(),
            to: to.into(),
            kind,
            ..Self::default()
        }
    }
}

#[derive(Serialize)]
struct Material {
    path: String,
    index: usize,
    name: String,
}

#[derive(Serialize)]
struct Issue {
    path: String,
    message: String,
}

struct Analysis<'a> {
    graph: DependencyGraph,
    paths: HashSet<&'a str>,
    folded: HashMap<String, Option<&'a str>>,
    incomplete_catalog: bool,
    deadline: Instant,
    output_left: usize,
}

fn safe(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 2048
        && !path.contains(char::is_control)
        && path.split('/').all(visible)
}

impl<'a> Analysis<'a> {
    fn new(catalog: &'a Catalog, deadline: Instant) -> Self {
        let paths: HashSet<_> = catalog.entries.iter().map(|e| e.path.as_str()).collect();
        let mut folded = HashMap::new();
        for &path in &paths {
            folded
                .entry(path.to_lowercase())
                .and_modify(|v| *v = None)
                .or_insert(Some(path));
        }
        let mut analysis = Self {
            graph: DependencyGraph::default(),
            paths,
            folded,
            incomplete_catalog: catalog.truncated,
            deadline,
            output_left: 16 * MIB as usize,
        };
        if catalog.truncated {
            analysis.truncated(&catalog.directory, "资产目录扫描已截断，部分引用无法确认");
        }
        analysis
    }

    fn issue(&mut self, path: &str, message: &str) {
        if self.graph.issues.len() >= 512 {
            self.graph.truncated = true;
            return;
        }
        self.graph.issues.push(Issue {
            path: path.chars().take(2048).collect(),
            message: message.chars().take(1024).collect(),
        });
    }

    fn truncated(&mut self, path: &str, message: &str) {
        self.graph.truncated = true;
        self.issue(path, message);
    }

    fn stopped(&mut self) -> bool {
        if self.output_left == 0 {
            return true;
        }
        if Instant::now() >= self.deadline {
            self.truncated("", "依赖分析达到 10 秒时限，结果不完整");
            self.output_left = 0;
            return true;
        }
        false
    }

    fn reserve(&mut self, size: usize) -> bool {
        if self.stopped() {
            return false;
        }
        if self.graph.edges.len() >= 20_000
            || self.graph.materials.len() >= 8192
            || size >= self.output_left
        {
            self.truncated("", "依赖关系、材质数量或结果大小超过上限");
            self.output_left = 0;
            return false;
        }
        self.output_left -= size;
        true
    }

    fn edge(&mut self, mut edge: Edge) {
        if !safe(&edge.to)
            || edge
                .label
                .as_ref()
                .is_some_and(|s| s.len() > 256 || s.contains(char::is_control))
        {
            self.issue(&edge.from, "仅分析资产目录内的相对路径和有效标签");
            return;
        }
        if !self.reserve(
            edge.from.len() + edge.to.len() + edge.label.as_ref().map_or(0, String::len) + 128,
        ) {
            return;
        }
        if !self.paths.contains(edge.to.as_str()) {
            match self.folded.get(&edge.to.to_lowercase()).copied() {
                Some(Some(real)) => {
                    self.issue(
                        &edge.from,
                        &format!("路径大小写不一致 · {} → {real}", edge.to),
                    );
                    edge.to = real.into();
                }
                Some(None) => self.issue(&edge.from, &format!("路径大小写不明确 · {}", edge.to)),
                None if self.incomplete_catalog => {
                    self.issue(&edge.from, &format!("目录截断，无法确认 · {}", edge.to))
                }
                None => edge.missing = true,
            }
        }
        self.graph.edges.push(edge);
    }
}

// Size is only a first pass. HashMap compares bytes for equality even on hash
// collisions. Drop each group before reading any files of the next size.
fn duplicates(root: &Path, dir: &Path, entries: &[Entry], analysis: &mut Analysis) {
    let mut sizes = BTreeMap::new();
    for entry in entries {
        if entry.mime.starts_with("image/") && entry.bytes > 0 {
            sizes
                .entry(entry.bytes)
                .or_insert_with(Vec::new)
                .push(entry);
        }
    }
    let mut budget = 64 * MIB;
    for (size, files) in sizes {
        if files.len() < 2 {
            continue;
        }
        if size > 32 * MIB || size.saturating_mul(files.len() as u64) > budget {
            analysis.truncated("", "重复贴图检查超过单张 32 MiB 或合计 64 MiB 的上限");
            break;
        }
        let mut groups = HashMap::<Vec<u8>, Vec<String>>::new();
        for entry in files {
            if analysis.stopped() {
                return;
            }
            budget -= size;
            match read_raw(root, dir, &entry.path) {
                Ok(data) if data.len() as u64 == size => {
                    groups.entry(data).or_default().push(entry.path.clone())
                }
                _ => analysis.issue(&entry.path, "贴图无法读取或大小已变化，请刷新"),
            }
        }
        for group in groups.into_values().filter(|v| v.len() > 1) {
            if !analysis.reserve(group.iter().map(String::len).sum()) {
                return;
            }
            analysis.graph.duplicates.push(group);
        }
    }
    analysis.graph.duplicates.sort_unstable();
}

pub fn dependencies(project: &Project, target: Option<&str>) -> Result<DependencyGraph> {
    let dir = directory(project, target)?;
    let deadline = Instant::now() + Duration::from_secs(10);
    let catalog = scan(&project.root, &dir, target.map(str::to_owned))?;
    let mut analysis = Analysis::new(&catalog, deadline);
    let mut budget = 128 * MIB;
    for entry in &catalog.entries {
        if analysis.stopped() {
            break;
        }
        let model = entry.mime.starts_with("model/");
        if !model && !shader::is_shader(&entry.path) {
            continue;
        }
        if entry.bytes > entry.limit {
            analysis.truncated(&entry.path, "文件超过预览大小上限，未分析依赖");
            continue;
        }
        if entry.bytes > budget {
            analysis.truncated(&entry.path, "模型和着色器分析达到 128 MiB 上限");
            break;
        }
        let data = match read_raw(&project.root, &dir, &entry.path) {
            Ok(data) if data.len() as u64 == entry.bytes => data,
            _ => {
                analysis.issue(&entry.path, "文件无法读取或大小已变化，请刷新");
                continue;
            }
        };
        budget -= entry.bytes;
        if model {
            if let Err(error) = model::collect(&entry.path, &data, &mut analysis) {
                analysis.issue(&entry.path, &error.to_string());
            }
        } else if let Ok(text) = std::str::from_utf8(&data) {
            shader::collect(&entry.path, text, &mut analysis);
        }
    }
    if !analysis.stopped() {
        rust::collect(
            project,
            dir.parent().unwrap_or(Path::new("")),
            &mut analysis,
        )?;
    }
    duplicates(&project.root, &dir, &catalog.entries, &mut analysis);
    analysis.graph.edges.sort_unstable();
    analysis.graph.edges.dedup();
    Ok(analysis.graph)
}
