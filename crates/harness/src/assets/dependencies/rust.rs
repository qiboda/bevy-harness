//! Follow literal asset loads, immutable local strings and file-local constants. The
//! Rust syntax tree excludes comments and examples in string literals.
use super::{Analysis, Edge, MIB, shader};
use crate::{project::Project, source};
use anyhow::Result;
use std::{
    collections::{HashMap, HashSet},
    ops::{ControlFlow, Range},
    path::Path,
    time::Instant,
};
use tree_sitter::{Node, ParseOptions, Parser, Query, QueryCursor, StreamingIterator};

const REFERENCES: &str = "[(const_item) (static_item) (parameter) (call_expression)
    (field_initializer) (let_declaration pattern: (identifier))] @node";

fn literal(node: Node, text: &str) -> Option<String> {
    if node.byte_range().len() > 4096 {
        return None;
    }
    let value = &text[node.byte_range()];
    match node.kind() {
        "string_literal" => serde_json::from_str(value).ok(),
        "raw_string_literal" if value.starts_with('r') => {
            Some(value.split_once('"')?.1.rsplit_once('"')?.0.into())
        }
        _ => None,
    }
}

fn method(node: Node) -> Option<(Node, Node)> {
    let mut function = node.child_by_field_name("function")?;
    if function.kind() == "generic_function" {
        function = function.child_by_field_name("function")?;
    }
    Some((
        function.child_by_field_name("value")?,
        function.child_by_field_name("field")?,
    ))
}

fn gltf_label(receiver: &str) -> Option<String> {
    let compact: String = receiver.chars().filter(|c| !c.is_whitespace()).collect();
    let value = compact.split_once("GltfAssetLabel::")?.1;
    if let Some(fields) = value
        .strip_prefix("Primitive{")
        .and_then(|s| s.strip_suffix('}'))
    {
        let mut mesh = None;
        let mut primitive = None;
        for field in fields.split(',').filter(|s| !s.is_empty()) {
            let (key, value) = field.split_once(':')?;
            match key {
                "mesh" => mesh = Some(value.parse::<usize>().ok()?),
                "primitive" => primitive = Some(value.parse::<usize>().ok()?),
                _ => return None,
            }
        }
        return Some(format!("Mesh{}/Primitive{}", mesh?, primitive?));
    }
    let (kind, index) = value.strip_suffix(')')?.split_once('(')?;
    let index = index.parse::<usize>().ok()?;
    Some(match kind {
        "InverseBindMatrices" => format!("Skin{index}/InverseBindMatrices"),
        "Scene" | "Texture" | "Animation" | "Mesh" | "Material" => format!("{kind}{index}"),
        _ => return None,
    })
}

fn shader_function(mut node: Node, text: &str) -> bool {
    while let Some(parent) = node.parent() {
        if parent.kind() == "function_item" {
            return parent
                .child_by_field_name("name")
                .is_some_and(|name| text[name.byte_range()].ends_with("_shader"))
                && parent
                    .child_by_field_name("return_type")
                    .is_some_and(|ty| text[ty.byte_range()].contains("ShaderRef"));
        }
        node = parent;
    }
    false
}

#[derive(Default)]
struct Bindings<'a> {
    constants: HashMap<&'a str, Option<String>>,
    locals: HashMap<&'a str, Vec<Local>>,
    servers: HashSet<&'a str>,
    custom_root: bool,
}

struct Local {
    scope: Range<usize>,
    value: Option<String>,
}

impl<'a> Bindings<'a> {
    fn declaration(&mut self, node: Node, text: &'a str) {
        if node.kind() == "let_declaration" {
            if let Some(name) = node.child_by_field_name("pattern")
                && let Some(block) = node.parent()
            {
                let mut cursor = node.walk();
                let mutable = node
                    .children(&mut cursor)
                    .any(|n| n.kind() == "mutable_specifier");
                // Record non-literals as well. Shadowing must hide earlier values.
                let value = node
                    .child_by_field_name("value")
                    .filter(|_| !mutable)
                    .and_then(|n| literal(n, text));
                self.locals
                    .entry(&text[name.byte_range()])
                    .or_default()
                    .push(Local {
                        scope: node.end_byte()..block.end_byte(),
                        value,
                    });
            }
        } else if node.kind() == "field_initializer" {
            if let Some(field) = node.child_by_field_name("field")
                && &text[field.byte_range()] == "file_path"
                && let Some(ty) = node
                    .parent()
                    .and_then(|n| n.parent())
                    .and_then(|n| n.child_by_field_name("name"))
                && text[ty.byte_range()].rsplit("::").next() == Some("AssetPlugin")
                && let Some(value) = node.child_by_field_name("value")
                && !matches!(
                    &text[value.byte_range()],
                    "\"assets\""
                        | "\"assets\".to_string()"
                        | "\"assets\".into()"
                        | "\"assets\".to_owned()"
                )
            {
                self.custom_root = true;
            }
        } else if node.kind() == "parameter" {
            if let Some(ty) = node.child_by_field_name("type")
                && text[ty.byte_range()].contains("AssetServer")
                && let Some(name) = node.child_by_field_name("pattern")
            {
                self.servers.insert(&text[name.byte_range()]);
            }
        } else if let Some(name) = node.child_by_field_name("name")
            && let Some(value) = node.child_by_field_name("value")
        {
            let value = literal(value, text);
            self.constants
                .entry(&text[name.byte_range()])
                .and_modify(|prior| {
                    if *prior != value {
                        *prior = None;
                    }
                })
                .or_insert(value);
        }
    }

