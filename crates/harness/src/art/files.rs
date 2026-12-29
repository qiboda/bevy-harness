use crate::{project::Project, workspace::resolve};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub struct Assets {
    root: PathBuf,
    relative: String,
}

impl Assets {
    pub fn new(project: &Project, target: &str) -> Result<Self> {
        let package = &project.target(target)?.package_dir;
        let relative = package
            .strip_prefix(&project.root)
            .context("不能写入工作区外的包")?
            .join("assets")
            .to_string_lossy()
            .replace('\\', "/");
        resolve(&project.root, &relative)?;
        Ok(Self {
            root: project.root.clone(),
            relative,
        })
    }

    pub fn source(&self, path: &str) -> Result<Vec<u8>> {
        ensure!(
            path.len() <= 240
                && path.ends_with(".png")
                && path.split('/').all(|part| !part.is_empty()
                    && !part.starts_with('.')
                    && !part.ends_with([' ', '.'])
                    && !part.contains(['\\', ':'])),
            "请使用 assets 下的 PNG 相对路径"
        );
        let path = resolve(&self.root, &format!("{}/{path}", self.relative))?;
        let data = read_bounded(&path, 16 * 1024 * 1024)?;
        png_size(&data)?;
        Ok(data)
    }

    pub fn check(&self, name: &str, ext: &str) -> Result<()> {
        let lower = name.to_ascii_lowercase();
        ensure!(
            name.len() <= 64
                && name.starts_with(|c: char| c.is_ascii_alphabetic())
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && !matches!(lower.as_str(), "aux" | "con" | "nul" | "prn")
                && !matches!(
                    lower.as_bytes(),
                    [b'c', b'o', b'm', b'0'..=b'9'] | [b'l', b'p', b't', b'0'..=b'9']
                ),
            "资产名须以英文字母开头，仅使用英文、数字、下划线或连字符，最多 64 个字符，避开设备名"
        );
        ensure!(matches!(ext, "png" | "glb" | "draft"), "不支持的资产格式");
        if ext != "draft" {
            let dest = resolve(
                &self.root,
                &format!("{}/generated/{name}.{ext}", self.relative),
            )?;
            ensure!(!dest.try_exists()?, "同名资产已存在，请换一个名称");
        }
        Ok(())
    }

    pub fn import(&self, temp: &Path, name: &str, ext: &str, mut report: Value) -> Result<Value> {
        self.check(name, ext)?;
        let file = temp.join(format!("result.{ext}"));
        let data = read_bounded(&file, 32 * 1024 * 1024)?;
        let path = format!("generated/{name}.{ext}");
        let snippet = if ext == "glb" {
            check_glb(&data)?;
            format!(
                r#"commands.spawn(WorldAssetRoot(asset_server.load(GltfAssetLabel::Scene(0).from_asset("{path}"))));"#
            )
        } else {
            let (width, height) = png_size(&data)?;
            report["width"] = json!(width);
            report["height"] = json!(height);
            format!(r#"commands.spawn(Sprite::from_image(asset_server.load("{path}")));"#)
        };
        let relative = format!("{}/{path}", self.relative);
        let dest = resolve(&self.root, &relative)?;
        let parent = dest.parent().context("无法定位资产目录")?;
        fs::create_dir_all(parent)?;
        ensure!(resolve(&self.root, &relative)? == dest, "资产目录已更改");
        let mut output = NamedTempFile::new_in(parent)?;
        output.write_all(&data)?;
        output
            .persist_noclobber(dest)
            .context("无法导入资产，请检查权限或更换名称")?;
        report["path"] = json!(relative);
        report["assetPath"] = json!(path);
        report["bytes"] = json!(data.len());
        report["bevy"] = json!(snippet);
        Ok(report)
    }
}

pub fn read_bounded(path: &Path, max: u64) -> Result<Vec<u8>> {
    let meta = path.symlink_metadata().context("未找到预期的美术文件")?;
    ensure!(
        meta.is_file() && meta.len() > 0 && meta.len() <= max,
        "美术文件类型或大小不符合要求"
    );
    let mut data = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)?.take(max + 1).read_to_end(&mut data)?;
    ensure!(data.len() as u64 == meta.len(), "美术文件已改变");
    Ok(data)
}

