//! Read only material dependencies for primitive previews. Full model previews
//! additionally stage geometry and all images with private, generated file names.
mod model;
pub(super) use model::stage_model;

use super::{MaterialSpec, extension};
use crate::{assets, project::Project};
use anyhow::{Context, Result, bail, ensure};
use base64::prelude::*;
use serde::{Deserialize, Deserializer, Serialize, de};
use std::{
    borrow::Cow,
    collections::{HashMap, hash_map::Entry},
    fs,
    path::Path,
};

const LIMIT: usize = 64 * 1024 * 1024;
const DEFAULT_MATERIAL: &str = "默认材质";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    index: usize,
    name: String,
    base_color: String,
    metallic: f32,
    roughness: f32,
    base_texture: bool,
    normal_texture: bool,
    metallic_roughness_texture: bool,
    occlusion_texture: bool,
    emissive_texture: bool,
}

// Derived from the selected asset when staging, never accepted from the WebView.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Settings {
    alpha_mode: String,
    alpha: f32,
    alpha_cutoff: f32,
    emissive: [f32; 3],
    normal_scale: f32,
}

// Bound allocations even for a file containing millions of empty objects.
fn table<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<Vec<T>, D::Error> {
    struct Rows<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> de::Visitor<'de> for Rows<T> {
        type Value = Vec<T>;
        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("glTF 数组")
        }
        fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Vec<T>, A::Error> {
            let mut rows = Vec::new();
            while let Some(row) = seq.next_element()? {
                if rows.len() == 65_536 {
                    return Err(de::Error::custom("glTF 数组超过 65536 项"));
                }
                rows.push(row);
            }
            Ok(rows)
        }
    }
    d.deserialize_seq(Rows(std::marker::PhantomData))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    asset: Asset,
    #[serde(default, deserialize_with = "table")]
    meshes: Vec<MeshMaterials>,
    #[serde(default, deserialize_with = "table")]
    materials: Vec<Definition>,
    #[serde(default, deserialize_with = "table")]
    textures: Vec<Texture>,
    #[serde(default, deserialize_with = "table")]
    images: Vec<Image>,
    #[serde(default, deserialize_with = "table")]
    buffer_views: Vec<View>,
    #[serde(default, deserialize_with = "table")]
    buffers: Vec<Buffer>,
}

#[derive(Deserialize)]
struct Asset {
    version: String,
}

#[derive(Deserialize)]
struct Mesh {
    #[serde(deserialize_with = "table")]
    primitives: Vec<Primitive>,
}

#[derive(Deserialize)]
struct Primitive {
    #[serde(default, deserialize_with = "explicit_material")]
    material: Option<usize>,
}

// Only omission selects the default. An explicit null is not a valid index.
fn explicit_material<'de, D: Deserializer<'de>>(d: D) -> Result<Option<usize>, D::Error> {
    usize::deserialize(d).map(Some)
}

// Retain a summary per mesh, not every primitive in a large scene.
#[derive(Deserialize)]
#[serde(from = "Mesh")]
struct MeshMaterials {
    uses_default: bool,
    highest: Option<usize>,
}

