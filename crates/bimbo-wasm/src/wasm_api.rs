use std::sync::Arc;

use bimbo_engine::BimEngine;
use wasm_bindgen::prelude::*;

use crate::router::{ResponseBody, RouterResponse, StandaloneRouter};

#[wasm_bindgen]
pub struct WasmResponse {
    status: u16,
    content_type: String,
    text: Option<String>,
    bytes: Option<Vec<u8>>,
    mutated_doc_id: Option<String>,
    new_revision: Option<f64>,
    invalidated_ids_json: String,
}

#[wasm_bindgen]
impl WasmResponse {
    #[wasm_bindgen(getter)]
    pub fn status(&self) -> u16 {
        self.status
    }

    #[wasm_bindgen(getter)]
    pub fn content_type(&self) -> String {
        self.content_type.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn is_binary(&self) -> bool {
        self.bytes.is_some()
    }

    #[wasm_bindgen(getter)]
    pub fn text(&self) -> Option<String> {
        self.text.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn bytes(&self) -> Option<Vec<u8>> {
        self.bytes.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn mutated_doc_id(&self) -> Option<String> {
        self.mutated_doc_id.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn new_revision(&self) -> Option<f64> {
        self.new_revision
    }

    #[wasm_bindgen(getter)]
    pub fn invalidated_ids_json(&self) -> String {
        self.invalidated_ids_json.clone()
    }
}

impl From<RouterResponse> for WasmResponse {
    fn from(resp: RouterResponse) -> Self {
        let (text, bytes) = match resp.body {
            ResponseBody::Text(t) => (Some(t), None),
            ResponseBody::Bytes(b) => (None, Some(b)),
        };
        let invalidated_ids_json =
            serde_json::to_string(&resp.invalidated_ids).unwrap_or_else(|_| "[]".to_owned());
        Self {
            status: resp.status,
            content_type: resp.content_type,
            text,
            bytes,
            mutated_doc_id: resp.mutated_doc_id,
            new_revision: resp.new_revision.map(|r| r as f64),
            invalidated_ids_json,
        }
    }
}

#[wasm_bindgen]
pub struct BimboWasmApp {
    router: StandaloneRouter,
}

#[wasm_bindgen]
impl BimboWasmApp {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        let clock = Arc::new(|| js_sys::Date::now() as i64);
        Self {
            router: StandaloneRouter::with_engine(BimEngine::in_memory_with_clock(clock)),
        }
    }

    pub fn load_bundle(&self, bundle_json: &str) -> Result<String, JsValue> {
        let info = self
            .router
            .load_bundle(bundle_json)
            .map_err(|err| JsValue::from_str(&err.to_string()))?;
        serde_json::to_string(&info).map_err(|err| JsValue::from_str(&err.to_string()))
    }

    pub fn export_bundle(
        &self,
        title: Option<String>,
        active_doc_id: Option<String>,
    ) -> Result<String, JsValue> {
        self.router
            .export_bundle_json(title, active_doc_id)
            .map_err(|err| JsValue::from_str(&err.to_string()))
    }

    pub fn request(&self, method: &str, url: &str, body: &[u8]) -> WasmResponse {
        self.router.handle(method, url, body).into()
    }
}
