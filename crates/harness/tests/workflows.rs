use bevy_harness_core::{
    art::Studio,
    brp,
    mcp::Server,
    project::Project,
    runner::{Runner, Spec, history, read_report},
};
use serde_json::{Value, json};
use std::{
    fs, thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

fn workspace() -> (TempDir, Project) {
    let tmp = tempfile::tempdir().unwrap();
    fs::create_dir(tmp.path().join("src")).unwrap();
    fs::create_dir(tmp.path().join("examples")).unwrap();
    fs::write(
        tmp.path().join("Cargo.toml"),
        r#"
[package]
name = "probe"
version = "0.1.0"
edition = "2024"

[features]
bevy_ci_testing = []
required = []

[[example]]
name = "demo"
required-features = ["required"]
[package.metadata.example.demo]
name = "Test scene"
category = "3D Rendering"
"#,
    )
    .unwrap();
    fs::write(
        tmp.path().join("src/main.rs"),
        r#"
fn main(){
    match std::env::args().nth(1).as_deref() {
        Some("capture")=>{
            assert_eq!(std::env::var("BEVY_HARNESS_HEADLESS").unwrap(),"1");
            assert_eq!(std::env::var("BEVY_HARNESS_CAPTURE_FRAME").unwrap(),"37");
            let cfg=std::fs::read_to_string(std::env::var("CI_TESTING_CONFIG").unwrap()).unwrap();
            assert!(cfg.contains("events:[]"));
            std::fs::copy("fixture.png",std::env::var("BEVY_HARNESS_CAPTURE_PATH").unwrap()).unwrap();
            eprintln!("BEVY_HARNESS_CAPTURED=37");
        }
        Some("wait")=>std::thread::sleep(std::time::Duration::from_secs(30)),
        Some("fail")=>std::process::exit(7),
        Some("verify")=>{
            let path=std::env::var("CI_TESTING_CONFIG").unwrap();
            assert!(std::fs::read_to_string(&path).unwrap().contains("(37,AppExit)"));
            println!("config={path}");
            println!("Exiting after 37 frames. Test successful!");
        }
        Some(other)=>println!("value={other}"),
        None=>{}
    }
}
#[test]fn test_probe(){assert_eq!(1+1,2);}
"#,
    )
    .unwrap();
    fs::write(tmp.path().join("examples/demo.rs"), "fn main() {}").unwrap();
    let project = Project::load(tmp.path(), None).unwrap();
    (tmp, project)
}

fn spec(mode: &str, args: &[&str]) -> Spec {
    serde_json::from_value(json!({"target":"probe/bin/probe","mode":mode,"args":args,"frames":37}))
        .unwrap()
}
fn done(r: &Runner) -> bevy_harness_core::runner::Report {
    let start = Instant::now();
    while r.busy() {
        if start.elapsed() > Duration::from_secs(60) {
            r.shutdown();
            panic!("runner timed out")
        }
        thread::sleep(Duration::from_millis(50))
    }
    r.poll(0).unwrap()
}

#[test]
fn discovery_and_validation() {
    let (_tmp, p) = workspace();
    let t = p.target("probe/example/demo").unwrap();
    assert_eq!(t.required, ["required"]);
    assert_eq!(t.category, "3D Rendering");
    assert_eq!(p.source(&t.key).unwrap(), "fn main() {}");
    let mut s = spec("frame", &[]);
    s.target = t.key.clone();
    s.features = vec!["required".into()];
    let command = s.preview(&p).unwrap();
    assert!(command.ends_with("--features bevy_ci_testing,required"));
    s.features = vec!["--manifest-path".into()];
    assert!(s.preview(&p).is_err());
    s.features.clear();
    s.frames = Some(0);
    assert!(s.preview(&p).is_err());
    s.target = "../../secret".into();
    assert!(p.source(&s.target).is_err());
    assert!(spec("check", &["oops"]).preview(&p).is_err());
    assert!(read_report(&p.root, "../0").is_err());
}

#[test]
fn local_engine_detection_and_opt_out() {
    let (tmp, p) = workspace();
    let mut run = spec("run", &[]);
    assert!(!run.preview(&p).unwrap().contains("bevy_harness"));
    run.auto_brp = Some(true);
    assert!(run.preview(&p).is_err());
    let root = tmp.path();
    let engine = root.join("engine");
    fs::create_dir_all(engine.join("src")).unwrap();
    fs::write(engine.join("src/lib.rs"), "").unwrap();
    fs::write(
        engine.join("Cargo.toml"),
        "[package]\nname='bevy'\nversion='0.1.0'\nedition='2024'\n[features]\nbevy_harness=[]\ntrace_chrome=[]\n",
    )
    .unwrap();
    let manifest = root.join("Cargo.toml");
    let mut toml = fs::read_to_string(&manifest).unwrap();
    toml.push_str("\n[dependencies]\nengine={package='bevy',path='engine'}\n");
    fs::write(manifest, toml).unwrap();
    let p = Project::load(root, None).unwrap();
    run.auto_brp = None;
    assert!(run.preview(&p).unwrap().contains("engine/bevy_harness"));
    run.auto_brp = Some(false);
    assert!(!run.preview(&p).unwrap().contains("bevy_harness"));
    run.perfetto = true;
    assert!(run.preview(&p).unwrap().contains("engine/trace_chrome"));
    assert!(
        !spec("check", &[])
            .preview(&p)
            .unwrap()
            .contains("bevy_harness")
    );
}

#[test]
fn trace_is_opt_in_and_bound_to_the_run() {
    use bevy_harness_core::perfetto;
    let (tmp, p) = workspace();
    let mut s = spec("frame", &["verify"]);
    s.perfetto = true;
    assert!(s.preview(&p).is_err());
    let manifest = tmp.path().join("Cargo.toml");
    let features = fs::read_to_string(&manifest)
        .unwrap()
        .replace("[features]", "[features]\ntrace_chrome=[]");
    fs::write(&manifest, features).unwrap();
    fs::write(
        tmp.path().join("src/main.rs"),
        r##"
fn main() {
    if cfg!(feature = "trace_chrome") && std::env::var_os("CI_TESTING_CONFIG").is_some() {
        let path = std::env::var_os("TRACE_CHROME").unwrap();
        std::fs::write(path, r#"[{"ph":"X","name":"update","ts":12,"dur":4}]"#).unwrap();
        println!("Exiting after 37 frames. Test successful!");
    }
}
"##,
    )
    .unwrap();
    let p = Project::load(tmp.path(), None).unwrap();
    for mode in ["test", "check"] {
        let mut invalid = spec(mode, &[]);
        invalid.perfetto = true;
        assert!(invalid.preview(&p).is_err());
    }
    let runner = Runner::default();
    s.features.push("trace_chrome".into());
    let job = runner.start(&p, s, "test").unwrap();
    assert_eq!(job.command.matches("trace_chrome").count(), 1);
    let report = done(&runner);
    assert_eq!(report.summary.state, "success");
    let saved = read_report(&p.root, &job.id).unwrap().summary;
    assert!(saved.spec.perfetto);
    assert_eq!(saved.trace.unwrap().events, 1);
    let output = tmp.path().join("saved.json");
    perfetto::export(&p.root, &job.id, &output).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(output).unwrap()).unwrap()[0]["name"],
        "update"
    );
    assert!(perfetto::compressed(&p.root, "../bad").is_err());
    assert!(perfetto::compressed(&p.root.join("src"), &job.id).is_err());
    let plain = runner.start(&p, spec("run", &[]), "test").unwrap();
    assert!(!plain.command.contains("trace_chrome"));
    assert!(done(&runner).summary.trace.is_none());
    assert!(perfetto::compressed(&p.root, &plain.id).is_err());
    let mut no_plugin = spec("run", &[]);
    no_plugin.perfetto = true;
    runner.start(&p, no_plugin, "test").unwrap();
    let result = done(&runner);
    assert_eq!(result.summary.state, "success");
    assert!(result.summary.trace.is_none());
    assert!(
        result
            .lines
            .iter()
            .any(|line| line.text.contains("未保存 Perfetto"))
    );
    assert!(perfetto::compressed(&p.root, &job.id).is_ok());
}

