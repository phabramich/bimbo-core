use std::collections::BTreeSet;

use bimbo_engine::{collect_referenced_asset_sha256s, BimEngine, EngineError};
use bimbo_schema::BimboModel;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const HTML_BUNDLE_FORMAT: &str = "bimbo-html-bundle";
pub const HTML_BUNDLE_VERSION: u32 = 1;

#[derive(Debug, Error)]
pub enum BundleError {
    #[error("invalid bundle format '{0}' (expected '{HTML_BUNDLE_FORMAT}')")]
    UnsupportedFormat(String),
    #[error("unsupported bundle version {0} (expected {HTML_BUNDLE_VERSION})")]
    UnsupportedVersion(u32),
    #[error("invalid base64 asset '{sha256}': {message}")]
    InvalidBase64 { sha256: String, message: String },
    #[error("asset hash mismatch: expected '{expected}', got '{actual}'")]
    AssetHashMismatch { expected: String, actual: String },
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("engine error: {0}")]
    Engine(#[from] EngineError),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleDocument {
    pub id: String,
    pub model: BimboModel,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleAsset {
    pub sha256: String,
    pub format: String,
    pub data_base64: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BimboHtmlBundle {
    pub format: String,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_doc_id: Option<String>,
    #[serde(default)]
    pub documents: Vec<BundleDocument>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assets: Vec<BundleAsset>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedBundleInfo {
    pub title: Option<String>,
    pub active_doc_id: Option<String>,
    pub doc_ids: Vec<String>,
    pub asset_count: usize,
}

pub fn load_bundle_into_engine(
    engine: &BimEngine,
    bundle_json: &str,
) -> Result<LoadedBundleInfo, BundleError> {
    let trimmed = bundle_json.trim();
    if trimmed.is_empty() || trimmed == "{}" {
        return Ok(LoadedBundleInfo {
            title: None,
            active_doc_id: None,
            doc_ids: Vec::new(),
            asset_count: 0,
        });
    }

    let bundle: BimboHtmlBundle = serde_json::from_str(trimmed)?;
    if bundle.format != HTML_BUNDLE_FORMAT {
        return Err(BundleError::UnsupportedFormat(bundle.format));
    }
    if bundle.version != HTML_BUNDLE_VERSION {
        return Err(BundleError::UnsupportedVersion(bundle.version));
    }

    let mut asset_count = 0usize;
    for asset in &bundle.assets {
        let bytes =
            decode_base64(&asset.data_base64).map_err(|message| BundleError::InvalidBase64 {
                sha256: asset.sha256.clone(),
                message,
            })?;
        let stored_sha = engine.put_asset(&asset.format, &bytes)?;
        if stored_sha != asset.sha256 {
            return Err(BundleError::AssetHashMismatch {
                expected: asset.sha256.clone(),
                actual: stored_sha,
            });
        }
        asset_count += 1;
    }

    let mut doc_ids = Vec::with_capacity(bundle.documents.len());
    for doc in &bundle.documents {
        let raw = serde_json::to_string(&doc.model)?;
        let summary = engine.import_json_with_migration(Some(doc.id.clone()), &raw, true)?;
        doc_ids.push(summary.id);
    }

    let active_doc_id = bundle
        .active_doc_id
        .filter(|id| doc_ids.iter().any(|existing| existing == id))
        .or_else(|| doc_ids.first().cloned());

    Ok(LoadedBundleInfo {
        title: bundle.title,
        active_doc_id,
        doc_ids,
        asset_count,
    })
}

pub fn export_bundle_from_engine(
    engine: &BimEngine,
    title: Option<String>,
    active_doc_id: Option<String>,
) -> Result<BimboHtmlBundle, BundleError> {
    let summaries = engine.list_documents()?;
    let mut documents = Vec::with_capacity(summaries.len());
    let mut referenced_assets = BTreeSet::new();

    for summary in &summaries {
        let model = engine.get_snapshot(&summary.id)?;
        referenced_assets.extend(collect_referenced_asset_sha256s(&model));
        documents.push(BundleDocument {
            id: summary.id.clone(),
            model,
        });
    }

    let mut assets = Vec::new();
    for sha256 in referenced_assets {
        if let Some(blob) = engine.get_asset(&sha256)? {
            assets.push(BundleAsset {
                sha256: blob.sha256,
                format: blob.format,
                data_base64: encode_base64(&blob.data),
            });
        }
    }

    let resolved_active = active_doc_id
        .filter(|id| documents.iter().any(|doc| doc.id == *id))
        .or_else(|| documents.first().map(|doc| doc.id.clone()));

    Ok(BimboHtmlBundle {
        format: HTML_BUNDLE_FORMAT.to_owned(),
        version: HTML_BUNDLE_VERSION,
        title,
        active_doc_id: resolved_active,
        documents,
        assets,
    })
}

const BASE64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in chunks.by_ref() {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]);
        out.push(char::from(BASE64_TABLE[((n >> 18) & 0x3f) as usize]));
        out.push(char::from(BASE64_TABLE[((n >> 12) & 0x3f) as usize]));
        out.push(char::from(BASE64_TABLE[((n >> 6) & 0x3f) as usize]));
        out.push(char::from(BASE64_TABLE[(n & 0x3f) as usize]));
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = u32::from(rem[0]) << 16;
            out.push(char::from(BASE64_TABLE[((n >> 18) & 0x3f) as usize]));
            out.push(char::from(BASE64_TABLE[((n >> 12) & 0x3f) as usize]));
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = (u32::from(rem[0]) << 16) | (u32::from(rem[1]) << 8);
            out.push(char::from(BASE64_TABLE[((n >> 18) & 0x3f) as usize]));
            out.push(char::from(BASE64_TABLE[((n >> 12) & 0x3f) as usize]));
            out.push(char::from(BASE64_TABLE[((n >> 6) & 0x3f) as usize]));
            out.push('=');
        }
        _ => {}
    }
    out
}