impl From<Mesh> for MeshMaterials {
    fn from(mesh: Mesh) -> Self {
        Self {
            uses_default: mesh.primitives.iter().any(|p| p.material.is_none()),
            highest: mesh.primitives.iter().filter_map(|p| p.material).max(),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Definition {
    name: Option<String>,
    #[serde(default)]
    pbr_metallic_roughness: Pbr,
    alpha_mode: Option<String>,
    alpha_cutoff: Option<f32>,
    normal_texture: Option<Map>,
    occlusion_texture: Option<Map>,
    emissive_texture: Option<Map>,
    emissive_factor: Option<[f32; 3]>,
    #[serde(default)]
    extensions: MaterialExtensions,
}

#[derive(Default, Deserialize)]
struct MaterialExtensions {
    #[serde(default, rename = "KHR_materials_emissive_strength")]
    emissive: Emissive,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Emissive {
    emissive_strength: Option<f32>,
}

impl Definition {
    fn settings(&self) -> Result<Settings> {
        let alpha_mode = self.alpha_mode.as_deref().unwrap_or("OPAQUE");
        let alpha = self
            .pbr_metallic_roughness
            .base_color_factor
            .map_or(1.0, |v| v[3]);
        let alpha_cutoff = self.alpha_cutoff.unwrap_or(0.5);
        let normal_scale = self
            .normal_texture
            .as_ref()
            .and_then(|map| map.scale)
            .unwrap_or(1.0);
        let emissive = self.emissive_factor.unwrap_or([0.0; 3]);
        let strength = self.extensions.emissive.emissive_strength.unwrap_or(1.0);
        ensure!(
            matches!(alpha_mode, "OPAQUE" | "MASK" | "BLEND"),
            "不支持此 glTF 透明模式"
        );
        ensure!(
            (0.0..=1.0).contains(&alpha) && alpha_cutoff.is_finite() && alpha_cutoff >= 0.0,
            "glTF 透明度或裁剪阈值无效"
        );
        ensure!(normal_scale.is_finite(), "glTF 法线强度无效");
        ensure!(
            emissive.iter().all(|v| (0.0..=1.0).contains(v))
                && strength.is_finite()
                && strength >= 0.0,
            "glTF 自发光颜色或强度无效"
        );
        Ok(Settings {
            alpha_mode: alpha_mode.to_owned(),
            alpha,
            alpha_cutoff,
            emissive: emissive.map(|v| v * strength),
            normal_scale,
        })
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pbr {
    base_color_factor: Option<[f32; 4]>,
    metallic_factor: Option<f32>,
    roughness_factor: Option<f32>,
    base_color_texture: Option<Map>,
    metallic_roughness_texture: Option<Map>,
}

#[derive(Deserialize)]
struct Map {
    index: usize,
    scale: Option<f32>,
}

#[derive(Deserialize)]
struct Texture {
    source: Option<usize>,
    #[serde(default)]
    extensions: Extensions,
}

impl Texture {
    fn image_index(&self) -> Result<usize> {
        self.source
            .or_else(|| self.extensions.webp.as_ref().map(|s| s.source))
            .or_else(|| self.extensions.basis.as_ref().map(|s| s.source))
            .context("glTF 贴图缺少图像来源或使用了不支持的扩展")
    }
}

#[derive(Default, Deserialize)]
struct Extensions {
    #[serde(rename = "EXT_texture_webp")]
    webp: Option<Source>,
    #[serde(rename = "KHR_texture_basisu")]
    basis: Option<Source>,
}

#[derive(Deserialize)]
struct Source {
    source: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Image {
    uri: Option<String>,
    buffer_view: Option<usize>,
    mime_type: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct View {
    buffer: usize,
    #[serde(default)]
    byte_offset: usize,
    byte_length: usize,
    byte_stride: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Buffer {
    uri: Option<String>,
    byte_length: usize,
}

fn glb(mut bytes: &[u8]) -> Result<(&[u8], Option<&[u8]>)> {
    fn word(bytes: &mut &[u8]) -> Result<u32> {
        let (word, rest) = bytes
            .split_first_chunk()
            .context("GLB 文件头或块头不完整")?;
        *bytes = rest;
        Ok(u32::from_le_bytes(*word))
    }
    let len = bytes.len();
    ensure!(
        word(&mut bytes)? == u32::from_le_bytes(*b"glTF") && word(&mut bytes)? == 2,
        "仅支持 GLB 2.0"
    );
    ensure!(word(&mut bytes)? as usize == len, "GLB 文件长度不匹配");
    let mut json = None;
    let mut bin = None;
    while !bytes.is_empty() {
        let size = word(&mut bytes)? as usize;
        let kind = word(&mut bytes)?.to_le_bytes();
        ensure!(size.is_multiple_of(4), "GLB 数据块未对齐");
        let chunk = bytes.split_off(..size).context("GLB 数据块越界")?;
        match &kind {
            b"JSON" if json.is_none() => json = Some(chunk),
            b"JSON" => bail!("GLB 包含重复的 JSON 块"),
            _ if json.is_none() => bail!("GLB 第一块必须为 JSON"),
            b"BIN\0" if bin.is_none() => bin = Some(chunk),
            b"BIN\0" => bail!("GLB 包含重复的二进制块"),
            _ => {} // glTF readers must ignore unknown chunks.
        }
    }
    Ok((json.context("GLB 缺少 JSON 块")?, bin))
}

fn read(project: &Project, target: Option<&str>, path: &str) -> Result<Vec<u8>> {
    ensure!(
        matches!(extension(path).as_str(), "gltf" | "glb"),
        "仅支持 glTF 2.0 和 GLB 模型"
    );
    assets::read(project, target, path)
}

pub(crate) fn chunks(bytes: &[u8]) -> Result<(&[u8], Option<&[u8]>)> {
    if bytes.starts_with(b"glTF") {
        glb(bytes)
    } else {
        Ok((bytes, None))
    }
}

fn parse(bytes: &[u8]) -> Result<(Document, Option<&[u8]>)> {
    let (json, bin) = chunks(bytes)?;
    let mut doc: Document = serde_json::from_slice(json).context("无法解析 glTF 材质或贴图索引")?;
    ensure!(doc.asset.version == "2.0", "仅支持 glTF 2.0");
    // Validate against the original array before appending the implicit material.
    ensure!(
        doc.meshes
            .iter()
            .filter_map(|m| m.highest)
            .all(|i| i < doc.materials.len()),
        "glTF 网格材质索引越界"
    );
    if doc.meshes.iter().any(|m| m.uses_default) {
        doc.materials.push(Definition {
            name: Some(DEFAULT_MATERIAL.into()),
            ..Default::default()
        });
    }
    Ok((doc, bin))
}

fn srgb(linear: f32) -> u8 {
    let value = if linear <= 0.0031308 {
        12.92 * linear
    } else {
        1.055 * linear.powf(1.0 / 2.4) - 0.055
    };
    (255.0 * value).round() as u8
}

pub fn list(project: &Project, target: Option<&str>, path: &str) -> Result<Vec<Material>> {
    let data = read(project, target, path)?;
    let (doc, _) = parse(&data)?;
    let mut result = Vec::with_capacity(doc.materials.len());
    for (index, mat) in doc.materials.into_iter().enumerate() {
        let pbr = mat.pbr_metallic_roughness;
        let color = pbr.base_color_factor.unwrap_or([1.0; 4]);
        let metallic = pbr.metallic_factor.unwrap_or(1.0);
        let roughness = pbr.roughness_factor.unwrap_or(1.0);
        ensure!(
            color
                .into_iter()
                .chain([metallic, roughness])
                .all(|v| (0.0..=1.0).contains(&v)),
            "glTF 材质参数超出 0 到 1 的范围"
        );
        let [r, g, b, _] = color.map(srgb);
        result.push(Material {
            index,
            name: mat
                .name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("材质 {}", index + 1)),
            base_color: format!("#{r:02x}{g:02x}{b:02x}"),
            metallic,
            roughness,
            base_texture: pbr.base_color_texture.is_some(),
            normal_texture: mat.normal_texture.is_some(),
            metallic_roughness_texture: pbr.metallic_roughness_texture.is_some(),
            occlusion_texture: mat.occlusion_texture.is_some(),
            emissive_texture: mat.emissive_texture.is_some(),
        });
    }
    Ok(result)
}

// Match the asset browser's URI rules. Decode before checking path segments.
pub(crate) fn relative(model: &str, uri: &str) -> Result<String> {
    ensure!(uri.len() <= 16_384, "glTF 相对路径过长");
    let mut path = Vec::with_capacity(uri.len());
    let mut bytes = uri.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let mut digit = || {
                bytes
                    .next()
                    .and_then(|c| (c as char).to_digit(16))
                    .context("glTF 路径编码无效")
            };
            path.push((16 * digit()? + digit()?) as u8);
        } else {
            path.push(byte);
        }
    }
    let path = String::from_utf8(path).context("glTF 路径不是 UTF-8")?;
    ensure!(
        !path.starts_with('/') && !path.contains([':', '\\', '\0', '?', '#']),
        "模型不能引用外部地址"
    );
    let mut parts: Vec<_> = model.split('/').collect();
    parts.pop();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop().context("模型引用超出了资产目录")?;
            }
            _ => parts.push(part),
        }
    }
    Ok(parts.join("/"))
}

fn data_uri(data: &str) -> Result<(&str, Vec<u8>)> {
    let (mime, encoded) = data
        .split_once(";base64,")
        .context("仅支持 Base64 内嵌资源")?;
    Ok((
        mime,
        BASE64_STANDARD
            .decode(encoded)
            .context("无效的 Base64 内嵌资源")?,
    ))
}

fn charge(remaining: &mut usize, len: usize) -> Result<()> {
    *remaining = remaining
        .checked_sub(len)
        .context("模型与贴图超过 64 MiB")?;
    Ok(())
}

struct Images<'a> {
    project: &'a Project,
    target: Option<&'a str>,
    path: &'a str,
    doc: &'a Document,
    bin: Option<&'a [u8]>,
    buffers: HashMap<usize, Vec<u8>>,
    remaining: usize,
}

impl Images<'_> {
    fn buffer(&mut self, index: usize) -> Result<&[u8]> {
        let buffer = self
            .doc
            .buffers
            .get(index)
            .context("glTF buffer 索引越界")?;
        let bytes: &[u8] = if let Some(uri) = &buffer.uri {
            if let Entry::Vacant(entry) = self.buffers.entry(index) {
                let data = if let Some(data) = uri.strip_prefix("data:") {
                    let (mime, data) = data_uri(data)?;
                    ensure!(
                        matches!(mime, "application/octet-stream" | "application/gltf-buffer"),
                        "不支持此 glTF 缓冲区格式"
                    );
                    data
                } else {
                    let path = relative(self.path, uri)?;
                    ensure!(extension(&path) == "bin", "外部缓冲区必须是 .bin 文件");
                    let data = assets::read(self.project, self.target, &path)?;
                    charge(&mut self.remaining, data.len())?;
                    data
                };
                entry.insert(data);
            }
            &self.buffers[&index]
        } else {
            ensure!(index == 0, "GLB 内嵌缓冲区必须为第一个缓冲区");
            self.bin.context("缺少 GLB 内嵌缓冲区")?
        };
        ensure!(buffer.byte_length > 0, "glTF 缓冲区为空");
        bytes
            .get(..buffer.byte_length)
            .context("glTF 缓冲区长度不足")
    }

    fn view(&mut self, index: usize) -> Result<&[u8]> {
        let view = self
            .doc
            .buffer_views
            .get(index)
            .context("glTF bufferView 索引越界")?;
        let end = view
            .byte_offset
            .checked_add(view.byte_length)
            .context("glTF 数据范围溢出")?;
        ensure!(view.byte_length > 0, "glTF bufferView 为空");
        self.buffer(view.buffer)?
            .get(view.byte_offset..end)
            .context("glTF 数据超出缓冲区范围")
    }

    fn image(&mut self, index: usize) -> Result<(&'static str, Cow<'_, [u8]>)> {
        let image = self.doc.images.get(index).context("glTF 图像索引越界")?;
        let (mime, bytes) = match (&image.uri, image.buffer_view) {
            (Some(uri), None) => {
                if let Some(data) = uri.strip_prefix("data:") {
                    let (mime, data) = data_uri(data)?;
                    (mime, Cow::Owned(data))
                } else {
                    let path = relative(self.path, uri)?;
                    let extension = match extension(&path).as_str() {
                        "png" | "ktx2" => "png", // assets::read decodes KTX2.
                        "jpg" | "jpeg" => "jpg",
                        "webp" => "webp",
                        _ => bail!("外部贴图仅支持 PNG、JPEG、WebP 和 KTX2"),
                    };
                    let data = assets::read(self.project, self.target, &path)?;
                    charge(&mut self.remaining, data.len())?;
                    return Ok((extension, Cow::Owned(data)));
                }
            }
            (None, Some(view)) => {
                let mime = image
                    .mime_type
                    .as_deref()
                    .context("内嵌贴图缺少 mimeType")?;
                (mime, Cow::Borrowed(self.view(view)?))
            }
            _ => bail!("glTF 图像必须指定 uri 或 bufferView 其中之一"),
        };
        match mime {
            "image/png" => Ok(("png", bytes)),
            "image/jpeg" => Ok(("jpg", bytes)),
            "image/webp" => Ok(("webp", bytes)),
            "image/ktx2" => Ok(("png", Cow::Owned(assets::texture_png(&bytes)?))),
            _ => bail!("内嵌贴图仅支持 PNG、JPEG、WebP 和 KTX2"),
        }
    }
}

pub(super) fn stage(
    project: &Project,
    target: Option<&str>,
    path: &str,
    index: usize,
    dir: &Path,
    spec: &mut MaterialSpec,
) -> Result<()> {
    let data = read(project, target, path)?;
    let (doc, bin) = parse(&data)?;
    let mat = doc
        .materials
        .get(index)
        .context("找不到所选 glTF 材质，请刷新列表")?;
    spec.gltf = Some(mat.settings()?);
    let pbr = &mat.pbr_metallic_roughness;
    let mut images = Images {
        project,
        target,
        path,
        doc: &doc,
        bin,
        buffers: HashMap::new(),
        remaining: LIMIT - data.len(),
    };
    // Check the model with its inputs and with its staged outputs independently.
    // Overlapping bufferViews and KTX2 decoding can increase the output size.
    let mut remaining = images.remaining;
    let mut staged = HashMap::<usize, String>::new();
    for (slot, map) in [
        (&mut spec.base_texture, &pbr.base_color_texture),
        (&mut spec.normal_texture, &mat.normal_texture),
        (
            &mut spec.metallic_roughness_texture,
            &pbr.metallic_roughness_texture,
        ),
        (&mut spec.occlusion_texture, &mat.occlusion_texture),
        (&mut spec.emissive_texture, &mat.emissive_texture),
    ] {
        let Some(map) = map else {
            *slot = None;
            continue;
        };
        let texture = doc.textures.get(map.index).context("glTF 贴图索引越界")?;
        let index = texture.image_index()?;
        if let Entry::Vacant(entry) = staged.entry(index) {
            let (ext, bytes) = images.image(index)?;
            charge(&mut remaining, bytes.len())?;
            let filename = format!("gltf-{index}.{ext}");
            fs::write(dir.join(&filename), &bytes)?;
            entry.insert(filename);
        }
        *slot = Some(staged[&index].clone());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn fixture() -> Result<(tempfile::TempDir, Project, MaterialSpec)> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        fs::create_dir_all(root.join("assets/models"))?;
        fs::create_dir(root.join("src"))?;
        fs::write(root.join("src/main.rs"), "fn main() {}")?;
        fs::write(
            root.join("Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\nedition='2024'\n[workspace]",
        )?;
        let project = Project::load(root, None)?;
        Ok((tmp, project, super::super::tests::spec()))
    }

    #[test]
    fn lists_factors_and_stages_only_selected_images() -> Result<()> {
        let (tmp, project, mut spec) = fixture()?;
        let assets = tmp.path().join("assets");
        let path = "models/test.gltf";
        let target = Some("game/bin/game");
        let doc = json!({
            "asset":{"version":"2.0"},
            "buffers":[{"byteLength":1,"uri":"missing-geometry.bin"}],
            "images":[{"uri":"../metal%20color.JPEG"},{"uri":"orm.png"},
                      {"uri":"data:image/webp;base64,AQID"},{"uri":"https://example.org/missing.png"}],
            "textures":[{"source":0},{"source":1},{"extensions":{"EXT_texture_webp":{"source":2}}},{"source":3}],
            "materials":[{"normalTexture":{"index":3}},{
                "name":"金属",
                "alphaMode":"MASK","alphaCutoff":0.75,
                "emissiveFactor":[1.0,0.5,0.25],
                "extensions":{"KHR_materials_emissive_strength":{"emissiveStrength":4.0}},
                "pbrMetallicRoughness":{
                    "baseColorFactor":[0.5,0.0,1.0,0.875],"metallicFactor":0.75,
                    "roughnessFactor":0.125,"baseColorTexture":{"index":0},
                    "metallicRoughnessTexture":{"index":1}
                },
                "occlusionTexture":{"index":1}, "emissiveTexture":{"index":2}
            }]
        });
        fs::write(assets.join(path), doc.to_string())?;
        fs::write(assets.join("metal color.JPEG"), b"color")?;
        fs::write(assets.join("models/orm.png"), b"orm")?;
        let materials = list(&project, target, path)?;
        assert_eq!(materials.len(), 2);
        assert_eq!(materials[0].base_color, "#ffffff");
        assert_eq!((materials[0].metallic, materials[0].roughness), (1., 1.));
        assert_eq!(
            serde_json::to_value(&materials[1])?,
            json!({
                "index":1,"name":"金属","baseColor":"#bc00ff","metallic":0.75,"roughness":0.125,
                "baseTexture":true,"normalTexture":false,"metallicRoughnessTexture":true,
                "occlusionTexture":true,"emissiveTexture":true
            })
        );
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        assert!(stage(&project, target, path, 0, root, &mut spec).is_err());
        assert!(stage(&project, target, path, 2, root, &mut spec).is_err());
        let original = (spec.base_color.clone(), spec.metallic, spec.roughness);
        stage(&project, target, path, 1, root, &mut spec)?;
        assert_eq!(
            serde_json::to_value(&spec)?["gltf"],
            json!({
                "alphaMode":"MASK", "alpha":0.875, "alphaCutoff":0.75,
                "emissive":[4.0,2.0,1.0], "normalScale":1.0
            })
        );
        assert_eq!((spec.base_color, spec.metallic, spec.roughness), original);
        assert_eq!(fs::read(root.join(spec.base_texture.unwrap()))?, b"color");
        assert_eq!(spec.occlusion_texture, spec.metallic_roughness_texture);
        assert_eq!(
            fs::read(root.join(spec.occlusion_texture.unwrap()))?,
            b"orm"
        );
        assert_eq!(
            fs::read(root.join(spec.emissive_texture.unwrap()))?,
            [1, 2, 3]
        );
        assert_eq!(fs::read_dir(root)?.count(), 3);
        Ok(())
    }

    #[test]
    fn preserves_gltf_defaults_and_validates_settings() -> Result<()> {
        let settings = |input| serde_json::from_value::<Definition>(input)?.settings();
        assert_eq!(
            serde_json::to_value(settings(json!({}))?)?,
            json!({
                "alphaMode":"OPAQUE", "alpha":1.0, "alphaCutoff":0.5,
                "emissive":[0.0,0.0,0.0], "normalScale":1.0
            })
        );
        let blend = settings(json!({
            "alphaMode":"BLEND", "normalTexture":{"index":1,"scale":0.25},
            "emissiveFactor":[0.5,0.0,0.25]
        }))?;
        assert_eq!(blend.alpha_mode, "BLEND");
        assert_eq!(blend.normal_scale, 0.25);
        assert_eq!(blend.emissive, [0.5, 0.0, 0.25]);
        for invalid in [
            json!({"alphaMode":"ADD"}),
            json!({"pbrMetallicRoughness":{"baseColorFactor":[0,0,0,1.1]}}),
            json!({"alphaCutoff":-0.25}),
            json!({"emissiveFactor":[1.25,0,0]}),
            json!({"extensions":{"KHR_materials_emissive_strength":{"emissiveStrength":-1}}}),
            json!({"normalTexture":{"index":0,"scale":1e200}}),
        ] {
            assert!(settings(invalid).is_err());
        }
        Ok(())
    }

    #[test]
    fn external_buffers_are_restricted_to_local_bin_files() -> Result<()> {
        let (tmp, project, mut spec) = fixture()?;
        let path = "models/test.gltf";
        let assets = tmp.path().join("assets");
        fs::write(assets.join("maps.bin"), b"abcnorm")?;
        let mut doc = json!({
            "asset":{"version":"2.0"},
            "buffers":[{"uri":"../maps.bin","byteLength":7}],
            "bufferViews":[{"buffer":0,"byteLength":3},{"buffer":0,"byteOffset":3,"byteLength":4}],
            "images":[{"mimeType":"image/png","bufferView":0},{"mimeType":"image/jpeg","bufferView":1}],
            "textures":[{"source":0},{"source":1}],
            "materials":[{"occlusionTexture":{"index":0},"normalTexture":{"index":1}}]
        });
        let dir = tempfile::tempdir()?;
        let run = |doc: &Value, spec: &mut MaterialSpec| {
            fs::write(assets.join(path), doc.to_string())?;
            stage(&project, None, path, 0, dir.path(), spec)
        };
        run(&doc, &mut spec)?;
        assert_eq!(
            fs::read(dir.path().join(spec.normal_texture.take().unwrap()))?,
            b"norm"
        );
        assert_eq!(
            fs::read(dir.path().join(spec.occlusion_texture.take().unwrap()))?,
            b"abc"
        );
        for uri in ["../maps.bin:other", "../../maps.bin", "../models/test.gltf"] {
            doc["buffers"][0]["uri"] = json!(uri);
            assert!(run(&doc, &mut spec).is_err());
        }
        Ok(())
    }

    fn binary(doc: &Value) -> Vec<u8> {
        let mut json = doc.to_string().into_bytes();
        json.resize(json.len().next_multiple_of(4), b' ');
        let mut bytes = b"glTF".to_vec();
        bytes.extend(2u32.to_le_bytes());
        bytes.extend((36 + json.len() as u32).to_le_bytes());
        bytes.extend((json.len() as u32).to_le_bytes());
        bytes.extend(b"JSON");
        bytes.extend(json);
        bytes.extend(8u32.to_le_bytes());
        bytes.extend(b"BIN\0");
        bytes.extend(b"0000abc\0");
        bytes
    }

    #[test]
    fn reads_glb_buffer_views_without_padding_and_rejects_bad_ranges() -> Result<()> {
        let (tmp, project, mut spec) = fixture()?;
        let path = "models/test.glb";
        let file = tmp.path().join("assets").join(path);
        let mut doc = json!({
            "asset":{"version":"2.0"},
            "buffers":[{"byteLength":7}],
            "bufferViews":[{"buffer":0,"byteOffset":4,"byteLength":3}],
            "images":[{"mimeType":"image/png","bufferView":0}],
            "textures":[{"source":0}],
            "materials":[{"normalTexture":{"index":0}}]
        });
        let dir = tempfile::tempdir()?;
        let mut bytes = binary(&doc);
        fs::write(&file, &bytes)?;
        assert!(list(&project, None, path)?[0].normal_texture);
        stage(&project, None, path, 0, dir.path(), &mut spec)?;
        assert_eq!(
            fs::read(dir.path().join(spec.normal_texture.take().unwrap()))?,
            b"abc"
        );
        bytes[12..16].copy_from_slice(&0xffff_fffcu32.to_le_bytes());
        assert!(parse(&bytes).is_err());
        assert!(parse(&bytes[..9]).is_err());
        for offset in [5, usize::MAX] {
            doc["bufferViews"][0]["byteOffset"] = json!(offset);
            fs::write(&file, binary(&doc))?;
            assert!(stage(&project, None, path, 0, dir.path(), &mut spec).is_err());
        }
        Ok(())
    }

    #[test]
    fn rejects_external_uris_and_oversized_inputs() -> Result<()> {
        for bad in [
            "https://host/t.png",
            "C%3a/t.png",
            "%2Fserver/t.png",
            "..%5Ct.png",
            "../../t.png",
            "%2e%2e/%2E%2E/t.png",
            "%00.png",
            "%zz.png",
        ] {
            assert!(relative("models/m.glb", bad).is_err(), "{bad}");
        }
        assert_eq!(
            relative("models/m.glb", "../t/%E8%93%9D+%20.png")?,
            "t/蓝+ .png"
        );
        let mut budget = LIMIT;
        charge(&mut budget, LIMIT)?;
        assert!(charge(&mut budget, 1).is_err());
        assert!(parse(br#"{"asset":{"version":"1.0"}}"#).is_err());
        Ok(())
    }

    #[test]
    fn stages_complete_models_with_only_generated_uris() -> Result<()> {
        let (tmp, project, _) = fixture()?;
        let path = "models/full.gltf";
        let assets = tmp.path().join("assets");
        fs::write(assets.join("my texture.webp"), b"image")?;
        let doc = json!({
            "asset":{"version":"2.0"}, "scene":1, "scenes":[{"nodes":[0]},{"nodes":[1]}],
            "nodes":[{"mesh":0},{"mesh":0,"translation":[1,2,3]}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0,"TEXCOORD_0":1},"material":1}]}],
            "accessors":[{"bufferView":0,"componentType":5126,"type":"VEC3","count":1},
                         {"bufferView":1,"componentType":5126,"type":"VEC2","count":1}],
            "buffers":[{"byteLength":20,"uri": format!("data:application/octet-stream;base64,{}",BASE64_STANDARD.encode([0;20]))}],
            "bufferViews":[{"buffer":0,"byteLength":12},{"buffer":0,"byteOffset":12,"byteLength":8}],
            "images":[{"uri":"../my%20texture.webp"},{"uri":"data:image/png;base64,QUJD"}],
            "textures":[{"extensions":{"EXT_texture_webp":{"source":0}}},{"source":1}],
            "extensionsRequired":["EXT_texture_webp"],"extensionsUsed":["EXT_texture_webp","KHR_texture_transform"],
            "materials":[{},{"pbrMetallicRoughness":{"baseColorTexture":{"index":0}}}]
        });
        fs::write(assets.join(path), doc.to_string())?;
        let dir = tempfile::tempdir()?;
        let out = dir.path();
        stage_model(&project, Some("game/bin/game"), path, 1, out)?;
        let staged: Value = serde_json::from_slice(&fs::read(out.join("model.gltf"))?)?;
        for key in [
            "scene",
            "scenes",
            "nodes",
            "meshes",
            "materials",
            "accessors",
            "bufferViews",
        ] {
            assert_eq!(staged[key], doc[key], "{key}");
        }
        assert_eq!(staged["textures"][0], json!({"source":0}));
        assert!(staged.get("extensionsRequired").is_none());
        assert_eq!(staged["extensionsUsed"], json!(["KHR_texture_transform"]));
        assert_eq!(fs::read(out.join("buffer-0.bin"))?, [0; 20]);
        assert_eq!(fs::read(out.join("image-0.webp"))?, b"image");
        assert_eq!(fs::read(out.join("image-1.png"))?, b"ABC");
        assert!(!staged.to_string().contains("../"));
        assert!(!staged.to_string().contains("data:"));
        Ok(())
    }

