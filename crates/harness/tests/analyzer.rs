use anyhow::Result;
use bevy_harness_core::{
    analyzer::{Action, Analyzer, Navigation, Query},
    project::Project,
};
use std::{fs, sync::Arc};

// Real language server, no network or registry dependencies. Keep the caller and dependency in
// separate workspaces to exercise the same read boundary as a path dependency on Bevy.
#[test]
#[ignore = "requires rust-analyzer, rust-src and Cargo 1.97+"]
fn rust_analyzer_navigation() -> Result<()> {
    let temporary = tempfile::tempdir()?;
    let root = temporary.path().join("游戏 demo");
    let dep = temporary.path().join("helpers");
    fs::create_dir_all(root.join("src"))?;
    fs::create_dir_all(dep.join("src"))?;
    fs::write(
        dep.join("Cargo.toml"),
        "[package]\nname='helpers'\nversion='0.1.0'\nedition='2024'\n[workspace]\n",
    )?;
    fs::write(
        dep.join("src/lib.rs"),
        "pub struct Pilot;\nimpl Pilot { pub fn turn(&self) {} }\n",
    )?;
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='example'\nversion='0.1.0'\nedition='2024'\n[workspace]\n[features]\nnight=[]\n[dependencies]\nhelpers={path='../helpers'}\n",
    )?;
    fs::write(
        root.join("src/map.rs"),
        "pub fn spawn() {}\npub fn step() {}\n",
    )?;
    let text = "mod map;
trait Tick { fn step(&self); }
struct Player;
impl Tick for Player { fn step(&self) {} }
fn main() {
    let actor = Player;
    /* 船🚀 */ actor.step();
    map::spawn();
    helpers::Pilot.turn();
    let _ = Vec::<u8>::new();
}
#[cfg(feature = \"night\")] fn color() {}
#[cfg(not(feature = \"night\"))] fn color() {}
fn pick() { color(); }
struct Ship { fuel: usize }
enum Flight { Hover, Exit }
const _: &str = \"🚀\"; fn 坐标() {}
";
    fs::write(root.join("src/main.rs"), text.replace('\n', "\r\n"))?;
    let project = Project::load(&root, None)?;
    let service = Arc::new(Analyzer::default());
    let query = |line: usize, symbol: &str, action: Action| {
        let src = text.lines().nth(line - 1).unwrap();
        let column = src.split_once(symbol).unwrap().0.encode_utf16().count() + 1;
        Query {
            path: "src/main.rs".into(),
            line,
            column,
            action,
            symbol: symbol.into(),
            spec: None,
            macros: false,
        }
    };
    let lookup =
        |line, symbol: &str, action| service.begin().run(&project, query(line, symbol, action));
    let verify = |res: Navigation, path: &str, line: usize| {
        assert!(!res.truncated);
        assert_eq!(res.matches.len(), 1);
        assert_eq!(res.matches[0].path, path);
        assert_eq!(res.matches[0].line, line);
    };
    verify(lookup(7, "actor", Action::Definition)?, "src/main.rs", 6);
    verify(lookup(7, "step", Action::Definition)?, "src/main.rs", 4);
    verify(lookup(7, "step", Action::Declaration)?, "src/main.rs", 2);
    verify(
        lookup(7, "actor", Action::TypeDefinition)?,
        "src/main.rs",
        3,
    );
    verify(lookup(2, "Tick", Action::Implementation)?, "src/main.rs", 4);
    verify(lookup(6, "actor", Action::References)?, "src/main.rs", 7);
    verify(lookup(8, "spawn", Action::Definition)?, "src/map.rs", 1);
    let enclosing = |line, marker: &str| {
        let mut request = query(line, marker, Action::Definition);
        request.symbol.clear();
        service.begin().symbol(&project, request)
    };
    let main = enclosing(7, "   ")?;
    assert_eq!(main.name, "main");
    assert_eq!(
        (main.line, main.column, main.end_line, main.end_column),
        (5, 1, 11, 2)
    );
    assert_eq!(enclosing(11, "}")?.name, "main");
    assert_eq!(enclosing(2, "Tick")?.name, "Tick");
    let method = enclosing(4, "{}")?;
    assert_eq!(method.name, "step");
    let implementation = text.lines().nth(3).unwrap();
    assert_eq!(
        &implementation[method.column - 1..method.end_column - 1],
        "fn step(&self) {}"
    );
    assert_eq!(enclosing(15, "fuel")?.name, "Ship");
    assert_eq!(enclosing(16, "Exit")?.name, "Flight");
    let unicode = enclosing(17, "坐标")?;
    assert_eq!(unicode.name, "坐标");
    let prefix = "const _: &str = \"🚀\"; ".encode_utf16().count();
    assert_eq!(
        (unicode.column, unicode.end_column),
        (prefix + 1, prefix + 11)
    );
    assert!(enclosing(1, "map").is_err());
    let external = lookup(9, "turn", Action::Definition)?;
    assert_eq!(external.matches.len(), 1);
    let key = &external.matches[0].path;
    assert!(key.starts_with(":dep/") && key.ends_with("helpers/src/lib.rs"));
    assert!(service.dependency(key)?.contains("pub fn turn"));
    let next = service.begin().run(
        &project,
        Query {
            path: key.clone(),
            line: 2,
            column: 6,
            symbol: "Pilot".into(),
            spec: None,
            action: Action::Definition,
            macros: false,
        },
    )?;
    verify(next, key, 1);
    let standard = lookup(10, "Vec", Action::Definition)?;
    assert!(
        standard
            .matches
            .iter()
            .any(|m| m.path.contains("/rust/alloc/"))
    );
    verify(lookup(14, "color", Action::Definition)?, "src/main.rs", 13);
    let mut night = query(14, "color", Action::Definition);
    night.spec = Some(serde_json::from_value(serde_json::json!({
        "target": project.targets[0].key, "mode": "run", "features": ["night"]
    }))?);
    verify(service.begin().run(&project, night)?, "src/main.rs", 12);
    assert!(!root.join("Cargo.lock").exists() && !dep.join("Cargo.lock").exists());
    service.stop();
    Ok(())
}
