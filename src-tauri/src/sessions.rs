use crate::{Desktop, Response, background};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    hash::{Hash, Hasher},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::{Manager, State};

pub fn home(base: &Path, project: &Path) -> PathBuf {
    // Preserve the directory used by the original embedded DSH integration.
    let mut hash = std::hash::DefaultHasher::new();
    project.hash(&mut hash);
    base.join("agent").join(format!("{:016x}", hash.finish()))
}

const LOG: &str = "session.v4.jsonl";
const CHAT_LOG: &str = "chatgpt.jsonl";
const TITLE: &str = "bevy-harness.title";

#[derive(Serialize)]
pub struct Summary {
    id: String,
    title: String,
    updated: u64,
}

struct Session {
    summary: Summary,
    dir: PathBuf,
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("session-")
        .or_else(|| id.strip_prefix("chatgpt-"))
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn content(blocks: &Value) -> String {
    blocks
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_file())
}

fn summary(dir: PathBuf, project: &Path) -> Result<Session> {
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .context("无效会话")?;
    ensure!(valid_id(name), "无效会话 ID");
    let chatgpt = name.starts_with("chatgpt-");
    let path = dir.join(if chatgpt { CHAT_LOG } else { LOG });
    ensure!(is_file(&path), "会话文件不存在");
    let file = File::open(path)?;
    let updated = file
        .metadata()?
        .modified()?
        .duration_since(UNIX_EPOCH)?
        .as_millis() as u64;
    // Only inspect the beginning for list entries, even for very long sessions.
    let mut lines = BufReader::new(file.take(512 * 1024)).lines();
    let header: Value = serde_json::from_str(&lines.next().context("缺少会话信息")??)?;
    ensure!(
        header["type"] == "session"
            && header["id"] == name
            && header["version"] == if chatgpt { 1 } else { 4 }
            && header["cwd"].as_str().map(Path::new) == Some(project),
        "会话不属于当前项目"
    );
    let custom = dir.join(TITLE);
    let mut title = if is_file(&custom) {
        fs::read_to_string(custom).unwrap_or_default()
    } else {
        String::new()
    };
    if title.trim().is_empty() {
        for line in lines {
            let line = line?;
            if !chatgpt && !line.contains("\"user/message\"") {
                continue;
            }
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if chatgpt && event["kind"] == "user" {
                title = event["text"].as_str().unwrap_or_default().to_owned();
                break;
            }
            if event["type"] == "user/message" && event["data"]["source"]["kind"] == "user" {
                title = content(&event["data"]["content"]);
                break;
            }
        }
    }
    let title = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(80)
        .collect::<String>();
    Ok(Session {
        summary: Summary {
            id: name.to_owned(),
            title: if title.is_empty() {
                "未命名对话".into()
            } else {
                title
            },
            updated,
        },
        dir,
    })
}

// DSH stores sessions under sessions/<encoded cwd>/<session id>.
// Only traverse real directories in this project's private instance.
fn scan(home: &Path, project: &Path, only: Option<&str>) -> Result<Vec<Session>> {
    let root = home.join("sessions");
    if !root.try_exists()? {
        return Ok(vec![]);
    }
    let root = root.canonicalize()?;
    ensure!(root.starts_with(home.canonicalize()?), "会话目录无效");
    let mut sessions = vec![];
    for group in fs::read_dir(&root)? {
        let group = group?;
        if !group.file_type()?.is_dir() {
            continue;
        }
        for item in fs::read_dir(group.path())? {
            let item = item?;
            if !item.file_type()?.is_dir() || only.is_some_and(|id| item.file_name() != id) {
                continue;
            }
            let path = item.path();
            if !path.canonicalize().is_ok_and(|p| p == path) {
                continue;
            }
            if let Ok(s) = summary(path, project) {
                sessions.push(s)
            }
        }
    }
    sessions.sort_by_key(|s| std::cmp::Reverse(s.summary.updated));
    Ok(sessions)
}

