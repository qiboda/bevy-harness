use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub(crate) fn command(name: &str, dir: &Path) -> Command {
    let mut cmd = Command::new(name);
    cmd.current_dir(dir).env_remove("BEVY_HARNESS_API_KEY");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

#[derive(Clone, Copy, Default, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Toolchain {
    #[default]
    Default,
    Stable,
    Nightly,
}

impl Toolchain {
    pub fn flag(self) -> Option<&'static str> {
        match self {
            Self::Default => None,
            Self::Stable => Some("+stable"),
            Self::Nightly => Some("+nightly"),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub root: PathBuf,
    pub name: String,
    pub version: String,
    pub branch: String,
    pub revision: String,
    pub rust: String,
    pub min_rust: String,
    pub toolchain: Toolchain,
    pub targets: Vec<Target>,
}

#[derive(Debug, Serialize)]
pub struct Target {
    pub key: String,
    pub package: String,
    #[serde(skip)]
    pub(crate) package_dir: PathBuf,
    pub name: String,
    pub kind: String,
    pub category: String,
    pub title: String,
    pub description: String,
    pub path: PathBuf,
    pub required: Vec<String>,
    pub ci: Option<String>,
    pub harness: Option<String>,
    pub visual: Option<String>,
    pub trace: Option<String>,
}

#[derive(Deserialize)]
struct Metadata {
    workspace_root: PathBuf,
    packages: Vec<Package>,
}
#[derive(Deserialize)]
struct Package {
    name: String,
    version: String,
    rust_version: Option<String>,
    manifest_path: PathBuf,
    metadata: Value,
    features: Value,
    dependencies: Vec<Value>,
    targets: Vec<CargoTarget>,
}
#[derive(Deserialize)]
struct CargoTarget {
    name: String,
    kind: Vec<String>,
    src_path: PathBuf,
    #[serde(default, rename = "required-features")]
    required: Vec<String>,
}

fn compiler(dir: &Path, tc: Toolchain) -> String {
    command("rustc", dir)
        .args(tc.flag())
        .arg("-V")
        .output()
        .ok()
        .filter(|r| r.status.success())
        .and_then(|r| String::from_utf8(r.stdout).ok())
        .and_then(|s| s.split_whitespace().nth(1).map(str::to_owned))
        .unwrap_or_default()
}

fn version(v: &str) -> [u32; 3] {
    let mut parts = v.split(['.', '-']).map(|x| x.parse().unwrap_or(0));
    std::array::from_fn(|_| parts.next().unwrap_or(0))
}

impl Project {
    pub fn load(path: &Path, requested: Option<Toolchain>) -> Result<Self> {
        let dir = if path.ends_with("Cargo.toml") {
            path.parent().unwrap_or(Path::new("."))
        } else {
            path
        };
        ensure!(
            dir.join("Cargo.toml").is_file(),
            "目录中没有 Cargo.toml • {}",
            dir.display()
        );
        let dir = std::path::absolute(dir)?;
        let mut toolchain = requested.unwrap_or_default();
        let mut rust = compiler(&dir, toolchain);
        if requested.is_none() && rust.is_empty() {
            let nightly = compiler(&dir, Toolchain::Nightly);
            if !nightly.is_empty() {
                toolchain = Toolchain::Nightly;
                rust = nightly;
            }
        }
        let out = command("cargo", &dir)
            .args(toolchain.flag())
            .args([
                "metadata",
                "--no-deps",
                "--format-version",
                "1",
                "--offline",
            ])
            .output()
            .context("无法启动 cargo")?;
        if !out.status.success() {
            bail!("{}", String::from_utf8_lossy(&out.stderr).trim())
        }
        let mut meta: Metadata = serde_json::from_slice(&out.stdout)?;
        // Keep the selected package first, even inside a virtual workspace.
        meta.packages
            .sort_by_key(|p| p.manifest_path.parent() != Some(dir.as_path()));
        let root = meta.workspace_root;
        let first = meta.packages.first().context("工作区没有 Cargo 包")?;
        let min_rust = first.rust_version.clone().unwrap_or_default();
        if requested.is_none() && version(&rust) < version(&min_rust) {
            let nightly = compiler(&dir, Toolchain::Nightly);
            if version(&nightly) >= version(&min_rust) {
                rust = nightly;
                toolchain = Toolchain::Nightly;
            }
        }
        let git = |args: &[&str]| {
            command("git", &root)
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                .unwrap_or_default()
        };
        let (branch, revision) = if root.join(".lore").is_dir() {
            // A parent Git checkout (for example, the workbench) isn't this game's version.
            crate::lore::scan(&root, false)
                .map(|s| {
                    let revision = if s.revision.trim_matches('0').is_empty() {
                        String::new()
                    } else {
                        s.revision.chars().take(10).collect()
                    };
                    (s.branch, revision)
                })
                .unwrap_or_default()
        } else {
            (
                git(&["branch", "--show-current"]),
                git(&["rev-parse", "--short", "HEAD"]),
            )
        };
        let mut project = Self {
            name: first.name.clone(),
            version: first.version.clone(),
            branch,
            revision,
            rust,
            min_rust,
            toolchain,
            root,
            targets: vec![],
        };
        let mut harness_paths = std::collections::HashMap::new();
        for pkg in meta.packages {
            // --no-deps omits dependency features. Only enable our fork's
            // feature when the selected package or a local dependency declares it.
            let mut feature = |name: &str| {
                if pkg.features.get(name).is_some() {
                    Some(name.to_owned())
                } else {
                    pkg.dependencies
                        .iter()
                        .filter(|d| d["name"] == "bevy")
                        .find_map(|dep| {
                            let path = PathBuf::from(dep["path"].as_str()?).join("Cargo.toml");
                            let manifest = harness_paths.entry(path.clone()).or_insert_with(|| {
                                fs::read_to_string(path)
                                    .ok()
                                    .and_then(|s| toml::from_str::<toml::Table>(&s).ok())
                            });
                            manifest.as_ref()?.get("features")?.get(name)?;
                            Some(format!(
                                "{}/{name}",
                                dep["rename"].as_str().unwrap_or("bevy")
                            ))
                        })
                }
            };
            let harness = feature("bevy_harness");
            let visual = feature("bevy_harness_visual");
            let trace = feature("trace_chrome");
            let ci = if pkg.features.get("bevy_ci_testing").is_some() {
                Some("bevy_ci_testing".into())
            } else {
                pkg.dependencies
                    .iter()
                    .find(|d| d["name"] == "bevy")
                    .map(|d| format!("{}/bevy_ci_testing", d["rename"].as_str().unwrap_or("bevy")))
            };
            for t in pkg.targets {
                let Some(kind) = t
                    .kind
                    .iter()
                    .find(|k| matches!(k.as_str(), "example" | "bin" | "test" | "lib"))
                else {
                    continue;
                };
                let info = &pkg.metadata["example"][&t.name];
                let title = info["name"].as_str().unwrap_or(&t.name).to_string();
                let category = info["category"]
                    .as_str()
                    .unwrap_or(match kind.as_str() {
                        "bin" => "应用程序",
                        "test" => "集成测试",
                        "lib" => "库",
                        "example" => "其他示例",
                        _ => unreachable!(),
                    })
                    .to_string();
                project.targets.push(Target {
                    key: format!("{}/{kind}/{}", pkg.name, t.name),
                    package: pkg.name.clone(),
                    package_dir: pkg.manifest_path.parent().context("缺少包目录")?.to_owned(),
                    title,
                    category,
                    description: info["description"].as_str().unwrap_or_default().to_owned(),
                    name: t.name,
                    kind: kind.clone(),
                    required: t.required,
                    ci: ci.clone(),
                    harness: harness.clone(),
                    visual: visual.clone(),
                    trace: trace.clone(),
                    path: t
                        .src_path
                        .strip_prefix(&project.root)
                        .unwrap_or(&t.src_path)
                        .to_owned(),
                });
            }
        }
        ensure!(
            !project.targets.is_empty(),
            "没有发现可运行或测试的 Cargo 目标"
        );
        Ok(project)
    }

    pub fn target(&self, key: &str) -> Result<&Target> {
        self.targets
            .iter()
            .find(|t| t.key == key)
            .context("目标不存在，请刷新项目")
    }

    pub fn source(&self, key: &str) -> Result<String> {
        let path = self.root.join(&self.target(key)?.path).canonicalize()?;
        ensure!(
            path.starts_with(self.root.canonicalize()?)
                && path.extension().is_some_and(|e| e == "rs"),
            "仅能读取工作区内的 Rust 目标文件"
        );
        ensure!(
            fs::metadata(&path)?.len() <= 1024 * 1024,
            "源文件超过 1 MiB"
        );
        Ok(fs::read_to_string(path)?)
    }
}
