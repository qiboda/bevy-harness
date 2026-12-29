//! Only a location returned by the language server can grant access to an
//! external Rust file. A file key received from the WebView is never a URI.
use crate::{
    project::{Project, Toolchain, command},
    source,
};
use anyhow::{Context, Result, bail, ensure};
use command_group::CommandGroup;
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

pub(super) fn redirect_lock(rust: &str) -> bool {
    let mut parts = rust
        .split('.')
        .map(|s| s.parse::<u32>().unwrap_or_default());
    (
        parts.next().unwrap_or_default(),
        parts.next().unwrap_or_default(),
    ) >= (1, 97)
}

// Reject network paths, alternate streams, aliases and redirections before
// turning a server path into a workspace-relative name.
fn disk_path(path: &Path) -> Result<&Path> {
    let path = dunce::simplified(path);
    ensure!(path.is_absolute(), "需要本机绝对路径");
    #[cfg(windows)]
    ensure!(
        matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))),
        "仅支持本机磁盘的源码"
    );
    Ok(path)
}

fn local(path: &Path) -> Result<PathBuf> {
    let path = disk_path(path)?;
    for part in path.components() {
        ensure!(
            !matches!(part, Component::ParentDir),
            "路径不能包含上级目录"
        );
        if let Component::Normal(name) = part {
            let name = name.to_string_lossy();
            ensure!(
                !name.contains(':') && !name.ends_with(['.', ' ']),
                "路径无效"
            );
        }
    }
    let real = dunce::canonicalize(path)?;
    #[cfg(windows)]
    let same = real
        .as_os_str()
        .eq_ignore_ascii_case(path.components().collect::<PathBuf>().as_os_str());
    #[cfg(not(windows))]
    let same = real == path;
    ensure!(same, "源码路径不能使用链接或别名");
    Ok(real)
}

fn ordinary(path: &Path) -> Result<()> {
    let meta = path.symlink_metadata()?;
    ensure!(!meta.is_symlink(), "禁止符号链接");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(meta.file_attributes() & 0x400 == 0, "禁止重解析点");
    }
    Ok(())
}

// Newly created games can lack a lockfile. The dependency's own resolution
// helps Cargo use its cached versions without rewriting the game or engine.
fn engine_seed(root: &Path) -> Option<PathBuf> {
    let manifest = |dir: &Path| {
        let text = source::read(dir, "Cargo.toml").ok()?;
        toml::from_str::<toml::Table>(&text).ok()
    };
    let game = manifest(root)?;
    let dep = game.get("dependencies")?.get("bevy")?;
    let dep = if dep.get("workspace").and_then(toml::Value::as_bool) == Some(true) {
        game.get("workspace")?.get("dependencies")?.get("bevy")?
    } else {
        dep
    };
    let path = dep.get("path")?.as_str()?;
    let mut engine = PathBuf::new();
    for part in disk_path(&root.join(path)).ok()?.components() {
        if part == Component::ParentDir {
            local(&engine).ok()?;
            engine.pop().then_some(())?;
        } else {
            engine.push(part);
        }
    }
    let engine = local(&engine).ok()?;
    let bevy = manifest(&engine)?;
    if bevy.get("package")?.get("name")?.as_str()? != "bevy"
        || bevy.get("features")?.get("bevy_harness").is_none()
        || !local(&engine.join(".git")).ok()?.is_dir()
        || !local(&engine.join("crates/bevy_ecs/Cargo.toml"))
            .ok()?
            .is_file()
    {
        return None;
    }
    Some(engine.join("Cargo.lock"))
}

pub(super) fn lockfile(root: &Path) -> Result<TempDir> {
    let dir = tempfile::tempdir()?;
    let root = local(root)?;
    let mut seed = root.join("Cargo.lock");
    if seed.symlink_metadata().is_err() {
        let Some(engine) = engine_seed(&root) else {
            return Ok(dir);
        };
        seed = engine;
    }
    if seed.try_exists()? {
        let seed = local(&seed)?;
        for parent in seed.ancestors() {
            ordinary(parent)?;
        }
        ensure!(
            seed.is_file() && seed.metadata()?.len() <= 16 * 1024 * 1024,
            "无效的 Cargo.lock"
        );
        fs::write(dir.path().join("Cargo.lock"), fs::read(seed)?)?;
    }
    Ok(dir)
}

fn output(cmd: &mut Command) -> Result<Vec<u8>> {
    const LIMIT: u64 = 48 * 1024 * 1024;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut group = cmd.group();
    #[cfg(windows)]
    group.creation_flags(0x08000000);
    let mut child = group.kill_on_drop(true).spawn()?;
    let stdout = child.inner().stdout.take().context("未取得工具输出")?;
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        stdout.take(LIMIT + 1).read_to_end(&mut data).map(|_| data)
    });
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait()?
            && reader.is_finished()
        {
            ensure!(status.success(), "无法获取本机 Rust 依赖信息");
            break;
        }
        if start.elapsed() >= Duration::from_secs(12) {
            let _ = child.kill();
            let _ = child.inner().wait();
            bail!("获取 Rust 依赖信息超时")
        }
        thread::sleep(Duration::from_millis(15));
    }
    let data = reader
        .join()
        .map_err(|_| anyhow::anyhow!("读取 Rust 依赖信息失败"))??;
    ensure!(data.len() as u64 <= LIMIT, "Rust 依赖信息过大");
    Ok(data)
}

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    manifest_path: PathBuf,
    targets: Vec<Target>,
}

