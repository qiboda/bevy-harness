//! Repackage a complete model in the renderer's private asset directory. The
//! renderer never resolves a model-supplied URI against a game or network path.
use super::{DEFAULT_MATERIAL, Document, Images, LIMIT, charge, chunks, parse, read};
use crate::project::Project;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, path::Path};

const IMAGE_EXTENSIONS: [&str; 2] = ["KHR_texture_basisu", "EXT_texture_webp"];

fn index(value: &Value) -> Result<usize> {
    value
        .as_u64()
        .and_then(|v| v.try_into().ok())
        .context("glTF 索引或长度无效")
}

fn rows(value: &Value) -> Result<&[Value]> {
    match value {
        Value::Array(rows) => Ok(rows),
        Value::Null => Ok(&[]),
        _ => bail!("glTF 数据表必须为数组"),
    }
}

fn check_nodes(root: &Value) -> Result<()> {
    let nodes = rows(&root["nodes"])?;
    let meshes = rows(&root["meshes"])?;
    let scenes = rows(&root["scenes"])?;
    ensure!(
        nodes.len() <= 16_384 && meshes.len() <= 4096 && scenes.len() <= 128,
        "glTF 场景、节点或网格过多"
    );
    let scene = root.get("scene").map(index).transpose()?.unwrap_or(0);
    ensure!(scene < scenes.len(), "找不到 glTF 默认场景");
    // A glTF node may occur in several scenes but has at most one parent.
    let mut parents = vec![None; nodes.len()];
    for (id, node) in nodes.iter().enumerate() {
        if let Some(mesh) = node.get("mesh") {
            ensure!(index(mesh)? < meshes.len(), "glTF 网格索引越界");
        }
        for child in rows(&node["children"])? {
            let parent = parents
                .get_mut(index(child)?)
                .context("glTF 子节点索引越界")?;
            ensure!(parent.replace(id).is_none(), "glTF 节点存在多个父级");
        }
    }
    for mut parent in parents.iter().copied() {
        let mut depth = 0;
        while let Some(id) = parent {
            depth += 1;
            ensure!(depth < 128, "glTF 节点存在循环或层级过深");
            parent = parents[id];
        }
    }
    for scene in scenes {
        let mut used = vec![false; nodes.len()];
        for node in rows(&scene["nodes"])? {
            let id = index(node)?;
            ensure!(
                id < nodes.len() && !used[id] && parents[id].is_none(),
                "glTF 场景根节点无效"
            );
            used[id] = true;
        }
    }
    Ok(())
}

// Check a strided accessor without multiplying an untrusted count by its stride.
fn check_span(doc: &Document, value: &Value, count: usize, size: usize) -> Result<()> {
    let view = doc
        .buffer_views
        .get(index(&value["bufferView"])?)
        .context("glTF accessor 引用的 bufferView 不存在")?;
    let offset = value.get("byteOffset").map(index).transpose()?.unwrap_or(0);
    let stride = view.byte_stride.unwrap_or(size);
    let room = view
        .byte_length
        .checked_sub(offset)
        .and_then(|v| v.checked_sub(size))
        .context("glTF accessor 偏移越界")?;
    ensure!(
        stride >= size && count - 1 <= room / stride,
        "glTF accessor 长度超出 bufferView"
    );
    Ok(())
}

fn check_accessors(root: &Value, doc: &Document) -> Result<()> {
    // A small sparse accessor or repeated views can otherwise request arbitrary
    // amounts of memory when expanded by the mesh loader.
    let accessors = rows(&root["accessors"])?;
    ensure!(accessors.len() <= 65_536, "glTF accessor 数量过多");
    let mut remaining = LIMIT;
    for value in accessors {
        let component: usize = match index(&value["componentType"])? {
            5120 | 5121 => 1,
            5122 | 5123 => 2,
            5125 | 5126 => 4,
            _ => bail!("不支持此 glTF accessor 分量类型"),
        };
        let size = match value["type"].as_str() {
            Some("SCALAR") => component,
            Some("VEC2") => component * 2,
            Some("VEC3") => component * 3,
            Some("VEC4") => component * 4,
            Some("MAT2") => (component * 2).next_multiple_of(4) * 2,
            Some("MAT3") => (component * 3).next_multiple_of(4) * 3,
            Some("MAT4") => component * 16,
            _ => bail!("不支持此 glTF accessor 数据类型"),
        };
        let count = index(&value["count"])?;
        ensure!(
            count > 0 && count <= remaining / size,
            "glTF accessor 数据为空或展开后超过 64 MiB"
        );
        remaining -= size * count;
        if value.get("bufferView").is_some() {
            check_span(doc, value, count, size)?;
        }
        if let Some(sparse) = value.get("sparse") {
            let n = index(&sparse["count"])?;
            ensure!(n > 0 && n <= count, "glTF 稀疏 accessor 数量无效");
            let indices = &sparse["indices"];
            let width = match index(&indices["componentType"])? {
                5121 => 1,
                5123 => 2,
                5125 => 4,
                _ => bail!("glTF 稀疏索引类型无效"),
            };
            check_span(doc, indices, n, width)?;
            check_span(doc, &sparse["values"], n, size)?;
        }
    }
    Ok(())
}

fn has_uri(value: &Value) -> bool {
    match value {
        Value::Array(values) => values.iter().any(has_uri),
        Value::Object(fields) => fields.contains_key("uri") || fields.values().any(has_uri),
        _ => false,
    }
}

