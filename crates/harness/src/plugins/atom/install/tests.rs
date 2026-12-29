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
    fs::create_dir_all(atom.join("plugins"))?;
    fs::write(
        atom.join(MANIFEST),
        "[workspace.package]\nversion='0.1.0'\n",
    )?;
    let mut catalog = String::from("schema=1\n");
    let groups = [
        ("data", vec!["atom_data", "atom_data_macros"]),
        (
            "ability",
            vec![
                "atom_ability",
                "atom_ability_core",
                "atom_ability_macros",
                "atom_layertag",
            ],
        ),
        ("terrain", vec!["atom_terrain"]),
    ];
    for (id, names) in groups {
        let requires = if id == "ability" {
            vec!["data"]
        } else {
            vec![]
        };
        let assets = match id {
            "data" => vec!["datatables"],
            "ability" => vec!["data/ability_graphs", "data/buffs"],
            _ => vec![],
        };
        let sources = if id == "terrain" {
            vec!["rs", "wgsl"]
        } else {
            vec!["rs"]
        };
        let entry = match id {
            "data" => "DataRegistryPlugin",
            "ability" => "AbilitySubsystemPlugin",
            _ => "ResidentTerrainPlugin",
        };
        catalog.push_str(&format!("[plugins.{id}]\nentry='atom_{id}::{entry}'\nversion='0.1.0'\ncrates={names:?}\nrequires={requires:?}\nassets={assets:?}\nsources={sources:?}\nfeatures=[]\nexample='test.rs'\ntest='test'\n"));
        for name in &names {
            let dir = atom.join("crates").join(name);
            fs::create_dir_all(dir.join("src/nested"))?;
            let mut krate = format!(
                "[package]\nname='{name}'\nversion.workspace=true\n[dependencies]\nbevy.workspace=true\n"
            );
            if *name == names[0] {
                for sub in names.iter().skip(1) {
                    krate.push_str(&format!("{sub}={{path='../{sub}'}}\n"));
                }
            }
            fs::write(dir.join(MANIFEST), krate)?;
            fs::write(dir.join("src/nested/example.wgsl"), "// shader")?;
            fs::write(dir.join("src/lib.rs"), "")?;
            fs::write(dir.join("src/nested/module.rs"), "// module")?;
            fs::write(dir.join("src/ignore.txt"), "ignored")?;
            fs::write(dir.join("build.rs"), "ignored")?;
        }
    }
    fs::write(atom.join("plugins/catalog.toml"), catalog)?;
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
        let plan = inspect(&game, TARGET, "ability", Some(atom.clone()))?;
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
        let again = inspect(&next, TARGET, "ability", Some(atom))?;
        assert_eq!(again.status.state, "installed");
        assert!(apply(&next, again, true).is_err());
        assert_eq!(read(root, MANIFEST)?, after);
    }
    Ok(())
}

#[test]
fn moving_an_expanded_dependency_preserves_its_comments() -> Result<()> {
    let before = "[package]\nname='demo'\n[dependencies.bevy]\npath = '../bevy' # engine location\nfeatures = ['std'] # features\n";
    let after = game_manifest(before.parse()?, before, &[])?;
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
    assert!(inspect(&game, TARGET, "ability", None).is_err());
    let plan = inspect(&game, TARGET, "ability", Some(atom.clone()))?;
    assert!(!plan.status.automatic);
    fs::write(root.join(MAIN), "fn main() { /* edited */ }")?;
    let edited = inspect(&game, TARGET, "ability", Some(atom.clone()))?;
    assert_ne!(plan.status.token, edited.status.token);
    fs::write(root.join(MAIN), custom)?;
    assert!(apply(&game, plan, true).is_err());
    let plan = inspect(&game, TARGET, "ability", Some(atom.clone()))?;
    let conflicting = root.join(EXTRA[2].0);
    fs::create_dir_all(conflicting.parent().unwrap())?;
    fs::write(&conflicting, "existing")?;
    assert!(inspect(&game, TARGET, "ability", Some(atom.clone())).is_err());
    assert!(apply(&game, plan, false).is_err());
    assert_eq!(fs::read_to_string(&conflicting)?, "existing");
    assert!(!root.join(DIRECTORY).exists());
    assert!(!root.join(EXTRA[0].0).exists());
    assert_eq!(read(root, MANIFEST)?, original);
    fs::remove_file(conflicting)?;
    apply(&game, inspect(&game, TARGET, "ability", Some(atom))?, false)?;
    assert_eq!(read(root, MAIN)?, custom);
    Ok(())
}