#[derive(Deserialize)]
struct Target {
    src_path: PathBuf,
}

impl Package {
    // Never extrapolate a broad allowed directory from a target path outside
    // its manifest directory, or a single lib.rs at a package root.
    fn contains(&self, path: &Path) -> bool {
        let Some(root) = self.manifest_path.parent() else {
            return false;
        };
        path.starts_with(root)
            && self.targets.iter().any(|target| {
                let Some(dir) = target.src_path.parent() else {
                    return false;
                };
                target.src_path == path
                    || (dir != root && dir.starts_with(root) && path.starts_with(dir))
            })
    }
}

pub(super) struct Sources {
    root: PathBuf,
    toolchain: Toolchain,
    redirect: bool,
    compiler: Option<(String, PathBuf)>,
    packages: Option<Vec<Package>>,
    features: Vec<String>,
    granted: HashMap<String, (PathBuf, String)>,
}

impl Sources {
    pub(super) fn new(project: &Project) -> Result<Self> {
        Ok(Self {
            root: local(&project.root)?,
            toolchain: project.toolchain,
            redirect: redirect_lock(&project.rust),
            compiler: None,
            packages: None,
            features: vec![],
            granted: HashMap::new(),
        })
    }

    pub(super) fn set_features(&mut self, features: &[String]) {
        if self.features != features || self.packages.as_ref().is_some_and(Vec::is_empty) {
            self.packages = None;
            self.features = features.to_vec();
        }
    }

    fn dependency(&mut self, path: &Path) -> Result<(String, PathBuf)> {
        if self.compiler.is_none() {
            let mut cmd = command("rustc", &self.root);
            super::isolate(&mut cmd);
            let info = output(cmd.args(self.toolchain.flag()).args([
                "--print",
                "host-tuple",
                "--print",
                "sysroot",
            ]))?;
            let mut lines = std::str::from_utf8(&info)?.lines();
            let host = lines.next().context("无法确定 Rust 编译目标")?.to_owned();
            let sysroot = lines.next().context("找不到 Rust 工具链目录")?;
            self.compiler = Some((
                host,
                Path::new(sysroot).join("lib/rustlib/src/rust/library"),
            ));
        }
        let (host, library) = self.compiler.as_ref().unwrap();
        if path.starts_with(library) {
            return Ok(("rust".into(), library.clone()));
        }
        if self.packages.is_none() {
            // Cache a failed metadata lookup only until the next navigation request.
            self.packages = Some(vec![]);
            let mut cargo = command("cargo", &self.root);
            super::isolate(&mut cargo);
            cargo.args(self.toolchain.flag()).args([
                "metadata",
                "--format-version",
                "1",
                "--offline",
                "--filter-platform",
                host,
            ]);
            let lock;
            if !self.features.is_empty() {
                cargo.arg("--features").arg(self.features.join(","));
            }
            if self.redirect {
                lock = lockfile(&self.root)?;
                cargo.env(
                    "CARGO_RESOLVER_LOCKFILE_PATH",
                    lock.path().join("Cargo.lock"),
                );
            } else {
                cargo.arg("--locked");
            }
            let metadata: Metadata = serde_json::from_slice(&output(&mut cargo)?)?;
            self.packages = Some(metadata.packages);
        }
        let package = self
            .packages
            .as_ref()
            .unwrap()
            .iter()
            .find(|package| package.contains(path))
            .context("跳转位置不在当前项目的依赖源码内")?;
        Ok((
            package.name.clone(),
            package.manifest_path.parent().unwrap().to_owned(),
        ))
    }

    pub(super) fn locate(&mut self, absolute: &Path) -> Result<(String, String)> {
        let path = local(absolute)?;
        ensure!(
            path.extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("rs")),
            "只能跳转到 Rust 源码"
        );
        if let Ok(rel) = path.strip_prefix(&self.root)
            && !rel.starts_with(".bevy-harness/bevy")
        {
            let key = relative(rel)?;
            let text = source::read(&self.root, &key)?;
            return Ok((key, text));
        }
        let (name, base) = self.dependency(&path)?;
        let rel = relative(path.strip_prefix(&base)?)?;
        let text = source::read(&base, &rel)?;
        let mut id = DefaultHasher::new();
        base.hash(&mut id);
        let key = format!(":dep/{:016x}/{name}/{rel}", id.finish());
        self.granted.insert(key.clone(), (base, rel));
        Ok((key, text))
    }

    pub(super) fn read(&self, key: &str) -> Result<(PathBuf, String)> {
        let (base, path) = if key.starts_with(":dep/") {
            let (base, rel) = self
                .granted
                .get(key)
                .context("依赖位置已失效，请重新跳转")?;
            (base, rel.as_str())
        } else {
            (&self.root, key)
        };
        local(base)?;
        let content = source::read(base, path)?;
        Ok((base.join(path), content))
    }
}