fn decode_base64_char(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let bytes: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if bytes.len() % 4 != 0 {
        return Err(format!(
            "base64 input length {} is not a multiple of 4",
            bytes.len()
        ));
    }

    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let is_last = (idx + 1) * 4 == bytes.len();
        let a = decode_base64_char(chunk[0])
            .ok_or_else(|| format!("invalid base64 byte at position {}", idx * 4))?;
        let b = decode_base64_char(chunk[1])
            .ok_or_else(|| format!("invalid base64 byte at position {}", idx * 4 + 1))?;

        let c_pad = chunk[2] == b'=';
        let d_pad = chunk[3] == b'=';

        if (c_pad || d_pad) && !is_last {
            return Err("padding '=' found before final base64 quartet".to_owned());
        }
        if c_pad && !d_pad {
            return Err("invalid base64 padding".to_owned());
        }

        if c_pad {
            let n = (u32::from(a) << 18) | (u32::from(b) << 12);
            out.push(((n >> 16) & 0xff) as u8);
        } else {
            let c = decode_base64_char(chunk[2])
                .ok_or_else(|| format!("invalid base64 byte at position {}", idx * 4 + 2))?;
            if d_pad {
                let n = (u32::from(a) << 18) | (u32::from(b) << 12) | (u32::from(c) << 6);
                out.push(((n >> 16) & 0xff) as u8);
                out.push(((n >> 8) & 0xff) as u8);
            } else {
                let d = decode_base64_char(chunk[3])
                    .ok_or_else(|| format!("invalid base64 byte at position {}", idx * 4 + 3))?;
                let n = (u32::from(a) << 18)
                    | (u32::from(b) << 12)
                    | (u32::from(c) << 6)
                    | u32::from(d);
                out.push(((n >> 16) & 0xff) as u8);
                out.push(((n >> 8) & 0xff) as u8);
                out.push((n & 0xff) as u8);
            }
        }
    }

    Ok(out)
}