    #[test]
    fn omitted_primitive_materials_share_one_selectable_default() -> Result<()> {
        let (tmp, project, mut spec) = fixture()?;
        let assets = tmp.path().join("assets");
        let mut doc = json!({
            "asset":{"version":"2.0"}, "scenes":[{"nodes":[0]}], "nodes":[{"mesh":0}],
            "meshes":[{"primitives":[{"attributes":{"POSITION":0}},{"attributes":{"POSITION":0}}]}]
        });
        let path = "models/default.gltf";
        fs::write(assets.join(path), doc.to_string())?;
        let list = list(&project, None, path)?;
        assert_eq!(list.len(), 1);
        let fallback = &list[0];
        assert_eq!(fallback.name, "默认材质");
        assert_eq!(fallback.base_color, "#ffffff");
        assert_eq!(
            (fallback.index, fallback.metallic, fallback.roughness),
            (0, 1.0, 1.0)
        );
        let dir = tempfile::tempdir()?;
        stage(&project, None, path, 0, dir.path(), &mut spec)?;
        assert!(spec.base_texture.is_none() && spec.normal_texture.is_none());
        assert!(spec.gltf.is_some());
        assert!(fs::read_dir(dir.path())?.next().is_none());
        stage_model(&project, None, path, 0, dir.path())?;
        let staged: Value = serde_json::from_slice(&fs::read(dir.path().join("model.gltf"))?)?;
        assert_eq!(staged["materials"], json!([{"name":"默认材质"}]));
        for primitive in staged["meshes"][0]["primitives"].as_array().unwrap() {
            assert_eq!(primitive["material"], 0);
        }
        doc["meshes"] = json!([]);
        assert!(parse(doc.to_string().as_bytes())?.0.materials.is_empty());
        Ok(())
    }