#[test]
fn visual_frame_validation_and_history() {
    use bevy_harness_core::regression;
    use bevy_harness_core::visual;
    let (tmp, p) = workspace();
    let mut s = spec("frame", &["capture"]);
    s.headless = true;
    s.capture = true;
    assert!(s.preview(&p).is_err());
    let manifest = tmp.path().join("Cargo.toml");
    let features = fs::read_to_string(&manifest).unwrap().replace(
        "[features]",
        "[features]\nbevy_harness=[]\nbevy_harness_visual=[]",
    );
    fs::write(&manifest, features).unwrap();
    let project = Project::load(tmp.path(), None).unwrap();
    assert!(s.preview(&project).unwrap().contains("bevy_harness_visual"));
    let mut invalid = s.clone();
    invalid.auto_brp = Some(false);
    assert!(invalid.preview(&project).is_err());
    invalid = spec("run", &[]);
    invalid.capture = true;
    assert!(invalid.preview(&project).is_err());
    let runner = Runner::default();
    let fixture = tmp.path().join("fixture.png");
    let capture = |rgb: &[u8]| {
        let mut data = Vec::new();
        let mut encoder = png::Encoder::new(&mut data, (rgb.len() / 3) as u32, 1);
        encoder.set_color(png::ColorType::Rgb);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(rgb)
            .unwrap();
        fs::write(&fixture, data).unwrap();
        runner.start(&project, s.clone(), "test").unwrap();
        let report = done(&runner);
        assert_eq!(report.summary.state, "success");
        assert_eq!(report.summary.screenshot.unwrap().frame, 37);
        report.summary.id
    };
    let base = capture(&[0; 6]);
    assert!(visual::archived(tmp.path(), &base).unwrap().info.solid);
    let changed = capture(&[0, 8, 0, 0, 0, 9]);
    let mut picture = visual::archived(tmp.path(), &changed).unwrap();
    assert!(!picture.info.solid);
    picture.compare(tmp.path(), &base).unwrap();
    assert_eq!(picture.comparison.unwrap().changed_pixels, 1);
    assert!(regression::approve(&project.root, &base, "solid", 0.5).is_err());
    assert!(regression::approve(&project.root, &changed, "limit", 101.).is_err());
    let golden = regression::approve(&project.root, &changed, "orbit", 0.5).unwrap();
    assert!(regression::approve(&project.root, &changed, "replace", 1.).is_err());
    let mut wrong = golden.clone().replay();
    wrong.frames = Some(38);
    assert!(runner.start(&project, wrong, "test").is_err());
    let replay = || {
        runner
            .start(&project, golden.clone().replay(), "test")
            .unwrap();
        done(&runner).summary
    };
    assert_eq!(replay().state, "success");
    capture(&[0, 8, 0, 0, 0, 18]);
    let mismatch = replay();
    assert_eq!(mismatch.state, "regression");
    assert_eq!(
        mismatch
            .regression
            .unwrap()
            .comparison
            .unwrap()
            .changed_percent,
        50.
    );
    capture(&[0; 6]);
    assert_eq!(replay().state, "regression");
    assert!(visual::archived(&project.root, &golden.id).is_ok());
    let wide = capture(&[0; 9]);
    capture(&[0, 8, 0, 0, 0, 9, 0, 0, 9]);
    assert_eq!(replay().state, "regression");
    regression::remove(&project.root, &golden.id).unwrap();
    assert!(runner.start(&project, golden.replay(), "test").is_err());
    assert!(
        visual::archived(tmp.path(), &wide)
            .unwrap()
            .compare(tmp.path(), &base)
            .is_err()
    );
    assert!(visual::archived(tmp.path(), "../wrong").is_err());
    fs::write(&fixture, b"not a screenshot").unwrap();
    runner.start(&project, s.clone(), "test").unwrap();
    assert_eq!(done(&runner).summary.state, "failed");
    s.args.clear();
    runner.start(&project, s, "test").unwrap();
    assert_eq!(done(&runner).summary.state, "unverified");
}