#[test]
fn incomplete_managed_demo_never_reports_ready() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let game = apply(
        &game,
        inspect(&game, TARGET, "ability", Some(atom.clone()))?,
        true,
    )?;
    for (path, text) in EXTRA {
        let file = game.root.join(path);
        fs::remove_file(&file)?;
        assert!(inspect(&game, TARGET, "ability", None).is_err());
        fs::write(&file, text)?;
    }
    let mut manifest = read(&game.root, MANIFEST)?.parse::<DocumentMut>()?;
    manifest["dependencies"]
        .as_table_mut()
        .unwrap()
        .remove("atom_data");
    fs::write(game.root.join(MANIFEST), manifest.to_string())?;
    assert!(inspect(&game, TARGET, "ability", Some(atom)).is_err());
    assert!(inspect(&game, TARGET, "ability", None).is_err());
    Ok(())
}

#[test]
fn terrain_requires_the_embedded_shaders_before_install() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game3d)?;
    let preview = || inspect(&game, TARGET, "terrain", Some(atom.clone()));
    let source = atom.join("crates/atom_terrain/src");
    fs::write(
        source.join("lib.rs"),
        "const S: &str = include_str!(\"nested/example.wgsl\");",
    )?;
    let catalog = atom.join("plugins/catalog.toml");
    let base = fs::read_to_string(&catalog)?;
    fs::write(&catalog, base.replace(", \"wgsl\"", ""))?;
    assert!(preview().is_err());
    fs::write(&catalog, base)?;
    assert!(preview().is_ok());
    fs::remove_file(source.join("nested/example.wgsl"))?;
    assert!(preview().is_err());
    assert!(!game.root.join(DIRECTORY).exists());
    Ok(())
}

#[test]
fn refuses_a_directory_created_during_import() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let plan = inspect(&game, TARGET, "ability", Some(atom))?;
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
    let mut plan = inspect(&game, TARGET, "ability", Some(atom.clone()))?;
    plan.changes.last_mut().unwrap().after = "invalid manifest".to_owned();
    assert!(apply(&game, plan, true).is_err());
    assert_eq!(read(root, MAIN)?, main);
    assert_eq!(read(root, MANIFEST)?, manifest);
    assert!(!root.join("plugins").exists());
    assert!(root.join("assets").is_dir());
    let plan = inspect(&game, TARGET, "ability", Some(atom))?;
    fs::write(root.join(MAIN), "// external")?;
    assert!(apply(&game, plan, true).is_err());
    assert_eq!(read(root, MAIN)?, "// external");
    assert_eq!(read(root, MANIFEST)?, manifest);
    Ok(())
}

fn smoke_game(root: &Path, template: Template) -> Result<Project> {
    let engine = Engine {
        path: Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .nth(3)
            .unwrap()
            .join("bevy"),
        development: true,
    };
    let game = create_game(root, "demo", template, &engine, EngineMode::Shared)?;
    // 复用本地引擎的依赖版本，包含当前平台没有下载的其他平台依赖。
    let engine_lock = engine.path.join("Cargo.lock");
    if engine_lock.is_file() {
        fs::copy(engine_lock, game.join("Cargo.lock"))?;
    }
    Project::load(&game, None)
}

#[test]
#[ignore = "需要可信的本地 ATOM、Bevy 源码和支持计算着色器的 GPU"]
fn atom_terrain_frame_smoke() -> Result<()> {
    use crate::runner::{Runner, archive};
    let dir = tempfile::tempdir()?;
    let mut game = smoke_game(dir.path(), Template::Game3d)?;
    for id in ["terrain", "data", "ability"] {
        let preview = status(&game, TARGET, id);
        ensure!(preview.state == "available", "{}", preview.message);
        game = install(&game, TARGET, id, true, &preview.token)?;
    }
    let runner = Runner::default();
    let spec = serde_json::from_value(serde_json::json!({
        "target": TARGET, "mode": "frame", "frames": 120, "headless": true, "capture": true
    }))?;
    runner.start(&game, spec, "test")?;
    while runner.busy() {
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let report = runner.poll(0).context("缺少地形运行报告")?;
    let summary = report.summary;
    if summary.state != "success" {
        for line in report.lines.iter().rev().take(25).rev() {
            eprintln!("{}", line.text);
        }
        bail!("地形定帧测试未通过 · {}", summary.state);
    }
    let frame = summary.screenshot.context("缺少地形截图")?;
    let path = archive(&game.root)?.join(format!("{}.png", summary.id));
    println!("地形截图 {}", path.display());
    ensure!(frame.frame == 120 && !frame.solid, "地形画面为空或帧号错误");
    Ok(())
}

#[test]
#[ignore = "需要可信的本地 ATOM 和 Bevy 源码，将编译临时游戏"]
fn atom_runtime_smoke() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let game = smoke_game(dir.path(), Template::Game2d)?;
    let ability = status(&game, TARGET, "ability");
    ensure!(ability.state == "available", "{}", ability.message);
    let game = install(&game, TARGET, "ability", true, &ability.token)?;
    ensure!(
        command("cargo", &game.root)
            .args(["test", "--workspace"])
            .status()?
            .success(),
        "ATOM 游戏测试失败"
    );
    // 第二个模板复用已编译的依赖。
    fs::write(game.root.join(MAIN), template(GAME_3D, true, true))?;
    let terrain = status(&game, TARGET, "terrain");
    ensure!(terrain.state == "available", "{}", terrain.message);
    let game = install(&game, TARGET, "terrain", true, &terrain.token)?;
    ensure!(
        command("cargo", &game.root)
            .args(["test", "--workspace"])
            .status()?
            .success(),
        "ATOM 3D 游戏测试失败"
    );
    Ok(())
}

