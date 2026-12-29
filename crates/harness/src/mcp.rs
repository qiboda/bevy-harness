use crate::{
    art::Studio,
    brp,
    project::{Project, Toolchain},
    regression,
    review::Drafts,
    runner,
    tasks::Tasks,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
};

mod lore;
mod scene;

pub use lore::Session as LoreSession;

pub struct Server {
    pub project: Project,
    pub runner: Tasks,
    pub port: u16,
    pub control: bool,
    pub agent_edit: Option<bool>,
    pub documents: Drafts,
    pub art: Option<Studio>,
    pub lore: Option<LoreSession>,
}

const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const ATOM_PLUGINS: [&str; 3] = ["ability", "data", "terrain"];

pub(crate) fn tool(name: &str, description: &str, fields: Value, required: &[&str]) -> Value {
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
            "bevy_atom",
            "Preview ATOM plugin integration for a game target. Omit plugin to check all three. Returns status, dependencies, entry point and planned files. Read only. Installation requires confirmation in the workbench.",
            json!({"target":key,"plugin":{"type":"string","enum":ATOM_PLUGINS}}),
            &["target"],
        ),
        tool(
            "bevy_start",
            "Start a Cargo job. Use parallel:true to allow another concurrent job. Retain the returned id as runId for status, stop, live screenshots and BRP.",
            json!({
                "target":key,"mode":{"enum":["check","test","run","frame"],"type":"string"},
                "parallel":{"type":"boolean"},"headless":{"type":"boolean","description":"Offscreen GPU rendering, no OS window. Requires a visual-enabled managed run or frame target."},
                "capture":{"type":"boolean","description":"Frame mode only. Save PNG at frames, wait for readback and exit. Read via bevy_screenshot with id."},
                "perfetto":{"type":"boolean","description":"Run or frame only, when the target declares trace. Capture Bevy trace_chrome locally for Perfetto. The completed summary contains trace metadata."},
                "autoBrp":{"type":"boolean","description":"Automatically enable the local bevy_harness feature and bind a dynamic port when supported. Set false to leave BRP to the application."},
                "features":{"type":"array","items":{"type":"string"}},"release":{"type":"boolean"},"symbols":{"type":"boolean"},
                "args":{"type":"array","items":{"type":"string"}},"frames":{"type":"integer","minimum":1,"maximum":1000000},
                "log":{"type":"string"},"timeout":{"type":"integer","minimum":1,"maximum":86400,"description":"Seconds including compilation"}
            }),
            &["target", "mode"],
        ),
        tool(
            "bevy_status",
            "Use list:true for this session’s instances. Pass runId for one job and after for incremental output.",
            json!({"runId":{"type":"string"},"list":{"type":"boolean"},"after":{"type":"integer","minimum":0},
                "waitMs":{"type":"integer","minimum":0,"maximum":15000,"description":"Wait up to this many ms for completion or BRP availability before returning."}}),
            &[],
        ),
        tool(
            "bevy_stop",
            "Stop one of this session's jobs and its descendants by runId.",
            json!({"runId":{"type":"string"}}),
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
            if control {
                "Call BRP on the selected game. Inspect with world.inspect {entity,include_relationships:true} before edits. Read live asset references with assets.inspect {entity} or {path} relative to assets/. harness.performance returns frame statistics. harness.pick {x,y} uses normalized current viewport coordinates from top left. For debug views read harness.camera_status. Call harness.camera with a unique session string and action enable, then use that session and returned camera ID for focus {entity}, orbit/pan {dx,dy}, zoom {delta}, reset or disable. Release after use. world.mutate_components takes {entity,component,path,value}, world.spawn_entity takes {components:{fullType:value}} and returns {entity}, world.despawn_entity takes {entity} and can remove descendants. Verify changes on the same run."
            } else {
                "Read BRP on the selected game. Use bevy_scene for summaries, assets.inspect {entity} or {path} relative to assets/ for live asset references, harness.performance for frame statistics, harness.camera_status for available views, harness.pick {x,y} in normalized current image coordinates from top left, world.query with {data:{}}, world.inspect with {entity,include_relationships:true}, world.get_components with {entity,components}, world.get_resources with {resource}, schedule.graph with {schedule_label} for the full graph."
            },
            json!({
                "runId":{"type":"string"},"method":{"type":"string","enum":methods},"params":{"type":"object","additionalProperties":true}
            }),
            &["method"],
        ),
        tool(
            "bevy_screenshot",
            "See the live game render (PNG) or the last saved screenshot of a completed workspace run by id. Optionally compare to a saved baseline. A changed pixel has an RGB channel delta > 8.",
            json!({"runId":{"type":"string"},"id":{"type":"string"},"baselineId":{"type":"string"}}),
            &[],
        ),
        tool(
            "bevy_regression",
            "List approved local visual baselines with {}. Pass baselineId to replay that exact case. Poll bevy_status with the returned runId (id) for the regression verdict. Cannot change baselines.",
            json!({"baselineId":{"type":"string"},"parallel":{"type":"boolean"}}),
            &[],
        ),
        scene::tool(),
    ]
}