#[test]
fn parallel_jobs_are_addressed_by_owner_and_id() {
    use bevy_harness_core::tasks::Tasks;
    let (_tmp, p) = workspace();
    let tasks = Tasks::default();
    let first = tasks.start(&p, spec("run", &["wait"]), "Desktop").unwrap();
    let second = tasks.start(&p, spec("run", &["wait"]), "Desktop").unwrap();
    assert_ne!(first.id, second.id);
    assert!(tasks.select(None).is_err());
    assert!(tasks.connection(Some(&first.id), 15702).is_err());
    assert!(Tasks::default().get(&first.id).is_err());
    let job = tasks.get(&second.id).unwrap();
    job.stop();
    assert_eq!(done(&job).summary.state, "stopped");
    assert!(tasks.get(&first.id).unwrap().busy());
    assert_eq!(tasks.list().len(), 2);
    tasks.shutdown();
    assert!(!tasks.busy());
}

#[test]
fn agent_workspaces_never_copy_an_unversioned_game() {
    use bevy_harness_core::branches;
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("game");
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='game'\nversion='0.1.0'\n[workspace]\n",
    )
    .unwrap();
    fs::write(root.join("src/main.rs"), "fn main(){}").unwrap();
    let game = Project::load(&root, None).unwrap();
    assert!(branches::workspace_base(&game).is_err());
    for result in [
        branches::create(&game, "alpha"),
        branches::from_checkpoint(&game, "alpha", "missing"),
    ] {
        assert!(result.err().unwrap().to_string().contains("Lore"));
        assert!(!root.with_file_name("game-agent-alpha").exists());
    }
    assert!(!root.join(".lore").exists());
    assert!(!root.join(".loreignore").exists());
    assert!(branches::list(&game).unwrap().is_empty());
    assert!(branches::create(&game, "../escape").is_err());
    let _lock = branches::edit_lease(&game.root).unwrap();
    assert!(branches::edit_lease(&game.root).is_err());
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_workspaces_are_exclusive_and_preserve_local_changes() {
    use bevy_harness_core::branches;
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("game");
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("target")).unwrap();
    fs::write(root.join(".hidden"), "private").unwrap();
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='game'\nversion='0.1.0'\nedition='2024'\n",
    )
    .unwrap();
    fs::write(root.join("src/main.rs"), "fn main(){}").unwrap();
    let base = Project::load(&root, None).unwrap();
    bevy_harness_core::lore::initialize_game(&root).unwrap();
    let a = branches::create(&base, "alpha").unwrap();
    let b = branches::create(&base, "beta").unwrap();
    assert!(branches::create(&base, "alpha").is_err());
    assert!(branches::create(&base, "../escape").is_err());
    assert!(!a.root.join(".hidden").exists() && !a.root.join("target").exists());
    let _owner = branches::edit_lease(&a.root).unwrap();
    assert!(branches::edit_lease(&a.root).is_err());
    let _independent = branches::edit_lease(&b.root).unwrap();
    fs::write(a.root.join("src/main.rs"), "fn main(){ /* alpha */ }").unwrap();
    for dir in [root, b.root] {
        assert_eq!(
            fs::read_to_string(dir.join("src/main.rs")).unwrap(),
            "fn main(){}"
        );
    }
    assert_eq!(branches::list(&base).unwrap().len(), 2);
}

