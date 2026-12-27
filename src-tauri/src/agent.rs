use crate::{Desktop, Response, background, credentials, sessions};
use anyhow::{Context, Result, bail, ensure};
use bevy_harness_core::project::Project;
use command_group::CommandGroup;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, State, ipc::Channel};

#[derive(Default)]
pub struct Agent(Mutex<Option<Arc<AtomicBool>>>);
impl Agent {
    pub fn busy(&self) -> bool {
        self.0.lock().unwrap().is_some()
    }
    pub fn stop(&self) {
        if let Some(token) = self.0.lock().unwrap().as_ref() {
            token.store(true, Ordering::Release);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Turn {
    prompt: String,
    model: String,
    target: String,
    api_key: String,
    session_id: Option<String>,
    port: u16,
    edit: bool,
    control: bool,
}

#[tauri::command]
pub fn agent_stop(state: State<Desktop>) {
    state.agent.stop()
}

#[tauri::command]
pub async fn agent_turn(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    turn: Turn,
    events: Channel<Value>,
) -> Response<Value> {
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let cancelled = Arc::new(AtomicBool::new(false));
    let project = {
        let guard = state.project.lock().unwrap();
        let project = guard.clone().ok_or("请先打开项目")?;
        let mut agent = state.agent.0.lock().unwrap();
        if agent.is_some() {
            return Err("已有 Agent 任务在执行".into());
        }
        *agent = Some(cancelled.clone());
        project
    };
    let result = background(move || execute(&project, base, turn, cancelled, events)).await;
    *state.agent.0.lock().unwrap() = None;
    result
}

fn runtime_dir() -> Result<PathBuf> {
    let exe = env::current_exe()?;
    let root = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("agent")
    } else {
        exe.parent().context("无法定位安装目录")?.join("agent")
    };
    Ok(root)
}

const CODEX_BIN: &str =
    "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe";

#[tauri::command]
pub async fn chatgpt_login(start: bool) -> Response<bool> {
    background(move || {
        let root = runtime_dir()?;
        let exe = root.join(CODEX_BIN);
        ensure!(exe.is_file(), "缺少内置 Codex，请重新安装 Agent 运行时");
        let command = || {
            let mut cmd = Command::new(&exe);
            cmd.current_dir(&root)
                .arg("login")
                .stdin(Stdio::null())
                .env_remove("BEVY_HARNESS_API_KEY")
                .env_remove("DEEPSEEK_API_KEY")
                .env_remove("OPENAI_API_KEY")
                .env_remove("CODEX_API_KEY");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            cmd
        };
        let signed_in = || -> Result<bool> {
            let out = command()
                .arg("status")
                .output()
                .context("无法检查 ChatGPT 登录状态")?;
            Ok(out.status.success()
                && [&out.stdout, &out.stderr].iter().any(|bytes| {
                    String::from_utf8_lossy(bytes).contains("Logged in using ChatGPT")
                }))
        };
        let ready = signed_in()?;
        if !start || ready {
            return Ok(ready);
        }
        // Codex opens and handles browser auth. Never forward login output or tokens to the WebView.
        let mut child = command()
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let begin = Instant::now();
        while child.try_wait()?.is_none() {
            if begin.elapsed() > Duration::from_secs(300) {
                let _ = child.kill();
                let _ = child.wait();
                bail!("登录超时，请重试");
            }
            thread::sleep(Duration::from_millis(250));
        }
        ensure!(signed_in()?, "未完成 ChatGPT 登录，请检查浏览器并重试");
        Ok(true)
    })
    .await
}

fn execute(
    project: &Project,
    base: PathBuf,
    turn: Turn,
    cancelled: Arc<AtomicBool>,
    events: Channel<Value>,
) -> Result<Value> {
    ensure!(
        !turn.prompt.trim().is_empty() && turn.prompt.len() <= 100_000,
        "请输入有效的任务内容"
    );
    let chatgpt = turn.model == "chatgpt";
    ensure!(
        chatgpt || matches!(turn.model.as_str(), "deepseek-flash" | "deepseek-v4-pro"),
        "模型不可用"
    );
    ensure!(turn.port != 0, "应用正在启动，请等待 BRP 端口");
    project.target(&turn.target)?;
    let exe = env::current_exe()?;
    let root = runtime_dir()?;
    let node = root.join("node_modules/node-win-x64/bin/node.exe");
    let bridge = root.join("bridge.mjs");
    ensure!(
        node.is_file()
            && bridge.is_file()
            && root
                .join(if chatgpt {
                    CODEX_BIN
                } else {
                    "node_modules/@deepseek-ai/dsh/lib/bin.js"
                })
                .is_file(),
        "缺少随应用分发的 Agent 运行时。请保留 exe 旁的 agent 目录，开发环境请先运行 npm run agent:install。"
    );
    let home = sessions::home(&base, &project.root);
    if let Some(id) = &turn.session_id {
        ensure!(
            id.starts_with("chatgpt-") == chatgpt,
            "切换 Agent 时请新建对话"
        );
        sessions::check(&home, &project.root, id)?;
    }
    let api_key = if chatgpt {
        String::new()
    } else {
        credentials::resolve_key(&turn.api_key)?
    };
    let input = json!({"project":project.root,"toolchain":project.toolchain,"home":home,"exe":exe,
        "port":turn.port,"edit":turn.edit,"control":turn.control,"sessionId":turn.session_id,
        "apiKey":api_key,"model":turn.model,"prompt":turn.prompt,"target":turn.target});
    drop(api_key);
    drop(turn);
    // Only the app's private runtime is executable. No CLI path, profile,
    // credential store or module search path is accepted from the WebView.
    let mut cmd = Command::new(node);
    cmd.arg(bridge)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (k, _) in env::vars_os() {
        let key = k.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("DSH_")
            || key.starts_with("DEEPSEEK_")
            || key.starts_with("OPENAI_")
            || key.starts_with("BEVY_HARNESS_")
            || (key.starts_with("CODEX_") && key != "CODEX_HOME")
            || matches!(key.as_str(), "NODE_PATH" | "NODE_OPTIONS")
        {
            cmd.env_remove(k);
        }
    }
    let mut builder = cmd.group();
    #[cfg(windows)]
    builder.creation_flags(0x08000000);
    let mut child = builder
        .kill_on_drop(true)
        .spawn()
        .context("无法启动内置 Agent")?;
    let mut stdin = child.inner().stdin.take().unwrap();
    let stdout = child.inner().stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut outcome = None;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match msg["kind"].as_str() {
                Some("final" | "error") => outcome = Some(msg),
                Some("tool" | "result" | "progress" | "warning") => {
                    let _ = events.send(msg);
                }
                _ => {}
            }
        }
        outcome
    });
    writeln!(stdin, "{input}").context("无法向内置 Agent 提交任务")?;
    drop(input);
    let mut stop_time = None;
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if cancelled.load(Ordering::Acquire) || start.elapsed() > Duration::from_secs(1800) {
            if let Some(t) = stop_time {
                if Instant::now().duration_since(t) > Duration::from_secs(3) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
            } else {
                let _ = writeln!(stdin, "stop");
                stop_time = Some(Instant::now());
            }
        }
        thread::sleep(Duration::from_millis(70));
    }
    drop(stdin);
    drop(child);
    let outcome = reader.join().ok().flatten();
    ensure!(!cancelled.load(Ordering::Acquire), "Agent 已停止");
    ensure!(stop_time.is_none(), "Agent 任务已超时");
    let message = outcome.context("Agent 进程提前退出，请检查应用旁的 agent 目录和项目权限")?;
    if message["kind"] == "error" {
        bail!("{}", message["text"].as_str().unwrap_or("Agent 任务失败"))
    }
    Ok(message)
}