fn relative(path: &Path) -> Result<String> {
    Ok(path
        .to_str()
        .context("无法显示非 UTF-8 路径")?
        .replace(std::path::MAIN_SEPARATOR, "/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(dir: &Path) -> Result<Project> {
        fs::create_dir_all(dir.join("src"))?;
        fs::write(
            dir.join("Cargo.toml"),
            "[package]\nname='game'\nversion='0.1.0'\n[workspace]\n[dependencies]\nhelper={path='../helper'}\n",
        )?;
        fs::write(dir.join("src/main.rs"), "fn main() {}")?;
        let dep = dir.parent().unwrap().join("helper");
        fs::create_dir_all(dep.join("src"))?;
        fs::write(
            dep.join("Cargo.toml"),
            "[package]\nname='helper'\nversion='0.1.0'\n",
        )?;
        fs::write(dep.join("src/lib.rs"), "pub fn help() {}")?;
        Project::load(dir, None)
    }

    #[test]
    fn grants_only_known_rust_files_and_rechecks_each_read() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("游戏");
        let project = game(&dir)?;
        let mut sources = Sources::new(&project)?;
        let entry = dir.join("src/main.rs");
        assert_eq!(sources.locate(&entry)?.0, "src/main.rs");
        assert_eq!(sources.read("src/main.rs")?.0, entry);
        assert!(sources.locate(&dir.join("Cargo.toml")).is_err());
        assert!(sources.read("../helper/src/lib.rs").is_err());
        assert!(sources.read(":dep/abc/helper/src/lib.rs").is_err());
        assert!(sources.locate(Path::new("src/main.rs")).is_err());
        if !redirect_lock(&project.rust) {
            return Ok(());
        }

        let dep = temp.path().join("helper");
        let target = dep.join("src/lib.rs");
        let (key, contents) = sources.locate(&target)?;
        assert_eq!(contents, "pub fn help() {}");
        assert!(key.starts_with(":dep/") && key.ends_with("/helper/src/lib.rs"));
        assert_eq!(sources.locate(&target)?.0, key);
        assert_eq!(sources.read(&key)?.1, "pub fn help() {}");
        for path in [
            "src/nested.rs",
            "src/.hidden.rs",
            "src/secrets.rs",
            "unrelated.rs",
        ] {
            let file = dep.join(path);
            fs::write(&file, "")?;
            assert!(sources.read(&key.replace("src/lib.rs", path)).is_err());
            if path != "src/nested.rs" {
                assert!(sources.locate(&file).is_err());
            }
        }
        assert!(Sources::new(&project)?.read(&key).is_err());
        fs::remove_file(&target)?;
        assert!(sources.read(&key).is_err());
        assert!(!dir.join("Cargo.lock").exists());
        assert!(!dep.join("Cargo.lock").exists());
        Ok(())
    }

    #[test]
    fn redirected_lock_is_private_and_uses_the_actual_bevy_dependency() -> Result<()> {
        assert!(redirect_lock("1.97.0"));
        assert!(redirect_lock("1.101.0-nightly"));
        assert!(!redirect_lock("1.96.0"));
        assert!(!redirect_lock(""));
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("demo");
        let engine = temp.path().join("bevy");
        fs::create_dir_all(&root)?;
        fs::create_dir_all(engine.join("crates/bevy_ecs"))?;
        fs::write(
            root.join("Cargo.toml"),
            "[dependencies]\nbevy={path='../bevy'}\n",
        )?;
        fs::write(
            engine.join("Cargo.toml"),
            "[package]\nname='bevy'\n[features]\nbevy_harness=[]\n",
        )?;
        fs::write(engine.join("crates/bevy_ecs/Cargo.toml"), "")?;
        fs::write(engine.join("Cargo.lock"), "engine")?;
        assert!(!lockfile(&root)?.path().join("Cargo.lock").exists());
        fs::create_dir(engine.join(".git"))?;
        assert_eq!(
            fs::read_to_string(lockfile(&root)?.path().join("Cargo.lock"))?,
            "engine"
        );
        assert!(!root.join("Cargo.lock").exists());
        fs::write(root.join("Cargo.lock"), "game")?;
        let scratch = lockfile(&root)?;
        let redirected = scratch.path().join("Cargo.lock");
        assert_eq!(fs::read_to_string(&redirected)?, "game");
        fs::write(redirected, "isolated")?;
        assert_eq!(fs::read_to_string(root.join("Cargo.lock"))?, "game");
        assert_eq!(fs::read_to_string(engine.join("Cargo.lock"))?, "engine");
        Ok(())
    }
}
