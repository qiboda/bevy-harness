use crate::{
    brp,
    project::{Project, Toolchain},
    runner::{self, Runner},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
};

pub struct Server {
    pub project: Project,
    pub runner: Runner,
    pub port: u16,
    pub control: bool,
    pub agent_edit: Option<bool>,
}

const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

fn tool(name: &str, description: &str, fields: Value, required: &[&str]) -> Value {
    json!({"name":name,"description":description,"inputSchema":{
        "type":"object","properties":fields,"required":required,"additionalProperties":false
    }})
}

pub fn tools(control: bool) -> Vec<Value> {
    let mut methods = brp::READ_METHODS.to_vec();
    if control {
        methods.extend(brp::CONTROL_METHODS)
    }
    let key = json!({"type":"string","description":"Exact target key from bevy_project (package/kind/name)"});
    vec![
        tool(
            "bevy_project",
            "Scan Cargo targets, feature requirements, revision and toolchain. Filter by key, title or category. Pages of 50.",
            json!({
                "search":{"type":"string"},"offset":{"type":"integer","minimum":0},
                "refresh":{"type":"boolean","description":"Reload Cargo metadata after creating targets or changing a manifest"}
            }),
            &[],
        ),
        tool(
            "bevy_source",
            "Read the Rust entry file of one target in this workspace.",
            json!({"target":key}),
            &["target"],
        ),
        tool(
            "bevy_start",
            "Start an asynchronous Cargo job. Frame mode uses Bevy CI to request AppExit after N frames. Poll bevy_status for logs and exit code.",
            json!({
                "target":key,"mode":{"enum":["check","test","run","frame"],"type":"string"},
                "autoBrp":{"type":"boolean","description":"Automatically enable the local bevy_harness feature and bind a dynamic port when supported. Set false to leave BRP to the application."},
                "features":{"type":"array","items":{"type":"string"}},"release":{"type":"boolean"},"symbols":{"type":"boolean"},
                "args":{"type":"array","items":{"type":"string"}},"frames":{"type":"integer","minimum":1,"maximum":1000000},
                "log":{"type":"string"},"timeout":{"type":"integer","minimum":1,"maximum":86400,"description":"Seconds including compilation"}
            }),
            &["target", "mode"],
        ),
        tool(
            "bevy_status",
            "Get the current MCP job and up to 150 new output lines. Pass the last line number n as after.",
            json!({"after":{"type":"integer","minimum":0},
                "waitMs":{"type":"integer","minimum":0,"maximum":15000,"description":"Wait up to this many ms for completion or BRP availability before returning."}}),
            &[],
        ),
        tool(
            "bevy_stop",
            "Stop this MCP session's active Cargo job and its descendants.",
            json!({}),
            &[],
        ),
        tool(
            "bevy_history",
            "List desktop and agent runs, or get the last 150 log lines for one completed run.",
            json!({"id":{"type":"string"}}),
            &[],
        ),
        tool(
            "bevy_brp",
            "Call the local Bevy Remote Protocol. Use app.info, world.query with {data:{}}, then world.inspect with {entity:\"1v0\"}. For diagnostics use diagnostics.get.",
            json!({
                "method":{"type":"string","enum":methods},"params":{"type":"object","additionalProperties":true}
            }),
            &["method"],
        ),
    ]
}

