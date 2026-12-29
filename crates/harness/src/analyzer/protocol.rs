use super::{Action, Lookup, Operation, Query, isolate, paths};
use crate::project::Project;
use anyhow::{Context, Result, bail, ensure};
use command_group::{CommandGroup, GroupChild};
use serde_json::{Value, json};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, sync_channel},
    thread,
    time::{Duration, Instant},
};
use url::Url;

fn frame(reader: &mut impl BufRead) -> Result<Value> {
    let mut headers = reader.take(8192);
    let mut length = None;
    loop {
        let mut line = String::new();
        ensure!(
            headers.read_line(&mut line)? != 0 && line.ends_with('\n'),
            "语言服务已断开"
        );
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = Some(value.trim().parse::<usize>()?);
        }
    }
    let length = length.context("缺少 LSP 消息长度")?;
    ensure!(length <= 16 * 1024 * 1024, "语言服务响应过大");
    let mut data = vec![0; length];
    reader.read_exact(&mut data)?;
    Ok(serde_json::from_slice(&data)?)
}

fn write_frame(writer: &mut impl Write, event: Value) -> Result<()> {
    let data = serde_json::to_vec(&event)?;
    write!(writer, "Content-Length: {}\r\n\r\n", data.len())?;
    writer.write_all(&data)?;
    writer.flush()?;
    Ok(())
}

fn file_uri(path: &Path) -> Result<String> {
    Url::from_file_path(dunce::simplified(path))
        .map(|uri| uri.to_string())
        .map_err(|_| anyhow::anyhow!("无法转换源码路径"))
}

const INSTALL: &str = "无法启动 rust-analyzer，请为项目工具链安装 rust-analyzer 和 rust-src";

pub(super) struct Client {
    child: GroupChild,
    outgoing: SyncSender<Value>,
    incoming: Receiver<Value>,
    id: u64,
    ready: bool,
    pub(super) partial: bool,
    pub(super) macros: bool,
    pub(super) features: Vec<String>,
    _lock: Option<tempfile::TempDir>,
}

