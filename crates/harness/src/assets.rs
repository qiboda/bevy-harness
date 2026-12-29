//! Read-only previews for the current Cargo package and workspace.
mod dependencies;
pub use dependencies::{DependencyGraph, dependencies};

use crate::{project::Project, workspace::resolve};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_ENTRIES: usize = 12_000;
const MIB: u64 = 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct Catalog {
    target: Option<String>,
    directory: String,
    entries: Vec<Entry>,
    truncated: bool,
}

#[derive(Debug, Serialize)]
struct Entry {
    path: String,
    bytes: u64,
    mime: &'static str,
    limit: u64,
}

fn format(path: &str) -> (&'static str, u64) {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let mime = match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "ktx2" => "image/ktx2",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "bin" => "application/octet-stream", // glTF buffers
        "ability" | "buff" | "wgsl" | "wesl" | "glsl" | "vert" | "frag" | "ron" | "scn"
        | "json" | "meta" | "txt" | "csv" | "toml" | "md" | "xml" | "yaml" | "yml" | "tmx"
        | "tsx" => {
            return ("text/plain", MIB);
        }
        _ => return ("", 0),
    };
    (mime, 32 * MIB)
}

fn directory(project: &Project, target: Option<&str>) -> Result<PathBuf> {
    let package = match target {
        Some(key) => &project.target(key)?.package_dir,
        None => &project.root,
    };
    let relative = package
        .strip_prefix(&project.root)
        .context("不能预览工作区外的包")?;
    Ok(relative.join("assets"))
}

fn visible(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['\\', ':', '\0'])
        && !name.eq_ignore_ascii_case("target")
        && !name.eq_ignore_ascii_case("node_modules")
}

fn scan(root: &Path, directory: &Path, target: Option<String>) -> Result<Catalog> {
    let directory = directory
        .to_str()
        .context("资产目录不是有效的 UTF-8")?
        .replace('\\', "/");
    let base = resolve(root, &directory)?;
    let mut catalog = Catalog {
        target,
        directory,
        entries: vec![],
        truncated: false,
    };
    if !base.try_exists()? {
        return Ok(catalog);
    }
    let mut folders = vec![(base, String::new())];
    let mut remaining = MAX_ENTRIES;
    'scan: while let Some((dir, prefix)) = folders.pop() {
        for entry in fs::read_dir(dir).context("无法打开资产目录")? {
            if remaining == 0 {
                catalog.truncated = true;
                break 'scan;
            }
            remaining -= 1;
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|s| visible(s)) else {
                continue;
            };
            // DirEntry::metadata does not follow symlinks. Also skip Windows junctions.
            let meta = entry.metadata()?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            let path = format!("{prefix}{name}");
            if meta.is_dir() {
                folders.push((entry.path(), format!("{path}/")));
            } else if meta.is_file() {
                let (mime, limit) = format(&path);
                catalog.entries.push(Entry {
                    path,
                    bytes: meta.len(),
                    mime,
                    limit,
                });
            }
        }
    }
    catalog.entries.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok(catalog)
}

pub fn list(project: &Project, target: &str) -> Result<Vec<Catalog>> {
    let package = directory(project, Some(target))?;
    let mut folders = vec![];
    if package != Path::new("assets") {
        folders.push(scan(&project.root, &package, Some(target.into()))?);
    }
    folders.push(scan(&project.root, Path::new("assets"), None)?);
    Ok(folders)
}

pub fn read(project: &Project, target: Option<&str>, path: &str) -> Result<Vec<u8>> {
    let directory = directory(project, target)?;
    read_file(&project.root, &directory, path)
}

pub(crate) fn read_file(root: &Path, directory: &Path, path: &str) -> Result<Vec<u8>> {
    let data = read_raw(root, directory, path)?;
    if format(path).0 == "image/ktx2" {
        return texture_png(&data);
    }
    Ok(data)
}

// Duplicate detection compares the original bytes, including all KTX2 levels.
fn read_raw(root: &Path, directory: &Path, path: &str) -> Result<Vec<u8>> {
    ensure!(path.split('/').all(visible), "请使用资产目录内的相对路径");
    let (mime, limit) = format(path);
    ensure!(limit > 0, "暂不支持此格式");
    let full = directory.join(path);
    let file = resolve(root, full.to_str().context("无效的资产路径")?)?;
    ensure!(file.is_file(), "资产不存在，请刷新列表");
    let file = fs::File::open(file)?;
    let bytes = file.metadata()?.len();
    ensure!(bytes <= limit, "文件超过 {} MiB", limit / MIB);
    let mut data = Vec::with_capacity(bytes as usize);
    file.take(limit + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= limit, "文件超过 {} MiB", limit / MIB);
    if mime == "text/plain" {
        std::str::from_utf8(&data).context("仅支持 UTF-8 文本")?;
    }
    Ok(data)
}