fn run_id(args: &Value) -> Result<Option<&str>> {
    args.get("runId")
        .map(|v| v.as_str().context("runId 应为字符串"))
        .transpose()
}

fn atom_preview(project: &Project, args: &Value) -> Result<Value> {
    let fields = args.as_object().context("接入预览需要参数对象")?;
    ensure!(
        fields
            .keys()
            .all(|k| matches!(k.as_str(), "target" | "plugin")),
        "接入预览只接受 target 和 plugin"
    );
    let target = args["target"].as_str().context("需要 target 目标键")?;
    project.target(target)?;
    let selected = args
        .get("plugin")
        .map(|v| {
            v.as_str()
                .filter(|id| ATOM_PLUGINS.contains(id))
                .context("plugin 应为 ability、data 或 terrain")
        })
        .transpose()?;
    let mut plugins = serde_json::Map::new();
    for id in ATOM_PLUGINS {
        if selected.is_some_and(|s| s != id) {
            continue;
        }
        let status = crate::plugins::atom::status(project, target, id);
        plugins.insert(id.into(), atom_fields(serde_json::to_value(status)?));
    }
    Ok(json!({"target":target,"plugins":plugins}))
}

// 只返回接入计划。桌面安装器的源码目录、底层文件错误和解析器摘录留在本机。
fn atom_fields(status: Value) -> Value {
    let message = status["message"]
        .as_str()
        .filter(|text| {
            !text.contains(['\n', '\r', '\\'])
                && !text.contains(":/")
                && !text.contains(" /")
                && !text.starts_with('/')
        })
        .unwrap_or("请在工作台插件面板查看本机诊断");
    json!({
        "state":status["state"],"message":message,"automatic":status["automatic"],
        "version":status["version"],"requires":status["requires"],"crates":status["crates"],
        "entry":status["entry"],"files":status["files"]
    })
}