fn normalize(root: &mut Value, doc: &Document) -> Result<()> {
    let fields = root.as_object_mut().context("glTF 文件根节点无效")?;
    fields.remove("buffers");
    fields.remove("images");
    // Expose the same final index in Bevy's material array as in the selector.
    if doc.meshes.iter().any(|m| m.uses_default) {
        let materials = fields
            .entry("materials")
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .context("glTF 材质表无效")?;
        let fallback = materials.len();
        materials.push(json!({"name":DEFAULT_MATERIAL}));
        let meshes = fields
            .get_mut("meshes")
            .and_then(Value::as_array_mut)
            .context("glTF 网格表无效")?;
        for mesh in meshes {
            let primitives = mesh
                .get_mut("primitives")
                .and_then(Value::as_array_mut)
                .context("glTF 图元表无效")?;
            for primitive in primitives {
                primitive
                    .as_object_mut()
                    .context("glTF 图元描述无效")?
                    .entry("material")
                    .or_insert_with(|| json!(fallback));
            }
        }
    }
    // The extension images are now ordinary PNG or WebP dependencies.
    if let Some(textures) = fields.get_mut("textures").and_then(Value::as_array_mut) {
        for (value, texture) in textures.iter_mut().zip(&doc.textures) {
            let src = texture.image_index()?;
            ensure!(src < doc.images.len(), "glTF 图像索引越界");
            let object = value.as_object_mut().context("glTF 贴图描述无效")?;
            object.insert("source".into(), json!(src));
            if let Some(ext) = object.get_mut("extensions").and_then(Value::as_object_mut) {
                for key in IMAGE_EXTENSIONS {
                    ext.remove(key);
                }
                if ext.is_empty() {
                    object.remove("extensions");
                }
            }
        }
    }
    for key in ["extensionsUsed", "extensionsRequired"] {
        if let Some(items) = fields.get_mut(key).and_then(Value::as_array_mut) {
            items.retain(|item| !item.as_str().is_some_and(|s| IMAGE_EXTENSIONS.contains(&s)));
            if items.is_empty() {
                fields.remove(key);
            }
        }
    }
    ensure!(!has_uri(root), "暂不支持带其他外部引用的 glTF 扩展");
    Ok(())
}

pub(in super::super) fn stage_model(
    project: &Project,
    target: Option<&str>,
    path: &str,
    material: usize,
    dir: &Path,
) -> Result<()> {
    let data = read(project, target, path)?;
    let (json, bin) = chunks(&data)?;
    // Base64 payloads can take up most of the file. Bound the number of JSON
    // containers and entries separately before building a mutable value tree.
    let tokens = json
        .iter()
        .filter(|&&b| matches!(b, b'[' | b'{' | b',' | b':'))
        .take(512_001)
        .count();
    ensure!(tokens <= 512_000, "glTF 场景描述过大");
    let (doc, _) = parse(json)?;
    ensure!(
        doc.images.len() + doc.buffers.len() <= 128,
        "glTF 缓冲区和图像超过 128 项"
    );
    ensure!(
        doc.materials.len() <= 4096 && doc.textures.len() <= 4096,
        "glTF 材质或贴图过多"
    );
    doc.materials
        .get(material)
        .context("找不到所选 glTF 材质，请刷新列表")?
        .settings()?;
    let mut root: Value = serde_json::from_slice(json).context("无法解析 glTF 场景")?;
    check_nodes(&root)?;
    check_accessors(&root, &doc)?;
    normalize(&mut root, &doc)?;
    let mut inputs = Images {
        project,
        target,
        path,
        doc: &doc,
        bin,
        buffers: HashMap::new(),
        remaining: LIMIT - data.len(),
    };
    // Count the complete staged model separately because embedded images are
    // copied out of buffers and decoded KTX2 images may grow in size.
    let mut remaining = LIMIT;
    let mut buffers = Vec::new();
    for i in 0..doc.buffers.len() {
        let bytes = inputs.buffer(i)?;
        charge(&mut remaining, bytes.len())?;
        let filename = format!("buffer-{i}.bin");
        fs::write(dir.join(&filename), bytes)?;
        buffers.push(json!({"byteLength":bytes.len(), "uri":filename}));
    }
    for (i, view) in doc.buffer_views.iter().enumerate() {
        if let Some(stride) = view.byte_stride {
            ensure!(
                (4..=252).contains(&stride) && stride.is_multiple_of(4),
                "glTF bufferView 步长无效"
            );
        }
        inputs.view(i)?;
    }
    let mut images = Vec::new();
    for i in 0..doc.images.len() {
        let (extension, bytes) = inputs.image(i)?;
        charge(&mut remaining, bytes.len())?;
        let filename = format!("image-{i}.{extension}");
        fs::write(dir.join(&filename), &bytes)?;
        let mime = if extension == "jpg" {
            "jpeg"
        } else {
            extension
        };
        images.push(json!({"mimeType":format!("image/{mime}"), "uri":filename}));
    }
    if !buffers.is_empty() {
        root["buffers"] = Value::Array(buffers);
    }
    if !images.is_empty() {
        root["images"] = Value::Array(images);
    }
    let json = serde_json::to_vec(&root)?;
    charge(&mut remaining, json.len())?;
    fs::write(dir.join("model.gltf"), json)?;
    Ok(())
}
