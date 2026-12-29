//! Native material preview. Stage only validated inputs in the renderer's private directory.
pub mod gltf;
mod service;
pub use service::{Preview, Previews};

use crate::{assets, project::Project};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaterialSpec {
    shape: String,
    yaw: f32,
    pitch: f32,
    zoom: f32,
    light: String,
    base_color: String,
    metallic: f32,
    roughness: f32,
    uv_scale: f32,
    base_texture: Option<String>,
    normal_texture: Option<String>,
    metallic_roughness_texture: Option<String>,
    occlusion_texture: Option<String>,
    emissive_texture: Option<String>,
    shader: Option<String>,
    #[serde(skip_serializing)]
    model: Option<String>,
    material_index: Option<usize>,
    // These factors only come from the selected model on disk.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    gltf: Option<gltf::Settings>,
}

impl MaterialSpec {
    fn validate(&self) -> Result<()> {
        ensure!(
            matches!(self.shape.as_str(), "sphere" | "cube" | "plane" | "model")
                && (self.shape != "model" || self.model.is_some())
                && matches!(self.light.as_str(), "studio" | "warm" | "cool")
                && (0.0..=360.0).contains(&self.yaw)
                && (-85.0..=85.0).contains(&self.pitch)
                && (0.5..=3.0).contains(&self.zoom)
                && (0.0..=1.0).contains(&self.metallic)
                && (0.0..=1.0).contains(&self.roughness)
                && (0.1..=16.0).contains(&self.uv_scale)
                && self.base_color.len() == 7
                && self.base_color.starts_with('#')
                && self.base_color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
            "材质预览参数无效"
        );
        let pbr = self.normal_texture.is_some()
            || self.metallic_roughness_texture.is_some()
            || self.occlusion_texture.is_some()
            || self.emissive_texture.is_some();
        ensure!(
            self.model.is_some() == self.material_index.is_some()
                && (self.model.is_none()
                    || (!pbr && self.shader.is_none() && self.base_texture.is_none()))
                && (self.shader.is_none() || !pbr),
            "请单独选择模型材质、PBR 贴图组或自定义着色器"
        );
        Ok(())
    }

    // On the original model the renderer already holds every material. Primitives
    // only extract the selected material, so switching its index changes the files.
    fn same_inputs(&self, previous: &Self) -> bool {
        self.model == previous.model
            && (self.shape == "model") == (previous.shape == "model")
            && (self.shape == "model" || self.material_index == previous.material_index)
            && self.base_texture == previous.base_texture
            && self.normal_texture == previous.normal_texture
            && self.metallic_roughness_texture == previous.metallic_roughness_texture
            && self.occlusion_texture == previous.occlusion_texture
            && self.emissive_texture == previous.emissive_texture
            && self.shader == previous.shader
    }

    fn stage(&mut self, project: &Project, target: Option<&str>, root: &Path) -> Result<()> {
        if let (Some(model), Some(index)) = (self.model.take(), self.material_index) {
            if self.shape == "model" {
                gltf::stage_model(project, target, &model, index, root)?;
            } else {
                gltf::stage(project, target, &model, index, root, self)?;
            }
        } else {
            let mut total = 0;
            for (slot, name) in [
                (&mut self.base_texture, "base"),
                (&mut self.normal_texture, "normal"),
                (&mut self.metallic_roughness_texture, "metallic_roughness"),
                (&mut self.occlusion_texture, "occlusion"),
                (&mut self.emissive_texture, "emissive"),
            ] {
                let Some(path) = slot else { continue };
                let ext = match extension(path).as_str() {
                    "png" | "ktx2" => "png",
                    "jpg" | "jpeg" => "jpg",
                    "webp" => "webp",
                    _ => bail!("材质贴图仅支持 PNG、JPEG、WebP 和二维 KTX2"),
                };
                let bytes = assets::read(project, target, path)
                    .with_context(|| format!("无法读取贴图 {path}"))?;
                total += bytes.len();
                ensure!(total <= 64 * 1024 * 1024, "材质贴图合计超过 64 MiB");
                *path = format!("{name}.{ext}");
                fs::write(root.join(path), bytes)?;
            }
            if let Some(path) = &mut self.shader {
                *path = stage_shader(project, target, path, root)?;
            }
        }
        Ok(())
    }
}

