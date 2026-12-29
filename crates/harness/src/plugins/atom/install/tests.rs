use super::*;
use crate::{
    engine::{Engine, EngineMode, Game},
    project::command,
    scaffold::{Template, create_game},
};

const TARGET: &str = "demo/bin/demo";

fn fixture(root: &Path, template: Template) -> Result<(Project, PathBuf, Engine)> {
    let engine = Engine {
        path: root.join("bevy"),
        development: true,
    };
    fs::create_dir_all(engine.path.join("src"))?;
    fs::write(engine.path.join("src/lib.rs"), "")?;
    fs::write(
        engine.path.join(MANIFEST),
        "[package]\nname='bevy'\nversion='0.1.0'\nedition='2024'\n[workspace]\n[features]\nbevy_harness=[]\n",
    )?;
    let atom = root.join("atom");
    for name in CRATES {
        let dir = atom.join("crates").join(name);
        fs::create_dir_all(dir.join("src/nested"))?;
        fs::write(dir.join(MANIFEST), format!("[package]\nname='{name}'\n"))?;
        fs::write(dir.join("src/lib.rs"), "")?;
        fs::write(dir.join("src/nested/module.rs"), "// module")?;
        fs::write(dir.join("src/ignore.txt"), "ignored")?;
        fs::write(dir.join("build.rs"), "ignored")?;
    }
    let tables = atom.join("crates/atom_data/assets/datatables");
    fs::create_dir_all(&tables)?;
    fs::write(tables.join("items.ron"), "[(id: 7)]")?;
    let skills = atom.join("crates/atom_ability/assets/data/ability_graphs");
    fs::create_dir_all(&skills)?;
    fs::write(skills.join("sample.ability"), "sample")?;
    fs::write(skills.join("other.txt"), "ignored")?;
    let game = create_game(root, "demo", template, &engine, EngineMode::Shared)?;
    Ok((Project::load(&game, None)?, atom, engine))
}

#[test]
fn installs_once_and_preserves_the_existing_engine_and_comments() -> Result<()> {
    for template in [Template::Game2d, Template::Game3d] {
        let dir = tempfile::tempdir()?;
        let (game, atom, engine) = fixture(dir.path(), template)?;
        let root = &game.root;
        let manifest = read(root, MANIFEST)?
            .replace(
                "bevy = { path",
                "# shared engine\nbevy = { features = [], path",
            )
            .replace("bevy\" }", "bevy\" } # keep")
            .replace('\n', "\r\n");
        fs::write(root.join(MANIFEST), &manifest)?;
        let plan = inspect(&game, TARGET, Some(atom.clone()))?;
        assert!(plan.status.automatic);
        assert_eq!(read(root, MANIFEST)?, manifest);
        assert!(!root.join(DIRECTORY).exists());
        let next = apply(&game, plan, true)?;
        let after = read(root, MANIFEST)?;
        assert_eq!(after.matches("../bevy").count(), 1);
        assert!(after.contains("# shared engine\r\nbevy = "));
        assert!(after.contains("# keep\r\n") && after.contains("features = []"));
        assert!(next.target(TARGET)?.harness.is_some());
        assert_eq!(
            serde_json::to_value(Game::from(&next).options(&engine)?)?["current"],
            "shared"
        );
        assert!(read(root, MAIN)?.contains("atom_plugin::pulse_demo::<Player>"));
        let data = root.join(DIRECTORY).join("atom_data");
        assert!(data.join("src/nested/module.rs").exists());
        assert!(!data.join("build.rs").exists() && !data.join("src/ignore.txt").exists());
        let table = "datatables/items.ron";
        let key = Some("atom_data/lib/atom_data");
        assert_eq!(crate::plugins::atom::table(&next, key, table)?[0]["id"], 7);
        assert!(crate::plugins::atom::table(&next, None, table).is_err());
        let key = Some("atom_ability/lib/atom_ability");
        let skill = "data/ability_graphs/sample.ability";
        assert_eq!(crate::assets::read(&next, key, skill)?, b"sample");
        assert!(crate::assets::read(&next, key, "data/ability_graphs/other.txt").is_err());
        for (file, text) in EXTRA {
            assert_eq!(fs::read_to_string(root.join(file))?, *text);
        }
        let again = inspect(&next, TARGET, Some(atom))?;
        assert_eq!(again.status.state, "installed");
        assert!(apply(&next, again, true).is_err());
        assert_eq!(read(root, MANIFEST)?, after);
    }
    Ok(())
}

