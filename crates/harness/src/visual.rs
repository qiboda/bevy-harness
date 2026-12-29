//! Capture only the game's own render target. Pixels never enter the task log or report JSON.
use crate::{
    brp,
    runner::{Summary, archive, read_report},
};
use anyhow::{Context, Result, ensure};
use base64::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

const MAX_BYTES: u64 = 12 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FrameInfo {
    pub frame: u32,
    pub headless: bool,
    pub width: u32,
    pub height: u32,
    pub solid: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    #[serde(flatten)]
    pub info: FrameInfo,
    pub data: String,
    pub comparison: Option<Comparison>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub changed_pixels: usize,
    pub total_pixels: usize,
    pub changed_percent: f64,
}

fn pixels(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>)> {
    ensure!(bytes.len() as u64 <= MAX_BYTES, "截图超过 12 MiB");
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_limits(png::Limits {
        bytes: 48 * 1024 * 1024,
    });
    let mut reader = decoder.read_info().context("游戏未返回有效 PNG")?;
    let info = reader.info();
    ensure!(
        info.color_type == png::ColorType::Rgb
            && info.bit_depth == png::BitDepth::Eight
            && info.animation_control.is_none(),
        "需要游戏返回 RGB8 静态截图"
    );
    let size = reader
        .output_buffer_size()
        .filter(|n| *n <= 32 * 1024 * 1024)
        .context("截图分辨率过大")?;
    let mut rgb = vec![0; size];
    let output = reader.next_frame(&mut rgb)?;
    ensure!(size > 0 && output.buffer_size() == size, "截图内容不完整");
    Ok((output.width, output.height, rgb))
}

pub(crate) fn read(path: &Path) -> Result<Vec<u8>> {
    ensure!(path.symlink_metadata()?.is_file(), "无效截图路径");
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

impl Picture {
    pub(crate) fn new(bytes: &[u8], frame: u32, headless: bool) -> Result<Self> {
        let (width, height, pixels) = pixels(bytes)?;
        let (colors, _) = pixels.as_chunks::<3>();
        let solid = colors.iter().all(|p| p == &colors[0]);
        Ok(Self {
            info: FrameInfo {
                frame,
                headless,
                width,
                height,
                solid,
            },
            data: BASE64_STANDARD.encode(bytes),
            comparison: None,
        })
    }

    pub(crate) fn save(&self, summary: &mut Summary) -> Result<()> {
        let dir = archive(&summary.root)?;
        fs::create_dir_all(&dir)?;
        let mut file = NamedTempFile::new_in(&dir)?;
        file.write_all(&BASE64_STANDARD.decode(&self.data)?)?;
        file.persist(dir.join(format!("{}.png", summary.id)))?;
        summary.screenshot = Some(self.info.clone());
        Ok(())
    }

    pub fn compare(&mut self, root: &Path, baseline: &str) -> Result<()> {
        let other = if baseline.starts_with("ref-") {
            crate::regression::image(root, baseline)?
        } else {
            archived_bytes(root, baseline)?.0
        };
        self.compare_png(&other)
    }

    pub(crate) fn compare_png(&mut self, other: &[u8]) -> Result<()> {
        let (w, h, rgb) = pixels(other)?;
        ensure!(
            (w, h) == (self.info.width, self.info.height),
            "基准图与当前画面尺寸不同，无法逐像素比较"
        );
        let current = pixels(&BASE64_STANDARD.decode(&self.data)?)?.2;
        let changed_pixels = rgb
            .as_chunks::<3>()
            .0
            .iter()
            .zip(current.as_chunks::<3>().0)
            .filter(|(a, b)| a.iter().zip(*b).any(|(x, y)| x.abs_diff(*y) > 8))
            .count();
        let total_pixels = rgb.len() / 3;
        self.comparison = Some(Comparison {
            changed_pixels,
            total_pixels,
            changed_percent: changed_pixels as f64 * 100.0 / total_pixels as f64,
        });
        Ok(())
    }
}

pub(crate) fn live(port: u16) -> Result<Picture> {
    // The BRP port can be ready before render pipelines and assets. Retry only
    // early live readbacks. Never replace an explicitly requested test frame.
    let start = std::time::Instant::now();
    loop {
        let picture = readback(port)?;
        if !picture.info.solid || picture.info.frame >= 90 || start.elapsed().as_secs() >= 3 {
            return Ok(picture);
        }
        std::thread::sleep(std::time::Duration::from_millis(350));
    }
}

fn readback(port: u16) -> Result<Picture> {
    let reply =
        brp::screenshot(port).context("无法获取画面，请确认游戏使用新版 harness 引擎并启用渲染")?;
    let frame = u32::try_from(reply["frame"].as_u64().context("缺少帧号")?)?;
    let data = BASE64_STANDARD.decode(reply["data"].as_str().context("缺少 PNG")?)?;
    Picture::new(
        &data,
        frame,
        reply["headless"].as_bool().context("缺少渲染模式")?,
    )
}

pub(crate) fn archive_frame(summary: &mut Summary, path: &Path, frame: u32) -> Result<()> {
    Picture::new(&read(path)?, frame, summary.spec.headless)?.save(summary)
}

pub(crate) fn archived_bytes(root: &Path, id: &str) -> Result<(Vec<u8>, FrameInfo)> {
    let report = read_report(root, id)?;
    let info = report.summary.screenshot.context("这次运行没有截图")?;
    let path = archive(root)?.join(format!("{id}.png"));
    Ok((read(&path)?, info))
}

pub fn archived(root: &Path, id: &str) -> Result<Picture> {
    if id.starts_with("ref-") {
        let reference = crate::regression::load(root, id)?;
        let info = reference.frame;
        return Picture::new(
            &crate::regression::image(root, id)?,
            info.frame,
            info.headless,
        );
    }
    let (bytes, info) = archived_bytes(root, id)?;
    Picture::new(&bytes, info.frame, info.headless)
}
