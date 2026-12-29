//! Local, explicitly approved reference frames. Never promote a new render automatically.
use crate::{
    project::Project,
    runner::{Mode, Runner, Spec, Summary, archive, read_report},
    visual::{self, Comparison, FrameInfo, Picture},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    pub id: String,
    pub name: String,
    pub spec: Spec,
    pub frame: FrameInfo,
    pub max_changed_percent: f64,
    pub created: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub name: String,
    pub passed: bool,
    pub max_changed_percent: f64,
    pub comparison: Option<Comparison>,
    pub reason: Option<String>,
}

fn dir(root: &Path, id: &str) -> Result<PathBuf> {
    ensure!(id.len() <= 96 && id.strip_prefix("ref-").is_some_and(|v|
        !v.is_empty() && v.chars().all(|c|c.is_ascii_digit() || c=='-')), "无效基准编号");
    Ok(archive(root)?.join("baselines").join(id))
}

fn validate(b: &Baseline) -> Result<()> {
    ensure!(
        b.spec.mode == Mode::Frame
            && b.spec.capture
            && b.spec.baseline_id.is_none()
            && b.frame.frame == b.spec.frames.unwrap_or(120)
            && b.frame.headless == b.spec.headless
            && !b.frame.solid,
        "基准必须是非纯色的定帧截图"
    );
    ensure!(
        (0.0..=100.0).contains(&b.max_changed_percent),
        "允许差异应在 0 到 100 之间"
    );
    ensure!(
        !b.name.trim().is_empty()
            && b.name.chars().count() <= 80
            && !b.name.chars().any(char::is_control),
        "基准名称长度应为 1 到 80 个字符"
    );
    Ok(())
}

pub fn load(root: &Path, id: &str) -> Result<Baseline> {
    let path = dir(root, id)?;
    ensure!(
        path.symlink_metadata().is_ok_and(|m| m.is_dir()),
        "视觉基准不存在"
    );
    let b: Baseline = serde_json::from_slice(&visual::read(&path.join("spec.json"))?)?;
    ensure!(b.id == id, "基准编号不匹配");
    validate(&b)?;
    Ok(b)
}
pub(crate) fn image(root: &Path, id: &str) -> Result<Vec<u8>> {
    let path = dir(root, id)?;
    ensure!(path.symlink_metadata()?.is_dir(), "无效基准目录");
    visual::read(&path.join("image.png"))
}

pub fn list(root: &Path) -> Result<Vec<Baseline>> {
    let path = archive(root)?.join("baselines");
    let mut items = vec![];
    if path.try_exists()? {
        for entry in fs::read_dir(path)? {
            let entry = entry?;
            let id = entry.file_name();
            if let Some(id) = id.to_str().filter(|s| s.starts_with("ref-")) {
                items.push(load(root, id).with_context(|| format!("无法读取基准 {id}"))?);
            }
        }
    }
    items.sort_by_key(|b| std::cmp::Reverse(b.created));
    Ok(items)
}

fn publish(root: &Path, item: &Baseline, png: &[u8]) -> Result<()> {
    let dest = dir(root, &item.id)?;
    let parent = dest.parent().unwrap();
    fs::create_dir_all(parent)?;
    ensure!(!dest.try_exists()?, "该截图已设为基准");
    let staging = tempfile::tempdir_in(parent)?;
    fs::write(staging.path().join("image.png"), png)?;
    fs::write(staging.path().join("spec.json"), serde_json::to_vec(item)?)?;
    fs::rename(staging.path(), dest)?;
    Ok(())
}

pub fn approve(root: &Path, id: &str, name: &str, limit: f64) -> Result<Baseline> {
    let r = read_report(root, id)?.summary;
    ensure!(
        r.id == id && r.state == "success",
        "仅成功的定帧任务可以设为基准"
    );
    let (png, info) = visual::archived_bytes(root, id)?;
    let picture = Picture::new(&png, info.frame, info.headless)?;
    let b = Baseline {
        id: format!("ref-{id}"),
        name: name.trim().to_owned(),
        created: r.started,
        spec: Spec {
            baseline_id: None,
            ..r.spec
        },
        frame: picture.info,
        max_changed_percent: limit,
    };
    validate(&b)?;
    publish(root, &b, &png)?;
    Ok(b)
}

pub fn remove(root: &Path, id: &str) -> Result<()> {
    load(root, id)?;
    let path = dir(root, id)?;
    // Only these two files are owned by the reference, never delete a directory tree.
    fs::remove_file(path.join("spec.json"))?;
    fs::remove_file(path.join("image.png"))?;
    fs::remove_dir(path)?;
    Ok(())
}

pub(crate) fn copy_to(from: &Path, to: &Path) -> Result<()> {
    for item in list(from)? {
        publish(to, &item, &image(from, &item.id)?)?;
    }
    Ok(())
}

impl Baseline {
    pub fn replay(mut self) -> Spec {
        self.spec.baseline_id = Some(self.id);
        self.spec
    }
}

