//! Project-scoped, read-only navigation and Rust source selections.
mod paths;
mod protocol;

use crate::project::Project;
use anyhow::{Context, Result, ensure};
use paths::Sources;
use protocol::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    env,
    path::PathBuf,
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use url::Url;

fn isolate(cmd: &mut Command) {
    for (key, _) in env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if [
            "DSH_",
            "DEEPSEEK_",
            "OPENAI_",
            "BEVY_HARNESS_",
            "CODEX_",
            "LORE_",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
            || matches!(
                name.as_str(),
                "RUST_LOG" | "RA_LOG" | "RA_LOG_FILE" | "CARGO_RESOLVER_LOCKFILE_PATH"
            )
        {
            cmd.env_remove(key);
        }
    }
    cmd.env("CARGO_NET_OFFLINE", "true");
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Definition,
    Declaration,
    TypeDefinition,
    Implementation,
    References,
}

impl Action {
    fn method(self) -> &'static str {
        match self {
            Self::Definition => "textDocument/definition",
            Self::Declaration => "textDocument/declaration",
            Self::TypeDefinition => "textDocument/typeDefinition",
            Self::Implementation => "textDocument/implementation",
            Self::References => "textDocument/references",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Query {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub symbol: String,
    pub action: Action,
    pub spec: Option<crate::runner::Spec>,
    #[serde(default)]
    pub macros: bool,
}

#[derive(Serialize)]
pub struct Location {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub snippet: String,
}

#[derive(Serialize)]
pub struct Navigation {
    pub matches: Vec<Location>,
    pub truncated: bool,
    pub partial: bool,
}

/// Same one-based UTF-16 coordinates as navigation. The end is exclusive.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Symbol {
    pub name: String,
    pub line: usize,
    pub column: usize,
    pub end_line: usize,
    pub end_column: usize,
}

#[derive(Clone, Copy)]
enum Operation {
    Navigate,
    DocumentSymbol,
}

#[derive(Default)]
pub struct Analyzer {
    generation: AtomicU64,
    client: Mutex<Option<Client>>,
    sources: Mutex<Option<Sources>>,
}

pub struct Lookup {
    analyzer: Arc<Analyzer>,
    generation: u64,
}

impl Analyzer {
    // Reserve before sending work to the blocking pool. A late reply cannot supersede a later click.
    pub fn begin(self: &Arc<Self>) -> Lookup {
        Lookup {
            analyzer: self.clone(),
            generation: self.generation.fetch_add(1, Ordering::AcqRel) + 1,
        }
    }

    pub fn stop(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut slot) = self.client.try_lock() {
            slot.take();
        }
    }

    pub fn dependency(&self, key: &str) -> Result<String> {
        ensure!(key.starts_with(":dep/"), "请选择依赖源码");
        let sources = self.sources.lock().unwrap();
        let files = sources.as_ref().context("请重新跳转到依赖源码")?;
        Ok(files.read(key)?.1)
    }
}

impl Lookup {
    fn check(&self) -> Result<()> {
        ensure!(
            self.generation == self.analyzer.generation.load(Ordering::Acquire),
            "已取消语义查询"
        );
        Ok(())
    }

    pub fn run(self, project: &Project, query: Query) -> Result<Navigation> {
        let (result, _, partial) = self.request(project, &query, Operation::Navigate)?;
        let mut sources = self.analyzer.sources.lock().unwrap();
        self.check()?;
        let navigation = locations(result, sources.as_mut().unwrap(), partial, &self)?;
        self.check()?;
        Ok(navigation)
    }

    pub fn symbol(self, project: &Project, query: Query) -> Result<Symbol> {
        let (result, text, _) = self.request(project, &query, Operation::DocumentSymbol)?;
        let symbol = enclosing_symbol(&result, (query.line, query.column))
            .context("请将光标放在函数、方法或类型定义内")?;
        ensure!(
            valid_position(&text, symbol.line, symbol.column)
                && valid_position(&text, symbol.end_line, symbol.end_column),
            "符号范围无效，请刷新文件后重试"
        );
        self.check()?;
        Ok(symbol)
    }