#[test]
fn plugin_install_order_shares_dependencies_and_preserves_local_files() -> Result<()> {
    for order in [
        ["terrain", "data", "ability"],
        ["ability", "terrain", "data"],
        ["data", "ability", "terrain"],
        ["data", "terrain", "ability"],
        ["terrain", "ability", "data"],
        ["ability", "data", "terrain"],
    ] {
        let dir = tempfile::tempdir()?;
        let (mut game, atom, engine) = fixture(dir.path(), Template::Game3d)?;
        let root = game.root.clone();
        let original = read(&root, MAIN)?;
        let kept = root.join(DIRECTORY).join("atom_data/src/lib.rs");
        for id in order {
            let plan = inspect(&game, TARGET, id, Some(atom.clone()))?;
            if plan.status.state == "installed" {
                assert_eq!(id, "data");
                continue;
            }
            assert!(plan.status.automatic);
            if id == "data" {
                assert_eq!(plan.status.crates.len(), 2);
            }
            if id == "ability" {
                assert_eq!(plan.status.crates.len(), if kept.exists() { 4 } else { 6 });
            }
            game = apply(&game, plan, true)?;
            if kept.exists() && fs::read_to_string(&kept)?.is_empty() {
                fs::write(&kept, "// local copy")?;
            }
            Game::from(&game).options(&engine)?;
        }
        assert_eq!(fs::read_to_string(&kept)?, "// local copy");
        // 工作台保留原入口的换行格式，Windows 检出模板时可能使用 CRLF。
        let mut expected = template(TERRAIN, true, true);
        if original.contains("\r\n") {
            expected = expected.replace('\n', "\r\n");
        }
        assert_eq!(read(&root, MAIN)?, expected);
        assert!(
            root.join(DIRECTORY)
                .join("atom_terrain/src/nested/example.wgsl")
                .exists()
        );
        assert!(
            !root
                .join(DIRECTORY)
                .join("atom_data/src/nested/example.wgsl")
                .exists()
        );
        assert_eq!(read(&root, MANIFEST)?.matches("../bevy").count(), 1);
    }
    Ok(())
}

#[test]
fn conflicting_dependency_version_and_stale_previews_are_detected() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game2d)?;
    let preview = |id| inspect(&game, TARGET, id, Some(atom.clone()));
    assert!(preview("terrain").is_err());
    assert!(preview("../ability").is_err());
    let token = preview("data")?.status.token;
    fs::write(atom.join("crates/atom_data/src/lib.rs"), "// updated")?;
    let plan = preview("data")?;
    assert_ne!(token, plan.status.token);
    let game = apply(&game, plan, true)?;
    let local = game.root.join(DIRECTORY).join("atom_data/Cargo.toml");
    let old = fs::read_to_string(&local)?;
    fs::write(&local, old.replace("0.1.0", "0.0.1"))?;
    assert!(inspect(&game, TARGET, "ability", Some(atom)).is_err());
    assert!(!game.root.join("src/atom_plugin.rs").exists());
    Ok(())
}

#[test]
fn cycles_unknown_schema_and_external_paths_are_rejected_before_writes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (game, atom, _) = fixture(dir.path(), Template::Game3d)?;
    let path = atom.join("plugins/catalog.toml");
    let base = fs::read_to_string(&path)?;
    for text in [
        base.replace("schema=1", "schema=2"),
        base.replace("requires=[]", "requires=['ability']"),
        base.replace("atom_layertag", "../outside"),
        base.replace("sources=[\"rs\"]", "sources=['rs','exe']"),
    ] {
        fs::write(&path, text)?;
        assert!(inspect(&game, TARGET, "ability", Some(atom.clone())).is_err());
    }
    fs::write(&path, base)?;
    let file = atom.join("crates/atom_ability/Cargo.toml");
    fs::write(
        &file,
        fs::read_to_string(&file)?.replace("../atom_layertag", "../elsewhere"),
    )?;
    assert!(inspect(&game, TARGET, "ability", Some(atom)).is_err());
    assert!(!game.root.join(DIRECTORY).exists());
    Ok(())
}
