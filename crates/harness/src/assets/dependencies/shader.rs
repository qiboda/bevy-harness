use super::{Analysis, Edge, safe};
use crate::material::gltf::relative;

pub(super) fn is_shader(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, ext)| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "wgsl" | "wesl" | "glsl" | "vert" | "frag"
        )
    })
}

// Keep line breaks and quoted import paths, including comment-like characters.
fn uncomment(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut depth = 0;
    let mut quoted = false;
    while let Some(c) = chars.next() {
        if c == '\n' {
            result.push(c);
            quoted = false;
        } else if !quoted && c == '/' && chars.peek() == Some(&'*') {
            depth += 1;
            chars.next();
            result.push(' ');
        } else if depth > 0 {
            if c == '*' && chars.peek() == Some(&'/') {
                depth -= 1;
                chars.next();
            }
        } else if !quoted && c == '/' && chars.peek() == Some(&'/') {
            if chars.any(|c| c == '\n') {
                result.push('\n');
            }
        } else {
            if c == '"' {
                quoted = !quoted;
            }
            result.push(c);
        }
    }
    result
}

fn wesl(statement: &str, import: &mut impl FnMut(&str)) {
    let Some(mut modules) = statement.strip_prefix("super::") else {
        return;
    };
    let mut prefix = String::new();
    while let Some(rest) = modules.strip_prefix("super::") {
        modules = rest;
        prefix.push_str("../");
    }
    let modules = modules
        .strip_prefix('{')
        .and_then(|v| v.strip_suffix('}'))
        .unwrap_or(modules);
    let mut depth = 0usize;
    for item in modules.split(|c| {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        depth == 0 && c == ','
    }) {
        let Some((module, _)) = item.split_once("::{").or_else(|| item.rsplit_once("::")) else {
            continue;
        };
        if module
            .split("::")
            .all(|s| !s.is_empty() && s.chars().all(|c| c == '_' || c.is_alphanumeric()))
        {
            import(&format!("{prefix}{}.wesl", module.replace("::", "/")));
        }
    }
}

pub(super) fn collect(path: &str, text: &str, analysis: &mut Analysis) {
    let text = uncomment(text);
    let mut statement = String::new();
    let mut start = 0;
    for (n, line) in text.lines().enumerate() {
        if analysis.stopped() {
            break;
        }
        let line = line.trim();
        if let Some(body) = line
            .strip_prefix("#import")
            .or_else(|| line.strip_prefix("#include"))
        {
            let Some((uri, _)) = body
                .trim_start()
                .strip_prefix('"')
                .and_then(|s| s.split_once('"'))
            else {
                continue;
            };
            let target = if line.starts_with("#include")
                || uri.starts_with("./")
                || uri.starts_with("../")
            {
                relative(path, uri).ok()
            } else {
                Some(uri.into())
            };
            if let Some(target) = target.filter(|p| safe(p) && is_shader(p)) {
                analysis.edge(Edge {
                    line: Some(n + 1),
                    ..Edge::new(path, &target, "shader")
                });
            } else {
                analysis.issue(path, "着色器引用的路径无效或超出资产目录");
            }
        } else if !statement.is_empty()
            || line.starts_with("import ")
            || line.starts_with("import\t")
        {
            let body = if statement.is_empty() {
                start = n + 1;
                line.strip_prefix("import").unwrap_or(line)
            } else {
                line
            };
            statement.extend(body.chars().filter(|c| !c.is_whitespace()));
            if statement.len() > 4096 {
                analysis.truncated(path, "着色器导入语句过长");
                statement.clear();
            } else if let Some((body, _)) = statement.split_once(';') {
                wesl(body, &mut |uri| {
                    if let Ok(target) = relative(path, uri) {
                        analysis.edge(Edge {
                            line: Some(start),
                            ..Edge::new(path, &target, "shader")
                        });
                    } else {
                        analysis.issue(path, "着色器引用超出资产目录");
                    }
                });
                statement.clear();
            }
        }
    }
}
