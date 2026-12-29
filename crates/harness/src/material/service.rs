//! One lazy renderer per open project. Waiting for a frame never holds the
//! desktop's request lock, so project changes and cancellation remain responsive.
use super::MaterialSpec;
use crate::{
    engine::{Engine, EngineMode, Game},
    project::{Project, Toolchain, command},
    visual,
};
use anyhow::{Context, Result, bail, ensure};
use command_group::{CommandGroup, GroupChild};
use directories::ProjectDirs;
use serde::Deserialize;
use std::{
    env, fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;
use uuid::Uuid;

#[derive(Default)]
pub struct Previews(Mutex<State>);

#[derive(Default)]
struct State {
    active: Option<(String, Arc<AtomicBool>)>,
    worker: Arc<Mutex<Option<Worker>>>,
}

pub struct Preview {
    cancelled: Arc<AtomicBool>,
    worker: Arc<Mutex<Option<Worker>>>,
}

impl Previews {
    pub fn begin(&self, id: String) -> Result<Preview> {
        ensure!(Uuid::try_parse(&id).is_ok(), "材质预览编号无效");
        let mut state = self.0.lock().unwrap();
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some((_, previous)) = state.active.replace((id, cancelled.clone())) {
            previous.store(true, Ordering::Release);
        }
        Ok(Preview {
            cancelled,
            worker: state.worker.clone(),
        })
    }

    pub fn cancel(&self, id: Option<&str>) {
        let mut state = self.0.lock().unwrap();
        if let Some((key, flag)) = state.active.as_ref()
            && id.is_none_or(|id| id == key)
        {
            flag.store(true, Ordering::Release);
            state.active = None;
        }
        if id.is_none() {
            // Disconnect the whole project, even when an old job is still
            // unwinding. No outstanding request can put its worker back.
            let old = std::mem::take(&mut state.worker);
            drop(state);
            drop(old);
        }
    }

    #[cfg(test)]
    pub(super) fn worker_id(&self) -> Option<(u32, u64)> {
        let state = self.0.lock().unwrap();
        let mut worker = state.worker.lock().unwrap();
        worker.as_mut().map(|w| (w.child.id(), w.inputs.revision))
    }
}

fn engine_path(project: &Project, shared: &Engine) -> Result<PathBuf> {
    if let Ok(options) = Game::from(project).options(shared)
        && options.current == Some(EngineMode::Project)
    {
        ensure!(options.project.ready, "项目独立引擎不可用，请检查引擎位置");
        return Ok(options.project.path);
    }
    ensure!(
        shared.status().ready,
        "工作台共享引擎不可用，请先在项目首页下载引擎"
    );
    Ok(shared.path.clone())
}

fn write_changed(path: &Path, bytes: &[u8]) -> Result<()> {
    if fs::read(path).as_deref().ok() != Some(bytes) {
        fs::write(path, bytes)?;
    }
    Ok(())
}

fn error_tail(mut file: &fs::File) -> Result<String> {
    let offset = file.metadata()?.len().saturating_sub(4096);
    file.seek(SeekFrom::Start(offset))?;
    let mut tail = Vec::new();
    file.take(4096).read_to_end(&mut tail)?;
    Ok(String::from_utf8_lossy(&tail).trim().to_owned())
}

impl Preview {
    pub(super) fn check(&self) -> Result<()> {
        ensure!(!self.cancelled.load(Ordering::Acquire), "已取消材质预览");
        Ok(())
    }

    fn run(&self, cmd: &mut Command, timeout: u64, label: &str) -> Result<()> {
        self.check()?;
        let errors = tempfile::tempfile()?;
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(errors.try_clone()?)
            .env_remove("DEEPSEEK_API_KEY")
            .env_remove("BEVY_HARNESS_API_KEY")
            .env("NO_COLOR", "1");
        let mut group = cmd.group();
        #[cfg(windows)]
        group.creation_flags(0x08000000);
        let mut child = group
            .kill_on_drop(true)
            .spawn()
            .with_context(|| format!("无法启动{label}"))?;
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                self.check()?;
                if !status.success() {
                    bail!("{label}失败（{status}）\n{}", error_tail(&errors)?);
                }
                return Ok(());
            }
            if self.cancelled.load(Ordering::Acquire) || start.elapsed().as_secs() >= timeout {
                let _ = child.kill();
                let _ = child.wait();
                self.check()?;
                bail!("{label}超时");
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    // Copy under the build lock. In particular Windows cannot replace the
    // build output while another workbench is executing it directly.
    fn build(&self, project: &Project, shared: &Engine, dir: &Path) -> Result<PathBuf> {
        let engine = engine_path(project, shared)?;
        let cache = ProjectDirs::from("dev", "bevyharness", "desktop")
            .context("无法定位应用缓存目录")?
            .cache_dir()
            .join("material");
        fs::create_dir_all(cache.join("src"))?;
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(cache.join("build.lock"))?;
        let start = Instant::now();
        loop {
            self.check()?;
            match lock.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) => {
                    ensure!(
                        start.elapsed().as_secs() < 30,
                        "另一窗口正在构建材质预览，请稍后重试"
                    );
                    thread::sleep(Duration::from_millis(80));
                }
                Err(e) => return Err(e.into()),
            }
        }
        let path = engine
            .to_str()
            .context("引擎路径不是有效 UTF-8")?
            .replace('\\', "/");
        let manifest = include_str!("../../templates/material_preview.toml")
            .replace("__ENGINE__", &toml_edit::Value::from(path).to_string());
        write_changed(&cache.join("Cargo.toml"), manifest.as_bytes())?;
        write_changed(
            &cache.join("src/main.rs"),
            include_bytes!("../../templates/material_preview.rs"),
        )?;
        if !cache.join("Cargo.lock").exists() && engine.join("Cargo.lock").is_file() {
            fs::copy(engine.join("Cargo.lock"), cache.join("Cargo.lock"))?;
        }
        let mut cargo = command("cargo", &cache);
        cargo
            .args(project.toolchain.flag())
            .args(["build", "--quiet", "--target-dir", "target"])
            .env("CARGO_TERM_COLOR", "never");
        self.run(&mut cargo, 1200, "编译 Bevy 材质预览器")?;
        let exe = cache.join("target/debug").join(format!(
            "harness-material-preview{}",
            env::consts::EXE_SUFFIX
        ));
        let private = dir.join(exe.file_name().unwrap());
        fs::copy(&exe, &private).context("无法复制 Bevy 材质预览器")?;
        Ok(private)
    }

    pub fn render(
        self,
        project: &Project,
        shared: &Engine,
        target: Option<&str>,
        session: &str,
        spec: MaterialSpec,
    ) -> Result<Vec<u8>> {
        self.check()?;
        spec.validate()?;
        let session = Uuid::try_parse(session).context("材质预览会话无效")?;
        let mut slot = self.worker.lock().unwrap();
        self.check()?;
        if let Some(worker) = slot.as_mut()
            && (worker.project != project.root
                || worker.toolchain != project.toolchain
                || !matches!(worker.child.try_wait(), Ok(None)))
        {
            *slot = None;
        }

        if let Some(worker) = slot.as_mut() {
            worker.prepare(project, target, session, spec)?;
        } else {
            let dir = tempfile::tempdir()?;
            fs::create_dir(dir.path().join("assets"))?;
            let inputs = Inputs::stage(project, target, session, spec, &dir, 1)?;
            let exe = self.build(project, shared, dir.path())?;
            self.check()?;
            *slot = Some(Worker::launch(project, dir, &exe, inputs)?);
        }
        self.check()?;
        // A cancelled or failed exchange may still have unread replies. Retire
        // that process instead of handing a stale frame to the next request.
        let mut worker = slot.take().unwrap();
        let frame = worker.frame(&self)?;
        self.check()?;
        *slot = Some(worker);
        Ok(frame)
    }
}