impl Server {
    fn available_tools(&self) -> Vec<Value> {
        let mut list = tools(self.control);
        if let Some(edit) = self.agent_edit {
            list.push(tool("bevy_files","List a directory relative to the Cargo workspace. Start with an empty path. Pages of 200.",json!({"path":{"type":"string"},"offset":{"type":"integer","minimum":0}}),&[]));
            list.push(tool("bevy_read","Read up to 300 lines of Rust, manifests, shaders or text assets. Use workspace-relative paths.",json!({"path":{"type":"string"},"line":{"type":"integer","minimum":1}}),&["path"]));
            if edit {
                list.push(tool("bevy_edit","Replace one unique exact string in a project text file. Use empty before only to create a new file. Call bevy_project with refresh after changing targets.",json!({"path":{"type":"string"},"before":{"type":"string"},"after":{"type":"string"}}),&["path","before","after"]));
            }
        }
        list
    }
    fn call(&mut self, name: &str, args: Value) -> Result<Value> {
        if name == "bevy_project" && args["refresh"] == true {
            self.project = Project::load(&self.project.root, Some(self.project.toolchain))?;
        }
        let p = &self.project;
        Ok(match name {
            "bevy_files" if self.agent_edit.is_some() => crate::workspace::list(&p.root, &args)?,
            "bevy_read" if self.agent_edit.is_some() => crate::workspace::source(&p.root, &args)?,
            "bevy_edit" if self.agent_edit == Some(true) => crate::workspace::edit(&p.root, &args)?,
            "bevy_project" => {
                let search = args["search"].as_str().unwrap_or("").to_lowercase();
                let offset = args["offset"].as_u64().unwrap_or(0) as usize;
                let matches = p
                    .targets
                    .iter()
                    .filter(|t| {
                        [&t.key, &t.title, &t.category]
                            .iter()
                            .any(|s| s.to_lowercase().contains(&search))
                    })
                    .collect::<Vec<_>>();
                json!({"root":p.root,"name":p.name,"version":p.version,"branch":p.branch,"revision":p.revision,
                    "rust":p.rust,"toolchain":p.toolchain,"total":matches.len(),"offset":offset,
                    "targets":matches.into_iter().skip(offset).take(50).collect::<Vec<_>>()})
            }
            "bevy_source" => {
                json!({"source":p.source(args["target"].as_str().context("target required")?)?})
            }
            "bevy_start" => json!(self.runner.start(
                p,
                serde_json::from_value(args)?,
                if self.agent_edit.is_some() {
                    "Agent"
                } else {
                    "MCP"
                }
            )?),
            "bevy_status" => {
                let wait = args["waitMs"].as_u64().unwrap_or(0).min(15000);
                let until = std::time::Instant::now() + std::time::Duration::from_millis(wait);
                while std::time::Instant::now() < until
                    && self.runner.busy()
                    && !self.runner.brp_ready()
                {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                match self.runner.poll(args["after"].as_u64().unwrap_or(0)) {
                    Some(mut r) => {
                        let more = r.lines.len() > 150;
                        r.lines.truncate(150);
                        json!({"summary":r.summary,"lines":r.lines,"more":more})
                    }
                    None => json!({"state":"idle"}),
                }
            }
            "bevy_stop" => {
                self.runner.stop();
                json!({"stopping":self.runner.busy()})
            }
            "bevy_history" => {
                if let Some(id) = args["id"].as_str() {
                    let mut r = runner::read_report(&p.root, id)?;
                    r.lines.drain(..r.lines.len().saturating_sub(150));
                    json!(r)
                } else {
                    json!(runner::history(&p.root)?)
                }
            }
            "bevy_brp" => brp::request(
                self.runner.brp_port(self.port)?,
                args["method"].as_str().context("method required")?,
                args.get("params").cloned(),
                self.control,
            )?,
            _ => bail!("unknown tool {name}"),
        })
    }

    pub fn handle(&mut self, req: Value) -> Option<Value> {
        let id = req.get("id")?.clone();
        let params = &req["params"];
        let result = match req["method"].as_str() {
            Some("initialize") => {
                let version = params["protocolVersion"]
                    .as_str()
                    .filter(|v| VERSIONS.contains(v))
                    .unwrap_or(VERSIONS[0]);
                json!({"protocolVersion":version,"capabilities":{"tools":{}},
                  "serverInfo":{"name":"bevy-harness","version":env!("CARGO_PKG_VERSION")}})
            }
            Some("ping") => json!({}),
            Some("tools/list") => json!({"tools":self.available_tools()}),
            Some("tools/call") => {
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                let (is_error, text) = match self.call(params["name"].as_str().unwrap_or(""), args)
                {
                    Ok(value) => (false, value.to_string()),
                    Err(e) => (true, format!("{e:#}")),
                };
                json!({"content":[{"type":"text","text":text}],"isError":is_error})
            }
            _ => {
                return Some(
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
                );
            }
        };
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
    fn serve(&mut self) -> Result<()> {
        let mut stdout = io::stdout().lock();
        for line in io::stdin().lock().lines() {
            let line = line?;
            if line.trim().is_empty() {
                continue;
            }
            let reply = match serde_json::from_str(&line) {
                Ok(req) => self.handle(req),
                Err(_) => Some(
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
                ),
            };
            if let Some(reply) = reply {
                writeln!(stdout, "{reply}")?;
                stdout.flush()?;
            }
        }
        Ok(())
    }
}

pub fn run(args: impl Iterator<Item = String>) -> Result<()> {
    let mut args = args;
    let mut root = None;
    let mut port = 15702;
    let mut control = false;
    let mut agent_edit = None;
    let mut tc: Option<Toolchain> = None;
    while let Some(option) = args.next() {
        match option.as_str() {
            "--project" => root = Some(PathBuf::from(args.next().context("missing project path")?)),
            "--port" => port = args.next().context("missing port")?.parse()?,
            "--control" => control = true,
            "--agent-read" => agent_edit = Some(false),
            "--agent-edit" => agent_edit = Some(true),
            "--toolchain" => tc = Some(serde_json::from_value(json!(args.next()))?),
            _ => bail!("unknown option {option}"),
        }
    }
    ensure!(port != 0, "invalid port");
    let project = Project::load(&root.context("provide --project PATH")?, tc)?;
    let mut server = Server {
        project,
        runner: Runner::default(),
        port,
        control,
        agent_edit,
    };
    let result = server.serve();
    server.runner.shutdown();
    result
}