    #[test]
    fn mixed_glb_preserves_explicit_indices_and_rejects_invalid_references() -> Result<()> {
        let (tmp, project, mut spec) = fixture()?;
        let path = "models/mixed.glb";
        let file = tmp.path().join("assets").join(path);
        let mut doc = json!({
            "asset":{"version":"2.0"}, "scenes":[{"nodes":[0,1]}], "nodes":[{"mesh":0},{"mesh":1}],
            "materials":[{"name":"A"},{"name":"B"}],
            "meshes":[{"primitives":[{"material":1},{}]},{"primitives":[{},{"material":0}]}]
        });
        fs::write(&file, binary(&doc))?;
        let materials = list(&project, None, path)?;
        assert_eq!(
            materials
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>(),
            ["A", "B", "默认材质"]
        );
        let dir = tempfile::tempdir()?;
        stage_model(&project, None, path, 2, dir.path())?;
        let staged: Value = serde_json::from_slice(&fs::read(dir.path().join("model.gltf"))?)?;
        assert_eq!(
            staged["materials"],
            json!([{"name":"A"},{"name":"B"},{"name":"默认材质"}])
        );
        assert_eq!(
            staged["meshes"],
            json!([
                {"primitives":[{"material":1},{"material":2}]},
                {"primitives":[{"material":2},{"material":0}]}
            ])
        );
        for invalid in [json!(2), json!(3), Value::Null] {
            doc["meshes"][0]["primitives"][0]["material"] = invalid;
            fs::write(&file, binary(&doc))?;
            assert!(list(&project, None, path).is_err());
            assert!(stage(&project, None, path, 2, dir.path(), &mut spec).is_err());
            assert!(stage_model(&project, None, path, 2, dir.path()).is_err());
        }
        Ok(())
    }

