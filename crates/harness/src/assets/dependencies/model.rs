use super::{Analysis, Edge, Material, safe};
use crate::material::gltf;
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

fn table(value: &Value) -> Result<&[Value]> {
    match value {
        Value::Array(values) => Ok(values),
        Value::Null => Ok(&[]),
        _ => bail!("glTF 数据表无效"),
    }
}

fn index(value: &Value) -> Result<usize> {
    value
        .as_u64()
        .and_then(|v| v.try_into().ok())
        .context("glTF 索引无效")
}

struct Link {
    path: String,
    label: Option<String>,
}

fn link(model: &str, item: &Value, embedded: bool, label: String) -> Result<Link> {
    if let Some(uri) = item.get("uri") {
        let uri = uri.as_str().context("glTF 资源路径无效")?;
        if !uri.starts_with("data:") {
            let path = gltf::relative(model, uri)?;
            ensure!(!uri.is_empty() && safe(&path), "模型引用了无效路径");
            return Ok(Link { path, label: None });
        }
        ensure!(
            uri.split_once(";base64,")
                .is_some_and(|(_, data)| !data.is_empty()),
            "glTF 内嵌资源不是有效的 Base64 URI"
        );
    } else {
        ensure!(embedded, "glTF 资源没有有效的路径或内嵌数据");
    }
    Ok(Link {
        path: model.into(),
        label: Some(label),
    })
}

fn image_source(image: &Value, views: &[Value], buffers: &[Value]) -> Result<bool> {
    let Some(view) = image.get("bufferView") else {
        return Ok(false);
    };
    ensure!(
        image.get("uri").is_none(),
        "glTF 图像不能同时指定 uri 和 bufferView"
    );
    let view = views
        .get(index(view)?)
        .context("内嵌图像的 bufferView 越界")?;
    let buffer = buffers
        .get(index(&view["buffer"])?)
        .context("内嵌图像的缓冲区索引越界")?;
    let length = index(&view["byteLength"])?;
    let offset = view.get("byteOffset").map(index).transpose()?.unwrap_or(0);
    let limit = index(&buffer["byteLength"])?;
    ensure!(
        length > 0 && offset.checked_add(length).is_some_and(|end| end <= limit),
        "内嵌图像超出缓冲区范围"
    );
    Ok(true)
}

const SLOTS: &[(&str, &str)] = &[
    ("/pbrMetallicRoughness/baseColorTexture", "基础色"),
    (
        "/pbrMetallicRoughness/metallicRoughnessTexture",
        "金属度与粗糙度",
    ),
    ("/normalTexture", "法线"),
    ("/occlusionTexture", "环境光遮蔽"),
    ("/emissiveTexture", "自发光"),
    (
        "/extensions/KHR_materials_anisotropy/anisotropyTexture",
        "各向异性",
    ),
    (
        "/extensions/KHR_materials_clearcoat/clearcoatTexture",
        "清漆",
    ),
    (
        "/extensions/KHR_materials_clearcoat/clearcoatNormalTexture",
        "清漆法线",
    ),
    (
        "/extensions/KHR_materials_clearcoat/clearcoatRoughnessTexture",
        "清漆粗糙度",
    ),
    (
        "/extensions/KHR_materials_transmission/transmissionTexture",
        "透射",
    ),
    ("/extensions/KHR_materials_volume/thicknessTexture", "厚度"),
    (
        "/extensions/KHR_materials_specular/specularTexture",
        "镜面反射",
    ),
    (
        "/extensions/KHR_materials_specular/specularColorTexture",
        "镜面反射颜色",
    ),
    (
        "/extensions/KHR_materials_sheen/sheenColorTexture",
        "光泽颜色",
    ),
    (
        "/extensions/KHR_materials_sheen/sheenRoughnessTexture",
        "光泽粗糙度",
    ),
    (
        "/extensions/KHR_materials_iridescence/iridescenceTexture",
        "虹彩",
    ),
    (
        "/extensions/KHR_materials_iridescence/iridescenceThicknessTexture",
        "虹彩厚度",
    ),
];

