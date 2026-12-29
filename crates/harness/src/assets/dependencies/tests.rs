use super::*;
use serde_json::json;
use std::fs;

fn fixture() -> Result<(tempfile::TempDir, Project)> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    fs::create_dir_all(root.join("game/src"))?;
    fs::create_dir_all(root.join("game/assets"))?;
    fs::create_dir_all(root.join("src"))?;
    fs::create_dir_all(root.join("assets/models"))?;
    fs::create_dir_all(root.join("assets/shaders"))?;
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='host'\nversion='0.1.0'\nedition='2024'\n[workspace]\nmembers=['game']",
    )?;
    fs::write(
        root.join("game/Cargo.toml"),
        "[package]\nname='game'\nversion='0.1.0'\nedition='2024'",
    )?;
    fs::write(
        root.join("game/src/main.rs"),
        "fn main(){ server.load(\"member.png\"); }",
    )?;
    fs::write(root.join("src/main.rs"), "fn main(){}")?;
    let project = Project::load(root, None)?;
    Ok((tmp, project))
}

#[test]
fn detects_rust_locations_and_shader_modules_in_the_selected_package() -> Result<()> {
    let (tmp, project) = fixture()?;
    let root = tmp.path();
    fs::write(
        root.join("src/custom.rs"),
        r#"fn other() {
        let plugin = AssetPlugin { file_path: "other".into(), ..default() };
        asset_server.load("not_in_this_catalog.png");
    }"#,
    )?;
    fs::write(
        root.join("src/main.rs"),
        r##"const FOX: &str = "models/Fox.glb";
const SHADER: &str = "shaders/main.wesl";
fn setup(loader: Res<AssetServer>) {
    // asset_server.load("commented.png");
    loader.load::<Scene>("models/Fox.glb#Scene0");
    loader.load(GltfAssetLabel::Animation(2).from_asset(FOX));
    asset_server.load(r#"missing.png"#);
    settings.load("prefs.txt");
    let message = "asset_server.load(\"ignored.png\")";
    loader.load("https://example.org/external.png");
    loader.load("shaders/LIB.wesl");
}
fn fragment_shader() -> ShaderRef { SHADER.into() }
fn other_paths(server: Res<AssetServer>) {
    let item = "models/Fox.glb";
    { let item = dynamic(); server.load(item); }
    server.load(GltfAssetLabel::Primitive { mesh: 1, primitive: 2 }.from_asset(item));
    let mut changed = "skipped.png";
    server.load(changed);
    server.load("../outside.png");
}
"##,
    )?;
    fs::write(root.join("assets/models/Fox.glb"), b"glTF")?;
    fs::write(
        root.join("assets/shaders/main.wesl"),
        "/* import super::bad::A; */\nimport super::lib::A;\nimport super::{\n  shared::{one,two},\n};",
    )?;
    fs::write(root.join("assets/shaders/lib.wesl"), "")?;
    fs::write(
        root.join("assets/shaders/main.wgsl"),
        "// #import \"no.wgsl\"\n#import \"shaders/lib.wgsl\"::foo",
    )?;
    let graph = dependencies(&project, None)?;
    let rust: Vec<_> = graph.edges.iter().filter(|e| e.kind == "rust").collect();
    assert_eq!(rust.len(), 6, "{}", serde_json::to_string(&graph)?);
    assert!(rust.iter().all(|e| e.from == "src/main.rs"));
    assert!(
        rust.iter()
            .any(|e| e.line == Some(5) && e.label.as_deref() == Some("Scene0") && !e.missing)
    );
    assert!(
        rust.iter()
            .any(|e| e.line == Some(6) && e.label.as_deref() == Some("Animation2"))
    );
    assert!(
        rust.iter()
            .any(|e| e.line == Some(7) && e.to == "missing.png" && e.missing)
    );
    assert!(
        rust.iter()
            .any(|e| e.line == Some(11) && e.to == "shaders/lib.wesl" && !e.missing)
    );
    assert!(
        rust.iter()
            .any(|e| e.line == Some(13) && e.to == "shaders/main.wesl")
    );
    assert!(graph.issues.iter().any(|i| i.message.contains("大小写")));
    assert!(
        rust.iter()
            .any(|e| e.line == Some(17) && e.label.as_deref() == Some("Mesh1/Primitive2"))
    );
    assert!(graph.issues.iter().any(|i| i.message.contains("相对路径")));
    assert!(graph.issues.iter().any(|i| i.path == "models/Fox.glb"));
    assert!(!graph.truncated);
    let shader: Vec<_> = graph.edges.iter().filter(|e| e.kind == "shader").collect();
    assert_eq!(shader.len(), 3);
    assert!(
        shader
            .iter()
            .any(|e| e.to == "shaders/shared.wesl" && e.line == Some(3) && e.missing)
    );
    let member = dependencies(&project, Some("game/bin/game"))?;
    assert_eq!(member.edges.len(), 1);
    assert_eq!(member.edges[0].from, "game/src/main.rs");
    assert_eq!(member.edges[0].to, "member.png");
    assert!(dependencies(&project, Some("unknown")).is_err());
    Ok(())
}

