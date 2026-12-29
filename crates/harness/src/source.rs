//! Read-only project files and Rust declaration lookup for the run panel.
use crate::{project::Project, workspace::resolve};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    ops::ControlFlow,
    path::Path,
    time::{Duration, Instant},
};
use tree_sitter::{Node, ParseOptions, Parser, Query, QueryCursor, StreamingIterator};

const MIB: u64 = 1024 * 1024;
const MAX_FILES: usize = 12_000;
const MAX_MATCHES: usize = 64;

#[derive(Default, Serialize)]
pub struct Catalog {
    pub(crate) paths: Vec<String>,
    pub(crate) truncated: bool,
}

#[derive(Serialize)]
pub struct Definitions {
    matches: Vec<Definition>,
    truncated: bool,
}

#[derive(Serialize, PartialEq)]
struct Definition {
    path: String,
    line: usize,
    column: usize,
    kind: String,
}

fn visible(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['\\', ':'])
        && !name.contains(char::is_control)
        && !matches!(
            lower.as_str(),
            "target" | "node_modules" | "engines" | "dist" | "vendor" | "__pycache__"
        )
        && !matches!(
            lower.split('.').next(),
            Some("credentials" | "secrets" | "secret" | "id_rsa" | "id_ed25519")
        )
}

fn text_file(path: &str) -> bool {
    const EXTENSIONS: &[&str] = &[
        "rs", "toml", "ron", "scn", "json", "json5", "yaml", "yml", "xml", "md", "txt", "csv",
        "tsv", "ini", "meta", "tmx", "tsx", "ability", "buff", "wgsl", "wesl", "glsl", "vert",
        "frag", "hlsl", "lua", "rhai", "js", "mjs", "ts", "py", "html", "css", "sh", "ps1", "bat",
        "cmd", "jsx", "cjs", "markdown",
    ];
    let name = path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    name == "cargo.lock"
        || name
            .rsplit_once('.')
            .is_some_and(|(_, ext)| EXTENSIONS.contains(&ext))
}

// Listing never reads file contents. Only resolve a directory when visiting it,
// and independently validate each read, including changes after the listing.
pub fn list(root: &Path) -> Result<Catalog> {
    let mut result = Catalog::default();
    let mut pending = vec![String::new()];
    let mut remaining = 60_000;
    'scan: while let Some(dir) = pending.pop() {
        let entries = match resolve(root, &dir).and_then(|p| Ok(fs::read_dir(p)?)) {
            Ok(entries) => entries,
            Err(error) if dir.is_empty() => return Err(error),
            Err(_) => {
                result.truncated = true;
                continue;
            }
        };
        let mut children = vec![];
        for entry in entries {
            if remaining == 0 || result.paths.len() == MAX_FILES {
                result.truncated = true;
                break 'scan;
            }
            remaining -= 1;
            let Ok(entry) = entry else {
                result.truncated = true;
                continue;
            };
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|name| visible(name)) else {
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                result.truncated = true;
                continue;
            };
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            if meta.is_dir() {
                children.push(format!("{dir}{name}/"));
            } else if meta.is_file() && text_file(name) {
                result.paths.push(format!("{dir}{name}"));
            }
        }
        // Prioritize code over large asset directories when the budget is tight.
        children.sort_by_key(|s| (!s.ends_with("src/"), !s.ends_with("crates/")));
        pending.extend(children.into_iter().rev());
    }
    result.paths.sort_unstable();
    Ok(result)
}

pub fn read(root: &Path, path: &str) -> Result<String> {
    ensure!(
        path.split('/').all(visible) && text_file(path),
        "仅支持项目内的源码和文本文件"
    );
    let file = resolve(root, path)?;
    let meta = file
        .symlink_metadata()
        .context("无法读取项目文件，请刷新")?;
    ensure!(meta.is_file(), "只能读取普通文件");
    // A Windows short name must not bypass the hidden/credential directory filter.
    #[cfg(windows)]
    ensure!(
        file.canonicalize()?
            .as_os_str()
            .eq_ignore_ascii_case(file.as_os_str()),
        "请使用项目文件的完整相对路径"
    );
    ensure!(meta.len() <= MIB, "文件超过 1 MiB，无法预览");
    let mut text = String::new();
    fs::File::open(file)?
        .take(MIB + 1)
        .read_to_string(&mut text)
        .context("无法读取 UTF-8 文本")?;
    ensure!(text.len() <= MIB as usize, "文件超过 1 MiB，无法预览");
    ensure!(!text.contains('\0'), "无法预览二进制文件");
    Ok(text)
}