fn find(home: &Path, project: &Path, id: &str) -> Result<Session> {
    ensure!(valid_id(id), "无效会话 ID");
    scan(home, project, Some(id))?
        .into_iter()
        .next()
        .context("当前项目中没有此会话")
}

pub fn check(home: &Path, project: &Path, id: &str) -> Result<()> {
    find(home, project, id).map(|_| ())
}

fn transcript(session: Session) -> Result<Value> {
    let chatgpt = session.summary.id.starts_with("chatgpt-");
    let file = File::open(session.dir.join(if chatgpt { CHAT_LOG } else { LOG }))?;
    let mut messages = Vec::new();
    let mut model = chatgpt.then(|| "chatgpt".to_owned());
    let mut target = None;
    let mut pending = false;
    // Only public chat text and tool names are rendered. Never return raw
    // headers, system instructions, reasoning, tool arguments or results.
    for line in BufReader::new(file).lines() {
        let line = line?;
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if chatgpt {
            if let Some(kind @ ("user" | "tool" | "final" | "warning")) = event["kind"].as_str()
                && let Some(text) = event["text"].as_str()
            {
                messages.push(json!({"kind":kind,"text":text}));
                target = event["target"].as_str().map(str::to_owned);
                pending = matches!(kind, "user" | "tool");
            }
            continue;
        }
        let data = &event["data"];
        match event["type"].as_str().unwrap_or("") {
            "user/message" if data["source"]["kind"] == "user" => {
                let text = content(&data["content"]);
                if !text.is_empty() {
                    messages.push(json!({"kind":"user","text":text}));
                }
            }
            "assistant/message" => {
                let text = content(&data["message"]["content"]);
                if !text.is_empty() {
                    messages.push(json!({"kind":"final","text":text}));
                }
            }
            "tool/call" => {
                if let Some(name) = data["name"]
                    .as_str()
                    .and_then(|s| s.strip_prefix("mcp__bevy__"))
                {
                    messages.push(json!({"kind":"tool","text":name}));
                }
            }
            "request/context" => model = data["model"].as_str().map(str::to_owned),
            "system/message" => {
                if let Some(key) = content(&data["message"]["content"])
                    .lines()
                    .find_map(|l| l.strip_prefix("Current target: "))
                {
                    target = Some(key.trim().to_owned());
                }
            }
            "turn/start" => pending = true,
            "turn/end" => {
                pending = false;
                if let Some(reason) = data["reason"]["kind"].as_str()
                    && reason != "completed"
                {
                    messages
                        .push(json!({"kind":"warning","text":format!("本轮未完成 · {reason}")}));
                }
            }
            _ => {}
        }
    }
    if pending {
        messages.push(json!({"kind":"warning","text":"上次任务已中断"}));
    }
    Ok(json!({"messages":messages,"target":target,"model":model}))
}

fn location(app: &tauri::AppHandle, state: &Desktop) -> Response<(PathBuf, PathBuf)> {
    let base = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let project = state.project()?.root.clone();
    Ok((home(&base, &project), project))
}