    #[test]
    fn rejects_unsafe_scene_references_and_corrupt_geometry() -> Result<()> {
        let (tmp, project, _) = fixture()?;
        let path = "models/bad.gltf";
        let file = tmp.path().join("assets").join(path);
        let mut doc = json!({
            "asset":{"version":"2.0"}, "materials":[{}],
            "scenes":[{"nodes":[0]}], "nodes":[{}],
            "buffers":[{"byteLength":4,"uri":"data:application/octet-stream;base64,AAAAAA=="}],
            "bufferViews":[{"buffer":0,"byteLength":4}]
        });
        let rejects = |value: &Value, index| -> Result<()> {
            let dir = tempfile::tempdir()?;
            fs::write(&file, value.to_string())?;
            assert!(
                stage_model(&project, None, path, index, dir.path()).is_err(),
                "{value}"
            );
            assert!(!dir.path().join("model.gltf").exists());
            Ok(())
        };
        rejects(&doc, 1)?;
        for (field, value) in [
            (
                "buffers",
                json!([{"byteLength":4,"uri":"../../escape.bin"}]),
            ),
            ("images", json!([{"uri":"../../escape.png"}])),
            ("images", json!([{"uri":"https://example.com/escape.png"}])),
            ("images", json!([{"uri":"%2e%2e/%2e%2e/escape.png"}])),
            (
                "images",
                json!(vec![json!({"uri":"data:image/png;base64,AAAA"}); 128]),
            ),
            ("extensions", json!({"unknown":{"uri":"file:///elsewhere"}})),
            ("nodes", json!([{},{"children":[2]},{"children":[1]}])),
            ("nodes", json!([{"children":[999]}])),
            ("scene", json!(1)),
            ("bufferViews", json!([{"buffer":0,"byteLength":8}])),
            (
                "accessors",
                json!([{"bufferView":0,"componentType":5126,"type":"VEC3","count":1}]),
            ),
            (
                "accessors",
                json!([{"bufferView":0,"componentType":5126,"type":"SCALAR","count":usize::MAX}]),
            ),
        ] {
            let mut invalid = doc.clone();
            invalid[field] = value;
            rejects(&invalid, 0)?;
        }
        doc["buffers"][0]["byteLength"] = json!(5);
        rejects(&doc, 0)?;
        Ok(())
    }

