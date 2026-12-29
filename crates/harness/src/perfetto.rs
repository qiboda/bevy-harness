//! Per-run Chrome traces. Only the desktop may retrieve the bytes by archived run id.
use crate::runner::{Summary, archive, read_report};
use anyhow::{Context, Result, ensure};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::{Deserialize, Serialize, de};
use std::{
    fmt, fs,
    io::{Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;

const LIMIT: u64 = 256 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct TraceInfo {
    pub bytes: u64,
    pub events: usize,
    pub partial: bool,
}

// Count timed events without constructing a tree for every span and its arguments.
struct Events;
impl<'de> de::Visitor<'de> for Events {
    type Value = usize;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Chrome Trace 事件数组")
    }

    fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<usize, A::Error> {
        #[derive(Deserialize)]
        struct Event {
            ph: char,
            ts: Option<f64>,
        }
        let mut count = 0;
        while let Some(event) = seq.next_element::<Event>()? {
            if event.ph != 'M' && event.ts.is_some() {
                count += 1;
            }
        }
        Ok(count)
    }
}

fn validate(data: &mut Vec<u8>, limit: usize) -> Result<TraceInfo> {
    let partial = data.len() > limit || !data.trim_ascii_end().ends_with(b"]");
    if partial {
        // tracing-chrome separates events with ",\n". Discard an unfinished final
        // record on forced termination, never guess end times for open spans.
        data.truncate(limit);
        let tail = data.trim_ascii_end();
        let separator = tail.windows(3).rposition(|w| w == b"},\n");
        let last = &tail[separator.map_or(1, |i| i + 3).min(tail.len())..];
        let complete =
            if tail.ends_with(b"}") && serde_json::from_slice::<de::IgnoredAny>(last).is_ok() {
                tail.len()
            } else {
                separator.context("跟踪文件不完整，请让游戏正常退出")? + 1
            };
        data.truncate(complete);
        data.push(b']');
    }
    let mut parser = serde_json::Deserializer::from_slice(data);
    let events = de::Deserializer::deserialize_seq(&mut parser, Events)
        .map_err(|_| anyhow::anyhow!("无效的 Chrome Trace 事件"))?;
    parser.end().context("跟踪文件结尾无效")?;
    ensure!(events > 0, "没有计时事件，请检查 LogPlugin 与日志过滤");
    Ok(TraceInfo {
        bytes: data.len() as u64,
        events,
        partial,
    })
}

pub(crate) fn store(run: &Summary, path: &Path) -> Result<TraceInfo> {
    ensure!(path.symlink_metadata()?.is_file(), "无效的跟踪文件");
    let file = fs::File::open(path)?;
    let mut data = Vec::with_capacity(file.metadata()?.len().min(LIMIT + 1) as usize);
    file.take(LIMIT + 1).read_to_end(&mut data)?;
    ensure!(
        !data.is_empty(),
        "没有采集到数据，请检查游戏是否启用 LogPlugin"
    );
    let info = validate(&mut data, LIMIT as usize)?;
    let dir = archive(&run.root)?;
    fs::create_dir_all(&dir)?;
    let mut output = NamedTempFile::new_in(&dir)?;
    let mut writer = GzEncoder::new(&mut output, Compression::fast());
    writer.write_all(&data)?;
    writer.finish()?;
    output.persist_noclobber(dir.join(format!("{}.trace", run.id)))?;
    Ok(info)
}

pub fn compressed(root: &Path, id: &str) -> Result<Vec<u8>> {
    let run = read_report(root, id)?.summary;
    ensure!(
        run.spec.perfetto && run.trace.is_some(),
        "此任务没有跟踪记录"
    );
    let path = archive(root)?.join(format!("{id}.trace"));
    ensure!(path.symlink_metadata()?.is_file(), "无效的跟踪记录");
    let mut data = Vec::new();
    let max = LIMIT + 1024 * 1024;
    fs::File::open(path)?.take(max + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 <= max && data.starts_with(&[0x1f, 0x8b]),
        "无效的跟踪归档"
    );
    Ok(data)
}

pub fn export(root: &Path, id: &str, path: &Path) -> Result<()> {
    ensure!(
        path.extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("json")),
        "请使用 .json 扩展名"
    );
    let bytes = compressed(root, id)?;
    let mut tmp = NamedTempFile::new_in(path.parent().context("无效的保存路径")?)?;
    let len = std::io::copy(&mut GzDecoder::new(&bytes[..]).take(LIMIT + 1), &mut tmp)?;
    ensure!(len <= LIMIT, "跟踪文件过大");
    tmp.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_complete_timed_records() {
        let event = r#"{"ph":"X","ts":12.4,"dur":1}"#;
        let mut data = format!("[{event},\n{event}]").into_bytes();
        let info = validate(&mut data, 1024).unwrap();
        assert_eq!(info.events, 2);
        assert!(!info.partial);
        let mut missing_bracket = format!("[\n{event}").into_bytes();
        assert_eq!(validate(&mut missing_bracket, 1024).unwrap().events, 1);
        let mut nested = format!("[{event},\n{{\"args\":{{}}").into_bytes();
        assert_eq!(validate(&mut nested, 1024).unwrap().events, 1);
        for cut in [false, true] {
            let mut bytes = data.clone();
            let limit = if cut {
                bytes.len() - 8
            } else {
                bytes.truncate(bytes.len() - 8);
                1024
            };
            let info = validate(&mut bytes, limit).unwrap();
            assert_eq!(info.events, 1);
            assert!(info.partial);
            assert_eq!(bytes, format!("[{event}]").as_bytes());
        }
        for bad in ["", "[]", "[{}]", "[1]", r#"[{"ph":"M"}]"#, "[{}]garbage"] {
            assert!(validate(&mut bad.as_bytes().to_vec(), 1024).is_err());
        }
    }
}