struct Inputs {
    session: Uuid,
    target: Option<String>,
    revision: u64,
    source: MaterialSpec,
    staged: MaterialSpec,
}

impl Inputs {
    fn stage(
        project: &Project,
        target: Option<&str>,
        session: Uuid,
        source: MaterialSpec,
        dir: &TempDir,
        revision: u64,
    ) -> Result<Self> {
        let mut staged = source.clone();
        // Failed imports leave the last complete revision untouched.
        let next = tempfile::tempdir_in(dir.path())?;
        staged.stage(project, target, next.path())?;
        fs::rename(
            next.path(),
            dir.path().join("assets").join(revision.to_string()),
        )?;
        Ok(Self {
            session,
            target: target.map(str::to_owned),
            revision,
            source,
            staged,
        })
    }
}

#[derive(Deserialize)]
struct Reply {
    revision: u64,
    error: Option<String>,
}

struct Worker {
    project: PathBuf,
    toolchain: Toolchain,
    dir: TempDir,
    inputs: Inputs,
    child: GroupChild,
    replies: Receiver<Reply>,
    errors: fs::File,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn launch(project: &Project, dir: TempDir, exe: &Path, inputs: Inputs) -> Result<Self> {
        let errors = tempfile::tempfile()?;
        let mut render = command(
            exe.to_str().context("预览器路径不是有效 UTF-8")?,
            dir.path(),
        );
        render
            .env("BEVY_ASSET_ROOT", dir.path())
            .env("RUST_LOG", "error,wgpu_hal::vulkan::instance=off")
            .env_remove("DEEPSEEK_API_KEY")
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(errors.try_clone()?);
        let mut group = render.group();
        #[cfg(windows)]
        group.creation_flags(0x08000000);
        let mut child = group
            .kill_on_drop(true)
            .spawn()
            .context("无法启动 Bevy 材质预览器")?;
        let stdout = child.inner().stdout.take().unwrap();
        let (send, replies) = mpsc::sync_channel(1);
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(json) = line.strip_prefix("HARNESS_FRAME ") {
                    let Ok(reply) = serde_json::from_str(json) else {
                        break;
                    };
                    if send.send(reply).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Self {
            project: project.root.clone(),
            toolchain: project.toolchain,
            dir,
            inputs,
            child,
            replies,
            errors,
        })
    }