// Query declarations, not occurrences in comments, string literals or calls.
// The syntax tree can still contain useful items while a file is being edited.
const DECLARATIONS: &str = r#"
    [(function_item) (function_signature_item)] @fn
    (struct_item) @struct
    (union_item) @union
    (enum_item) @enum
    (enum_variant) @variant
    (field_declaration) @field
    (trait_item) @trait
    [(type_item) (associated_type)] @type
    (const_item) @const
    (static_item) @static
    (mod_item) @mod
    (macro_definition) @macro
"#;

fn ident(name: &str) -> &str {
    name.strip_prefix("r#").unwrap_or(name)
}

// A conventional out-of-line module opens its file, not the mod declaration
// the reader just clicked. Never follow paths outside the scanned catalog.
fn module_file(
    project: &Project,
    files: &Catalog,
    path: &str,
    text: &str,
    module: Node<'_>,
    symbol: &str,
) -> Option<String> {
    let (dir, file) = path.rsplit_once('/').unwrap_or(("", path));
    let mut parts = vec![];
    if !dir.is_empty() {
        parts.push(dir);
    }
    if !file.eq_ignore_ascii_case("mod.rs")
        && !project.targets.iter().any(|t| t.path == Path::new(path))
    {
        parts.push(file.rsplit_once('.')?.0);
    }
    let mut parents = Vec::new();
    let mut node = module;
    while let Some(parent) = node.parent() {
        if parent.kind() == "mod_item" {
            let name = parent.child_by_field_name("name")?;
            parents.push(ident(&text[name.byte_range()]));
        }
        node = parent;
    }
    parts.extend(parents.into_iter().rev());
    parts.push(symbol);
    let prefix = parts.join("/");
    [format!("{prefix}.rs"), format!("{prefix}/mod.rs")]
        .into_iter()
        .find(|candidate| files.paths.binary_search(candidate).is_ok())
}