#[tauri::command]
pub async fn agent_sessions(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
) -> Response<Vec<Summary>> {
    let (dir, project) = location(&app, &state)?;
    background(move || {
        Ok(scan(&dir, &project, None)?
            .into_iter()
            .map(|s| s.summary)
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn agent_session(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    id: String,
) -> Response<Value> {
    let (dir, project) = location(&app, &state)?;
    background(move || transcript(find(&dir, &project, &id)?)).await
}

#[tauri::command]
pub async fn rename_agent_session(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    id: String,
    title: String,
) -> Response<()> {
    let (dir, project) = location(&app, &state)?;
    background(move || {
        let title = title.trim();
        ensure!(
            !title.is_empty()
                && title.chars().count() <= 80
                && !title.chars().any(char::is_control),
            "标题长度应为 1 到 80 个字符"
        );
        let file = find(&dir, &project, &id)?.dir.join(TITLE);
        ensure!(
            file.symlink_metadata().is_err() || is_file(&file),
            "无效的会话标题文件"
        );
        fs::write(file, title)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_agent_session(
    app: tauri::AppHandle,
    state: State<'_, Desktop>,
    id: String,
) -> Response<()> {
    let (dir, project) = location(&app, &state)?;
    if state.agent.busy() {
        return Err("请先停止当前任务".into());
    }
    background(move || {
        let session = find(&dir, &project, &id)?;
        // Only a validated local conversation directory selected by id, never a UI-supplied path.
        fs::remove_dir_all(session.dir)?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "session-1234567890abcdef1234567890abcdef";

    #[test]
    fn reads_existing_dsh_log_without_internal_content() -> Result<()> {
        let base = tempfile::tempdir()?;
        let p = Path::new("game-a");
        let dir = home(base.path(), p);
        let folder = dir.join("sessions/game-a").join(ID);
        fs::create_dir_all(&folder)?;
        let events = [
            json!({"type":"session","version":4,"id":ID,"cwd":p}),
            json!({"type":"turn/start"}),
            json!({"type":"system/message","data":{"message":{"content":[{"type":"text","text":"internal\nCurrent target: game-a/bin/demo"}]}}}),
            json!({"type":"user/message","data":{"source":{"kind":"runtime-context"},"content":[{"type":"text","text":"internal"}]}}),
            json!({"type":"user/message","data":{"source":{"kind":"user"},"content":[{"type":"text","text":"检查场景"}]}}),
            json!({"type":"request/context","data":{"model":"deepseek-flash"}}),
            json!({"type":"tool/call","data":{"name":"mcp__bevy__bevy_brp","arguments":"internal"}}),
            json!({"type":"assistant/message","data":{"message":{"content":[{"type":"reasoning","text":"internal"},{"type":"text","text":"检查完成"}]}}}),
            json!({"type":"turn/end","data":{"reason":{"kind":"completed"}}}),
        ];
        let lines = events
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        fs::write(folder.join(LOG), format!("{lines}\n{{"))?;
        let first = find(&dir, p, ID)?;
        assert_eq!(first.summary.title, "检查场景");
        let view = transcript(first)?;
        assert_eq!(view["messages"].as_array().unwrap().len(), 3);
        assert_eq!(view["messages"][2]["text"], "检查完成");
        assert_eq!(view["target"], "game-a/bin/demo");
        assert_eq!(view["model"], "deepseek-flash");
        assert!(!view.to_string().contains("internal"));
        fs::write(folder.join(TITLE), "Scene")?;
        assert_eq!(find(&dir, p, ID)?.summary.title, "Scene");
        assert!(find(&dir, p, "../game-a").is_err());
        let other = Path::new("game-b");
        assert!(find(&dir, other, ID).is_err());
        assert!(scan(&home(base.path(), other), other, None)?.is_empty());
        Ok(())
    }

    #[test]
    fn chatgpt_transcripts_are_project_scoped_and_only_include_public_messages() -> Result<()> {
        let base = tempfile::tempdir()?;
        let project = Path::new("game-chat");
        let dir = home(base.path(), project);
        let id = "chatgpt-1234567890abcdef1234567890abcdef";
        let folder = dir.join("sessions/chatgpt").join(id);
        fs::create_dir_all(&folder)?;
        let events = [
            json!({"type":"session","version":1,"id":id,"cwd":project}),
            json!({"kind":"user","text":"新增示例","target":"game/bin/game"}),
            json!({"kind":"tool","text":"bevy_edit","arguments":"internal"}),
            json!({"kind":"private","text":"internal"}),
            json!({"kind":"final","text":"已完成","target":"game/bin/game"}),
        ];
        fs::write(
            folder.join(CHAT_LOG),
            events
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )?;
        let session = find(&dir, project, id)?;
        assert_eq!(session.summary.title, "新增示例");
        let view = transcript(session)?;
        assert_eq!(view["model"], "chatgpt");
        assert_eq!(view["target"], "game/bin/game");
        assert_eq!(view["messages"].as_array().unwrap().len(), 3);
        assert!(!view.to_string().contains("internal"));
        assert!(find(&dir, Path::new("other"), id).is_err());
        Ok(())
    }
}
