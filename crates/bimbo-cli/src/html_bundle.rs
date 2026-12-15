use std::env;
use std::path::{Path, PathBuf};

use bimbo_wasm::{BimboHtmlBundle, HTML_BUNDLE_FORMAT, HTML_BUNDLE_VERSION};

const BUNDLE_SCRIPT_ID: &str = "id=\"bimbo-bundle\"";
const DEFAULT_TEMPLATE_REL: &str = "clients/viewer/dist-standalone/bimbo-standalone.template.html";

pub fn resolve_template_path(explicit: Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(path) = explicit {
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!(
            "standalone HTML template not found at '{}'",
            path.display()
        ));
    }

    if let Some(env_path) = env::var_os("BIMBO_STANDALONE_TEMPLATE") {
        let path = PathBuf::from(env_path);
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!(
            "standalone HTML template from $BIMBO_STANDALONE_TEMPLATE not found at '{}'",
            path.display()
        ));
    }

    let mut candidates = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        for ancestor in cwd.ancestors().take(5) {
            candidates.push(ancestor.join(DEFAULT_TEMPLATE_REL));
        }
    }
    if let Ok(exe) = env::current_exe() {
        for ancestor in exe.ancestors().take(6) {
            candidates.push(ancestor.join(DEFAULT_TEMPLATE_REL));
            candidates.push(ancestor.join("bimbo-standalone.template.html"));
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    Err(format!(
        "standalone HTML viewer template not found (expected '{DEFAULT_TEMPLATE_REL}'). Build it with './scripts/build-standalone-viewer.sh' or pass '--template <PATH>'."
    ))
}

pub fn escape_json_for_script_tag(json: &str) -> String {
    let mut out = String::with_capacity(json.len() + 32);
    for ch in json.chars() {
        match ch {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            other => out.push(other),
        }
    }
    out
}

fn escape_html_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn find_bundle_script_content_range(html: &str) -> Result<(usize, usize), String> {
    let id_pos = html.find(BUNDLE_SCRIPT_ID).ok_or_else(|| {
        "HTML does not contain an embedded <script id=\"bimbo-bundle\"> payload".to_owned()
    })?;
    let open_end = html[id_pos..]
        .find('>')
        .map(|off| id_pos + off + 1)
        .ok_or_else(|| "malformed <script id=\"bimbo-bundle\"> opening tag".to_owned())?;
    let close_start = html[open_end..]
        .find("</script>")
        .map(|off| open_end + off)
        .ok_or_else(|| "unterminated <script id=\"bimbo-bundle\"> tag".to_owned())?;
    Ok((open_end, close_start))
}

pub fn inject_bundle_into_template(
    template_html: &str,
    bundle: &BimboHtmlBundle,
) -> Result<String, String> {
    let (start, end) = find_bundle_script_content_range(template_html)?;
    let raw_json = serde_json::to_string(bundle).map_err(|err| err.to_string())?;
    let safe_json = escape_json_for_script_tag(&raw_json);

    let mut out = String::with_capacity(template_html.len() + safe_json.len());
    out.push_str(&template_html[..start]);
    out.push_str(&safe_json);
    out.push_str(&template_html[end..]);

    if let Some(title) = bundle
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        if let (Some(t_open), Some(t_close)) = (out.find("<title>"), out.find("</title>")) {
            let content_start = t_open + "<title>".len();
            if content_start <= t_close {
                let replacement = format!("{} · BIMbo", escape_html_text(title));
                out.replace_range(content_start..t_close, &replacement);
            }
        }
    }

    Ok(out)
}

pub fn is_standalone_html(content: &str) -> bool {
    let trimmed = content.trim_start();
    trimmed.starts_with('<') && content.contains(BUNDLE_SCRIPT_ID)
}

pub fn extract_bundle_from_html(html: &str) -> Result<BimboHtmlBundle, String> {
    let (start, end) = find_bundle_script_content_range(html)?;
    let raw = html[start..end].trim();
    let bundle: BimboHtmlBundle =
        serde_json::from_str(raw).map_err(|err| format!("failed to parse HTML bundle: {err}"))?;
    if bundle.format != HTML_BUNDLE_FORMAT {
        return Err(format!(
            "unsupported HTML bundle format '{}' (expected '{HTML_BUNDLE_FORMAT}')",
            bundle.format
        ));
    }
    if bundle.version != HTML_BUNDLE_VERSION {
        return Err(format!(
            "unsupported HTML bundle version {} (expected {HTML_BUNDLE_VERSION})",
            bundle.version
        ));
    }
    Ok(bundle)
}

pub fn derive_doc_id_from_path(path: &Path) -> String {
    let raw_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("model");
    let stripped = raw_name
        .strip_suffix(".bim.json")
        .or_else(|| raw_name.strip_suffix(".bimbo.json"))
        .or_else(|| raw_name.strip_suffix(".json"))
        .unwrap_or(raw_name);
    let mut clean: String = stripped
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    while clean.starts_with('$') {
        clean.remove(0);
    }
    if clean.is_empty() {
        "model".to_owned()
    } else {
        clean.chars().take(128).collect()
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use bimbo_schema::BimboModel;
    use bimbo_wasm::BundleDocument;

    use super::*;

    #[test]
    fn inject_and_extract_bundle_roundtrip_with_script_escape() {
        let template = r#"<!doctype html><html><head><title>BIMbo</title></head><body><div id="app"></div><script id="bimbo-bundle" type="application/json">{}</script><script type="module">console.log(1);</script></body></html>"#;
        let model = BimboModel::empty_site("site:main", "House </script> & <Demo>");
        let bundle = BimboHtmlBundle {
            format: HTML_BUNDLE_FORMAT.to_owned(),
            version: HTML_BUNDLE_VERSION,
            title: Some("House <Demo> & Co".to_owned()),
            active_doc_id: Some("house".to_owned()),
            documents: vec![BundleDocument {
                id: "house".to_owned(),
                model,
            }],
            assets: Vec::new(),
        };

        let html = inject_bundle_into_template(template, &bundle).unwrap();
        assert!(is_standalone_html(&html));
        assert!(html.contains("<title>House &lt;Demo&gt; &amp; Co · BIMbo</title>"));
        assert!(!html.contains("House </script>"));

        let extracted = extract_bundle_from_html(&html).unwrap();
        assert_eq!(extracted.active_doc_id.as_deref(), Some("house"));
        assert_eq!(extracted.documents.len(), 1);
        assert_eq!(
            extracted.documents[0].model.root_site().unwrap().name,
            "House </script> & <Demo>"
        );
    }
}