    fn reference(&self, call: Node, text: &str, path: &str) -> Option<Edge> {
        let (receiver, field) = method(call)?;
        if receiver.byte_range().len() > 1024 {
            return None;
        }
        let value = &text[receiver.byte_range()];
        let method = &text[field.byte_range()];
        let argument = || call.child_by_field_name("arguments")?.named_child(0);
        let mut label = None;
        let node = match method {
            "load"
            | "load_untyped"
            | "load_untyped_async"
            | "load_erased"
            | "load_with_settings"
            | "load_acquire"
            | "load_acquire_with_settings"
                if self.servers.contains(value)
                    || matches!(value, "assets" | "server" | "asset_server" | "load_context")
                    || value.contains("asset_server")
                    || value.contains("AssetServer") =>
            {
                argument()?
            }
            "from_asset" if value.contains("GltfAssetLabel") => {
                label = gltf_label(value);
                argument()?
            }
            "into" if shader_function(call, text) => receiver,
            _ => return None,
        };
        let resource = if node.kind() == "identifier" {
            let key = &text[node.byte_range()];
            if let Some(local) = self.locals.get(key).and_then(|entries| {
                entries
                    .iter()
                    .rev()
                    .find(|entry| entry.scope.contains(&node.start_byte()))
            }) {
                local.value.clone()?
            } else {
                self.constants.get(key)?.clone()?
            }
        } else {
            literal(node, text)?
        };
        let (asset, suffix) = resource
            .split_once('#')
            .map_or((resource.as_str(), None), |(p, s)| (p, Some(s)));
        let asset = asset.strip_prefix("./").unwrap_or(asset);
        if asset.contains("://")
            || asset.contains(['?', '{', '}'])
            || Path::new(asset).extension().is_none()
            || (method == "into" && !shader::is_shader(asset))
        {
            return None;
        }
        Some(Edge {
            line: Some(field.start_position().row + 1),
            label: label.or_else(|| suffix.filter(|s| !s.is_empty()).map(str::to_owned)),
            ..Edge::new(path, asset, "rust")
        })
    }
}

pub(super) fn collect(project: &Project, package: &Path, analysis: &mut Analysis) -> Result<()> {
    let root = &project.root;
    let files = source::list(root)?;
    if files.truncated {
        analysis.truncated("", "项目文件目录扫描已截断")
    }
    // A matching relative path in a different workspace package is not an edge.
    let packages: HashSet<_> = project
        .targets
        .iter()
        .filter_map(|t| t.package_dir.strip_prefix(root).ok())
        .collect();
    let language = tree_sitter_rust::LANGUAGE.into();
    let mut parser = Parser::new();
    parser.set_language(&language)?;
    let query = Query::new(&language, REFERENCES)?;
    let mut cursor = QueryCursor::new();
    let deadline = analysis.deadline;
    let mut timeout = |_: &tree_sitter::ParseState| {
        if Instant::now() >= deadline {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    };
    let mut budget = 64 * MIB;
    for path in files.paths {
        let file = Path::new(&path);
        if !file
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("rs"))
            || file
                .ancestors()
                .find(|dir| packages.contains(dir))
                .unwrap_or(Path::new(""))
                != package
        {
            continue;
        }
        if analysis.stopped() {
            break;
        }
        let Ok(text) = source::read(root, &path) else {
            analysis.truncated(&path, "无法读取 Rust 源码或超过 1 MiB");
            continue;
        };
        if text.len() as u64 > budget {
            analysis.truncated(&path, "Rust 源码扫描达到 64 MiB 上限");
            break;
        }
        budget -= text.len() as u64;
        if !text.contains('"')
            || (!text.contains("from_asset")
                && !text.contains("ShaderRef")
                && !(text.contains("load")
                    && (text.contains("asset")
                        || text.contains("server")
                        || text.contains("AssetServer")
                        || text.contains("load_context"))))
        {
            continue;
        }
        let Some(tree) = parser.parse_with_options(
            &mut |offset, _| text.as_bytes().get(offset..).unwrap_or_default(),
            None,
            Some(ParseOptions::new().progress_callback(&mut timeout)),
        ) else {
            analysis.truncated(&path, "Rust 语法分析超时");
            break;
        };
        let mut bindings = Bindings::default();
        let mut calls = Vec::new();
        let mut found = cursor.matches(&query, tree.root_node(), text.as_bytes());
        while let Some(result) = found.next() {
            let node = result.captures()[0].node;
            if node.kind() == "call_expression" {
                calls.push(node);
            } else {
                bindings.declaration(node, &text);
            }
            if analysis.stopped() {
                return Ok(());
            }
        }
        // Don't report missing references against the default catalog when this
        // source file explicitly configures a different AssetPlugin directory.
        if bindings.custom_root {
            continue;
        }
        for call in calls {
            if analysis.stopped() {
                return Ok(());
            }
            if let Some(edge) = bindings.reference(call, &text, &path) {
                analysis.edge(edge)
            }
        }
    }
    Ok(())
}
