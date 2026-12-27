use bevy_harness_core::{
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
        "[package]\nname='bevy'\nversion='0.1.0'\nedition='2024'\n[features]\nbevy_harness=[]\n",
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
    assert!(
        !spec("check", &[])
            .preview(&p)
            .unwrap()
            .contains("bevy_harness")
    );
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
fn mcp_session_scopes_tools_and_can_refresh() {
    let (tmp, p) = workspace();
    let mut server = Server {
        project: p,
        runner: Runner::default(),
        port: 15702,
        control: false,
        agent_edit: None,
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
    fs::write(tmp.path().join("examples/new.rs"), "fn main() {}").unwrap();
    let result = call(
        "bevy_project",
        json!({"refresh":true,"search":"example/new"}),
    );
    let body: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["total"], 1);
    assert!(brp::request(15702, "world.despawn_entity", None, true).is_err());
}
