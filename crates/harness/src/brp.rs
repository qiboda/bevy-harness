use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::time::Duration;

pub const READ_METHODS: &[&str] = &[
    "app.info",
    "rpc.discover",
    "diagnostics.list",
    "diagnostics.get",
    "world.summarize",
    "world.query",
    "world.inspect",
    "world.inspect_component",
    "world.inspect_component_type",
    "world.list_components",
    "world.get_components",
    "world.list_resources",
    "world.get_resources",
    "world.inspect_resource",
    "registry.schema",
    "registry.component_metadata",
];
pub const CONTROL_METHODS: &[&str] = &[
    "world.mutate_components",
    "input.click",
    "input.key",
    "input.type",
];

pub fn request(port: u16, method: &str, params: Option<Value>, control: bool) -> Result<Value> {
    ensure!(port != 0, "端口无效");
    ensure!(
        READ_METHODS.contains(&method) || (control && CONTROL_METHODS.contains(&method)),
        "未授权的 BRP 操作 {method}"
    );
    let mut req = json!({"jsonrpc":"2.0","id":1,"method":method});
    if let Some(p) = params {
        ensure!(p.is_object(), "params 必须是对象");
        req["params"] = p;
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(6)))
        .build()
        .into();
    let mut response = agent
        .post(format!("http://127.0.0.1:{port}/"))
        .header("Content-Type", "application/json")
        .send(req.to_string())
        .with_context(|| format!("无法连接 127.0.0.1:{port}，请确认应用已启用 RemoteHttpPlugin"))?;
    ensure!(
        response.status().is_success(),
        "BRP HTTP {}",
        response.status()
    );
    let body = response
        .body_mut()
        .with_config()
        .limit(16 * 1024 * 1024)
        .read_to_vec()?;
    let mut value: Value = serde_json::from_slice(&body).context("不是有效的 BRP 响应")?;
    if let Some(error) = value.get("error") {
        bail!(
            "BRP {} • {}",
            error["code"],
            error["message"].as_str().unwrap_or("请求失败")
        )
    }
    ensure!(
        value["id"] == 1 && value.get("result").is_some(),
        "BRP 响应缺少匹配的 id 或 result"
    );
    Ok(value["result"].take())
}
