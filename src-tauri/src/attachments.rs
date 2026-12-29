use anyhow::{Context, Result, ensure};
use base64::prelude::*;
use serde::{Deserialize, Serialize};

const MAX_FILES: usize = 8;
const MAX_TEXT: usize = 256 * 1024;
const MAX_IMAGE: usize = 5 * 1024 * 1024;
const MAX_TOTAL: usize = 10 * 1024 * 1024;

// A leaf name is only a label. Neither the desktop nor the bridge opens a path from a turn.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentInfo {
    pub name: String,
    mime_type: String,
    bytes: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Attachment {
    info: AttachmentInfo,
    data: String,
}

impl AttachmentInfo {
    pub fn valid(&self) -> bool {
        !matches!(self.name.trim(), "" | "." | "..")
            && self.name.chars().count() <= 255
            && !self.name.contains(['/', '\\', ':'])
            && !self.name.chars().any(char::is_control)
            && self.bytes > 0
            && match self.mime_type.as_str() {
                "text/plain" => self.bytes <= MAX_TEXT,
                "image/png" | "image/jpeg" | "image/webp" | "image/gif" => self.bytes <= MAX_IMAGE,
                _ => false,
            }
    }
}

pub fn validate(files: &[Attachment], model: &str) -> Result<()> {
    ensure!(files.len() <= MAX_FILES, "每轮最多添加 8 个附件");
    let mut total = 0;
    let mut text = 0;
    for Attachment { info, data } in files {
        ensure!(info.valid(), "附件名称、格式或大小无效");
        total += info.bytes;
        ensure!(total <= MAX_TOTAL, "附件总大小不能超过 10 MiB");
        if info.mime_type == "text/plain" {
            text += info.bytes;
            ensure!(text <= MAX_TEXT, "文本附件合计不能超过 256 KiB");
            ensure!(
                data.len() == info.bytes && !data.contains('\0') && !data.starts_with("%PDF-"),
                "请添加 UTF-8 文本文件"
            );
            continue;
        }
        ensure!(
            model != "deepseek-v4-pro",
            "DeepSeek V4 Pro 不支持图片，请切换到 Flash"
        );
        ensure!(data.len() == info.bytes.div_ceil(3) * 4, "图片大小无效");
        let bytes = BASE64_STANDARD.decode(data).context("图片编码无效")?;
        let matches = match info.mime_type.as_str() {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            _ => false,
        };
        ensure!(matches && bytes.len() == info.bytes, "图片格式或大小不匹配");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(contents: &str) -> Attachment {
        Attachment {
            info: AttachmentInfo {
                name: "示例.rs".into(),
                mime_type: "text/plain".into(),
                bytes: contents.len(),
            },
            data: contents.into(),
        }
    }

    #[test]
    fn enforces_real_sizes_and_rejects_paths_and_binary_text() {
        let valid = |files: &[Attachment]| validate(files, "deepseek-flash").is_ok();
        assert!(valid(&[file("测试")]));
        assert!(!valid(&[file("")]));
        assert!(!valid(&[file("a\0b")]));
        let mut fake = file("内容");
        fake.info.bytes = 2;
        assert!(!valid(&[fake]));
        let mut path = file("source");
        path.info.name = r"..\secret".into();
        assert!(!valid(&[path]));
        assert!(!valid(&[file(&"a".repeat(MAX_TEXT)), file("a")]));
        assert!(!valid(&std::array::from_fn::<_, 9, _>(|_| file("a"))));
    }

    #[test]
    fn validates_image_encoding_type_and_model() {
        let bytes = include_bytes!("../icons/32x32.png");
        let mut image = Attachment {
            info: AttachmentInfo {
                name: "image.png".into(),
                mime_type: "image/png".into(),
                bytes: bytes.len(),
            },
            data: BASE64_STANDARD.encode(bytes),
        };
        let valid = |file: &Attachment, model| validate(std::slice::from_ref(file), model).is_ok();
        assert!(valid(&image, "chatgpt"));
        assert!(valid(&image, "deepseek-flash"));
        assert!(!valid(&image, "deepseek-v4-pro"));
        image.info.mime_type = "image/jpeg".into();
        assert!(!valid(&image, "chatgpt"));
        image.data.replace_range(..1, "!");
        assert!(!valid(&image, "chatgpt"));
    }
}