#[test]
fn cargo_lifecycle_logs_timeout_and_archive() {
    let (_tmp, p) = workspace();
    let r = Runner::default();
    for mode in ["check", "test"] {
        r.start(&p, spec(mode, &[]), "test").unwrap();
        let report = done(&r);
        assert_eq!(report.summary.state, "success");
        if mode == "test" {
            assert!(report.lines.iter().any(|l| l.text.contains("1 passed")))
        }
    }
    let literal = "spaces ; $HOME && text";
    r.start(&p, spec("run", &[literal]), "test").unwrap();
    let report = done(&r);
    assert!(
        report
            .lines
            .iter()
            .any(|l| l.text == format!("value={literal}"))
    );
    assert!(
        r.poll(report.lines.back().unwrap().n)
            .unwrap()
            .lines
            .is_empty()
    );
    r.start(&p, spec("run", &["fail"]), "test").unwrap();
    let failed = done(&r);
    assert_eq!(failed.summary.state, "failed");
    assert_ne!(failed.summary.code, Some(0));
    let mut slow = spec("run", &["wait"]);
    slow.timeout = Some(1);
    r.start(&p, slow, "test").unwrap();
    assert!(r.start(&p, spec("run", &[]), "test").is_err());
    assert_eq!(done(&r).summary.state, "timeout");
    r.start(&p, spec("run", &["wait"]), "test").unwrap();
    r.shutdown();
    let stopped = done(&r);
    assert_eq!(stopped.summary.state, "stopped");
    assert_eq!(
        read_report(&p.root, &stopped.summary.id)
            .unwrap()
            .summary
            .state,
        "stopped"
    );
    assert_eq!(history(&p.root).unwrap().len(), 6);
}

#[test]
fn frame_exit_needs_evidence_and_temp_file_is_removed() {
    let (_tmp, p) = workspace();
    let r = Runner::default();
    r.start(&p, spec("frame", &["verify"]), "test").unwrap();
    let report = done(&r);
    assert_eq!(report.summary.state, "success");
    let path = report
        .lines
        .iter()
        .find_map(|l| l.text.strip_prefix("config="))
        .unwrap();
    assert!(!std::path::Path::new(path).exists());
    r.start(&p, spec("frame", &[]), "test").unwrap();
    assert_eq!(done(&r).summary.state, "unverified");
}