pub fn definitions(project: &Project, path: &str, symbol: &str) -> Result<Definitions> {
    let symbol = ident(symbol);
    ensure!(
        !symbol.is_empty()
            && symbol.len() <= 512
            && symbol.chars().all(|c| c == '_' || c.is_alphanumeric()),
        "请选择 Rust 标识符"
    );
    let rust = |p: &str| {
        p.rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("rs"))
    };
    ensure!(rust(path), "请在 Rust 源码中查找定义");
    let root = &project.root;
    let current = read(root, path)?;
    let files = list(root)?;
    let mut result = Definitions {
        matches: vec![],
        truncated: files.truncated,
    };
    let language = tree_sitter_rust::LANGUAGE.into();
    let mut parser = Parser::new();
    parser.set_language(&language)?;
    let query = Query::new(&language, DECLARATIONS)?;
    let mut cursor = QueryCursor::new();
    let mut budget = 64 * MIB;
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut check_time = |_: &tree_sitter::ParseState| {
        if Instant::now() >= deadline {
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
    };
    let others = files
        .paths
        .iter()
        .map(String::as_str)
        .filter(|p| *p != path && rust(p));
    'scan: for relative in std::iter::once(path).chain(others) {
        if budget == 0 || Instant::now() >= deadline {
            result.truncated = true;
            break;
        }
        let source;
        let text = if relative == path {
            current.as_str()
        } else {
            let Ok(content) = read(root, relative) else {
                result.truncated = true;
                continue;
            };
            source = content;
            source.as_str()
        };
        budget = budget.saturating_sub(text.len() as u64);
        if !text.contains(symbol) {
            continue;
        }
        let Some(tree) = parser.parse_with_options(
            &mut |offset, _| text.as_bytes().get(offset..).unwrap_or_default(),
            None,
            Some(ParseOptions::new().progress_callback(&mut check_time)),
        ) else {
            result.truncated = true;
            break;
        };
        let mut found = cursor.matches(&query, tree.root_node(), text.as_bytes());
        while let Some(item) = found.next() {
            let capture = item.captures()[0];
            let node = capture.node;
            let Some(name) = node.child_by_field_name("name") else {
                continue;
            };
            if ident(&text[name.byte_range()]) != symbol {
                continue;
            }
            let kind = query.capture_names()[capture.index as usize];
            let definition = if kind == "mod"
                && node.child_by_field_name("body").is_none()
                && let Some(module) = module_file(project, &files, relative, text, node, symbol)
            {
                Definition {
                    path: module,
                    line: 1,
                    column: 1,
                    kind: kind.into(),
                }
            } else {
                let pos = name.start_position();
                let start = name.start_byte();
                // Tree-sitter counts bytes, CodeMirror counts UTF-16 code units.
                let column = text[start - pos.column..start].encode_utf16().count() + 1;
                Definition {
                    path: relative.into(),
                    line: pos.row + 1,
                    column,
                    kind: kind.into(),
                }
            };
            if !result.matches.contains(&definition) {
                if result.matches.len() >= MAX_MATCHES {
                    result.truncated = true;
                    break 'scan;
                }
                result.matches.push(definition);
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_rechecks_paths_and_content_after_listing() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let expected = [
            "Cargo.lock",
            "Cargo.toml",
            "assets/fx.wgsl",
            "assets/level.ron",
            "assets/skill.ability",
            "crates/game/src/lib.rs",
            "docs/角色.MD",
            "src/main.rs",
        ];
        let skipped = [
            ".cargo/config.toml",
            ".bevy-harness/bevy/src/lib.rs",
            ".git/config.rs",
            ".lore/config.toml",
            "assets/sound.wav",
            "ENV/credentials.json",
            "Secrets/prod.toml",
            "target/cache.rs",
            "lib/node_modules/lib.js",
            "vendor/other/src/lib.rs",
        ];
        for path in expected.into_iter().chain(skipped) {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap())?;
            fs::write(file, path)?;
        }
        let catalog = list(root)?;
        assert_eq!(catalog.paths, expected);
        assert!(!catalog.truncated);
        for path in expected {
            assert_eq!(read(root, path)?, path);
        }
        for path in skipped.into_iter().chain([
            "../main.rs",
            "src/../src/main.rs",
            "src//main.rs",
            "src/main.rs:hidden.rs",
            "/src/main.rs",
            "D:/src/main.rs",
            r"src\main.rs",
        ]) {
            assert!(read(root, path).is_err(), "{path}");
        }
        for bytes in [vec![0xff], vec![0], vec![b'x'; MIB as usize + 1]] {
            fs::write(root.join("src/main.rs"), bytes)?;
            assert!(read(root, "src/main.rs").is_err());
        }
        fs::remove_file(root.join("src/main.rs"))?;
        assert!(read(root, "src/main.rs").is_err());
        Ok(())
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn no_linked_directories() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("project");
        fs::create_dir(&root)?;
        fs::write(temp.path().join("outside.rs"), "struct Outside;")?;
        let link = root.join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(temp.path(), link)?;
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_dir(temp.path(), link) {
            if e.raw_os_error() == Some(1314) {
                return Ok(()); // No symlink privilege on some Windows hosts.
            }
            return Err(e.into());
        }
        let files = list(&root)?;
        assert!(files.paths.is_empty() && !files.truncated);
        assert!(read(&root, "link/outside.rs").is_err());
        Ok(())
    }

    #[test]
    fn syntax_lookup_uses_utf16_positions_and_module_paths() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname='preview'\nversion='0.1.0'\n[workspace]",
        )?;
        fs::create_dir_all(root.join("src/game/world"))?;
        let path = "src/main.rs";
        fs::write(
            root.join(path),
            r#"mod game;
            // fn update() {}
            fn main() { println!("fn update()"); game::update(); }
            struct Player;
            impl Player { fn update(&self) {} }
            "#,
        )?;
        let prefix = "/* 🦀 游戏 */ pub fn ";
        fs::write(
            root.join("src/game.rs"),
            format!(
                "mod world {{ mod map; }}\r\n{prefix}update() {{}}\nfn r#type() {{}}\nfn partial("
            ),
        )?;
        fs::write(root.join("src/game/world/map.rs"), "enum Tile { Grass }")?;
        let project = Project::load(root, None)?;
        let find = |word| definitions(&project, path, word);
        let hits = find("update")?;
        assert!(!hits.truncated);
        assert_eq!(hits.matches.len(), 2);
        assert_eq!(hits.matches[0].path, path);
        assert_eq!(hits.matches[0].line, 5);
        assert_eq!(hits.matches[1].kind, "fn");
        assert_eq!(hits.matches[1].path, "src/game.rs");
        assert_eq!(hits.matches[1].line, 2);
        assert_eq!(hits.matches[1].column, prefix.encode_utf16().count() + 1);
        assert_eq!(find("Player")?.matches[0].kind, "struct");
        assert_eq!(find("Grass")?.matches[0].kind, "variant");
        assert_eq!(find("r#type")?.matches[0].kind, "fn");
        assert_eq!(find("game")?.matches[0].path, "src/game.rs");
        assert_eq!(find("world")?.matches[0].path, "src/game.rs");
        assert_eq!(find("map")?.matches[0].path, "src/game/world/map.rs");
        assert!(find("println")?.matches.is_empty());
        assert!(find("bad/path").is_err());
        assert!(definitions(&project, "Cargo.toml", "update").is_err());
        fs::write(root.join("src/mixed.RS"), "pub fn upper_case() {}")?;
        assert_eq!(find("upper_case")?.matches[0].path, "src/mixed.RS");
        fs::write(
            root.join("src/duplicates.rs"),
            "fn duplicate() {}\n".repeat(MAX_MATCHES + 1),
        )?;
        let hits = find("duplicate")?;
        assert!(hits.truncated);
        assert_eq!(hits.matches.len(), MAX_MATCHES);
        Ok(())
    }
}