// Decode only the base mip. The same PNG works as a standalone image and a glTF texture.
pub(crate) fn texture_png(bytes: &[u8]) -> Result<Vec<u8>> {
    use ktx2::{Format, SupercompressionScheme};
    use png::ColorType;

    let texture = ktx2::Reader::new(bytes).context("无效的 KTX2 文件")?;
    let header = texture.header();
    ensure!(
        header.face_count == 1 && header.pixel_depth == 0 && header.layer_count <= 1,
        "仅支持单层二维 KTX2 贴图"
    );
    let color = match header.format {
        Some(Format::R8_UNORM | Format::R8_SRGB) => ColorType::Grayscale,
        Some(Format::R8G8B8_UNORM | Format::R8G8B8_SRGB) => ColorType::Rgb,
        Some(Format::R8G8B8A8_UNORM | Format::R8G8B8A8_SRGB) => ColorType::Rgba,
        _ => anyhow::bail!("KTX2 预览仅支持 R8、RGB8 和 RGBA8 像素格式"),
    };
    let (width, height) = (header.pixel_width, header.pixel_height);
    ensure!(
        width <= 16384 && (1..=16384).contains(&height),
        "KTX2 尺寸超出限制"
    );
    let size = u64::from(width) * u64::from(height) * color.samples() as u64;
    let level = texture.levels().next().context("缺少 KTX2 图像数据")?;
    ensure!(
        size <= 32 * MIB && size == level.uncompressed_byte_length,
        "KTX2 解压后超过 32 MiB 或长度不匹配"
    );
    let mut decoded = Vec::new();
    let pixels = match header.supercompression_scheme {
        None => level.data,
        Some(SupercompressionScheme::Zstandard) => {
            ruzstd::decoding::StreamingDecoder::new_with_max_window_size(level.data, 32 * MIB)?
                .take(size + 1)
                .read_to_end(&mut decoded)?;
            &decoded
        }
        _ => anyhow::bail!("不支持此 KTX2 压缩方式"),
    };
    ensure!(pixels.len() as u64 == size, "KTX2 像素数据长度不匹配");
    let mut output = Vec::new();
    let mut encoder = png::Encoder::new(&mut output, width, height);
    encoder.set_color(color);
    encoder.set_compression(png::Compression::Fast);
    encoder.write_header()?.write_image_data(pixels)?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ktx2_preview_decodes_zstandard_and_checks_dimensions() -> Result<()> {
        use ruzstd::encoding::{CompressionLevel, compress_to_vec};
        let rgb = [255, 127, 0, 0, 127, 255];
        let compressed = compress_to_vec(rgb.as_slice(), CompressionLevel::Fastest);
        let mut data = ktx2::MAGIC.to_vec();
        // RGB8, 2 × 1, one face and mip, Zstandard, DFD immediately after the index.
        for n in [23u32, 1, 2, 1, 0, 0, 1, 1, 2, 104, 4] {
            data.extend(n.to_le_bytes());
        }
        data.resize(ktx2::Header::LENGTH, 0);
        data.extend(
            ktx2::LevelIndex {
                byte_offset: 108,
                byte_length: compressed.len() as u64,
                uncompressed_byte_length: rgb.len() as u64,
            }
            .as_bytes(),
        );
        data.extend(4u32.to_le_bytes());
        data.extend(compressed);
        let png = texture_png(&data)?;
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info()?;
        let mut actual = [0; 6];
        reader.next_frame(&mut actual)?;
        assert_eq!(actual, rgb);
        data[20..24].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(texture_png(&data).is_err());
        assert!(texture_png(&data[..10]).is_err());
        Ok(())
    }

    #[test]
    fn separate_package_and_workspace_assets() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        fs::write(
            root.join("Cargo.toml"),
            "[workspace]\nmembers=['game']\nresolver='3'",
        )?;
        fs::create_dir_all(root.join("game/src"))?;
        fs::write(
            root.join("game/Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\nedition='2024'",
        )?;
        fs::write(root.join("game/src/main.rs"), "fn main() {}")?;
        let p = Project::load(root, None)?;
        let key = "game/bin/game";
        assert!(list(&p, key)?.iter().all(|c| c.entries.is_empty()));
        assert!(!root.join("assets").exists());
        for (dir, content) in [("assets", "workspace"), ("game/assets", "member")] {
            let dir = root.join(dir);
            fs::create_dir_all(dir.join("纹理"))?;
            fs::write(dir.join("纹理/测试.PNG"), content)?;
            fs::write(dir.join(".hidden.txt"), "hidden")?;
            fs::write(dir.join("unknown.xyz"), "unsupported")?;
        }
        let folders = list(&p, key)?;
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].directory, "game/assets");
        assert_eq!(folders[1].directory, "assets");
        for (catalog, expected) in folders.iter().zip(["member", "workspace"]) {
            assert_eq!(catalog.entries.len(), 2);
            let entry = &catalog.entries[1];
            assert_eq!(entry.path, "纹理/测试.PNG");
            assert_eq!(entry.mime, "image/png");
            assert_eq!(
                read(&p, catalog.target.as_deref(), &entry.path)?,
                expected.as_bytes()
            );
        }
        assert!(list(&p, "unknown").is_err());
        Ok(())
    }

    #[test]
    fn preview_rechecks_scope_type_and_size() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let assets = root.join("assets");
        fs::create_dir_all(assets.join("node_modules"))?;
        fs::write(root.join("outside.txt"), "outside")?;
        fs::write(assets.join("node_modules/a.txt"), "build")?;
        fs::write(assets.join(".hidden.txt"), "hidden")?;
        fs::write(assets.join("bad.wgsl"), [0xff])?;
        fs::write(assets.join("page.html"), "unsupported")?;
        fs::File::create(assets.join("large.ron"))?.set_len(MIB + 1)?;
        fs::File::create(assets.join("large.glb"))?.set_len(32 * MIB + 1)?;
        let read = |path| read_file(root, Path::new("assets"), path);
        for path in [
            "../outside.txt",
            "/outside.txt",
            "..\\outside.txt",
            "C:/outside.txt",
            "node_modules/a.txt",
            ".hidden.txt",
            "bad.wgsl",
            "page.html",
            "large.ron",
            "large.glb",
            "stream:other.png",
            "missing.png",
        ] {
            assert!(read(path).is_err(), "{path}");
        }
        fs::write(assets.join("scene.scn.ron"), "(ok)")?;
        assert_eq!(read("scene.scn.ron")?, b"(ok)");
        fs::remove_file(assets.join("scene.scn.ron"))?;
        assert!(read("scene.scn.ron").is_err());
        Ok(())
    }
}