pub(crate) struct Reference(Baseline, Vec<u8>);
impl Reference {
    pub fn prepare(root: &Path, spec: &Spec) -> Result<Option<Self>> {
        let Some(id) = spec.baseline_id.as_deref() else {
            return Ok(None);
        };
        let b = load(root, id)?;
        ensure!(
            spec.mode == Mode::Frame
                && spec.capture
                && spec.target == b.spec.target
                && spec.frames.unwrap_or(120) == b.frame.frame
                && spec.headless == b.frame.headless
                && spec.release == b.spec.release
                && spec.perfetto == b.spec.perfetto
                && spec.features == b.spec.features
                && spec.args == b.spec.args,
            "请按基准保存的目标、帧号、运行方式、构建模式、特性和参数重跑"
        );
        let bytes = image(root, id)?;
        let frame = Picture::new(&bytes, b.frame.frame, b.frame.headless)?.info;
        ensure!(
            !frame.solid && (frame.width, frame.height) == (b.frame.width, b.frame.height),
            "无效的基准 PNG"
        );
        Ok(Some(Self(b, bytes)))
    }

    pub fn evaluate(self, summary: &mut Summary) -> &'static str {
        let Self(b, png) = self;
        let check = || -> Result<Comparison> {
            let info = summary.screenshot.as_ref().context("没有截到指定帧")?;
            ensure!(!info.solid, "当前画面为纯色，需复核");
            let bytes = visual::read(&archive(&summary.root)?.join(format!("{}.png", summary.id)))?;
            let mut pic = Picture::new(&bytes, info.frame, info.headless)?;
            pic.compare_png(&png)?;
            pic.comparison.context("缺少像素比较结果")
        };
        let mut result = Verdict {
            name: b.name,
            passed: false,
            max_changed_percent: b.max_changed_percent,
            comparison: None,
            reason: None,
        };
        match check() {
            Ok(c) => {
                result.passed = c.changed_percent <= result.max_changed_percent;
                if !result.passed {
                    result.reason = Some(format!(
                        "差异 {:.4}% 超过允许值 {}%",
                        c.changed_percent, result.max_changed_percent
                    ));
                }
                result.comparison = Some(c);
            }
            Err(e) => result.reason = Some(format!("{e:#}")),
        }
        let state = if result.passed {
            "success"
        } else {
            "regression"
        };
        summary.regression = Some(result);
        state
    }
}

// A CI entry point reuses the same job lifecycle and comparison code as the UI.
pub fn batch(project: &Project, ids: &[String], jobs: usize) -> Result<Vec<serde_json::Value>> {
    ensure!((1..=16).contains(&jobs), "并发数应为 1 到 16");
    let cases = if ids.is_empty() {
        list(&project.root)?
    } else {
        ids.iter()
            .map(|id| load(&project.root, id))
            .collect::<Result<Vec<_>>>()?
    };
    ensure!(!cases.is_empty(), "尚未设置视觉基准");
    let run = |b: &Baseline| {
        let worker = Runner::default();
        match worker.start(project, b.clone().replay(), "Regression") {
            Err(e) => {
                json!({"baselineId":b.id,"name":b.name,"state":"failed","error":format!("{e:#}")})
            }
            Ok(_) => {
                while worker.busy() {
                    thread::sleep(Duration::from_millis(70));
                }
                let s = worker.poll(u64::MAX).unwrap().summary;
                json!({"baselineId":b.id,"id":s.id,"name":b.name,"state":s.state,"regression":s.regression})
            }
        }
    };
    let mut results = vec![];
    for chunk in cases.chunks(jobs) {
        thread::scope(|scope| {
            let handles = chunk
                .iter()
                .map(|b| scope.spawn(move || run(b)))
                .collect::<Vec<_>>();
            results.extend(handles.into_iter().map(|h| h.join().unwrap()));
        });
    }
    Ok(results)
}

pub fn cli(mut args: impl Iterator<Item = String>) -> Result<bool> {
    let mut root = None;
    let mut ids = vec![];
    let mut jobs = 2;
    let mut approve_id = None;
    let mut name = None;
    let mut limit = None;
    while let Some(k) = args.next() {
        let v = args.next().context("参数缺少值")?;
        match k.as_str() {
            "--project" => root = Some(PathBuf::from(v)),
            "--baseline" => ids.push(v),
            "--jobs" => jobs = v.parse()?,
            "--approve" => approve_id = Some(v),
            "--name" => name = Some(v),
            "--limit" => limit = Some(v.parse::<f64>()?),
            _ => anyhow::bail!("未知回归参数 {k}"),
        }
    }
    let project = Project::load(&root.context("请指定 --project PATH")?, None)?;
    if let Some(id) = approve_id {
        ensure!(ids.is_empty(), "批准新基准时不能同时重跑");
        let b = approve(
            &project.root,
            &id,
            &name.context("请用 --name 指定基准名称")?,
            limit.unwrap_or(0.5),
        )?;
        println!(
            "{}",
            json!({"baselineId":b.id,"name":b.name,"maxChangedPercent":b.max_changed_percent})
        );
        return Ok(true);
    }
    ensure!(
        name.is_none() && limit.is_none(),
        "只有批准基准时可以设置名称和阈值"
    );
    let results = batch(&project, &ids, jobs)?;
    let passed = results.iter().all(|item| item["state"] == "success");
    println!("{}", json!({"passed":passed,"results":results}));
    Ok(passed)
}
