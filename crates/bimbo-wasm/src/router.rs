use std::collections::{BTreeMap, BTreeSet};

use bimbo_engine::{
    coordination_report, dependent_entity_ids, detect_clashes, evaluate_norms, BimEngine,
    ChangeSet, ClashReport, CommitMetadata, CommitResult, EngineError, EntityQuery, InspectOptions,
    NormsConfig, RevisionRecord,
};
use bimbo_intents::{
    check_model, compile_intent, intent_json_schema, Diagnostic, Intent, IntentError,
    UuidIdGenerator,
};
use bimbo_render_plan::{
    build_render_plan, build_render_plan_partial, encode_render_plan_binary_for_doc,
    encode_render_plan_binary_v2_for_doc, encode_render_plan_diff_binary_for_doc,
    encode_render_plan_diff_binary_v2_for_doc, export_ifc43_snapshot, export_render_plan_to_glb,
    render_storey_svg, GeometryQuality, RenderError, RenderPlanOptions, SvgOptions,
};
use bimbo_schema::{
    apply_patch, collect_touched_ids as collect_patch_touched_set, entity_json_schema,
    model_json_schema, patch_transaction_json_schema, BimboModel, EntityId, PatchOp,
    PatchTransaction, ValidationError, BIMBO_FORMAT, BIMBO_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::bundle::{
    export_bundle_from_engine, load_bundle_into_engine, BundleError, LoadedBundleInfo,
};

const DEFAULT_LOG_LIMIT: usize = 50;
const MAX_RENDER_DIFF_REVISIONS: u64 = 256;

#[derive(Clone, Debug)]
pub enum ResponseBody {
    Text(String),
    Bytes(Vec<u8>),
}

#[derive(Clone, Debug)]
pub struct RouterResponse {
    pub status: u16,
    pub content_type: String,
    pub body: ResponseBody,
    pub mutated_doc_id: Option<String>,
    pub new_revision: Option<u64>,
    pub invalidated_ids: Vec<String>,
}

impl RouterResponse {
    fn json_status<T: Serialize>(status: u16, value: &T) -> Self {
        match serde_json::to_string(value) {
            Ok(text) => Self {
                status,
                content_type: "application/json".to_owned(),
                body: ResponseBody::Text(text),
                mutated_doc_id: None,
                new_revision: None,
                invalidated_ids: Vec::new(),
            },
            Err(err) => Self::error(
                500,
                "SERIALIZATION_ERROR",
                format!("failed to serialize response: {err}"),
            ),
        }
    }

    fn json_ok<T: Serialize>(value: &T) -> Self {
        Self::json_status(200, value)
    }

    fn text(status: u16, content_type: &str, text: String) -> Self {
        Self {
            status,
            content_type: content_type.to_owned(),
            body: ResponseBody::Text(text),
            mutated_doc_id: None,
            new_revision: None,
            invalidated_ids: Vec::new(),
        }
    }

    fn bytes(status: u16, content_type: &str, bytes: Vec<u8>) -> Self {
        Self {
            status,
            content_type: content_type.to_owned(),
            body: ResponseBody::Bytes(bytes),
            mutated_doc_id: None,
            new_revision: None,
            invalidated_ids: Vec::new(),
        }
    }

    fn error(status: u16, code: &str, message: impl Into<String>) -> Self {
        Self::json_status(
            status,
            &ApiErrorBody {
                code: code.to_owned(),
                message: message.into(),
                errors: Vec::new(),
                details: None,
            },
        )
    }

    fn with_mutation(
        mut self,
        doc_id: String,
        new_revision: Option<u64>,
        invalidated_ids: Vec<String>,
    ) -> Self {
        self.mutated_doc_id = Some(doc_id);
        self.new_revision = new_revision;
        self.invalidated_ids = invalidated_ids;
        self
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiErrorBody {
    code: String,
    message: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    errors: Vec<ValidationError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    details: Option<Value>,
}

struct LocalApiError {
    status: u16,
    body: ApiErrorBody,
}

impl LocalApiError {
    fn new(status: u16, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            body: ApiErrorBody {
                code: code.into(),
                message: message.into(),
                errors: Vec::new(),
                details: None,
            },
        }
    }

    fn into_response(self) -> RouterResponse {
        RouterResponse::json_status(self.status, &self.body)
    }
}

impl From<EngineError> for LocalApiError {
    fn from(err: EngineError) -> Self {
        match err {
            EngineError::DocumentNotFound(msg) => Self::new(404, "DOCUMENT_NOT_FOUND", msg),
            EngineError::DocumentAlreadyExists(msg) => {
                Self::new(409, "DOCUMENT_ALREADY_EXISTS", msg)
            }
            EngineError::InvalidArgument(msg) => Self::new(400, "INVALID_ARGUMENT", msg),
            EngineError::Validation(errors) => Self {
                status: 422,
                body: ApiErrorBody {
                    code: "VALIDATION_FAILED".to_owned(),
                    message: format!("model validation failed ({} error(s))", errors.len()),
                    errors,
                    details: None,
                },
            },
            EngineError::Serialization(msg) => Self::new(400, "SERIALIZATION_ERROR", msg),
            EngineError::Storage(msg) => Self::new(500, "STORAGE_ERROR", msg),
        }
    }
}

impl From<IntentError> for LocalApiError {
    fn from(err: IntentError) -> Self {
        let message = err.to_string();
        match err {
            IntentError::ValidationFailed(errors) => Self {
                status: 422,
                body: ApiErrorBody {
                    code: "VALIDATION_FAILED".to_owned(),
                    message,
                    errors,
                    details: None,
                },
            },
            other => {
                let serialized = serde_json::to_value(&other).ok();
                let code = serialized
                    .as_ref()
                    .and_then(|v| v.get("code"))
                    .and_then(Value::as_str)
                    .unwrap_or("INTENT_ERROR")
                    .to_owned();
                let details = serialized.as_ref().and_then(|v| v.get("details")).cloned();
                Self {
                    status: 422,
                    body: ApiErrorBody {
                        code,
                        message,
                        errors: Vec::new(),
                        details,
                    },
                }
            }
        }
    }
}

impl From<RenderError> for LocalApiError {
    fn from(err: RenderError) -> Self {
        match err {
            RenderError::StoreyNotFound(id) => {
                Self::new(404, "STOREY_NOT_FOUND", format!("storey not found: {id}"))
            }
            RenderError::TriangulationFailed(msg) => Self::new(422, "TRIANGULATION_FAILED", msg),
            RenderError::ExportFailed(msg) => Self::new(422, "EXPORT_FAILED", msg),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDocRequest {
    #[serde(default)]
    id: Option<String>,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportDocRequest {
    #[serde(default)]
    id: Option<String>,
    model: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanIntentRequest {
    intent: Intent,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitIntentRequest {
    request_id: String,
    base_revision: u64,
    #[serde(default)]
    actor: Option<String>,
    intent: Intent,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompiledIntentSummary {
    created_ids: Vec<EntityId>,
    updated_ids: Vec<EntityId>,
    deleted_ids: Vec<EntityId>,
    ref_map: BTreeMap<String, EntityId>,
    diagnostics: Vec<Diagnostic>,
    summary: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommitIntentResponse {
    commit: CommitResult,
    compiled: CompiledIntentSummary,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitPatchRequest {
    request_id: String,
    #[serde(default)]
    actor: Option<String>,
    transaction: PatchTransaction,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoRedoRequest {
    request_id: String,
    base_revision: u64,
    #[serde(default)]
    actor: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClashesResponse {
    revision: u64,
    doc_id: String,
    clearance_m: f64,
    total: usize,
    clashes: Vec<ClashReport>,
}

pub struct StandaloneRouter {
    engine: BimEngine,
}

impl Default for StandaloneRouter {
    fn default() -> Self {
        Self::new()
    }
}

impl StandaloneRouter {
    pub fn new() -> Self {
        Self {
            engine: BimEngine::in_memory(),
        }
    }

    pub fn with_engine(engine: BimEngine) -> Self {
        Self { engine }
    }

    pub fn engine(&self) -> &BimEngine {
        &self.engine
    }

    pub fn load_bundle(&self, bundle_json: &str) -> Result<LoadedBundleInfo, BundleError> {
        load_bundle_into_engine(&self.engine, bundle_json)
    }

    pub fn export_bundle_json(
        &self,
        title: Option<String>,
        active_doc_id: Option<String>,
    ) -> Result<String, BundleError> {
        let bundle = export_bundle_from_engine(&self.engine, title, active_doc_id)?;
        Ok(serde_json::to_string(&bundle)?)
    }

    pub fn handle(&self, method: &str, url: &str, body: &[u8]) -> RouterResponse {
        match self.dispatch(method, url, body) {
            Ok(resp) => resp,
            Err(err) => err.into_response(),
        }
    }

    fn dispatch(
        &self,
        method: &str,
        url: &str,
        body: &[u8],
    ) -> Result<RouterResponse, LocalApiError> {
        let method_upper = method.trim().to_ascii_uppercase();
        let path_part = strip_origin(url);
        let (raw_path, raw_query) = match path_part.split_once('?') {
            Some((p, q)) => (p, Some(q)),
            None => (path_part, None),
        };
        let query = parse_query(raw_query.unwrap_or(""));
        let segments = split_path(raw_path)?;

        if segments.as_slice() == ["health"] && method_upper == "GET" {
            return Ok(RouterResponse::json_ok(&json!({
                "ok": true,
                "format": BIMBO_FORMAT,
                "version": BIMBO_VERSION,
            })));
        }

        if let Some(["assets", sha256]) = segments
            .strip_prefix(&["api".to_owned()])
            .map(|s| s.iter().map(String::as_str).collect::<Vec<_>>())
            .as_deref()
        {
            if method_upper == "GET" {
                return match self.engine.get_asset(sha256)? {
                    Some(blob) => {
                        let content_type = if blob.format == "glb" {
                            "model/gltf-binary"
                        } else {
                            "application/octet-stream"
                        };
                        Ok(RouterResponse::bytes(200, content_type, blob.data))
                    }
                    None => Err(LocalApiError::new(
                        404,
                        "ASSET_NOT_FOUND",
                        format!("asset '{sha256}' not found"),
                    )),
                };
            }
        }

        let Some(rest) = segments.strip_prefix(&["api".to_owned(), "v1".to_owned()]) else {
            return Err(LocalApiError::new(
                404,
                "NOT_FOUND",
                "API endpoint not found",
            ));
        };

        let refs: Vec<&str> = rest.iter().map(String::as_str).collect();
        match (method_upper.as_str(), refs.as_slice()) {
            ("GET", ["health"]) => Ok(RouterResponse::json_ok(&json!({
                "ok": true,
                "format": BIMBO_FORMAT,
                "version": BIMBO_VERSION,
            }))),
            ("GET", ["schema"]) => Ok(RouterResponse::json_ok(&json!({
                "model": model_json_schema(),
                "entity": entity_json_schema(),
                "patch": patch_transaction_json_schema(),
                "intent": intent_json_schema(),
            }))),
            ("GET", ["docs"]) => {
                let docs = self.engine.list_documents()?;
                Ok(RouterResponse::json_ok(&docs))
            }
            ("POST", ["docs"]) => {
                let req: CreateDocRequest = parse_json_body(body)?;
                let summary = self.engine.create_document(req.id, &req.name)?;
                let doc_id = summary.id.clone();
                let rev = summary.revision;
                Ok(RouterResponse::json_status(201, &summary).with_mutation(
                    doc_id,
                    Some(rev),
                    Vec::new(),
                ))
            }
            ("POST", ["docs", "import"]) => {
                let req: ImportDocRequest = parse_json_body(body)?;
                let migrate = query_bool(&query, "migrate")?.unwrap_or(false);
                let raw = serde_json::to_string(&req.model)
                    .map_err(|e| LocalApiError::new(400, "SERIALIZATION_ERROR", e.to_string()))?;
                let summary = self
                    .engine
                    .import_json_with_migration(req.id, &raw, migrate)?;
                let doc_id = summary.id.clone();
                let rev = summary.revision;
                Ok(RouterResponse::json_status(201, &summary).with_mutation(
                    doc_id,
                    Some(rev),
                    Vec::new(),
                ))
            }
            ("GET", ["docs", doc_id]) => {
                let model = self.engine.get_snapshot(doc_id)?;
                Ok(RouterResponse::json_ok(&model))
            }
            ("DELETE", ["docs", doc_id]) => {
                self.engine.delete_document(doc_id)?;
                Ok(
                    RouterResponse::text(204, "text/plain", String::new()).with_mutation(
                        (*doc_id).to_owned(),
                        None,
                        Vec::new(),
                    ),
                )
            }
            ("GET", ["docs", doc_id, "summary"]) => {
                let summary = self.engine.summary(doc_id)?;
                Ok(RouterResponse::json_ok(&summary))
            }
            ("POST", ["docs", doc_id, "query"]) => {
                let mut req: EntityQuery = parse_json_body(body)?;
                if req.as_of_phase_id.is_none() {
                    req.as_of_phase_id = query_str(&query, "asOfPhaseId")
                        .or_else(|| query_str(&query, "as_of_phase_id"))
                        .map(str::to_owned);
                }
                let result = self.engine.query(doc_id, &req)?;
                Ok(RouterResponse::json_ok(&result))
            }
            ("GET", ["docs", doc_id, "entities", entity_id]) => {
                let defaults = InspectOptions::default();
                let opts = InspectOptions {
                    include_parent: query_bool(&query, "parent")?
                        .unwrap_or(defaults.include_parent),
                    include_children: query_bool(&query, "children")?
                        .unwrap_or(defaults.include_children),
                    include_type: query_bool(&query, "type")?.unwrap_or(defaults.include_type),
                    include_instances: query_bool(&query, "instances")?
                        .unwrap_or(defaults.include_instances),
                };
                match self.engine.inspect(doc_id, entity_id, &opts)? {
                    Some(result) => Ok(RouterResponse::json_ok(&result)),
                    None => Err(LocalApiError::new(
                        404,
                        "ENTITY_NOT_FOUND",
                        format!("entity '{entity_id}' not found in document '{doc_id}'"),
                    )),
                }
            }
            ("GET", ["docs", doc_id, "check"]) => {
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let diagnostics = check_model(&snapshot);
                Ok(RouterResponse::json_ok(&json!({
                    "revision": snapshot.revision,
                    "diagnostics": diagnostics,
                })))
            }
            ("GET", ["docs", doc_id, "log"]) => {
                let since = query_u64(&query, "since")?;
                let limit = query_usize(&query, "limit")?.unwrap_or(DEFAULT_LOG_LIMIT);
                let records = self.engine.revision_log(doc_id, since, limit)?;
                Ok(RouterResponse::json_ok(&records))
            }
            ("POST", ["docs", doc_id, "plan"]) => {
                let req: PlanIntentRequest = parse_json_body(body)?;
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let mut id_gen = UuidIdGenerator;
                let compiled = compile_intent(&snapshot, &req.intent, "plan", &mut id_gen)?;
                Ok(RouterResponse::json_ok(&compiled))
            }
            ("POST", ["docs", doc_id, "commit", "intent"]) => {
                let req: CommitIntentRequest = parse_json_body(body)?;
                let snapshot = self.engine.get_snapshot(doc_id)?;
                if req.base_revision != snapshot.revision {
                    return Ok(commit_result_response(CommitResult::Conflict {
                        current_revision: snapshot.revision,
                    }));
                }
                let mut id_gen = UuidIdGenerator;
                let compiled =
                    compile_intent(&snapshot, &req.intent, &req.request_id, &mut id_gen)?;
                let intent_json = serde_json::to_value(&req.intent).ok();
                let actor = req.actor.unwrap_or_else(|| "standalone".to_owned());
                let commit = self.engine.commit_patch(
                    doc_id,
                    &req.request_id,
                    compiled.patch,
                    CommitMetadata { actor, intent_json },
                )?;
                match commit {
                    CommitResult::Committed { ref change_set, .. } => {
                        let invalidated = compute_invalidated_ids(
                            &self.engine,
                            doc_id,
                            Some(&snapshot),
                            change_set,
                        );
                        let new_rev = change_set.revision;
                        let response = CommitIntentResponse {
                            commit,
                            compiled: CompiledIntentSummary {
                                created_ids: compiled.created_ids,
                                updated_ids: compiled.updated_ids,
                                deleted_ids: compiled.deleted_ids,
                                ref_map: compiled.ref_map,
                                diagnostics: compiled.diagnostics,
                                summary: compiled.summary,
                            },
                        };
                        Ok(RouterResponse::json_ok(&response).with_mutation(
                            (*doc_id).to_owned(),
                            Some(new_rev),
                            invalidated,
                        ))
                    }
                    other => Ok(commit_result_response(other)),
                }
            }
            ("POST", ["docs", doc_id, "commit", "patch"]) => {
                let req: CommitPatchRequest = parse_json_body(body)?;
                let pre_snapshot = self.engine.get_snapshot(doc_id).ok();
                let actor = req.actor.unwrap_or_else(|| "standalone".to_owned());
                let commit = self.engine.commit_patch(
                    doc_id,
                    &req.request_id,
                    req.transaction,
                    CommitMetadata {
                        actor,
                        intent_json: None,
                    },
                )?;
                Ok(finish_commit_mutation(
                    &self.engine,
                    doc_id,
                    pre_snapshot.as_ref(),
                    commit,
                ))
            }
            ("POST", ["docs", doc_id, "undo"]) => {
                let req: UndoRedoRequest = parse_json_body(body)?;
                let pre_snapshot = self.engine.get_snapshot(doc_id).ok();
                let actor = req.actor.unwrap_or_else(|| "standalone".to_owned());
                let commit =
                    self.engine
                        .undo(doc_id, &req.request_id, req.base_revision, &actor)?;
                Ok(finish_commit_mutation(
                    &self.engine,
                    doc_id,
                    pre_snapshot.as_ref(),
                    commit,
                ))
            }
            ("POST", ["docs", doc_id, "redo"]) => {
                let req: UndoRedoRequest = parse_json_body(body)?;
                let pre_snapshot = self.engine.get_snapshot(doc_id).ok();
                let actor = req.actor.unwrap_or_else(|| "standalone".to_owned());
                let commit =
                    self.engine
                        .redo(doc_id, &req.request_id, req.base_revision, &actor)?;
                Ok(finish_commit_mutation(
                    &self.engine,
                    doc_id,
                    pre_snapshot.as_ref(),
                    commit,
                ))
            }
            ("GET", ["docs", doc_id, "render-plan"]) => {
                let opts = build_render_plan_options(&query)?;
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let plan = build_render_plan(&snapshot, &opts);
                Ok(RouterResponse::json_ok(&plan))
            }
            ("GET", ["docs", doc_id, "render-plan.bin"]) => {
                let bmbp_version = parse_bmbp_version(query_u32(&query, "v")?)?;
                let opts = build_render_plan_options(&query)?;
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let plan = build_render_plan(&snapshot, &opts);
                let bytes = if bmbp_version == 2 {
                    encode_render_plan_binary_v2_for_doc(doc_id, &plan)?
                } else {
                    encode_render_plan_binary_for_doc(doc_id, &plan)?
                };
                Ok(RouterResponse::bytes(
                    200,
                    "application/octet-stream",
                    bytes,
                ))
            }
            ("GET", ["docs", doc_id, "render-plan-diff.bin"]) => {
                let since_revision = query_u64(&query, "sinceRevision")?.ok_or_else(|| {
                    LocalApiError::new(
                        400,
                        "INVALID_ARGUMENT",
                        "sinceRevision query parameter is required",
                    )
                })?;
                let bmbp_version = parse_bmbp_version(query_u32(&query, "v")?)?;
                let opts = build_render_plan_options(&query)?;
                let (snapshot, records) = self
                    .engine
                    .snapshot_with_revision_log_since(doc_id, since_revision)?;
                if snapshot.revision.saturating_sub(since_revision) > MAX_RENDER_DIFF_REVISIONS {
                    return Err(LocalApiError::new(
                        409,
                        "RENDER_DIFF_RESYNC_REQUIRED",
                        format!(
                            "render diff range {} exceeds maximum {} revisions",
                            snapshot.revision.saturating_sub(since_revision),
                            MAX_RENDER_DIFF_REVISIONS
                        ),
                    ));
                }
                if !revision_tail_is_continuous(since_revision, snapshot.revision, &records) {
                    return Err(LocalApiError::new(
                        409,
                        "RENDER_DIFF_RESYNC_REQUIRED",
                        format!(
                            "revision history is not continuous for {since_revision}..={} in document '{doc_id}'",
                            snapshot.revision
                        ),
                    ));
                }
                let affected = expand_render_diff_affected_ids(&snapshot, &records)?;
                let affected_ids: Vec<EntityId> = affected.iter().cloned().collect();
                let mut plan = build_render_plan_partial(&snapshot, &opts, &affected);
                plan.world_aabb = None;
                let bytes = if bmbp_version == 2 {
                    encode_render_plan_diff_binary_v2_for_doc(
                        doc_id,
                        since_revision,
                        &affected_ids,
                        &plan,
                    )?
                } else {
                    encode_render_plan_diff_binary_for_doc(
                        doc_id,
                        since_revision,
                        &affected_ids,
                        &plan,
                    )?
                };
                Ok(RouterResponse::bytes(
                    200,
                    "application/octet-stream",
                    bytes,
                ))
            }
            ("GET", ["docs", doc_id, "storeys", storey_id, "svg"]) => {
                let defaults = SvgOptions::default();
                let margin_m = query_finite_f64(&query, "margin")?.unwrap_or(defaults.margin_m);
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let opts = SvgOptions {
                    width_px: query_u32(&query, "width")?.unwrap_or(defaults.width_px),
                    height_px: query_u32(&query, "height")?.unwrap_or(defaults.height_px),
                    margin_m,
                    show_grid: query_bool(&query, "grid")?.unwrap_or(defaults.show_grid),
                    show_spaces: query_bool(&query, "spaces")?.unwrap_or(defaults.show_spaces),
                    show_labels: query_bool(&query, "labels")?.unwrap_or(defaults.show_labels),
                    drafting: query_str(&query, "style") == Some("drafting"),
                };
                let working = query_bool(&query, "working")?.unwrap_or(false);
                let phase = query_str(&query, "phase");
                let svg = if working {
                    bimbo_render_plan::svg::render_working_plan(&snapshot, storey_id, &opts, phase)?
                } else {
                    render_storey_svg(&snapshot, storey_id, &opts)?
                };
                Ok(RouterResponse::text(
                    200,
                    "image/svg+xml; charset=utf-8",
                    svg,
                ))
            }
            ("GET", ["docs", doc_id, "clashes"]) => {
                let clearance_m = query_finite_f64(&query, "clearance")?
                    .unwrap_or(0.0)
                    .max(0.0);
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let revision = snapshot.revision;
                let clashes = detect_clashes(&snapshot, clearance_m);
                let total = clashes.len();
                Ok(RouterResponse::json_ok(&ClashesResponse {
                    revision,
                    doc_id: (*doc_id).to_owned(),
                    clearance_m,
                    total,
                    clashes,
                }))
            }
            ("GET", ["docs", doc_id, "quantities"]) => {
                let phase_id = query_str(&query, "phaseId")
                    .or_else(|| query_str(&query, "phase"))
                    .or_else(|| query_str(&query, "asOfPhaseId"));
                let report = self.engine.compute_quantities(doc_id, phase_id)?;
                Ok(RouterResponse::json_ok(&report))
            }
            ("GET", ["docs", doc_id, "coordination"]) => {
                let phase_id = query_str(&query, "phaseId")
                    .or_else(|| query_str(&query, "phase"))
                    .or_else(|| query_str(&query, "asOfPhaseId"));
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let report = coordination_report(&snapshot, phase_id)?;
                Ok(RouterResponse::json_ok(&report))
            }
            ("GET", ["docs", doc_id, "norms"]) => {
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let report = evaluate_norms(&snapshot, &NormsConfig::default());
                Ok(RouterResponse::json_ok(&report))
            }
            ("POST", ["docs", doc_id, "design"]) => {
                let req: bimbo_engine::design::DesignQuery = parse_json_body(body)?;
                let result = bimbo_engine::design::query_document_with_norms(
                    &self.engine,
                    doc_id,
                    &req,
                    &NormsConfig::default(),
                )?;
                Ok(RouterResponse::json_ok(&result))
            }
            ("GET", ["docs", doc_id, "systems", system_id, "trace"]) => {
                let trace = self.engine.trace_mep_system(doc_id, system_id)?;
                Ok(RouterResponse::json_ok(&trace))
            }
            ("GET", ["docs", doc_id, "assets", "missing"]) => {
                let missing = self.engine.find_missing_assets_for_doc(doc_id)?;
                Ok(RouterResponse::json_ok(&json!({
                    "docId": doc_id,
                    "missingAssets": missing,
                })))
            }
            ("GET", ["docs", doc_id, "export", "glb"]) => {
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let phase_id = query_str(&query, "phaseId")
                    .or_else(|| query_str(&query, "phase"))
                    .or_else(|| query_str(&query, "asOfPhaseId"))
                    .map(str::to_owned);
                let opts = RenderPlanOptions {
                    phase_id,
                    include_rebar: query_bool(&query, "includeRebar")?.unwrap_or(false),
                    include_grid: false,
                    ..RenderPlanOptions::default()
                };
                let plan = build_render_plan(&snapshot, &opts);
                let bytes = export_render_plan_to_glb(&plan)?;
                Ok(RouterResponse::bytes(200, "model/gltf-binary", bytes))
            }
            ("GET", ["docs", doc_id, "export", "ifc"]) => {
                let snapshot = self.engine.get_snapshot(doc_id)?;
                let phase_id = query_str(&query, "phaseId")
                    .or_else(|| query_str(&query, "phase"))
                    .or_else(|| query_str(&query, "asOfPhaseId"));
                let include_rebar = query_bool(&query, "includeRebar")?.unwrap_or(false);
                let step = export_ifc43_snapshot(&snapshot, phase_id, include_rebar)?;
                Ok(RouterResponse::text(
                    200,
                    "application/x-step; charset=utf-8",
                    step,
                ))
            }
            ("GET", ["assets", sha256]) => match self.engine.get_asset(sha256)? {
                Some(blob) => {
                    let content_type = if blob.format == "glb" {
                        "model/gltf-binary"
                    } else {
                        "application/octet-stream"
                    };
                    Ok(RouterResponse::bytes(200, content_type, blob.data))
                }
                None => Err(LocalApiError::new(
                    404,
                    "ASSET_NOT_FOUND",
                    format!("asset '{sha256}' not found"),
                )),
            },
            ("POST", ["assets"]) => {
                let format = query_str(&query, "format")
                    .unwrap_or("glb")
                    .trim()
                    .to_ascii_lowercase();
                let sha256 = self.engine.put_asset(&format, body)?;
                Ok(RouterResponse::json_ok(&json!({
                    "sha256": sha256,
                    "format": format,
                    "byteLen": body.len(),
                })))
            }
            ("PUT", ["assets", format]) => {
                let clean = format.trim().to_ascii_lowercase();
                let sha256 = self.engine.put_asset(&clean, body)?;
                Ok(RouterResponse::json_ok(&json!({
                    "sha256": sha256,
                    "format": clean,
                    "byteLen": body.len(),
                })))
            }
            _ => Err(LocalApiError::new(
                404,
                "NOT_FOUND",
                "API endpoint not found",
            )),
        }
    }
}

fn commit_result_response(result: CommitResult) -> RouterResponse {
    let status = match &result {
        CommitResult::Committed { .. } => 200,
        CommitResult::Conflict { .. } => 409,
        CommitResult::Rejected { .. } => 422,
    };
    RouterResponse::json_status(status, &result)
}

fn finish_commit_mutation(
    engine: &BimEngine,
    doc_id: &str,
    pre_snapshot: Option<&BimboModel>,
    commit: CommitResult,
) -> RouterResponse {
    if let CommitResult::Committed { ref change_set, .. } = commit {
        let invalidated = compute_invalidated_ids(engine, doc_id, pre_snapshot, change_set);
        let new_rev = change_set.revision;
        commit_result_response(commit).with_mutation(doc_id.to_owned(), Some(new_rev), invalidated)
    } else {
        commit_result_response(commit)
    }
}

fn collect_touched_ids(ops: &[PatchOp]) -> Vec<EntityId> {
    let mut touched = BTreeSet::new();
    for op in ops {
        match op {
            PatchOp::ReplaceEntities { entities } => {
                touched.extend(entities.keys().cloned());
            }
            PatchOp::DeleteEntities { ids } => {
                touched.extend(ids.iter().cloned());
            }
        }
    }
    touched.into_iter().collect()
}

fn compute_invalidated_ids(
    engine: &BimEngine,
    doc_id: &str,
    pre_snapshot: Option<&BimboModel>,
    change_set: &ChangeSet,
) -> Vec<EntityId> {
    let touched = collect_touched_ids(&change_set.transaction.ops);
    if touched.is_empty() {
        return Vec::new();
    }
    let mut deps = BTreeSet::new();
    if let Some(pre) = pre_snapshot {
        deps.extend(dependent_entity_ids(pre, &touched));
    }
    if let Ok(post) = engine.get_snapshot(doc_id) {
        deps.extend(dependent_entity_ids(&post, &touched));
    }
    deps.extend(touched);
    deps.into_iter().collect()
}

fn parse_bmbp_version(v: Option<u32>) -> Result<u32, LocalApiError> {
    match v.unwrap_or(1) {
        1 => Ok(1),
        2 => Ok(2),
        other => Err(LocalApiError::new(
            400,
            "INVALID_ARGUMENT",
            format!("unsupported BMBP version {other}; expected 1 or 2"),
        )),
    }
}

fn build_render_plan_options(
    query: &BTreeMap<String, String>,
) -> Result<RenderPlanOptions, LocalApiError> {
    let defaults = RenderPlanOptions::default();
    let max_chord_err = query_finite_f64(query, "maxChordErr")?.unwrap_or(defaults.max_chord_err);
    let raw_storeys = query_str(query, "storeyIds").or_else(|| query_str(query, "storeyId"));
    let storey_ids = raw_storeys.and_then(|raw| {
        let ids: Vec<String> = raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if ids.is_empty() {
            None
        } else {
            Some(ids)
        }
    });
    let quality = match query_str(query, "quality") {
        None => GeometryQuality::Export,
        Some("interactive") => GeometryQuality::Interactive,
        Some("review") => GeometryQuality::Review,
        Some("export") => GeometryQuality::Export,
        Some(other) => {
            return Err(LocalApiError::new(
                400,
                "INVALID_ARGUMENT",
                format!("invalid quality '{other}'"),
            ));
        }
    };
    let v = query_u32(query, "v")?;
    Ok(RenderPlanOptions {
        storey_ids,
        include_spaces: query_bool(query, "spaces")?.unwrap_or(defaults.include_spaces),
        include_openings: query_bool(query, "openings")?.unwrap_or(defaults.include_openings),
        include_grid: query_bool(query, "grid")?.unwrap_or(defaults.include_grid),
        phase_id: query_str(query, "phaseId").map(str::to_owned),
        include_rebar: query_bool(query, "includeRebar")?.unwrap_or(defaults.include_rebar),
        max_chord_err,
        quality,
        instanced: v == Some(2),
    })
}

fn revision_tail_is_continuous(
    since_revision: u64,
    current_revision: u64,
    records: &[RevisionRecord],
) -> bool {
    if since_revision > current_revision {
        return false;
    }
    let expected_len = usize::try_from(current_revision - since_revision).unwrap_or(usize::MAX);
    if records.len() != expected_len {
        return false;
    }
    records.iter().enumerate().all(|(idx, rec)| {
        rec.revision == since_revision.saturating_add(u64::try_from(idx).unwrap_or(0) + 1)
    })
}

fn expand_render_diff_affected_ids(
    current_snapshot: &BimboModel,
    records: &[RevisionRecord],
) -> Result<BTreeSet<EntityId>, LocalApiError> {
    let mut affected = BTreeSet::new();
    let mut cursor = current_snapshot.clone();
    for record in records.iter().rev() {
        let touched = collect_patch_touched_set(&record.forward_patch.ops);
        affected.extend(touched.iter().cloned());
        affected.extend(dependent_entity_ids(&cursor, &touched));
        let mut inverse = record.inverse_patch.clone();
        inverse.base_revision = cursor.revision;
        cursor = apply_patch(&cursor, &inverse).map_err(|err| {
            LocalApiError::new(
                409,
                "RENDER_DIFF_RESYNC_REQUIRED",
                format!(
                    "failed to reconstruct revision {} pre-state: {err}",
                    record.revision
                ),
            )
        })?;
        affected.extend(dependent_entity_ids(&cursor, &touched));
    }
    Ok(affected)
}

fn parse_json_body<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, LocalApiError> {
    let text = std::str::from_utf8(body)
        .map_err(|err| LocalApiError::new(400, "INVALID_UTF8", err.to_string()))?;
    serde_json::from_str(text)
        .map_err(|err| LocalApiError::new(400, "INVALID_JSON", err.to_string()))
}

fn strip_origin(url: &str) -> &str {
    if let Some(scheme_pos) = url.find("://") {
        let after_scheme = &url[scheme_pos + 3..];
        if let Some(slash_pos) = after_scheme.find('/') {
            &after_scheme[slash_pos..]
        } else {
            "/"
        }
    } else {
        url
    }
}

fn split_path(path: &str) -> Result<Vec<String>, LocalApiError> {
    let mut segments = Vec::new();
    for raw in path.split('/') {
        if raw.is_empty() {
            continue;
        }
        segments.push(percent_decode(raw, false)?);
    }
    Ok(segments)
}

fn parse_query(raw: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        if let (Ok(key), Ok(val)) = (percent_decode(k, true), percent_decode(v, true)) {
            map.insert(key, val);
        }
    }
    map
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str, plus_as_space: bool) -> Result<String, LocalApiError> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if plus_as_space && bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out)
        .map_err(|err| LocalApiError::new(400, "INVALID_URL_ENCODING", err.to_string()))
}

fn query_str<'a>(query: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
    query.get(key).map(String::as_str)
}

fn query_bool(query: &BTreeMap<String, String>, key: &str) -> Result<Option<bool>, LocalApiError> {
    match query_str(query, key) {
        None => Ok(None),
        Some("true" | "1") => Ok(Some(true)),
        Some("false" | "0") => Ok(Some(false)),
        Some(other) => Err(LocalApiError::new(
            400,
            "INVALID_ARGUMENT",
            format!("invalid boolean '{other}' for query parameter '{key}'"),
        )),
    }
}

fn query_u32(query: &BTreeMap<String, String>, key: &str) -> Result<Option<u32>, LocalApiError> {
    match query_str(query, key) {
        None => Ok(None),
        Some(raw) => raw.parse::<u32>().map(Some).map_err(|_| {
            LocalApiError::new(
                400,
                "INVALID_ARGUMENT",
                format!("invalid integer '{raw}' for query parameter '{key}'"),
            )
        }),
    }
}

fn query_u64(query: &BTreeMap<String, String>, key: &str) -> Result<Option<u64>, LocalApiError> {
    match query_str(query, key) {
        None => Ok(None),
        Some(raw) => raw.parse::<u64>().map(Some).map_err(|_| {
            LocalApiError::new(
                400,
                "INVALID_ARGUMENT",
                format!("invalid integer '{raw}' for query parameter '{key}'"),
            )
        }),
    }
}

fn query_usize(
    query: &BTreeMap<String, String>,
    key: &str,
) -> Result<Option<usize>, LocalApiError> {
    match query_str(query, key) {
        None => Ok(None),
        Some(raw) => raw.parse::<usize>().map(Some).map_err(|_| {
            LocalApiError::new(
                400,
                "INVALID_ARGUMENT",
                format!("invalid integer '{raw}' for query parameter '{key}'"),
            )
        }),
    }
}

fn query_finite_f64(
    query: &BTreeMap<String, String>,
    key: &str,
) -> Result<Option<f64>, LocalApiError> {
    match query_str(query, key) {
        None => Ok(None),
        Some(raw) => {
            let val = raw.parse::<f64>().map_err(|_| {
                LocalApiError::new(
                    400,
                    "INVALID_ARGUMENT",
                    format!("invalid number '{raw}' for query parameter '{key}'"),
                )
            })?;
            if !val.is_finite() {
                return Err(LocalApiError::new(
                    400,
                    "INVALID_ARGUMENT",
                    format!("{key} must be a finite number"),
                ));
            }
            Ok(Some(if val == 0.0 { 0.0 } else { val }))
        }
    }
}