    fn prepare(
        &mut self,
        project: &Project,
        target: Option<&str>,
        session: Uuid,
        spec: MaterialSpec,
    ) -> Result<()> {
        let old = &self.inputs;
        if old.session == session
            && old.target.as_deref() == target
            && spec.same_inputs(&old.source)
        {
            // Only update the adjustable parameters. The helper must never
            // receive original asset paths or client-supplied glTF settings.
            self.inputs.staged = MaterialSpec {
                shape: spec.shape,
                material_index: spec.material_index,
                yaw: spec.yaw,
                pitch: spec.pitch,
                zoom: spec.zoom,
                light: spec.light,
                base_color: spec.base_color,
                metallic: spec.metallic,
                roughness: spec.roughness,
                uv_scale: spec.uv_scale,
                ..old.staged.clone()
            };
        } else {
            let next = Inputs::stage(project, target, session, spec, &self.dir, old.revision + 1)?;
            let previous = self
                .dir
                .path()
                .join("assets")
                .join(old.revision.to_string());
            self.inputs = next;
            let _ = fs::remove_dir_all(previous);
        }
        Ok(())
    }

    fn frame(&mut self, preview: &Preview) -> Result<Vec<u8>> {
        let revision = self.inputs.revision;
        let output = self.dir.path().join("preview.png");
        let mut request = serde_json::to_vec(
            &serde_json::json!({"revision":revision,"spec":self.inputs.staged}),
        )?;
        request.push(b'\n');
        self.child
            .inner()
            .stdin
            .as_mut()
            .unwrap()
            .write_all(&request)
            .context("Bevy 预览器连接中断，请重试")?;
        let start = Instant::now();
        let reply = loop {
            preview.check()?;
            ensure!(
                start.elapsed() < Duration::from_secs(60),
                "Bevy 离屏渲染超时"
            );
            match self.replies.recv_timeout(Duration::from_millis(16)) {
                Ok(reply) => break reply,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => {
                    bail!("Bevy 预览器已退出，请重试\n{}", error_tail(&self.errors)?);
                }
            }
        };
        ensure!(reply.revision == revision, "预览器返回了过期的画面");
        if let Some(error) = reply.error {
            bail!("{error}")
        }
        let bytes = visual::read(&output).context("预览器未输出画面")?;
        fs::remove_file(output)?;
        ensure!(bytes.len() <= 4 * 1024 * 1024, "材质预览画面过大");
        let decoder = png::Decoder::new(std::io::Cursor::new(&bytes));
        let reader = decoder.read_info().context("预览器未返回有效 PNG")?;
        let info = reader.info();
        ensure!(
            info.width == 640
                && info.height == 640
                && info.color_type == png::ColorType::Rgb
                && info.bit_depth == png::BitDepth::Eight
                && info.animation_control.is_none(),
            "材质预览画面格式无效"
        );
        Ok(bytes)
    }
}
