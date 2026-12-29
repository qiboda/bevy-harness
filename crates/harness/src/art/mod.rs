//! Per-turn Blender and FFmpeg tools. Only the embedded Agent opts into them.
mod files;
mod process;
mod tools;

use crate::project::Project;
use anyhow::{Context, Result, bail, ensure};
use base64::prelude::*;
use files::{Assets, png_size, read_bounded};
use process::Worker;
pub use process::available;
use serde::Deserialize;
use serde_json::{Value, json};

/// One studio belongs to exactly one MCP process. Dropping it closes its private window.
pub struct Studio {
    assets: Assets,
    computer: bool,
    draft: Option<(String, Worker)>,
    frame: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Texture {
    name: String,
    source: String,
    width: u32,
    height: u32,
}

pub(crate) type Output = (Value, Option<String>);

impl Studio {
    pub fn new(project: &Project, target: &str, computer: bool) -> Result<Self> {
        Ok(Self {
            assets: Assets::new(project, target)?,
            computer,
            draft: None,
            frame: 0,
        })
    }

    pub(crate) fn tools(&self) -> Vec<Value> {
        let mut tools = vec![tools::blender(self.computer), tools::texture()];
        if self.computer {
            tools.push(tools::computer())
        }
        tools
    }

    pub(crate) fn allows(&self, name: &str) -> bool {
        matches!(name, "bevy_blender" | "bevy_texture") || self.computer && name == "bevy_computer"
    }

    pub(crate) fn call(&mut self, name: &str, args: Value) -> Result<Output> {
        ensure!(
            args.to_string().len() <= 512 * 1024,
            "美术工具参数超过 512 KiB"
        );
        match name {
            "bevy_blender" => {
                let name = args["name"].as_str().context("缺少资产名")?;
                let format = args["format"].as_str().context("缺少资产格式")?;
                let live = format == "draft";
                ensure!(!live || self.computer, "未允许 Computer Use");
                ensure!(
                    args.as_object().is_some_and(|obj| obj.len() == 3)
                        && args["objects"]
                            .as_array()
                            .is_some_and(|items| (1..=192).contains(&items.len())),
                    "请提供 name、format 和 1 到 192 个 objects"
                );
                self.assets.check(name, format)?;
                if live {
                    self.draft = None;
                }
                let mut worker = Worker::blender(&args, live)?;
                let report = worker.reply()?;
                check_reply(&report)?;
                if live {
                    self.draft = Some((name.to_owned(), worker));
                    let result = self.observation(report);
                    if result.is_err() {
                        self.draft = None;
                    }
                    result
                } else {
                    Ok((
                        self.assets
                            .import(worker.dir.path(), name, format, report)?,
                        None,
                    ))
                }
            }
            "bevy_computer" if self.computer => self.interact(args),
            "bevy_texture" => {
                let Texture {
                    name,
                    source,
                    width,
                    height,
                } = serde_json::from_value(args)?;
                ensure!(
                    (1..=2048).contains(&width) && (1..=2048).contains(&height),
                    "贴图尺寸须在 1 至 2048 之间"
                );
                self.assets.check(&name, "png")?;
                let worker = Worker::texture(&self.assets.source(&source)?, width, height)?;
                Ok((
                    self.assets
                        .import(worker.dir.path(), &name, "png", json!({}))?,
                    None,
                ))
            }
            _ => bail!("未授权的美术操作"),
        }
    }

    fn interact(&mut self, args: Value) -> Result<Output> {
        let (name, worker) = self
            .draft
            .as_mut()
            .context("请先用 bevy_blender 创建 draft")?;
        let action = args["action"].as_str().context("缺少视口操作")?;
        ensure!(
            action == "screenshot" || args["frame"].as_u64() == Some(self.frame),
            "请重新截图并使用最新的 frame"
        );
        let export = if action == "export" {
            let format = args["format"].as_str().context("请选择 glb 或 png")?;
            ensure!(matches!(format, "glb" | "png"), "请选择 glb 或 png");
            self.assets.check(name, format)?;
            Some(format)
        } else {
            None
        };
        worker.send(&args)?;
        let report = match worker.reply() {
            Ok(report) => report,
            Err(e) => {
                self.draft = None;
                return Err(e);
            }
        };
        check_reply(&report)?;
        if let Some(format) = export {
            let result = self.assets.import(worker.dir.path(), name, format, report);
            self.draft = None;
            Ok((result?, None))
        } else {
            self.observation(report)
        }
    }

    fn observation(&mut self, mut report: Value) -> Result<Output> {
        // Invalidate the previous frame even when the new image cannot be decoded.
        self.frame += 1;
        let (name, worker) = self.draft.as_ref().context("没有活动视口")?;
        let data = read_bounded(&worker.dir.path().join("viewport.png"), 4 * 1024 * 1024)?;
        let (width, height) = png_size(&data)?;
        ensure!(
            report["width"] == width && report["height"] == height,
            "视口尺寸已变化，请重新截图"
        );
        report["frame"] = json!(self.frame);
        report["name"] = json!(name);
        Ok((report, Some(BASE64_STANDARD.encode(data))))
    }
}

fn check_reply(report: &Value) -> Result<()> {
    if let Some(error) = report["error"].as_str() {
        bail!("Blender · {error}")
    }
    Ok(())
}
