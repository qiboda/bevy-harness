use super::files::read_bounded;
use anyhow::{Context, Result, bail, ensure};
use command_group::{CommandGroup, GroupChild};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

fn program(name: &str) -> Option<PathBuf> {
    let exe = format!("{name}{}", env::consts::EXE_SUFFIX);
    #[cfg(windows)]
    if name == "blender" {
        for (key, suffix) in [
            ("ProgramFiles", "Blender Foundation"),
            ("LOCALAPPDATA", "Programs/Blender Foundation"),
        ] {
            let Some(base) = env::var_os(key)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
            else {
                continue;
            };
            if let Ok(entries) = fs::read_dir(base.join(suffix))
                && let Some(installation) = entries
                    .flatten()
                    .filter(|e| e.file_name().to_string_lossy().starts_with("Blender "))
                    .filter(|e| e.path().join(&exe).is_file())
                    .max_by_key(|e| {
                        e.file_name()
                            .to_string_lossy()
                            .split([' ', '.'])
                            .filter_map(|part| part.parse::<u32>().ok())
                            .collect::<Vec<_>>()
                    })
            {
                return Some(installation.path().join(&exe));
            }
        }
    }
    env::split_paths(&env::var_os("PATH")?)
        .filter(|d| d.is_absolute())
        .map(|dir| dir.join(&exe))
        .find(|p| p.is_file())
}

pub fn available() -> Value {
    json!({"blender":program("blender").is_some(),"ffmpeg":program("ffmpeg").is_some()})
}

// Every invocation has a private working directory and a fixed executable and argument
// list. In particular, no Python source, executable path or filter expression comes from MCP.
fn command(name: &str, dir: &Path) -> Result<Command> {
    let path =
        program(name).with_context(|| format!("未找到 {name}，请检查安装和 PATH 后重启工作台"))?;
    let mut cmd = Command::new(path);
    cmd.current_dir(dir)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for key in [
        "SystemRoot",
        "WINDIR",
        "SystemDrive",
        "ProgramFiles",
        "ProgramData",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
        "DISPLAY",
        "XAUTHORITY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    for key in [
        "TEMP",
        "TMP",
        "TMPDIR",
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "BLENDER_USER_RESOURCES",
    ] {
        cmd.env(key, dir);
    }
    Ok(cmd)
}

pub struct Worker {
    child: GroupChild,
    pub dir: TempDir,
}

impl Drop for Worker {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.inner().wait();
        }
    }
}

impl Worker {
    fn start(mut cmd: Command, dir: TempDir) -> Result<Self> {
        let mut group = cmd.group();
        #[cfg(windows)]
        group.creation_flags(0x08000000);
        let child = group
            .kill_on_drop(true)
            .spawn()
            .context("无法启动美术工具")?;
        Ok(Self { child, dir })
    }

    pub fn blender(scene: &Value, live: bool) -> Result<Self> {
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("worker.py"), include_bytes!("blender.py"))?;
        if live {
            fs::write(
                dir.path().join("viewport.py"),
                include_bytes!("viewport.py"),
            )?;
        }
        fs::write(dir.path().join("scene.json"), serde_json::to_vec(scene)?)?;
        let mut cmd = command("blender", dir.path())?;
        if live {
            cmd.args([
                "--no-window-focus",
                "--window-geometry",
                "60",
                "60",
                "1120",
                "800",
                "--enable-event-simulate",
            ]);
        } else {
            cmd.arg("--background");
        }
        cmd.args([
            "--factory-startup",
            "--disable-autoexec",
            "--python-exit-code",
            "1",
            "--python",
            "worker.py",
        ]);
        Self::start(cmd, dir)
    }

    pub fn send(&self, action: &Value) -> Result<()> {
        let dir = self.dir.path();
        fs::write(dir.join("action.tmp"), serde_json::to_vec(action)?)?;
        fs::rename(dir.join("action.tmp"), dir.join("action.json"))?;
        Ok(())
    }

    pub fn reply(&mut self) -> Result<Value> {
        let start = Instant::now();
        let path = self.dir.path().join("reply.json");
        loop {
            let exited = self.child.try_wait()?.is_some();
            if path.is_file() {
                let reply: Value = serde_json::from_slice(&read_bounded(&path, 256 * 1024)?)?;
                fs::remove_file(&path)?;
                ensure!(reply.is_object(), "Blender 返回结果无效");
                return Ok(reply);
            }
            ensure!(!exited, "Blender 意外退出，请检查版本与图形环境");
            ensure!(
                start.elapsed() < Duration::from_secs(50),
                "Blender 操作超时，已关闭本轮实例"
            );
            thread::sleep(Duration::from_millis(45));
        }
    }

    pub fn texture(input: &[u8], width: u32, height: u32) -> Result<Self> {
        let dir = tempfile::tempdir()?;
        fs::write(dir.path().join("source.png"), input)?;
        let mut cmd = command("ffmpeg", dir.path())?;
        cmd.args([
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "image2",
            "-c:v",
            "png",
            "-i",
            "source.png",
            "-frames:v",
            "1",
            "-vf",
        ])
        .arg(format!("scale={width}:{height}:flags=lanczos"))
        .args(["-update", "1", "result.png"]);
        let mut job = Self::start(cmd, dir)?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(15) {
            if let Some(status) = job.child.try_wait()? {
                ensure!(status.success(), "FFmpeg 处理失败，请检查 PNG 文件");
                return Ok(job);
            }
            thread::sleep(Duration::from_millis(40));
        }
        bail!("FFmpeg 超时")
    }
}