fn extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn stage_shader(
    project: &Project,
    target: Option<&str>,
    path: &str,
    root: &Path,
) -> Result<String> {
    let ext = extension(path);
    ensure!(
        matches!(ext.as_str(), "wgsl" | "wesl"),
        "需要 WGSL 或 WESL 片元着色器"
    );
    let filename = format!("shader.{ext}");
    let folder = path.rsplit_once('/').map_or("", |(dir, _)| dir);
    let mut queue = vec![(path.to_owned(), filename.clone())];
    let mut seen = std::collections::HashSet::new();
    while let Some((source, dest)) = queue.pop() {
        let data = assets::read(project, target, &source)
            .with_context(|| format!("无法读取着色器 {source}"))?;
        fs::write(root.join(&dest), &data)?;
        if ext != "wesl" {
            break;
        }
        // Only sibling modules with plain identifiers. The renderer resolves Bevy
        // modules internally and never receives paths into the user's workspace.
        for line in std::str::from_utf8(&data)?.lines() {
            let Some(import) = line.trim_start().strip_prefix("import ") else {
                continue;
            };
            let Some(module) = import.trim_start().strip_prefix("super::") else {
                continue;
            };
            let name = module
                .split("::")
                .next()
                .unwrap_or_default()
                .trim_end_matches(';');
            ensure!(
                (1..=120).contains(&name.len())
                    && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                    && !name.eq_ignore_ascii_case("shader")
                    && !name.eq_ignore_ascii_case("super"),
                "仅支持同目录 WESL 模块"
            );
            if seen.insert(name.to_ascii_lowercase()) {
                ensure!(seen.len() <= 16, "WESL 预览最多引用 16 个同目录模块");
                let file = format!("{name}.wesl");
                let relative = if folder.is_empty() {
                    file.clone()
                } else {
                    format!("{folder}/{file}")
                };
                queue.push((relative, file));
            }
        }
    }
    Ok(filename)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine::Engine, visual::Picture};
    use serde_json::json;
    use std::time::Instant;
    use uuid::Uuid;

    pub(super) fn spec() -> MaterialSpec {
        serde_json::from_value(json!({
            "shape": "sphere", "yaw": 0, "pitch": 0, "zoom": 1, "light": "studio", "baseColor": "#ffffff",
            "metallic": 0.2, "roughness": 0.5, "uvScale": 1.0
        }))
        .unwrap()
    }

    #[test]
    fn reject_invalid_materials_and_mixed_sources() {
        for values in [
            json!({"shape":"mesh"}),
            json!({"shape":"model"}),
            json!({"pitch":-86}),
            json!({"zoom":0}),
            json!({"zoom":3.01}),
            json!({"yaw":361}),
            json!({"uvScale":0}),
            json!({"light":"noon"}),
            json!({"baseColor":"#WW00AA"}),
            json!({"metallic":-1}),
            json!({"roughness":1.2}),
            json!({"model":"m.glb"}),
            json!({"materialIndex":1}),
            json!({"shader":"s.wesl","normalTexture":"n.png"}),
            json!({"model":"m.glb","materialIndex":0,"baseTexture":"override.jpg"}),
        ] {
            let mut input = serde_json::to_value(spec()).unwrap();
            input
                .as_object_mut()
                .unwrap()
                .extend(values.as_object().unwrap().clone());
            assert!(
                serde_json::from_value::<MaterialSpec>(input)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }

    fn game() -> Result<(tempfile::TempDir, Project)> {
        let game = tempfile::tempdir()?;
        fs::write(
            game.path().join("Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\nedition='2024'\n[workspace]",
        )?;
        fs::create_dir(game.path().join("src"))?;
        fs::write(game.path().join("src/lib.rs"), "")?;
        let project = Project::load(game.path(), None)?;
        Ok((game, project))
    }

    #[test]
    fn staging_only_passes_selected_local_assets() -> Result<()> {
        let (game, project) = game()?;
        let assets = game.path().join("assets/s");
        fs::create_dir_all(&assets)?;
        fs::write(assets.join("albedo.JPEG"), b"sample")?;
        fs::write(assets.join("main.wesl"), "import super::palette::TINT;")?;
        fs::write(assets.join("palette.wesl"), "import super::value::RGB;")?;
        fs::write(assets.join("value.wesl"), "import super::palette::TINT;")?;
        fs::write(assets.join("other.wesl"), "")?;
        let dir = tempfile::tempdir()?;
        let mut shader = spec();
        shader.shader = Some("s/main.wesl".into());
        shader.base_texture = Some("s/albedo.JPEG".into());
        shader.stage(&project, None, dir.path())?;
        let root = dir.path();
        assert_eq!(fs::read(root.join("base.jpg"))?, b"sample");
        assert!(root.join("shader.wesl").is_file());
        assert!(root.join("palette.wesl").is_file() && root.join("value.wesl").is_file());
        assert!(!root.join("other.wesl").exists());
        let json = serde_json::to_string(&shader)?;
        assert!(!json.contains("s/main") && !json.contains("albedo"));
        for path in [
            "../texture.png",
            "s/../s/albedo.JPEG",
            "s/main.wesl",
            "s/no.png",
        ] {
            let mut bad = spec();
            bad.base_texture = Some(path.into());
            assert!(
                bad.stage(&project, None, tempfile::tempdir()?.path())
                    .is_err()
            );
        }
        Ok(())
    }

    #[test]
    fn cancellation_is_scoped_to_preview_id() -> Result<()> {
        let previews = Previews::default();
        assert!(previews.begin("invalid".into()).is_err());
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let first = previews.begin(a.clone())?;
        let next = previews.begin(b.clone())?;
        assert!(first.check().is_err());
        previews.cancel(Some(&a));
        next.check()?;
        previews.cancel(Some(&b));
        assert!(next.check().is_err());
        let running = previews.begin(b)?;
        previews.cancel(None);
        assert!(running.check().is_err());
        Ok(())
    }

    #[test]
    fn only_asset_changes_require_restaging() {
        let mut previous = spec();
        previous.model = Some("models/m.glb".into());
        previous.material_index = Some(0);
        let mut next = previous.clone();
        next.base_color = "#335599".into();
        next.shape = "cube".into();
        next.yaw = 60.;
        next.uv_scale = 5.;
        assert!(next.same_inputs(&previous));
        next.material_index = Some(1);
        assert!(!next.same_inputs(&previous));
        next.shape = "model".into();
        assert!(!next.same_inputs(&previous));
        previous.shape = "model".into();
        assert!(next.same_inputs(&previous));
        next.model = Some("other.glb".into());
        assert!(!next.same_inputs(&previous));
        let mut texture = spec();
        texture.base_texture = Some("icon.png".into());
        assert!(!texture.same_inputs(&spec()));
        let mut shader = spec();
        shader.shader = Some("shader.wesl".into());
        assert!(!shader.same_inputs(&spec()));
    }

    fn sibling_engine() -> Result<Engine> {
        Ok(Engine {
            path: dunce::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../bevy"))?,
            development: true,
        })
    }

    // A renderer can round an individual color channel differently across
    // draws. Use the same per-pixel tolerance as game visual regression tests.
    fn changed_pixels(before: &[u8], after: &[u8]) -> Result<usize> {
        let mut picture = Picture::new(before, 0, true)?;
        picture.compare_png(after)?;
        Ok(picture.comparison.unwrap().changed_pixels)
    }

    #[test]
    #[ignore = "requires the sibling Bevy checkout, Cargo dependencies and a GPU"]
    fn native_material_smoke() -> Result<()> {
        let engine = sibling_engine()?;
        let project = Project::load(&engine.path, None)?;
        let previews = Previews::default();
        let session = Uuid::new_v4().to_string();
        let render = |spec: MaterialSpec| -> Result<Vec<u8>> {
            let start = Instant::now();
            let png = previews
                .begin(Uuid::new_v4().to_string())?
                .render(&project, &engine, None, &session, spec)?;
            eprintln!("Bevy {:?}  {:?}", previews.worker_id(), start.elapsed());
            let picture = Picture::new(&png, 0, true)?;
            assert_eq!((picture.info.width, picture.info.height), (640, 640));
            assert!(!picture.info.solid);
            Ok(png)
        };
        let mut pbr = spec();
        pbr.model = Some("models/FlightHelmet/FlightHelmet.gltf".into());
        pbr.material_index = Some(3);
        pbr.metallic = 1.0;
        pbr.roughness = 1.0;
        pbr.shape = "model".into();
        let original = render(pbr.clone())?;
        let (pid, rev) = previews.worker_id().unwrap();
        pbr.base_color = "#ff1800".into();
        let tinted = render(pbr.clone())?;
        assert!(changed_pixels(&original, &tinted)? > 100);
        pbr.yaw = 60.;
        pbr.pitch = 20.;
        pbr.zoom = 1.25;
        assert!(changed_pixels(&tinted, &render(pbr.clone())?)? > 100);
        pbr.material_index = Some(0);
        render(pbr.clone())?;
        assert_eq!(previews.worker_id(), Some((pid, rev)));
        pbr.shape = "sphere".into();
        let sphere = render(pbr.clone())?;
        assert!(changed_pixels(&original, &sphere)? > 100);
        assert_eq!(previews.worker_id(), Some((pid, rev + 1)));
        pbr.shape = "model".into();
        pbr.model = Some("models/animated/Fox.glb".into());
        render(pbr)?;
        let mut custom = spec();
        custom.shape = "cube".into();
        custom.shader = Some("shaders/custom_material.wesl".into());
        custom.base_texture = Some("branding/icon.png".into());
        let cube = render(custom.clone())?;
        assert!(changed_pixels(&sphere, &cube)? > 100);
        assert_eq!(previews.worker_id(), Some((pid, rev + 3)));
        custom.shader = None;
        custom.shape = "sphere".into();
        assert!(changed_pixels(&cube, &render(custom.clone())?)? > 100);
        assert_eq!(previews.worker_id(), Some((pid, rev + 4)));
        previews.begin(Uuid::new_v4().to_string())?.render(
            &project,
            &engine,
            None,
            &Uuid::new_v4().to_string(),
            custom,
        )?;
        assert_eq!(previews.worker_id(), Some((pid, rev + 5)));
        previews.cancel(None);
        assert_eq!(previews.worker_id(), None);
        Ok(())
    }

    #[test]
    #[ignore = "requires the sibling Bevy checkout, Cargo dependencies and a GPU"]
    fn native_material_smoke_shader_switch_and_reload() -> Result<()> {
        let engine = sibling_engine()?;
        let (_dir, project) = game()?;
        let assets = project.root.join("assets");
        fs::create_dir(&assets)?;
        for name in ["custom_material.wesl", "custom_material_import.wesl"] {
            fs::copy(
                engine.path.join("assets/shaders").join(name),
                assets.join(name),
            )?;
        }
        let path = assets.join("color.wgsl");
        let shader = "@fragment fn fragment() -> @location(0) vec4f { return vec4f(1.,0.,0.,1.); }";
        fs::write(&path, shader)?;
        let previews = Previews::default();
        let session = Uuid::new_v4().to_string();
        let render = |name: &str, session: &str| {
            let mut input = spec();
            input.shader = Some(name.into());
            previews
                .begin(Uuid::new_v4().to_string())?
                .render(&project, &engine, None, session, input)
        };
        let wesl = render("custom_material.wesl", &session)?;
        let (pid, _) = previews.worker_id().unwrap();
        let red = render("color.wgsl", &session)?;
        assert!(changed_pixels(&wesl, &red)? > 100);
        fs::write(&path, shader.replace("1.,0.,0.", "0.,1.,0."))?;
        assert_eq!(changed_pixels(&red, &render("color.wgsl", &session)?)?, 0);
        let next = Uuid::new_v4().to_string();
        assert!(changed_pixels(&red, &render("color.wgsl", &next)?)? > 100);
        render("custom_material.wesl", &next)?;
        assert_eq!(previews.worker_id(), Some((pid, 4)));
        Ok(())
    }
}