#[test]
fn art_requires_edit_and_computer_requires_a_separate_grant() {
    let (tmp, project) = workspace();
    let key = "probe/bin/probe";
    assert!(Studio::new(&project, "unknown", true).is_err());
    let mut server = Server {
        art: Some(Studio::new(&project, key, true).unwrap()),
        project,
        runner: Default::default(),
        port: 15702,
        control: true,
        agent_edit: Some(false),
        documents: Default::default(),
        lore: None,
    };
    let list = |s: &mut Server| {
        let msg = s.handle(json!({"id":1, "method":"tools/list"})).unwrap();
        msg["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    let denied = |s: &mut Server, name, args: Value| {
        let msg = s
            .handle(json!({"id":2,"method":"tools/call","params":{"name":name,"arguments":args}}))
            .unwrap();
        assert_eq!(msg["result"]["isError"], true);
    };
    let draft = json!({"name":"tree", "format":"draft","objects":[{"shape":"ico"}]});
    let names = list(&mut server);
    for name in ["bevy_blender", "bevy_computer", "bevy_texture"] {
        assert!(!names.iter().any(|n| n == name));
        denied(&mut server, name, json!({}));
    }
    server.agent_edit = Some(true);
    assert!(list(&mut server).iter().any(|n| n == "bevy_computer"));
    denied(&mut server, "bevy_computer", json!({"action":"screenshot"}));
    server.art = Some(Studio::new(&server.project, key, false).unwrap());
    let names = list(&mut server);
    assert!(names.iter().any(|n| n == "bevy_blender"));
    assert!(names.iter().any(|n| n == "bevy_texture"));
    assert!(!names.iter().any(|n| n == "bevy_computer"));
    denied(&mut server, "bevy_blender", draft);
    denied(
        &mut server,
        "bevy_texture",
        json!({"name":"tree","source":"x.png","width":4096,"height":1}),
    );
    server.art = None;
    assert!(!list(&mut server).iter().any(|n| n == "bevy_blender"));
    assert!(!tmp.path().join("assets").exists());
}

#[test]
fn document_sidebar_exposes_only_its_file_permissions() {
    let (tmp, project) = workspace();
    let mut server = Server {
        project,
        runner: Default::default(),
        port: 15702,
        control: false,
        agent_edit: Some(false),
        documents: Default::default(),
        lore: None,
        art: None,
    };
    server.documents.only = true;
    for edit in [false, true] {
        server.agent_edit = Some(edit);
        let msg = server
            .handle(json!({"id":1,"method":"tools/list"}))
            .unwrap();
        let names = msg["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert!(names.contains(&"bevy_read") && names.contains(&"bevy_files"));
        assert_eq!(names.contains(&"bevy_edit"), edit);
        assert!(!names.contains(&"bevy_start"));
        assert!(!names.contains(&"bevy_atom"));
        assert!(!names.contains(&"bevy_scene"));
        assert!(!names.contains(&"bevy_brp"));
        assert!(!names.contains(&"bevy_lore") && !names.contains(&"bevy_checkpoint"));
        for (name, args) in [
            ("bevy_atom", json!({"target":"probe/bin/probe"})),
            ("bevy_lore", json!({})),
            ("bevy_checkpoint", json!({"paths":["denied.rs"]})),
            ("bevy_scene", json!({"view":"state"})),
            ("bevy_brp", json!({"method":"world.list_resources"})),
            (
                "bevy_start",
                json!({"target":"probe/bin/probe","mode":"check"}),
            ),
            (
                "bevy_edit",
                json!({"path":"denied.rs","before":"","after":"test"}),
            ),
            (
                "bevy_edit",
                json!({"path":"denied.md","before":"","after":"test"}),
            ),
        ] {
            if edit && args["path"] == "denied.md" {
                continue;
            }
            let reply = server
                .handle(
                    json!({"id":2,"method":"tools/call","params":{"name":name,"arguments":args}}),
                )
                .unwrap();
            assert_eq!(reply["result"]["isError"], true);
        }
    }
    assert!(!tmp.path().join("denied.rs").exists());
    assert!(!tmp.path().join("denied.md").exists());
}

#[test]
fn atom_preview_is_read_only_and_validates_its_target_and_plugin() {
    let (tmp, project) = workspace();
    let root = tmp.path();
    let manifest = fs::read(root.join("Cargo.toml")).unwrap();
    let main = fs::read(root.join("src/main.rs")).unwrap();
    let mut server = Server {
        project,
        runner: Default::default(),
        port: 15702,
        control: false,
        agent_edit: None,
        documents: Default::default(),
        lore: None,
        art: None,
    };
    let target = "probe/bin/probe";
    let call = |server: &mut Server, args: Value| {
        let msg = server
            .handle(json!({"id":1,"method":"tools/call","params":{
                "name":"bevy_atom","arguments":args
            }}))
            .unwrap();
        let result = &msg["result"];
        (result["isError"] == false).then(|| {
            serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap()
        })
    };
    for edit in [None, Some(false), Some(true)] {
        server.agent_edit = edit;
        let preview = call(&mut server, json!({"target":target})).unwrap();
        assert_eq!(preview["target"], target);
        let plugins = preview["plugins"].as_object().unwrap();
        assert_eq!(plugins.len(), 3);
        for id in ["ability", "data", "terrain"] {
            let status = &plugins[id];
            assert!(status["state"].is_string() && status["message"].is_string());
            assert!(status["automatic"].is_boolean());
            assert!(status.get("source").is_none());
            let one = call(&mut server, json!({"target":target,"plugin":id})).unwrap();
            assert_eq!(one["plugins"], json!({(id):status}));
        }
        for args in [
            json!({}),
            json!({"target":"unknown"}),
            json!({"target":target,"plugin":"other"}),
            json!({"target":target,"plugin":null}),
            json!({"target":target,"install":true}),
            json!({"target":target,"source":"../elsewhere"}),
        ] {
            assert!(call(&mut server, args).is_none());
        }
    }
    assert_eq!(fs::read(root.join("Cargo.toml")).unwrap(), manifest);
    assert_eq!(fs::read(root.join("src/main.rs")).unwrap(), main);
    assert!(!root.join("plugins").exists());
    assert!(!root.join("assets").exists());
}

#[test]
fn mcp_session_scopes_tools_and_can_refresh() {
    let (tmp, p) = workspace();
    let mut server = Server {
        project: p,
        runner: Default::default(),
        port: 15702,
        control: false,
        agent_edit: None,
        documents: Default::default(),
        lore: None,
        art: None,
    };
    assert!(
        server
            .handle(json!({"method":"notifications/initialized"}))
            .is_none()
    );
    let mut call = |name: &str, args: Value| {
        let msg=server.handle(json!({"jsonrpc":"2.0","id":"id","method":"tools/call","params":{"name":name,"arguments":args}})).unwrap();
        assert_eq!(msg["id"], "id");
        msg["result"].clone()
    };
    assert_eq!(
        call("bevy_brp", json!({"method":"input.key"}))["isError"],
        true
    );
    assert_eq!(
        call("bevy_source", json!({"target":"unknown"}))["isError"],
        true
    );
    assert_eq!(call("bevy_lore", json!({}))["isError"], true);
    assert_eq!(
        call("bevy_checkpoint", json!({"paths":["src/main.rs"]}))["isError"],
        true
    );
    fs::write(tmp.path().join("examples/new.rs"), "fn main() {}").unwrap();
    let result = call(
        "bevy_project",
        json!({"refresh":true,"search":"example/new"}),
    );
    let body: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["total"], 1);
    assert!(brp::request(15702, "world.remove_resources", None, true).is_err());
}

#[test]
fn scene_writes_require_control_independently_of_file_editing() {
    let (_tmp, project) = workspace();
    let mut server = Server {
        project,
        runner: Default::default(),
        port: 15702,
        control: false,
        agent_edit: Some(true),
        documents: Default::default(),
        lore: None,
        art: None,
    };
    let writes = [
        "world.mutate_components",
        "world.spawn_entity",
        "world.despawn_entity",
    ];
    for control in [false, true, false] {
        server.control = control;
        server.agent_edit = Some(!control);
        let list = server
            .handle(json!({"id":1,"method":"tools/list"}))
            .unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "bevy_scene"));
        let brp = tools.iter().find(|t| t["name"] == "bevy_brp").unwrap();
        let methods = brp["inputSchema"]["properties"]["method"]["enum"]
            .as_array()
            .unwrap();
        for method in writes {
            assert_eq!(methods.contains(&json!(method)), control);
            if !control {
                let reply = server
                    .handle(json!({"id":2,"method":"tools/call","params":{
                        "name":"bevy_brp","arguments":{"method":method,"params":{}}
                    }}))
                    .unwrap();
                assert_eq!(reply["result"]["isError"], true);
                assert!(
                    reply["result"]["content"][0]["text"]
                        .as_str()
                        .unwrap()
                        .contains("未授权")
                );
            }
        }
    }
}