#[test]
fn incomplete_catalog_never_claims_definite_missing_assets() {
    let catalog = Catalog {
        target: None,
        directory: "assets".into(),
        entries: vec![],
        truncated: true,
    };
    let mut analysis = Analysis::new(&catalog, Instant::now() + Duration::from_secs(1));
    analysis.edge(Edge::new("models/m.gltf", "missing.png", "image"));
    assert!(analysis.graph.truncated);
    assert!(!analysis.graph.edges[0].missing);
    assert!(
        analysis
            .graph
            .issues
            .iter()
            .any(|i| i.message.contains("无法确认"))
    );
    analysis.output_left = 1;
    analysis.edge(Edge::new("models/m.gltf", "missing.bin", "buffer"));
    assert_eq!(analysis.graph.edges.len(), 1);
    assert!(analysis.stopped());
}

#[test]
fn extracts_model_slots_and_embedded_images_and_compares_original_bytes() -> Result<()> {
    let (tmp, project) = fixture()?;
    let assets = tmp.path().join("assets");
    fs::write(assets.join("a b.png"), b"same")?;
    fs::write(assets.join("copy.ktx2"), b"same")?;
    fs::write(assets.join("other.png"), b"diff")?;
    fs::write(assets.join("models/test.gltf"),json!({
        "asset":{"version":"2.0"},
        "buffers":[{"uri":"test.bin","byteLength":4}],
        "images":[{"uri":"../a%20b.png"},{"uri":"data:image/png;base64,QUJD"},{"uri":"../../outside.png"}],
        "textures":[{"source":0},{"source":1}],
        "materials":[{"name":"金属","pbrMetallicRoughness":{"metallicRoughnessTexture":{"index":0}},
            "occlusionTexture":{"index":0},"normalTexture":{"index":1}}],
        "meshes":[{"primitives":[{"material":0},{}]}]
    }).to_string())?;
    let graph = dependencies(&project, None)?;
    assert_eq!(graph.materials.len(), 2);
    assert_eq!(graph.materials[0].name, "金属");
    assert_eq!(graph.materials[1].name, "默认材质");
    assert_eq!(graph.duplicates, [["a b.png", "copy.ktx2"]]);
    assert_eq!(
        graph
            .edges
            .iter()
            .filter(|e| e.to == "a b.png" && e.material == Some(0))
            .count(),
        2
    );
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.label.as_deref() == Some("Image1")
                && e.from == e.to
                && e.slot == Some("法线"))
    );
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.kind == "buffer" && e.to == "models/test.bin" && e.missing)
    );
    assert!(graph.issues.iter().any(|i| i.message.contains("超出")));
    let text = serde_json::to_string(&graph)?;
    assert!(!text.contains("base64") && !text.contains("outside.png"));
    Ok(())
}

#[test]
#[ignore = "requires the sibling Bevy sample assets"]
fn bevy_asset_dependencies() -> Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../bevy");
    let project = Project::load(&root, None)?;
    let start = Instant::now();
    let graph = dependencies(&project, None)?;
    eprintln!(
        "elapsed={:?} edges={} materials={} duplicateGroups={} issues={} truncated={}",
        start.elapsed(),
        graph.edges.len(),
        graph.materials.len(),
        graph.duplicates.len(),
        graph.issues.len(),
        graph.truncated
    );
    assert!(
        !graph
            .edges
            .iter()
            .any(|e| e.from == "examples/asset/asset_settings.rs" && e.missing)
    );
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.from == "models/animated/Fox.glb" && e.label.as_deref() == Some("Image0"))
    );
    assert!(graph.edges.iter().any(|e| e.to == "models/animated/Fox.glb"
        && e.kind == "rust"
        && e.label.as_deref() == Some("Animation2")));
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.from.ends_with("FlightHelmet.gltf") && e.slot == Some("法线") && !e.missing)
    );
    assert!(
        graph
            .edges
            .iter()
            .any(|e| e.from == "shaders/custom_material.wesl"
                && e.to == "shaders/custom_material_import.wesl")
    );
    Ok(())
}