impl Server {
    fn available_tools(&self) -> Vec<Value> {
        let mut list = tools(self.control);
        if let Some(edit) = self.agent_edit {
            list.push(tool("bevy_files","List a directory relative to the Cargo workspace. Start with an empty path. Pages of 200.",json!({"path":{"type":"string"},"offset":{"type":"integer","minimum":0}}),&[]));
            list.push(tool("bevy_read","Read up to 300 lines of Rust, manifests, shaders or text assets. Use workspace-relative paths.",json!({"path":{"type":"string"},"line":{"type":"integer","minimum":1}}),&["path"]));
            if !self.documents.only
                && let Some(lore) = &self.lore
            {
                list.extend(lore.tools(edit));
            }
            if edit {
                let scope = if self.documents.only {
                    "Only Markdown (.md) proposals are allowed."
                } else {
                    "Other supported text files are saved directly. Call bevy_project with refresh after changing targets."
                };
                list.push(tool("bevy_edit",&format!("Replace one unique exact string. Use empty before only to create a new file. Markdown changes always await user review in Documents. bevy_read sees this turn's proposed text. {scope}"),json!({"path":{"type":"string"},"before":{"type":"string"},"after":{"type":"string"}}),&["path","before","after"]));
                if let Some(studio) = &self.art {
                    list.extend(studio.tools());
                }
            }
        }
        if self.documents.only {
            list.retain(|t| document_tool(t["name"].as_str().unwrap_or_default()));
        }
        list
    }
    fn call(&mut self, name: &str, args: Value) -> Result<Value> {
        if name == "bevy_project" && args["refresh"] == true {
            let fresh = Project::load(&self.project.root, Some(self.project.toolchain))?;
            ensure!(
                fresh.root == self.project.root,
                "清单变更会切换工作区，已拒绝重新加载"
            );
            self.project = fresh;
        }
        let p = &self.project;
        Ok(match name {
            "bevy_files" if self.agent_edit.is_some() => crate::workspace::list(&p.root, &args)?,
            "bevy_read" if self.agent_edit.is_some() => self.documents.read(&p.root, &args)?,
            "bevy_edit" if self.agent_edit == Some(true) => {
                if !self.documents.only
                    && let Some(lore) = &mut self.lore
                    && lore.tracks(&args)
                {
                    lore.edit(&p.root, &args)?
                } else {
                    self.documents.edit(&p.root, &args)?
                }
            }
            "bevy_lore" if self.agent_edit.is_some() => self
                .lore
                .as_ref()
                .context("未启用 Lore")?
                .query(&p.root, args)?,
            "bevy_checkpoint" if self.agent_edit == Some(true) => self
                .lore
                .as_mut()
                .context("未启用 Lore")?
                .checkpoint(&p.root, args)?,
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
            "bevy_atom" => atom_preview(p, &args)?,
            "bevy_regression" if args.get("baselineId").is_none() => {
                json!(regression::list(&p.root)?)
            }
            "bevy_start" | "bevy_regression" => {
                let mut fields = args;
                let parallel = fields
                    .as_object_mut()
                    .context("任务参数无效")?
                    .remove("parallel");
                ensure!(
                    parallel == Some(json!(true)) || !self.runner.busy(),
                    "已有任务在运行，请用 parallel:true 并按 runId 操作"
                );
                let spec = if name == "bevy_regression" {
                    regression::load(
                        &p.root,
                        fields["baselineId"].as_str().context("需要 baselineId")?,
                    )?
                    .replay()
                } else {
                    serde_json::from_value(fields)?
                };
                json!(self.runner.start(
                    p,
                    spec,
                    if self.agent_edit.is_some() {
                        "Agent"
                    } else {
                        "MCP"
                    }
                )?)
            }
            "bevy_status" if args["list"] == true => json!(self.runner.list()),
            "bevy_status" => {
                let Some(job) = self.runner.select(run_id(&args)?)? else {
                    return Ok(json!({"state":"idle"}));
                };
                let wait = args["waitMs"].as_u64().unwrap_or(0).min(15000);
                let until = std::time::Instant::now() + std::time::Duration::from_millis(wait);
                while std::time::Instant::now() < until && job.busy() && !job.brp_ready() {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                match job.poll(args["after"].as_u64().unwrap_or(0)) {
                    Some(mut r) => {
                        let more = r.lines.len() > 150;
                        r.lines.truncate(150);
                        json!({"summary":r.summary,"lines":r.lines,"more":more})
                    }
                    None => json!({"state":"idle"}),
                }
            }
            "bevy_stop" => {
                let job = self.runner.select(run_id(&args)?)?;
                if let Some(job) = &job {
                    job.stop();
                }
                json!({"stopping":job.is_some_and(|j|j.busy())})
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
                self.runner.connection(run_id(&args)?, self.port)?.1,
                args["method"].as_str().context("method required")?,
                args.get("params").cloned(),
                self.control,
            )?,
            "bevy_scene" => {
                let (job, port) = self.runner.connection(run_id(&args)?, self.port)?;
                scene::query(args, |method, params| {
                    // A multi-request view must stay on the original instance.
                    if let Some(job) = &job {
                        ensure!(job.brp_port(0)? == port, "场景查询期间任务已结束");
                    }
                    brp::request(port, method, params, false)
                })?
            }
            _ => bail!("unknown tool {name}"),
        })
    }

    fn screenshot(&self, args: Value) -> Result<(Value, Option<String>)> {
        #[derive(Default, serde::Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Request {
            id: Option<String>,
            baseline_id: Option<String>,
            run_id: Option<String>,
        }
        run_id(&args)?;
        let request: Request = serde_json::from_value(args)?;
        ensure!(
            request.run_id.is_none() || request.id.is_none(),
            "历史 id 与实时 runId 不能同时使用"
        );
        let root = &self.project.root;
        let mut picture = if let Some(id) = &request.id {
            crate::visual::archived(root, id)?
        } else {
            self.runner
                .screenshot(request.run_id.as_deref(), self.port)?
        };
        if let Some(id) = &request.baseline_id {
            picture.compare(root, id)?;
        }
        Ok((
            json!({"id":request.id,"image":picture.info,"comparison":picture.comparison}),
            Some(picture.data),
        ))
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
                let name = params["name"].as_str().unwrap_or("");
                let result = if self.documents.only && !document_tool(name) {
                    Err(anyhow::anyhow!("此工具不在文档建议权限内"))
                } else if name == "bevy_screenshot" {
                    self.screenshot(args)
                } else if self.agent_edit == Some(true)
                    && let Some(studio) = self.art.as_mut()
                    && studio.allows(name)
                {
                    studio.call(name, args)
                } else {
                    self.call(name, args).map(|value| (value, None))
                };
                match result {
                    Ok((value, image)) => {
                        let mut content = vec![json!({"type":"text","text":value.to_string()})];
                        if let Some(data) = image {
                            content
                                .push(json!({"type":"image","mimeType":"image/png","data":data}));
                        }
                        json!({"content":content,"isError":false})
                    }
                    Err(e) => {
                        json!({"content":[{"type":"text","text":format!("{e:#}")}],"isError":true})
                    }
                }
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

fn document_tool(name: &str) -> bool {
    matches!(
        name,
        "bevy_project" | "bevy_source" | "bevy_files" | "bevy_read" | "bevy_edit"
    )
}

pub fn run(args: impl Iterator<Item = String>) -> Result<()> {
    let mut args = args;
    let mut root = None;
    let mut port = 15702;
    let mut isolated = false;
    let mut control = false;
    let mut agent_edit = None;
    let mut atom_root = None;
    let mut documents = Drafts::default();
    let mut art_target = None;
    let mut computer = false;
    let mut tc: Option<Toolchain> = None;
    while let Some(option) = args.next() {
        match option.as_str() {
            "--project" => root = Some(PathBuf::from(args.next().context("missing project path")?)),
            "--port" => port = args.next().context("missing port")?.parse()?,
            "--control" => control = true,
            "--isolated" => isolated = true,
            "--agent-read" => agent_edit = Some(false),
            "--agent-edit" => agent_edit = Some(true),
            "--atom-root" => {
                ensure!(atom_root.is_none(), "重复的 ATOM 源码目录");
                atom_root = Some(PathBuf::from(args.next().context("缺少 ATOM 源码目录")?));
            }
            "--documents-only" => documents.only = true,
            "--agent-art" => art_target = Some(args.next().context("缺少美术资产目标")?),
            "--agent-computer" => computer = true,
            "--toolchain" => tc = Some(serde_json::from_value(json!(args.next()))?),
            _ => bail!("unknown option {option}"),
        }
    }
    if isolated {
        port = 0;
    } else {
        ensure!(port != 0, "invalid port");
    }
    ensure!(
        !computer || art_target.is_some(),
        "Computer Use 需要美术工具权限"
    );
    ensure!(
        art_target.is_none() || agent_edit == Some(true),
        "导入资产需要文件编辑权限"
    );
    ensure!(
        !documents.only || (agent_edit.is_some() && !control && art_target.is_none()),
        "文档建议不能同时开启美术工具或场景控制"
    );
    if let Some(path) = atom_root {
        ensure!(
            agent_edit.is_some() && !documents.only,
            "仅项目 Agent 可指定 ATOM 源码目录"
        );
        crate::plugins::atom::set_agent_source(path)?;
    }
    let project = Project::load(&root.context("provide --project PATH")?, tc)?;
    let _edit_lease = (agent_edit == Some(true))
        .then(|| crate::branches::edit_lease(&project.root))
        .transpose()?;
    let art = art_target
        .map(|key| Studio::new(&project, &key, computer))
        .transpose()?;
    let lore = if let Some(edit) = agent_edit
        && !documents.only
    {
        LoreSession::open(&project.root, isolated && edit)
    } else {
        None
    };
    let mut server = Server {
        project,
        runner: Tasks::new(isolated),
        port,
        control,
        agent_edit,
        documents,
        art,
        lore,
    };
    let result = server.serve();
    server.runner.shutdown();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atom_preview_excludes_desktop_paths_and_raw_source_diagnostics() {
        let public = json!({
            "state":"available","automatic":true,"message":"可接入地形",
            "version":"1.0.0","requires":[],"crates":["atom_terrain"],
            "entry":"ResidentTerrainPlugin","files":["plugins/atom/atom_terrain/src/lib.rs"]
        });
        let mut status = public.clone();
        status["source"] = json!("C:/private/atom");
        status["contents"] = json!("private code");
        assert_eq!(atom_fields(status.clone()), public);
        for message in [
            "C:/private/atom",
            "C:\\private\\atom",
            "读取失败 /private/atom",
            "错误\nprivate code",
        ] {
            status["message"] = json!(message);
            assert!(!atom_fields(status.clone()).to_string().contains("private"));
        }
    }
}