pub(super) fn collect(path: &str, bytes: &[u8], analysis: &mut Analysis) -> Result<()> {
    let (json, bin) = gltf::chunks(bytes)?;
    // Bound JSON allocations independently of long Base64 payloads.
    if json
        .iter()
        .filter(|&&b| matches!(b, b'[' | b'{' | b',' | b':'))
        .take(512_001)
        .count()
        > 512_000
    {
        analysis.truncated(path, "glTF 场景描述过大");
        return Ok(());
    }
    let doc: Value = serde_json::from_slice(json).context("无法解析 glTF JSON")?;
    ensure!(doc["asset"]["version"] == "2.0", "仅分析 glTF 2.0");
    let buffers = table(&doc["buffers"])?;
    let images = table(&doc["images"])?;
    let textures = table(&doc["textures"])?;
    let materials = table(&doc["materials"])?;
    let views = table(&doc["bufferViews"])?;
    if buffers.len() + images.len() > 128 || textures.len() > 4096 || materials.len() > 4096 {
        analysis.truncated(path, "模型的图像、缓冲区或材质过多");
        return Ok(());
    }
    for (id, buffer) in buffers.iter().enumerate() {
        let embedded = id == 0 && bin.is_some();
        match link(path, buffer, embedded, format!("Buffer{id}")) {
            Ok(link) => analysis.edge(Edge {
                label: link.label,
                ..Edge::new(path, &link.path, "buffer")
            }),
            Err(error) => analysis.issue(path, &format!("Buffer{id} · {error}")),
        }
    }
    let mut sources = Vec::new();
    for (id, image) in images.iter().enumerate() {
        let source = image_source(image, views, buffers)
            .and_then(|embedded| link(path, image, embedded, format!("Image{id}")));
        match source {
            Ok(link) => sources.push(Some(link)),
            Err(error) => {
                analysis.issue(path, &format!("Image{id} · {error}"));
                sources.push(None);
            }
        }
    }
    let mut used = vec![false; images.len()];
    let mut implicit = false;
    for mesh in table(&doc["meshes"])? {
        for primitive in table(&mesh["primitives"])? {
            if let Some(material) = primitive.get("material") {
                ensure!(index(material)? < materials.len(), "glTF 网格材质索引越界");
            } else {
                implicit = true;
            }
        }
    }
    for (id, material) in materials.iter().enumerate() {
        let name = material["name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.chars().take(256).collect())
            .unwrap_or_else(|| format!("材质 {}", id + 1));
        if !analysis.reserve(path.len() + name.len() + 64) {
            return Ok(());
        }
        analysis.graph.materials.push(Material {
            path: path.into(),
            index: id,
            name,
        });
        for &(pointer, slot) in SLOTS {
            let Some(map) = material.pointer(pointer) else {
                continue;
            };
            let Some(texture) = index(&map["index"]).ok().and_then(|i| textures.get(i)) else {
                analysis.issue(path, &format!("材质 {id} · {slot}贴图索引无效"));
                continue;
            };
            let mut found = false;
            for source in [
                texture.get("source"),
                texture.pointer("/extensions/EXT_texture_webp/source"),
                texture.pointer("/extensions/KHR_texture_basisu/source"),
            ]
            .into_iter()
            .flatten()
            {
                let Ok(i) = index(source) else { continue };
                let Some(link) = sources.get(i) else { continue };
                found = true;
                used[i] = true;
                if let Some(link) = link {
                    analysis.edge(Edge {
                        label: link.label.clone(),
                        material: Some(id),
                        slot: Some(slot),
                        ..Edge::new(path, &link.path, "image")
                    });
                }
            }
            if !found {
                analysis.issue(path, &format!("材质 {id} · {slot}图像索引无效"));
            }
        }
    }
    if implicit && analysis.reserve(path.len() + 80) {
        analysis.graph.materials.push(Material {
            path: path.into(),
            index: materials.len(),
            name: "默认材质".into(),
        });
    }
    for (link, used) in sources.into_iter().zip(used) {
        if !used && let Some(link) = link {
            analysis.edge(Edge {
                label: link.label,
                ..Edge::new(path, &link.path, "image")
            });
        }
    }
    Ok(())
}
