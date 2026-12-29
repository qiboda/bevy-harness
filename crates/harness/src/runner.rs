use crate::{
    perfetto::{self, TraceInfo},
    project::{Project, command},
    visual::{self, FrameInfo, Picture},
};
use anyhow::{Context, Result, bail, ensure};
use command_group::CommandGroup;
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

const MAX_LINES: usize = 1500;
const MAX_LINE: usize = 4096;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Run,
    Check,
    Test,
    Frame,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Spec {
    pub target: String,
    pub mode: Mode,
    #[serde(default)]
    pub release: bool,
    #[serde(default)]
    pub symbols: bool,
    #[serde(default)]
    pub auto_brp: Option<bool>,
    #[serde(default)]
    pub headless: bool,
    #[serde(default)]
    pub capture: bool,
    #[serde(default)]
    pub perfetto: bool,
    #[serde(default)]
    pub baseline_id: Option<String>,
    #[serde(default)]
    pub features: Vec<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub log: Option<String>,
    #[serde(default)]
    pub frames: Option<u32>,
    #[serde(default)]
    pub timeout: Option<u32>,
}

impl Spec {
    fn injection<'a>(&self, p: &'a Project) -> Result<Option<&'a str>> {
        if !matches!(self.mode, Mode::Run | Mode::Frame) || self.auto_brp == Some(false) {
            return Ok(None);
        }
        let feature = p.target(&self.target)?.harness.as_deref();
        ensure!(
            feature.is_some() || self.auto_brp != Some(true),
            "此目标没有 bevy_harness 特性，请使用本地 harness 分支或在项目中转发该特性"
        );
        Ok(feature)
    }

    pub(crate) fn enabled_features(&self, p: &Project) -> Result<Vec<String>> {
        let t = p.target(&self.target)?;
        let mut features = t.required.clone();
        if let Some(feature) = self.injection(p)? {
            features.push(feature.to_owned());
        }
        if self.perfetto {
            ensure!(
                matches!(self.mode, Mode::Run | Mode::Frame),
                "Perfetto 仅支持运行或帧测试"
            );
            features.push(t.trace.clone().context("目标没有 trace_chrome 特性")?);
        }
        ensure!(
            !self.capture || self.mode == Mode::Frame,
            "定帧截图仅支持帧测试"
        );
        if self.headless || self.capture {
            ensure!(
                self.injection(p)?.is_some(),
                "离屏或定帧截图需要自动连接 BRP"
            );
            features.push(
                t.visual
                    .clone()
                    .context("请使用支持 bevy_harness_visual 的引擎")?,
            );
        }
        if self.mode == Mode::Frame {
            ensure!(
                (1..=1_000_000).contains(&self.frames.unwrap_or(120)),
                "帧数应在 1 到 1000000 之间"
            );
            features.push(t.ci.clone().context("目标没有 Bevy CI 测试特性")?);
        }
        features.extend(self.features.clone());
        features.sort();
        features.dedup();
        for f in &features {
            ensure!(
                !f.is_empty()
                    && !f.starts_with('-')
                    && f.chars()
                        .all(|c| c.is_alphanumeric() || "_-/+.".contains(c)),
                "无效 feature {f}"
            );
        }
        Ok(features)
    }

    fn args(&self, p: &Project) -> Result<Vec<String>> {
        let t = p.target(&self.target)?;
        let mut args: Vec<String> = p.toolchain.flag().into_iter().map(str::to_owned).collect();
        let action = match self.mode {
            Mode::Run | Mode::Frame => {
                ensure!(
                    matches!(t.kind.as_str(), "bin" | "example"),
                    "此目标只能检查或测试"
                );
                "run"
            }
            Mode::Test => "test",
            Mode::Check => {
                ensure!(self.args.is_empty(), "检查模式不接受程序参数");
                "check"
            }
        };
        args.extend([
            action.to_owned(),
            "-p".into(),
            t.package.clone(),
            format!("--{}", t.kind),
        ]);
        if t.kind != "lib" {
            args.push(t.name.clone());
        }
        if self.release {
            args.push("--release".into())
        } else if !self.symbols && p.name == "bevy" {
            args.extend(["--config".into(), "profile.dev.debug=0".into()]);
        }
        let features = self.enabled_features(p)?;
        if !features.is_empty() {
            args.extend(["--features".to_string(), features.join(",")]);
        }
        ensure!(
            self.timeout.is_none_or(|v| (1..=86400).contains(&v)),
            "超时应在 1 到 86400 秒之间"
        );
        if !self.args.is_empty() {
            args.push("--".into());
            args.extend(self.args.clone());
        }
        Ok(args)
    }
    pub fn preview(&self, p: &Project) -> Result<String> {
        let parts = self
            .args(p)?
            .into_iter()
            .map(|a| {
                if !a.is_empty()
                    && a.chars()
                        .all(|c| c.is_alphanumeric() || "_-.+,/:=".contains(c))
                {
                    a
                } else {
                    format!("'{}'", a.replace('\'', "''"))
                }
            })
            .collect::<Vec<_>>();
        Ok(format!("cargo {}", parts.join(" ")))
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub root: PathBuf,
    pub origin: String,
    pub spec: Spec,
    pub command: String,
    pub started: u64,
    pub duration: u64,
    pub state: String,
    pub code: Option<i32>,
    pub pid: u32,
    #[serde(default)]
    pub managed_brp: bool,
    #[serde(default)]
    pub brp_port: Option<u16>,
    #[serde(default)]
    pub screenshot: Option<FrameInfo>,
    #[serde(default)]
    pub trace: Option<TraceInfo>,
    #[serde(default)]
    pub regression: Option<crate::regression::Verdict>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Line {
    pub n: u64,
    pub ms: u64,
    pub stream: String,
    pub text: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Report {
    pub summary: Summary,
    pub lines: VecDeque<Line>,
}

pub(crate) fn archive(root: &Path) -> Result<PathBuf> {
    use std::hash::{Hash, Hasher};
    let mut h = std::hash::DefaultHasher::new();
    root.hash(&mut h);
    Ok(ProjectDirs::from("dev", "bevyharness", "desktop")
        .context("无法定位应用数据目录")?
        .data_local_dir()
        .join("runs")
        .join(format!("{:016x}", h.finish())))
}
fn archived(root: &Path) -> Result<Vec<PathBuf>> {
    let dir = archive(root)?;
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut files = fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect::<Vec<_>>();
    files.sort_unstable_by(|a, b| b.cmp(a));
    Ok(files)
}
pub fn history(root: &Path) -> Result<Vec<Summary>> {
    #[derive(Deserialize)]
    struct Head {
        summary: Summary,
    }
    Ok(archived(root)?
        .into_iter()
        .take(40)
        .filter_map(|p| {
            serde_json::from_slice::<Head>(&fs::read(p).ok()?)
                .ok()
                .map(|h| h.summary)
        })
        .filter(|h| h.root == root)
        .collect())
}
pub fn read_report(root: &Path, id: &str) -> Result<Report> {
    ensure!(
        !id.is_empty() && id.chars().all(|c| c.is_ascii_digit() || c == '-'),
        "无效记录"
    );
    let path = archive(root)?.join(format!("{id}.json"));
    let r: Report = serde_json::from_slice(&fs::read(path)?)?;
    ensure!(
        r.summary.root == root && r.summary.id == id,
        "记录与项目或任务不匹配"
    );
    Ok(r)
}
fn save(r: &Report) -> Result<()> {
    let root = &r.summary.root;
    let dir = archive(root)?;
    fs::create_dir_all(&dir)?;
    let mut f = NamedTempFile::new_in(&dir)?;
    serde_json::to_writer(&mut f, r)?;
    f.persist(dir.join(format!("{}.json", r.summary.id)))?;
    for old in archived(root)?.into_iter().skip(40) {
        let _ = fs::remove_file(old.with_extension("png"));
        let _ = fs::remove_file(old.with_extension("trace"));
        let _ = fs::remove_file(old);
    }
    Ok(())
}

struct Job {
    report: Mutex<Report>,
    start: Instant,
    cancel: AtomicBool,
}
impl Job {
    fn log(&self, stream: &str, text: String) {
        let mut r = self.report.lock().unwrap();
        if r.summary.managed_brp
            && stream == "stderr"
            && r.summary.brp_port.is_none()
            && let Some(port) = text
                .strip_prefix("BEVY_HARNESS_BRP=")
                .and_then(|v| v.parse::<u16>().ok())
                .filter(|&v| v != 0)
        {
            r.summary.brp_port = Some(port);
        }
        let n = r.lines.back().map_or(1, |l| l.n + 1);
        if r.lines.len() >= MAX_LINES {
            r.lines.pop_front();
        }
        r.lines.push_back(Line {
            n,
            ms: self.start.elapsed().as_millis() as u64,
            stream: stream.to_owned(),
            text,
        });
    }
    fn pipe(
        self: &Arc<Self>,
        input: impl Read + Send + 'static,
        stream: &'static str,
    ) -> JoinHandle<()> {
        let job = self.clone();
        thread::spawn(move || {
            let mut input = BufReader::new(input);
            let mut bytes = Vec::new();
            loop {
                bytes.clear();
                match (&mut input)
                    .take(MAX_LINE as u64)
                    .read_until(b'\n', &mut bytes)
                {
                    Ok(0) | Err(_) => break,
                    _ => job.log(
                        stream,
                        String::from_utf8_lossy(&bytes).trim_end().to_owned(),
                    ),
                }
            }
        })
    }
}

#[derive(Default)]
pub struct Runner {
    current: Mutex<Option<Arc<Job>>>,
}
impl Runner {
    pub(crate) fn brp_ready(&self) -> bool {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|j| j.report.lock().unwrap().summary.brp_port.is_some())
    }
    pub fn busy(&self) -> bool {
        self.current
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|j| j.report.lock().unwrap().summary.state == "running")
    }
    pub fn start(&self, p: &Project, spec: Spec, origin: &str) -> Result<Summary> {
        self.start_in(p, spec, origin, false)
    }
    pub(crate) fn start_in(
        &self,
        p: &Project,
        spec: Spec,
        origin: &str,
        isolated: bool,
    ) -> Result<Summary> {
        let mut current = self.current.lock().unwrap();
        if let Some(j) = &*current
            && j.report.lock().unwrap().summary.state == "running"
        {
            bail!("已有任务在运行，请先停止")
        }
        let preview = spec.preview(p)?;
        let reference = crate::regression::Reference::prepare(&p.root, &spec)?;
        let managed_brp = spec.injection(p)?.is_some();
        let mut cmd = command("cargo", &p.root);
        if isolated {
            cmd.env("CARGO_TARGET_DIR", p.root.join("target"))
                .env_remove("CARGO_BUILD_BUILD_DIR");
        }
        cmd.env_remove("BEVY_HARNESS_BRP")
            .env_remove("BEVY_HARNESS_CAPTURE_FRAME")
            .env_remove("BEVY_HARNESS_CAPTURE_PATH")
            .env_remove("BEVY_HARNESS_HEADLESS");
        if spec.headless {
            cmd.env("BEVY_HARNESS_HEADLESS", "1");
        }
        if managed_brp {
            cmd.env("BEVY_HARNESS_BRP", "1");
        }
        let trace = if spec.perfetto {
            let path = NamedTempFile::new()?.into_temp_path();
            cmd.env("TRACE_CHROME", &path);
            Some(path)
        } else {
            None
        };
        cmd.args(spec.args(p)?)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("CARGO_TERM_COLOR", "never")
            .env("NO_COLOR", "1")
            .env("RUST_BACKTRACE", "1");
        if let Some(log) = &spec.log
            && !log.is_empty()
        {
            cmd.env("RUST_LOG", log);
        }
        let mut config = None;
        let mut capture = None;
        if spec.mode == Mode::Frame {
            // Preserve the exit evidence even when other log targets are filtered.
            let filter = spec
                .log
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("info");
            cmd.env(
                "RUST_LOG",
                format!("{filter},bevy_dev_tools::ci_testing=info"),
            );
            let mut f = tempfile::Builder::new().suffix(".ron").tempfile()?;
            let frame = spec.frames.unwrap_or(120);
            let events = if spec.capture {
                // The render readback is asynchronous. Exit only after the PNG is complete.
                let output = tempfile::Builder::new()
                    .suffix(".png")
                    .tempfile()?
                    .into_temp_path();
                cmd.env("BEVY_HARNESS_CAPTURE_FRAME", frame.to_string())
                    .env("BEVY_HARNESS_CAPTURE_PATH", &output);
                capture = Some(output);
                String::new()
            } else {
                format!("({frame},AppExit)")
            };
            writeln!(
                f,
                "(setup:(fixed_frame_time:Some(0.016666668)),events:[{events}])"
            )?;
            cmd.env("CI_TESTING_CONFIG", f.path());
            config = Some(f);
        }
        let mut group = cmd.group();
        #[cfg(windows)]
        group.creation_flags(0x08000000);
        let mut child = group.kill_on_drop(true).spawn().context("无法启动 cargo")?;
        let pid = child.inner().id();
        let started = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
        let timeout = spec
            .timeout
            .or((spec.mode == Mode::Frame).then_some(900))
            .map(|s| Duration::from_secs(s.into()));
        let summary = Summary {
            id: format!("{started}-{pid}"),
            root: p.root.clone(),
            origin: origin.into(),
            spec,
            command: preview,
            started,
            duration: 0,
            state: "running".into(),
            code: None,
            pid,
            managed_brp,
            brp_port: None,
            screenshot: None,
            trace: None,
            regression: None,
        };
        let job = Arc::new(Job {
            start: Instant::now(),
            cancel: AtomicBool::new(false),
            report: Mutex::new(Report {
                summary: summary.clone(),
                lines: VecDeque::new(),
            }),
        });
        let out = job.pipe(child.inner().stdout.take().unwrap(), "stdout");
        let err = job.pipe(child.inner().stderr.take().unwrap(), "stderr");
        *current = Some(job.clone());
        thread::spawn(move || {
            let (state, code) = loop {
                match child.try_wait() {
                    Ok(Some(exit)) => {
                        break (
                            if exit.success() { "success" } else { "failed" },
                            exit.code(),
                        );
                    }
                    Err(e) => {
                        job.log("error", e.to_string());
                        let _ = child.kill();
                        break ("failed", None);
                    }
                    Ok(None) => {}
                }
                let cancelled = job.cancel.load(Ordering::Relaxed);
                if cancelled || timeout.is_some_and(|t| job.start.elapsed() >= t) {
                    if let Err(e) = child.kill() {
                        job.log("error", e.to_string());
                    }
                    let _ = child.wait();
                    break (if cancelled { "stopped" } else { "timeout" }, None);
                }
                thread::sleep(Duration::from_millis(60));
            };
            drop(child);
            drop(config);
            let _ = out.join();
            let _ = err.join();
            let duration = job.start.elapsed().as_millis() as u64;
            // Parsing a large recording must not hold the lock used by task polling.
            let trace = trace.and_then(|path| {
                let meta = job.report.lock().unwrap().summary.clone();
                match perfetto::store(&meta, &path) {
                    Ok(info) => {
                        if info.partial {
                            job.log(
                                "warn",
                                "Perfetto 采集被中断或超过 256 MiB，已保留部分记录".into(),
                            );
                        }
                        Some(info)
                    }
                    Err(e) => {
                        job.log("warn", format!("未保存 Perfetto 跟踪：{e:#}"));
                        None
                    }
                }
            });
            let mut r = job.report.lock().unwrap();
            r.summary.trace = trace;
            // A normal exit before the scheduled frame does not prove a frame test passed.
            let state = if state == "success"
                && let Some(path) = capture
            {
                let frame = r.summary.spec.frames.unwrap_or(120);
                let marker = format!("BEVY_HARNESS_CAPTURED={frame}");
                if !r
                    .lines
                    .iter()
                    .any(|line| line.stream == "stderr" && line.text == marker)
                {
                    "unverified"
                } else if let Err(e) = visual::archive_frame(&mut r.summary, &path, frame) {
                    drop(r);
                    job.log("error", format!("无法验证定帧截图：{e:#}"));
                    r = job.report.lock().unwrap();
                    "failed"
                } else if let Some(reference) = reference {
                    reference.evaluate(&mut r.summary)
                } else {
                    "success"
                }
            } else if state == "success" && r.summary.spec.mode == Mode::Frame {
                let marker = format!(
                    "Exiting after {} frames. Test successful!",
                    r.summary.spec.frames.unwrap_or(120)
                );
                if r.lines.iter().any(|l| l.text.contains(&marker)) {
                    "success"
                } else {
                    "unverified"
                }
            } else {
                state
            };
            if let Some(verdict) = &r.summary.regression {
                let detail = verdict.reason.clone().unwrap_or_else(|| {
                    format!(
                        "通过，差异 {:.4}%",
                        verdict.comparison.as_ref().unwrap().changed_percent
                    )
                });
                let msg = format!("视觉回归 · {} · {detail}", verdict.name);
                drop(r);
                job.log(if state == "success" { "info" } else { "error" }, msg);
                r = job.report.lock().unwrap();
            }
            r.summary.state = state.into();
            r.summary.code = code;
            r.summary.duration = duration;
            if let Err(e) = save(&r) {
                drop(r);
                job.log("error", format!("无法保存记录 {e}"));
            }
        });
        Ok(summary)
    }

    // Never route a managed run to another app while Cargo is still building it.
    pub fn brp_port(&self, fallback: u16) -> Result<u16> {
        let current = self.current.lock().unwrap();
        if let Some(job) = current.as_ref() {
            let r = job.report.lock().unwrap();
            if r.summary.state == "running" && r.summary.managed_brp {
                return r
                    .summary
                    .brp_port
                    .context("BRP 正在等待应用启动，请通过 bevy_status 查询 brpPort");
            }
        }
        Ok(fallback)
    }

    /// Bind a live readback to the same job on both sides of the network call.
    pub fn screenshot(&self, fallback: u16, expected: Option<&str>) -> Result<Picture> {
        let current = self.current.lock().unwrap().clone();
        if let Some(job) = current {
            let metadata = job.report.lock().unwrap().summary.clone();
            if metadata.state == "running" && metadata.managed_brp {
                ensure!(
                    expected.is_none_or(|id| id == metadata.id),
                    "运行任务已切换"
                );
                ensure!(!metadata.spec.capture, "定帧测试结束后请从历史读取截图");
                let port = metadata.brp_port.context("正在等待游戏启动")?;
                let picture = visual::live(port)?;
                let mut r = job.report.lock().unwrap();
                ensure!(
                    r.summary.state == "running" && !job.cancel.load(Ordering::Relaxed),
                    "任务已结束"
                );
                picture.save(&mut r.summary)?;
                return Ok(picture);
            }
        }
        ensure!(expected.is_none(), "指定任务已结束");
        visual::live(fallback)
    }

    pub fn poll(&self, after: u64) -> Option<Report> {
        let current = self.current.lock().unwrap();
        let j = current.as_ref()?;
        let report = j.report.lock().unwrap();
        let mut summary = report.summary.clone();
        if summary.state == "running" {
            summary.duration = j.start.elapsed().as_millis() as u64;
        }
        Some(Report {
            summary,
            lines: report
                .lines
                .iter()
                .filter(|l| l.n > after)
                .cloned()
                .collect(),
        })
    }

    pub fn stop(&self) {
        if let Some(j) = self.current.lock().unwrap().as_ref() {
            j.cancel.store(true, Ordering::Relaxed)
        }
    }
    pub fn shutdown(&self) {
        self.stop();
        for _ in 0..100 {
            if !self.busy() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}