    fn request(
        &self,
        project: &Project,
        query: &Query,
        operation: Operation,
    ) -> Result<(Value, String, bool)> {
        let mut service = self.analyzer.client.lock().unwrap();
        self.check()?;
        let features = query
            .spec
            .as_ref()
            .map(|spec| spec.enabled_features(project))
            .transpose()?
            .unwrap_or_default();
        let (file, text) = {
            let mut sources = self.analyzer.sources.lock().unwrap();
            if sources.is_none() {
                *sources = Some(Sources::new(project)?);
            }
            let files = sources.as_mut().unwrap();
            files.set_features(&features);
            files.read(&query.path)?
        };
        ensure!(
            file.extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("rs")),
            "请在 Rust 源码中跳转"
        );
        if matches!(operation, Operation::DocumentSymbol) {
            ensure!(
                valid_position(&text, query.line, query.column),
                "源码位置已变化，请刷新文件后重试"
            );
        } else {
            check_position(&text, query)?;
        }
        self.check()?;
        if service
            .as_mut()
            .is_some_and(|c| c.macros != query.macros || c.features != features || !c.alive())
        {
            service.take();
        }
        let mut client = match service.take() {
            Some(client) => client,
            None => Client::launch(project, query.macros, features, self)?,
        };
        let result = client.document_request(&file, &text, query, operation, self)?;
        self.check()?;
        let partial = client.partial;
        *service = Some(client);
        Ok((result, text, partial))
    }
}

fn valid_position(text: &str, line: usize, column: usize) -> bool {
    if line == 0 || column == 0 {
        return false;
    }
    let Some(src) = text.split('\n').nth(line - 1) else {
        return false;
    };
    let mut position = 1;
    for ch in src.strip_suffix('\r').unwrap_or(src).chars() {
        if position >= column {
            break;
        }
        position += ch.len_utf16();
    }
    position == column
}

fn position(value: &Value) -> Option<(usize, usize)> {
    let one_based = |name: &str| usize::try_from(value[name].as_u64()?).ok()?.checked_add(1);
    Some((one_based("line")?, one_based("character")?))
}

fn enclosing_symbol(nodes: &Value, cursor: (usize, usize)) -> Option<Symbol> {
    nodes.as_array()?.iter().find_map(|node| {
        let start = position(&node["range"]["start"])?;
        let end = position(&node["range"]["end"])?;
        if !(start..end).contains(&cursor) {
            return None;
        }
        if let Some(inner) = enclosing_symbol(&node["children"], cursor) {
            return Some(inner);
        }
        // LSP class, method, enum, interface, function, object (impl) and struct.
        // A field or enum variant belongs to its type; never quote an entire module.
        if !matches!(node["kind"].as_u64()?, 5 | 6 | 10 | 11 | 12 | 19 | 23) {
            return None;
        }
        let name = node["name"].as_str()?;
        if name.is_empty() || name.len() > 1024 || name.chars().any(char::is_control) {
            return None;
        }
        Some(Symbol {
            name: name.to_owned(),
            line: start.0,
            column: start.1,
            end_line: end.0,
            end_column: end.1,
        })
    })
}

// The WebView supplies a position, never an LSP document. Refuse a stale position after external edits.
fn check_position(text: &str, query: &Query) -> Result<()> {
    ensure!(
        query.line > 0
            && query.column > 0
            && !query.symbol.is_empty()
            && query.symbol.len() <= 1024,
        "请选择 Rust 标识符"
    );
    let width = query.symbol.encode_utf16().count();
    let same = text.split('\n').nth(query.line - 1).is_some_and(|line| {
        let mut column = 1;
        for (offset, c) in line.char_indices() {
            if column > query.column {
                break;
            }
            if query.column < column + width && line[offset..].starts_with(&query.symbol) {
                return true;
            }
            column += c.len_utf16();
        }
        false
    });
    ensure!(same, "源码位置已变化，请刷新文件后重试");
    Ok(())
}

fn destination(value: &Value) -> Option<(PathBuf, usize, usize)> {
    let (uri, range) = if value.get("targetUri").is_some() {
        (
            &value["targetUri"],
            value
                .get("targetSelectionRange")
                .unwrap_or(&value["targetRange"]),
        )
    } else {
        (&value["uri"], &value["range"])
    };
    let uri = Url::parse(uri.as_str()?).ok()?;
    if uri.scheme() != "file" || uri.host().is_some() || uri.path().starts_with("//") {
        return None;
    }
    let path = uri.to_file_path().ok()?;
    let (line, column) = position(&range["start"])?;
    Some((path, line, column))
}