pub fn png_size(data: &[u8]) -> Result<(u32, u32)> {
    ensure!(
        data.len() >= 45
            && data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            && data.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82"),
        "PNG 文件无效"
    );
    const MAX: usize = 64 * 1024 * 1024;
    let mut decoder = png::Decoder::new(Cursor::new(data));
    decoder.set_limits(png::Limits { bytes: MAX });
    let mut reader = decoder.read_info().context("PNG 文件头无效")?;
    let info = reader.info();
    let (width, height) = (info.width, info.height);
    ensure!(
        (1..=4096).contains(&width)
            && (1..=4096).contains(&height)
            && info.animation_control.is_none(),
        "PNG 尺寸超出限制"
    );
    let size = reader
        .output_buffer_size()
        .filter(|&n| n <= MAX)
        .context("PNG 过大")?;
    let frame = reader
        .next_frame(&mut vec![0; size])
        .context("PNG 图像无效")?;
    ensure!(frame.buffer_size() == size, "PNG 图像数据不完整");
    reader.finish()?;
    Ok((width, height))
}

fn check_glb(data: &[u8]) -> Result<()> {
    ensure!(
        data.len() >= 28
            && data.starts_with(b"glTF\x02\0\0\0")
            && u32::from_le_bytes(data[8..12].try_into()?) as usize == data.len()
            && &data[16..20] == b"JSON",
        "GLB 文件头无效"
    );
    let size = u32::from_le_bytes(data[12..16].try_into()?) as usize;
    ensure!(size <= data.len() - 28, "GLB 数据不完整");
    let end = 20 + size;
    ensure!(
        end + 8 < data.len()
            && &data[end + 4..end + 8] == b"BIN\0"
            && u32::from_le_bytes(data[end..end + 4].try_into()?) as usize == data.len() - end - 8,
        "GLB 缺少完整网格数据"
    );
    let doc: Value = serde_json::from_slice(&data[20..end])?;
    ensure!(
        doc["asset"]["version"] == "2.0"
            && doc["scenes"][0]["nodes"][0].is_number()
            && doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"].is_number()
            && ["buffers", "images"].iter().all(|&key| doc[key]
                .as_array()
                .is_none_or(|items| items.iter().all(|item| item.get("uri").is_none()))),
        "GLB 缺少场景、网格或包含外部引用"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(root: &Path) -> Assets {
        Assets {
            root: root.to_owned(),
            relative: "game/assets".into(),
        }
    }

    #[test]
    fn validates_before_import_and_preserves_existing_assets() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let assets = package(dir);
        for name in [
            "", "../evil", "a\\b", "a:b", "ab.cd", "AUX", "Com1", "LPT9", "nul",
        ] {
            assert!(assets.check(name, "glb").is_err());
        }
        assert!(assets.check("tree", "blend").is_err());
        fs::write(dir.join("result.glb"), b"invalid").unwrap();
        assert!(assets.import(dir, "tree", "glb", json!({})).is_err());
        assert!(!dir.join("game").exists());
        let mut data = Vec::new();
        png::Encoder::new(&mut data, 1, 1)
            .write_header()
            .unwrap()
            .write_image_data(&[128])
            .unwrap();
        let mut damaged = data.clone();
        damaged[42] ^= 1;
        assert!(png_size(&damaged).is_err());
        fs::write(dir.join("result.png"), &data).unwrap();
        let result = assets.import(dir, "Leaf_1", "png", json!({})).unwrap();
        assert_eq!(result["path"], "game/assets/generated/Leaf_1.png");
        assert_eq!(result["assetPath"], "generated/Leaf_1.png");
        fs::write(dir.join("result.png"), b"corrupted").unwrap();
        assert!(assets.import(dir, "Leaf_1", "png", json!({})).is_err());
        assert_eq!(assets.source("generated/Leaf_1.png").unwrap(), data);
        for path in [
            "../private.png",
            "c:/private.png",
            "/file.png",
            "generated\\.env.png",
            ".git/k.png",
        ] {
            assert!(assets.source(path).is_err());
        }
        assert!(read_bounded(&dir.join("result.png"), 4).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn generated_directory_cannot_be_a_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("game/assets");
        fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(tmp.path(), dir.join("generated")).unwrap();
        assert!(package(tmp.path()).check("tree", "png").is_err());
    }
}