impl Drop for Client {
    fn drop(&mut self) {
        // The process group also owns Cargo and proc-macro helpers.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Client {
    pub(super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub(super) fn launch(
        project: &Project,
        macros: bool,
        features: Vec<String>,
        lookup: &Lookup,
    ) -> Result<Self> {
        let root = &project.root;
        let uri = file_uri(root)?;
        let executable = format!("rust-analyzer{}", env::consts::EXE_SUFFIX);
        let bin = env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(&executable))
            .find(|file| file.is_file())
            .context(INSTALL)?;
        let mut cmd = Command::new(bin);
        cmd.current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        isolate(&mut cmd);
        if let Some(flag) = project.toolchain.flag() {
            cmd.env("RUSTUP_TOOLCHAIN", &flag[1..]);
        }
        let lock = if paths::redirect_lock(&project.rust) {
            let tmp = paths::lockfile(root)?;
            cmd.env(
                "CARGO_RESOLVER_LOCKFILE_PATH",
                tmp.path().join("Cargo.lock"),
            );
            Some(tmp)
        } else {
            None
        };
        let lock_args: &[&str] = if lock.is_some() { &[] } else { &["--locked"] };
        let mut group = cmd.group();
        #[cfg(windows)]
        group.creation_flags(0x08000000);
        let mut child = group.kill_on_drop(true).spawn().context(INSTALL)?;
        let mut stdin = child.inner().stdin.take().unwrap();
        let mut stdout = BufReader::new(child.inner().stdout.take().unwrap());
        let (outgoing, messages) = sync_channel(16);
        let (events, incoming) = sync_channel(48);
        // Keep a stalled pipe off the blocking task so cancellation and deadlines still work.
        thread::spawn(move || {
            for event in messages {
                if write_frame(&mut stdin, event).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            while let Ok(message) = frame(&mut stdout) {
                if (message.get("id").is_some() || message["method"] == "experimental/serverStatus")
                    && events.send(message).is_err()
                {
                    break;
                }
            }
        });
        let mut client = Self {
            child,
            outgoing,
            incoming,
            id: 0,
            ready: false,
            partial: false,
            macros,
            features,
            _lock: lock,
        };
        let params = json!({
            "processId": std::process::id(),
            "clientInfo":{"name":"Bevy Harness"},
            "rootUri":uri,
            "workspaceFolders":[{"name":project.name,"uri":uri}],
            "capabilities":{
                "general":{"positionEncodings":["utf-16"]},
                "experimental":{"serverStatusNotification":true},
                "textDocument":{
                    "documentSymbol":{"hierarchicalDocumentSymbolSupport":true},
                    "definition":{"linkSupport":true}, "declaration":{"linkSupport":true},
                    "implementation":{"linkSupport":true}, "typeDefinition":{"linkSupport":true}
                }
            },
            "initializationOptions":{
                "checkOnSave":false, "diagnostics":{"enable":false},
                "cachePriming":{"enable":false},
                "cargo":{
                    "features":client.features,
                    "metadataExtraArgs":lock_args, "extraArgs":lock_args,
                    "buildScripts":{"enable":macros,"rebuildOnSave":false}
                },
                "procMacro":{"enable":macros},
                "files":{"watcher":"server"}
            }
        });
        let deadline = Instant::now() + Duration::from_secs(if macros { 300 } else { 60 });
        let init = client.request("initialize", params, lookup, deadline)?;
        ensure!(
            init["capabilities"]["positionEncoding"]
                .as_str()
                .is_none_or(|v| v == "utf-16"),
            "语言服务不支持 UTF-16 位置"
        );
        client.notify("initialized", json!({}))?;
        while !client.ready {
            client.receive(lookup, deadline)?;
        }
        Ok(client)
    }

    fn send(&self, message: Value) -> Result<()> {
        self.outgoing
            .try_send(message)
            .map_err(|_| anyhow::anyhow!("语言服务未响应"))
    }

    fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0","method":method,"params":params}))
    }

    fn receive(&mut self, lookup: &Lookup, deadline: Instant) -> Result<Option<Value>> {
        lookup.check()?;
        ensure!(
            Instant::now() < deadline,
            "rust-analyzer 分析超时，请稍后重试"
        );
        let event = match self.incoming.recv_timeout(Duration::from_millis(100)) {
            Ok(event) => event,
            Err(RecvTimeoutError::Timeout) => return Ok(None),
            Err(RecvTimeoutError::Disconnected) => bail!(INSTALL),
        };
        if event["method"] == "experimental/serverStatus" {
            self.ready = event["params"]["quiescent"] == true;
            self.partial = event["params"]["health"] != "ok";
        } else if let Some(id) = event.get("id") {
            if let Some(method) = event["method"].as_str() {
                // No server-initiated edits, commands or UI requests.
                let reply = match method {
                    "window/workDoneProgress/create"
                    | "client/registerCapability"
                    | "client/unregisterCapability" => {
                        json!({"jsonrpc":"2.0","id":id,"result":null})
                    }
                    _ => {
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported request"}})
                    }
                };
                self.send(reply)?;
            } else if id.as_u64() == Some(self.id) {
                return Ok(Some(event));
            }
        }
        Ok(None)
    }

    fn request(
        &mut self,
        method: &str,
        params: Value,
        lookup: &Lookup,
        deadline: Instant,
    ) -> Result<Value> {
        for attempt in 0..4 {
            self.id += 1;
            self.send(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))?;
            loop {
                let Some(mut event) = self.receive(lookup, deadline)? else {
                    continue;
                };
                if let Some(error) = event.get("error") {
                    // Loaded files may invalidate a request while indexing is finishing.
                    if attempt < 3 && matches!(error["code"].as_i64(), Some(-32802..=-32800)) {
                        thread::sleep(Duration::from_millis(100));
                        break;
                    }
                    bail!(
                        "rust-analyzer 暂时无法完成查询（{}）",
                        error["code"].as_i64().unwrap_or_default()
                    );
                }
                return Ok(event
                    .get_mut("result")
                    .context("无效的语言服务响应")?
                    .take());
            }
        }
        bail!("项目正在重新加载，请稍后重试")
    }

    pub(super) fn document_request(
        &mut self,
        file: &Path,
        text: &str,
        query: &Query,
        operation: Operation,
        lookup: &Lookup,
    ) -> Result<Value> {
        let uri = file_uri(file)?;
        self.notify(
            "textDocument/didOpen",
            json!({"textDocument":{
                "uri":uri, "text":text, "languageId":"rust", "version":1
            }}),
        )?;
        let doc = json!({"uri":uri});
        let mut params = json!({"textDocument":doc});
        let method = match operation {
            Operation::DocumentSymbol => "textDocument/documentSymbol",
            Operation::Navigate => {
                params["position"] = json!({"line":query.line-1,"character":query.column-1});
                if matches!(query.action, Action::References) {
                    params["context"] = json!({"includeDeclaration":false});
                }
                query.action.method()
            }
        };
        let result = self.request(
            method,
            params,
            lookup,
            Instant::now() + Duration::from_secs(45),
        )?;
        self.notify("textDocument/didClose", json!({"textDocument":doc}))?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_unicode_and_rejects_invalid_frames() -> Result<()> {
        let mut bytes = vec![];
        let event = json!({"method":"test","params":"角色 🎮"});
        write_frame(&mut bytes, event.clone())?;
        assert_eq!(frame(&mut bytes.as_slice())?, event);
        for invalid in [
            "Content-Length: 99999999\r\n\r\n",
            "Content-Length: 10\r\n\r\n{}",
            "\n",
        ] {
            assert!(frame(&mut invalid.as_bytes()).is_err());
        }
        Ok(())
    }
}