    #[test]
    #[ignore = "requires the sibling Bevy sample assets"]
    fn stage_bevy_sample_models() -> Result<()> {
        let engine = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../bevy");
        let project = Project::load(&engine, None)?;
        let path = "models/sphere/sphere.gltf";
        let dir = tempfile::tempdir()?;
        assert_eq!(list(&project, None, path)?[0].name, "默认材质");
        stage_model(&project, None, path, 0, dir.path())?;
        let staged: Value = serde_json::from_slice(&fs::read(dir.path().join("model.gltf"))?)?;
        assert_eq!(staged["meshes"][0]["primitives"][0]["material"], 0);
        for (path, index) in [
            ("models/FlightHelmet/FlightHelmet.gltf", 3),
            ("models/animated/Fox.glb", 0),
            ("models/AnisotropyBarnLamp/AnisotropyBarnLamp.gltf", 0),
        ] {
            let dir = tempfile::tempdir()?;
            let root = dir.path();
            stage_model(&project, None, path, index, root)?;
            let staged: Value = serde_json::from_slice(&fs::read(root.join("model.gltf"))?)?;
            let original = read(&project, None, path)?;
            let source: Value = serde_json::from_slice(chunks(&original)?.0)?;
            for key in [
                "scene",
                "scenes",
                "animations",
                "skins",
                "nodes",
                "meshes",
                "materials",
                "accessors",
                "bufferViews",
            ] {
                assert_eq!(source[key], staged[key], "{path} {key}");
            }
            for table in ["buffers", "images"] {
                for entry in staged[table].as_array().unwrap() {
                    let file = entry["uri"].as_str().unwrap();
                    assert!(!file.contains([':', '/', '\\']));
                    assert!(root.join(file).is_file());
                    if entry["mimeType"] == "image/png" {
                        assert!(fs::read(root.join(file))?.starts_with(b"\x89PNG"));
                    }
                }
            }
        }
        Ok(())
    }
}
