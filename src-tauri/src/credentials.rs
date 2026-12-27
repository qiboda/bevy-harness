use crate::{Response, background};
use anyhow::{Result, ensure};

// Only this application-specific target is reachable from IPC. Never send
// the stored secret back to the WebView, even to populate a password field.
const TARGET: &str = "dev.bevyharness.desktop/DeepSeek";

fn checked(key: &str) -> Result<&str> {
    let key = key.trim();
    ensure!(
        !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_graphic()),
        "请输入有效的 DeepSeek API Key，密钥中不能有空格或换行"
    );
    Ok(key)
}

pub fn resolve_key(temporary: &str) -> Result<String> {
    resolve_for(TARGET, temporary)
}

fn resolve_for(name: &str, temporary: &str) -> Result<String> {
    if !temporary.trim().is_empty() {
        return Ok(checked(temporary)?.to_owned());
    }
    // An empty key lets the bridge use BEVY_HARNESS_API_KEY as before.
    Ok(vault::read(name)?.unwrap_or_default())
}

#[tauri::command]
pub async fn deepseek_key_saved() -> Response<bool> {
    background(|| Ok(vault::read(TARGET)?.is_some())).await
}

#[tauri::command]
pub async fn save_deepseek_key(api_key: String) -> Response<()> {
    background(move || vault::write(TARGET, checked(&api_key)?)).await
}

#[tauri::command]
pub async fn delete_deepseek_key() -> Response<()> {
    background(|| vault::delete(TARGET)).await
}

#[cfg(windows)]
mod vault {
    use anyhow::{Context, Result, ensure};
    use std::{io, ptr, slice, str};
    use windows_sys::Win32::{
        Foundation::ERROR_NOT_FOUND,
        Security::Credentials::{
            CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            CREDENTIALW, CredDeleteW, CredFree, CredReadW, CredWriteW,
        },
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    pub fn write(name: &str, key: &str) -> Result<()> {
        ensure!(
            key.len() <= CRED_MAX_CREDENTIAL_BLOB_SIZE as usize,
            "API Key 过长"
        );
        let mut target = wide(name);
        let mut user = wide("DeepSeek");
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            UserName: user.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            CredentialBlobSize: key.len() as u32,
            CredentialBlob: key.as_ptr().cast_mut(),
            ..Default::default()
        };
        // SAFETY: CredWriteW only reads these buffers, all alive for this call.
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err(io::Error::last_os_error()).context("无法将密钥保存到 Windows 凭据管理器");
        }
        Ok(())
    }

    pub fn read(name: &str) -> Result<Option<String>> {
        let mut raw = ptr::null_mut();
        // SAFETY: NUL-terminated target, valid out-pointer. A successful call
        // owns one allocation containing both the record and its blob.
        if unsafe { CredReadW(wide(name).as_ptr(), CRED_TYPE_GENERIC, 0, &mut raw) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NOT_FOUND as i32) {
                return Ok(None);
            }
            return Err(err).context("无法读取 Windows 凭据，可直接输入临时密钥");
        }
        // SAFETY: copy the generic credential's UTF-8 bytes before freeing
        // the Windows allocation. Do not expose decoding errors or blob data.
        let value = unsafe {
            let record = &*raw;
            let size = record.CredentialBlobSize as usize;
            let key = if size == 0 || record.CredentialBlob.is_null() {
                None
            } else {
                str::from_utf8(slice::from_raw_parts(record.CredentialBlob, size))
                    .ok()
                    .and_then(|key| super::checked(key).ok())
                    .map(str::to_owned)
            };
            CredFree(raw.cast());
            key
        };
        Ok(Some(value.context("已保存的密钥无效，请更新或删除")?))
    }

    pub fn delete(name: &str) -> Result<()> {
        // SAFETY: the target is NUL-terminated and valid through this call.
        if unsafe { CredDeleteW(wide(name).as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(ERROR_NOT_FOUND as i32) {
                return Err(err).context("无法从 Windows 凭据管理器删除密钥");
            }
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod vault {
    use anyhow::{Result, bail};
    pub fn read(_: &str) -> Result<Option<String>> {
        Ok(None)
    }
    pub fn write(_: &str, _: &str) -> Result<()> {
        bail!("当前仅支持在 Windows 保存密钥")
    }
    pub fn delete(_: &str) -> Result<()> {
        bail!("当前仅支持在 Windows 删除密钥")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_without_echoing_the_key() {
        assert!(checked("  ").is_err());
        assert!(checked("bad\nkey").is_err());
        assert!(
            !checked("secret value")
                .unwrap_err()
                .to_string()
                .contains("secret")
        );
        assert_eq!(resolve_key("  temporary-key  ").unwrap(), "temporary-key");
    }

    #[cfg(windows)]
    #[test]
    fn windows_key_survives_restart() -> Result<()> {
        use std::{env, process};
        // Only exercise a separate test target using synthetic values.
        let parent = env::var("HARNESS_TEST_WRITER_PID")
            .ok()
            .and_then(|s| s.parse::<u32>().ok());
        let name = format!("{TARGET}/test-{}", parent.unwrap_or_else(process::id));
        if parent.is_some() {
            assert_eq!(resolve_for(&name, "")?, "test-new");
            return Ok(());
        }
        assert!(vault::read(&name)?.is_none());
        struct Cleanup<'a>(&'a str);
        impl Drop for Cleanup<'_> {
            fn drop(&mut self) {
                let _ = vault::delete(self.0);
            }
        }
        let _cleanup = Cleanup(&name);
        vault::write(&name, "test-initial")?;
        assert_eq!(resolve_for(&name, "test-override")?, "test-override");
        assert_eq!(resolve_for(&name, "")?, "test-initial");
        vault::write(&name, "test-new")?;
        let child = process::Command::new(env::current_exe()?)
            .args([
                "--exact",
                "credentials::tests::windows_key_survives_restart",
            ])
            .env("HARNESS_TEST_WRITER_PID", process::id().to_string())
            .status()?;
        assert!(child.success());
        vault::delete(&name)?;
        assert_eq!(resolve_for(&name, "")?, "");
        Ok(())
    }
}