#[test]
fn moving_an_expanded_dependency_preserves_its_comments() -> Result<()> {
    let before = "[package]\nname='demo'\n[dependencies.bevy]\npath = '../bevy' # engine location\nfeatures = ['std'] # features\n";
    let after = game_manifest(before.parse()?, before)?;
    assert!(after.contains("path = '../bevy' # engine location"));
    assert!(after.contains("features = ['std'] # features"));
    let doc = after.parse::<DocumentMut>()?;
    assert_eq!(
        doc["dependencies"]["bevy"]["workspace"].as_bool(),
        Some(true)
    );
    assert_eq!(
        doc["workspace"]["dependencies"]["bevy"]["path"].as_str(),
        Some("../bevy")
    );
    Ok(())
}

#[test]
fn custom_game_and_existing_assets_are_preserved() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let root = &game.root;
    let original = read(root, MANIFEST)?;
    let custom = "fn main() { /* keep */ }";
    fs::write(root.join(MAIN), custom)?;
    assert!(inspect(&game, TARGET, None).is_err());
    let plan = inspect(&game, TARGET, Some(atom.clone()))?;
    assert!(!plan.status.automatic);
    assert!(apply(&game, plan, true).is_err());
    let plan = inspect(&game, TARGET, Some(atom.clone()))?;
    let conflicting = root.join(EXTRA[2].0);
    fs::create_dir_all(conflicting.parent().unwrap())?;
    fs::write(&conflicting, "existing")?;
    assert!(inspect(&game, TARGET, Some(atom.clone())).is_err());
    assert!(apply(&game, plan, false).is_err());
    assert_eq!(fs::read_to_string(&conflicting)?, "existing");
    assert!(!root.join(DIRECTORY).exists());
    assert!(!root.join(EXTRA[0].0).exists());
    assert_eq!(read(root, MANIFEST)?, original);
    fs::remove_file(conflicting)?;
    apply(&game, inspect(&game, TARGET, Some(atom))?, false)?;
    assert_eq!(read(root, MAIN)?, custom);
    Ok(())
}

#[test]
fn refuses_a_directory_created_during_import() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let plan = inspect(&game, TARGET, Some(atom))?;
    let slot = game.root.join(DIRECTORY);
    fs::create_dir_all(&slot)?;
    fs::write(slot.join("existing.txt"), "existing")?;
    assert!(apply(&game, plan, true).is_err());
    assert_eq!(fs::read_dir(&slot)?.count(), 1);
    assert_eq!(fs::read_to_string(slot.join("existing.txt"))?, "existing");
    assert!(!game.root.join(EXTRA[0].0).exists());
    Ok(())
}

#[test]
fn failed_scan_restores_both_originals_and_keeps_external_changes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let root = &game.root;
    let main = read(root, MAIN)?;
    let manifest = read(root, MANIFEST)?;
    let mut plan = inspect(&game, TARGET, Some(atom.clone()))?;
    plan.after = "invalid manifest".to_owned();
    assert!(apply(&game, plan, true).is_err());
    assert_eq!(read(root, MAIN)?, main);
    assert_eq!(read(root, MANIFEST)?, manifest);
    assert!(!root.join("plugins").exists());
    assert!(root.join("assets").is_dir());
    let plan = inspect(&game, TARGET, Some(atom))?;
    fs::write(root.join(MAIN), "// external")?;
    assert!(apply(&game, plan, true).is_err());
    assert_eq!(read(root, MAIN)?, "// external");
    assert_eq!(read(root, MANIFEST)?, manifest);
    Ok(())
}

#[test]
#[ignore = "requires trusted local ATOM and Bevy checkouts and builds the generated game"]
fn atom_runtime_smoke() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let engine = Engine {
        path: Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .unwrap()
            .join("bevy"),
        development: true,
    };
    let game = create_game(
        dir.path(),
        "demo",
        Template::Game2d,
        &engine,
        EngineMode::Shared,
    )?;
    let game = Project::load(&game, None)?;
    let game = install(&game, TARGET, true)?;
    // Prefer the developer checkout's dependency resolution for this temporary smoke game.
    // This also pins target-specific crates that Cargo doesn't fetch on Windows.
    let engine_lock = engine.path.join("Cargo.lock");
    if engine_lock.is_file() {
        fs::copy(engine_lock, game.root.join("Cargo.lock"))?;
    }
    ensure!(
        command("cargo", &game.root)
            .args(["test", "--workspace"])
            .status()?
            .success(),
        "ATOM 游戏测试失败"
    );
    // Reuse the same compiled dependencies for the second template.
    let entry = register(include_str!("../../../../templates/game_3d.rs")).unwrap();
    fs::write(game.root.join(MAIN), entry)?;
    ensure!(
        command("cargo", &game.root)
            .args(["test", "--locked", "--bin", "demo"])
            .status()?
            .success(),
        "ATOM 3D 游戏测试失败"
    );
    Ok(())
}
