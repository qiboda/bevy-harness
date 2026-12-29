use crate::{Desktop, Response, background};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
#[cfg(windows)]
use std::{env, path::PathBuf};
use std::{
    path::Path,
    process::{Command, Stdio},
};
use tauri::State;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderTool {
    VsCode,
    Explorer,
}

#[tauri::command]
pub async fn open_project_folder(
    state: State<'_, Desktop>,
    tool: FolderTool,
    lane: Option<String>,
) -> Response<()> {
    let project = state.scope(lane.as_deref())?;
    background(move || {
        let mut cmd = folder_command(&project, tool)?;
        let error = match tool {
            FolderTool::VsCode => "无法启动 VS Code，请检查安装",
            FolderTool::Explorer => "无法启动文件资源管理器",
        };
        // Windows launches the GUI itself. Only wait for the Unix launcher.
        #[cfg(windows)]
        cmd.spawn().context(error)?;
        #[cfg(not(windows))]
        ensure!(cmd.status().context(error)?.success(), "{error}");
        Ok(())
    })
    .await
}

fn folder_command(root: &Path, tool: FolderTool) -> Result<Command> {
    ensure!(
        root.is_absolute() && root.is_dir(),
        "项目目录不存在或无法访问 · {}",
        root.display()
    );
    let mut cmd = launcher(tool)?;
    cmd.arg(root)
        .env_remove("BEVY_HARNESS_API_KEY")
        .env_remove("DEEPSEEK_API_KEY")
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

#[cfg(windows)]
fn launcher(tool: FolderTool) -> Result<Command> {
    let exe = match tool {
        FolderTool::Explorer => {
            let windows = env::var_os("SystemRoot").context("无法定位 Windows 目录")?;
            PathBuf::from(windows).join("explorer.exe")
        }
        FolderTool::VsCode => vscode_exe().context(
            "未找到 VS Code，请安装 Visual Studio Code 或将其 bin 目录加入 PATH 后重启工作台",
        )?,
    };
    Ok(Command::new(exe))
}

#[cfg(windows)]
fn vscode_exe() -> Option<PathBuf> {
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
    };

    let registered = [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        .into_iter()
        .filter_map(|hive| {
            let key = RegKey::predef(hive)
                .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\App Paths\Code.exe")
                .ok()?;
            key.get_value::<std::ffi::OsString, _>("")
                .ok()
                .map(PathBuf::from)
        });
    let defaults = [
        ("LOCALAPPDATA", "Programs/Microsoft VS Code/Code.exe"),
        ("ProgramFiles", "Microsoft VS Code/Code.exe"),
        ("ProgramFiles(x86)", "Microsoft VS Code/Code.exe"),
    ]
    .into_iter()
    .filter_map(|(var, path)| Some(PathBuf::from(env::var_os(var)?).join(path)));
    registered
        .chain(defaults)
        .find(|p| p.is_absolute() && p.ends_with("Code.exe") && p.is_file())
        .or_else(|| env::split_paths(&env::var_os("PATH")?).find_map(vscode_in))
}

#[cfg(windows)]
fn vscode_in(dir: PathBuf) -> Option<PathBuf> {
    if !dir.is_absolute() {
        return None;
    }
    let exe = dir.join("Code.exe");
    if exe.is_file() {
        return Some(exe);
    }
    // VS Code adds bin\code.cmd to PATH. Avoid running a folder name through cmd.exe.
    (dir.ends_with("bin") && dir.join("code.cmd").is_file())
        .then(|| dir.with_file_name("Code.exe"))
        .filter(|p| p.is_file())
}

#[cfg(not(windows))]
fn launcher(tool: FolderTool) -> Result<Command> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if let FolderTool::VsCode = tool {
            cmd.args(["-a", "Visual Studio Code"]);
        }
        Ok(cmd)
    }
    #[cfg(not(target_os = "macos"))]
    Ok(Command::new(match tool {
        FolderTool::VsCode => "code",
        FolderTool::Explorer => "xdg-open",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_accepts_known_folder_tools() {
        for name in ["vscode", "explorer"] {
            assert!(serde_json::from_value::<FolderTool>(name.into()).is_ok());
        }
        assert!(serde_json::from_value::<FolderTool>("other.exe".into()).is_err());
    }

    #[test]
    fn requires_a_directory_and_passes_it_as_one_argument() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("项目 & (demo) %PATH%");
        assert!(folder_command(&root, FolderTool::Explorer).is_err());
        fs::create_dir(&root)?;
        let cmd = folder_command(&root, FolderTool::Explorer)?;
        assert!(cmd.get_args().eq([root.as_os_str()]));
        let file = root.join("Cargo.toml");
        fs::write(&file, "")?;
        assert!(folder_command(&file, FolderTool::VsCode).is_err());
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn resolves_the_executable_without_running_code_cmd() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let bin = tmp.path().join("bin");
        fs::create_dir(&bin)?;
        fs::write(bin.join("code.cmd"), "")?;
        assert!(vscode_in(bin.clone()).is_none());
        let exe = tmp.path().join("Code.exe");
        fs::write(&exe, "")?;
        assert_eq!(vscode_in(bin).as_ref(), Some(&exe));
        assert_eq!(vscode_in(tmp.path().to_owned()), Some(exe));
        Ok(())
    }
}