fn locations(
    result: Value,
    sources: &mut Sources,
    partial: bool,
    lookup: &Lookup,
) -> Result<Navigation> {
    let entries = match result {
        Value::Null => vec![],
        Value::Array(list) => list,
        single => vec![single],
    };
    const LIMIT: usize = 256;
    let mut response = Navigation {
        matches: vec![],
        truncated: entries.len() > LIMIT * 2,
        partial,
    };
    let mut seen = HashSet::new();
    let mut last = None;
    for entry in entries.into_iter().take(LIMIT * 2) {
        lookup.check()?;
        if response.matches.len() >= LIMIT {
            response.truncated = true;
            break;
        }
        let Some((file, line, column)) = destination(&entry) else {
            response.truncated = true;
            continue;
        };
        if !seen.insert((file.clone(), line, column)) {
            continue;
        }
        if last.as_ref().is_none_or(|(p, _, _)| p != &file) {
            let Ok((path, text)) = sources.locate(&file) else {
                response.truncated = true;
                continue;
            };
            last = Some((file, path, text));
        }
        let (_, path, text) = last.as_ref().unwrap();
        let Some(content) = text.split('\n').nth(line - 1) else {
            response.truncated = true;
            continue;
        };
        let snippet = content.trim().chars().take(170).collect();
        response.matches.push(Location {
            path: path.clone(),
            line,
            column,
            snippet,
        });
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_half_open_utf16_ranges_before_quoting() {
        let src = "🚀甲\r\n";
        for (line, column) in [(1, 1), (1, 3), (1, 4), (2, 1)] {
            assert!(valid_position(src, line, column));
        }
        for (line, column) in [(1, 0), (1, 2), (1, 5), (0, 1), (3, 1)] {
            assert!(!valid_position(src, line, column));
        }
        let symbols = json!([{
            "kind":2, "name":"flight",
            "range":{"start":{"line":0,"character":0},"end":{"line":2,"character":1}},
            "children":[{
                "kind":12, "name":"fly",
                "range":{"start":{"line":1,"character":4},"end":{"line":1,"character":15}}
            }]
        }]);
        assert!(enclosing_symbol(&symbols, (2, 4)).is_none());
        assert_eq!(enclosing_symbol(&symbols, (2, 5)).unwrap().name, "fly");
        assert!(enclosing_symbol(&symbols, (2, 16)).is_none());
    }

    #[test]
    fn checks_utf16_columns_and_rejects_stale_queries() {
        let mut query = Query {
            path: "src/main.rs".into(),
            line: 2,
            column: 7,
            symbol: "actor".into(),
            action: Action::Definition,
            spec: None,
            macros: false,
        };
        let text = "fn main() {\r\n/*🚀*/actor.step();\r\n}";
        assert!(check_position(text, &query).is_ok());
        query.column = 11;
        assert!(check_position(text, &query).is_ok());
        assert!(check_position(&text.replace("actor", "pilot"), &query).is_err());
        query.column = 12;
        assert!(check_position(text, &query).is_err());
    }

    #[test]
    fn only_local_file_links_can_be_destinations() {
        let mut link = json!({
            "targetSelectionRange":{"start":{"line":1, "character":2}},
            "targetRange":{"start":{"line":0, "character":0}},
        });
        for uri in [
            "https://example.org/file.rs",
            "file://host/src/file.rs",
            "file:////host/src/file.rs",
        ] {
            link["targetUri"] = json!(uri);
            assert!(destination(&link).is_none());
        }
        let file = env::temp_dir().join("游戏 demo.rs");
        link["targetUri"] = json!(Url::from_file_path(&file).unwrap().as_str());
        assert_eq!(destination(&link), Some((file, 2, 3)));
    }

    #[test]
    fn newer_queries_and_stop_invalidate_pending_work() {
        let analyzer = Arc::new(Analyzer::default());
        let first = analyzer.begin();
        let second = analyzer.begin();
        assert!(first.check().is_err());
        assert!(second.check().is_ok());
        analyzer.stop();
        assert!(second.check().is_err());
    }
}
