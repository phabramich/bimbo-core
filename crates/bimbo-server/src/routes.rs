use std::collections::BTreeSet;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use bimbo_engine::{
    dependent_entity_ids, BimEngine, ChangeSet, CommitMetadata, CommitResult, DocumentSummary,
    DocumentSummaryView, EngineError, EntityQuery, InspectOptions, InspectResult, MepSystemTrace,
    QuantityReport, QueryResult, RevisionRecord,
};
use bimbo_intents::{
    check_model, compile_intent, intent_json_schema, CompiledIntent, IntentError, UuidIdGenerator,
};
use bimbo_render_plan::{
    build_render_plan, encode_render_plan_binary_for_doc, export_model_to_ifc43,
    export_render_plan_to_glb, render_storey_svg, RenderError, RenderPlan, RenderPlanOptions,
    SvgOptions,
};
use bimbo_schema::{
    entity_json_schema, model_json_schema, patch_transaction_json_schema, BimboModel, EntityId,
    PatchOp, BIMBO_FORMAT, BIMBO_VERSION,
};

use crate::dto::{
    ApiErrorBody, AssetUploadQuery, CheckResponse, ClashesQuery, ClashesResponse,
    CommitIntentRequest, CommitIntentResponse, CommitPatchRequest, CompiledIntentSummary,
    CreateDocRequest, EntityQueryUrlParams, ExportQuery, HealthResponse, ImportDocRequest,
    ImportQuery, InspectQuery, LogQuery, MissingAssetsResponse, PlanIntentRequest,
    PutAssetResponse, QuantitiesQuery, RenderPlanQuery, SchemaBundleResponse, SvgQuery,
    UndoRedoRequest,
};
use crate::ServerState;

const DEFAULT_LOG_LIMIT: usize = 50;

pub struct ApiError {
    status: StatusCode,
    body: ApiErrorBody,
}

impl ApiError {
    fn new(status: StatusCode, code: impl Into<String>, message: impl Into<String>) -> Self {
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
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

impl From<EngineError> for ApiError {
    fn from(err: EngineError) -> Self {
        match err {
            EngineError::DocumentNotFound(msg) => {
                Self::new(StatusCode::NOT_FOUND, "DOCUMENT_NOT_FOUND", msg)
            }
            EngineError::DocumentAlreadyExists(msg) => {
                Self::new(StatusCode::CONFLICT, "DOCUMENT_ALREADY_EXISTS", msg)
            }
            EngineError::InvalidArgument(msg) => {
                Self::new(StatusCode::BAD_REQUEST, "INVALID_ARGUMENT", msg)
            }
            EngineError::Validation(errors) => Self {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                body: ApiErrorBody {
                    code: "VALIDATION_FAILED".to_owned(),
                    message: format!("model validation failed ({} error(s))", errors.len()),
                    errors,
                    details: None,
                },
            },
            EngineError::Serialization(msg) => {
                Self::new(StatusCode::BAD_REQUEST, "SERIALIZATION_ERROR", msg)
            }
            EngineError::Storage(msg) => {
                Self::new(StatusCode::INTERNAL_SERVER_ERROR, "STORAGE_ERROR", msg)
            }
        }
    }
}

impl From<IntentError> for ApiError {
    fn from(err: IntentError) -> Self {
        let message = err.to_string();
        match err {
            IntentError::ValidationFailed(errors) => Self {
                status: StatusCode::UNPROCESSABLE_ENTITY,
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
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("INTENT_ERROR")
                    .to_owned();
                let details = serialized.as_ref().and_then(|v| v.get("details")).cloned();
                Self {
                    status: StatusCode::UNPROCESSABLE_ENTITY,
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

impl From<RenderError> for ApiError {
    fn from(err: RenderError) -> Self {
        match err {
            RenderError::StoreyNotFound(id) => Self::new(
                StatusCode::NOT_FOUND,
                "STOREY_NOT_FOUND",
                format!("storey not found: {id}"),
            ),
            RenderError::TriangulationFailed(msg) => Self::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "TRIANGULATION_FAILED",
                msg,
            ),
            RenderError::ExportFailed(msg) => {
                Self::new(StatusCode::UNPROCESSABLE_ENTITY, "EXPORT_FAILED", msg)
            }
        }
    }
}

fn commit_result_response(result: CommitResult) -> Response {
    let status = match &result {
        CommitResult::Committed { .. } => StatusCode::OK,
        CommitResult::Conflict { .. } => StatusCode::CONFLICT,
        CommitResult::Rejected { .. } => StatusCode::UNPROCESSABLE_ENTITY,
    };
    (status, Json(result)).into_response()
}

pub async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        ok: true,
        format: BIMBO_FORMAT.to_owned(),
        version: BIMBO_VERSION.to_owned(),
    })
}

pub async fn get_schema() -> Json<SchemaBundleResponse> {
    Json(SchemaBundleResponse {
        model: model_json_schema(),
        entity: entity_json_schema(),
        patch: patch_transaction_json_schema(),
        intent: intent_json_schema(),
    })
}

pub async fn list_docs(
    State(state): State<ServerState>,
) -> Result<Json<Vec<DocumentSummary>>, ApiError> {
    let docs = state.engine.list_documents()?;
    Ok(Json(docs))
}

pub async fn create_doc(
    State(state): State<ServerState>,
    Json(req): Json<CreateDocRequest>,
) -> Result<(StatusCode, Json<DocumentSummary>), ApiError> {
    let summary = state.engine.create_document(req.id, &req.name)?;
    Ok((StatusCode::CREATED, Json(summary)))
}

pub async fn delete_doc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    state.engine.delete_document(&doc_id)?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_doc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
) -> Result<Json<BimboModel>, ApiError> {
    let model = state.engine.get_snapshot(&doc_id)?;
    Ok(Json(model))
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
    for tid in &touched {
        deps.remove(tid);
    }
    deps.into_iter().collect()
}

pub async fn import_doc(
    State(state): State<ServerState>,
    Query(query): Query<ImportQuery>,
    Json(req): Json<ImportDocRequest>,
) -> Result<(StatusCode, Json<DocumentSummary>), ApiError> {
    let raw = serde_json::to_string(&req.model).map_err(|err| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "SERIALIZATION_ERROR",
            err.to_string(),
        )
    })?;
    let summary =
        state
            .engine
            .import_json_with_migration(req.id, &raw, query.migrate.unwrap_or(false))?;
    Ok((StatusCode::CREATED, Json(summary)))
}

pub async fn get_summary(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
) -> Result<Json<DocumentSummaryView>, ApiError> {
    let view = state.engine.summary(&doc_id)?;
    Ok(Json(view))
}

pub async fn query_entities(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(url_params): Query<EntityQueryUrlParams>,
    Json(mut query): Json<EntityQuery>,
) -> Result<Json<QueryResult>, ApiError> {
    if query.as_of_phase_id.is_none() {
        query.as_of_phase_id = url_params.as_of_phase_id;
    }
    let result = state.engine.query(&doc_id, &query)?;
    Ok(Json(result))
}

pub async fn inspect_entity(
    State(state): State<ServerState>,
    Path((doc_id, entity_id)): Path<(String, String)>,
    Query(query): Query<InspectQuery>,
) -> Result<Json<InspectResult>, ApiError> {
    let defaults = InspectOptions::default();
    let opts = InspectOptions {
        include_parent: query.parent.unwrap_or(defaults.include_parent),
        include_children: query.children.unwrap_or(defaults.include_children),
        include_type: query.include_type.unwrap_or(defaults.include_type),
        include_instances: query.instances.unwrap_or(defaults.include_instances),
    };
    let result = state.engine.inspect(&doc_id, &entity_id, &opts)?;
    match result {
        Some(res) => Ok(Json(res)),
        None => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "ENTITY_NOT_FOUND",
            format!("entity '{entity_id}' not found in document '{doc_id}'"),
        )),
    }
}

pub async fn check_doc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
) -> Result<Json<CheckResponse>, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let diagnostics = check_model(&snapshot);
    Ok(Json(CheckResponse {
        revision: snapshot.revision,
        diagnostics,
    }))
}

pub async fn get_log(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<LogQuery>,
) -> Result<Json<Vec<RevisionRecord>>, ApiError> {
    let limit = query.limit.unwrap_or(DEFAULT_LOG_LIMIT);
    let records = state.engine.revision_log(&doc_id, query.since, limit)?;
    Ok(Json(records))
}

pub async fn plan_intent(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Json(req): Json<PlanIntentRequest>,
) -> Result<Json<CompiledIntent>, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let mut id_gen = UuidIdGenerator;
    let compiled = compile_intent(&snapshot, &req.intent, "plan", &mut id_gen)?;
    Ok(Json(compiled))
}

pub async fn commit_intent(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Json(req): Json<CommitIntentRequest>,
) -> Result<Response, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    if req.base_revision != snapshot.revision {
        return Ok(commit_result_response(CommitResult::Conflict {
            current_revision: snapshot.revision,
        }));
    }

    let mut id_gen = UuidIdGenerator;
    let compiled = compile_intent(&snapshot, &req.intent, &req.request_id, &mut id_gen)?;
    let intent_json = serde_json::to_value(&req.intent).ok();
    let actor = req.actor.unwrap_or_else(|| "api".to_owned());

    let commit = state.engine.commit_patch(
        &doc_id,
        &req.request_id,
        compiled.patch,
        CommitMetadata { actor, intent_json },
    )?;

    match commit {
        CommitResult::Committed { ref change_set, .. } => {
            let invalidated_ids =
                compute_invalidated_ids(&state.engine, &doc_id, Some(&snapshot), change_set);
            state
                .ws_hub
                .broadcast_change_set(&doc_id, change_set, invalidated_ids);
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
            Ok((StatusCode::OK, Json(response)).into_response())
        }
        other => Ok(commit_result_response(other)),
    }
}

pub async fn commit_patch(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Json(req): Json<CommitPatchRequest>,
) -> Result<Response, ApiError> {
    let pre_snapshot = state.engine.get_snapshot(&doc_id).ok();
    let actor = req.actor.unwrap_or_else(|| "api".to_owned());
    let commit = state.engine.commit_patch(
        &doc_id,
        &req.request_id,
        req.transaction,
        CommitMetadata {
            actor,
            intent_json: None,
        },
    )?;

    if let CommitResult::Committed { ref change_set, .. } = commit {
        let invalidated_ids =
            compute_invalidated_ids(&state.engine, &doc_id, pre_snapshot.as_ref(), change_set);
        state
            .ws_hub
            .broadcast_change_set(&doc_id, change_set, invalidated_ids);
    }

    Ok(commit_result_response(commit))
}

pub async fn undo_doc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Json(req): Json<UndoRedoRequest>,
) -> Result<Response, ApiError> {
    let pre_snapshot = state.engine.get_snapshot(&doc_id).ok();
    let actor = req.actor.unwrap_or_else(|| "api".to_owned());
    let commit = state
        .engine
        .undo(&doc_id, &req.request_id, req.base_revision, &actor)?;

    if let CommitResult::Committed { ref change_set, .. } = commit {
        let invalidated_ids =
            compute_invalidated_ids(&state.engine, &doc_id, pre_snapshot.as_ref(), change_set);
        state
            .ws_hub
            .broadcast_change_set(&doc_id, change_set, invalidated_ids);
    }

    Ok(commit_result_response(commit))
}

pub async fn redo_doc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Json(req): Json<UndoRedoRequest>,
) -> Result<Response, ApiError> {
    let pre_snapshot = state.engine.get_snapshot(&doc_id).ok();
    let actor = req.actor.unwrap_or_else(|| "api".to_owned());
    let commit = state
        .engine
        .redo(&doc_id, &req.request_id, req.base_revision, &actor)?;

    if let CommitResult::Committed { ref change_set, .. } = commit {
        let invalidated_ids =
            compute_invalidated_ids(&state.engine, &doc_id, pre_snapshot.as_ref(), change_set);
        state
            .ws_hub
            .broadcast_change_set(&doc_id, change_set, invalidated_ids);
    }

    Ok(commit_result_response(commit))
}

fn build_render_plan_options(query: RenderPlanQuery) -> RenderPlanOptions {
    let defaults = RenderPlanOptions::default();
    let storey_ids = query.storey_ids.and_then(|raw| {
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
    RenderPlanOptions {
        storey_ids,
        include_spaces: query.spaces.unwrap_or(defaults.include_spaces),
        include_openings: query.openings.unwrap_or(defaults.include_openings),
        include_grid: query.grid.unwrap_or(defaults.include_grid),
        phase_id: query.phase_id,
        include_rebar: query.include_rebar.unwrap_or(defaults.include_rebar),
        max_chord_err: query.max_chord_err.unwrap_or(defaults.max_chord_err),
    }
}

pub async fn get_render_plan(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<RenderPlanQuery>,
) -> Result<Json<RenderPlan>, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let opts = build_render_plan_options(query);
    let plan = build_render_plan(&snapshot, &opts);
    Ok(Json(plan))
}

pub async fn get_render_plan_binary(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<RenderPlanQuery>,
) -> Result<Response, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let opts = build_render_plan_options(query);
    let plan = build_render_plan(&snapshot, &opts);
    let bytes = encode_render_plan_binary_for_doc(&doc_id, &plan)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/octet-stream")],
        bytes,
    )
        .into_response())
}

pub async fn get_storey_svg(
    State(state): State<ServerState>,
    Path((doc_id, storey_id)): Path<(String, String)>,
    Query(query): Query<SvgQuery>,
) -> Result<Response, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let defaults = SvgOptions::default();
    let opts = SvgOptions {
        width_px: query.width.unwrap_or(defaults.width_px),
        height_px: query.height.unwrap_or(defaults.height_px),
        margin_m: query.margin.unwrap_or(defaults.margin_m),
        show_grid: query.grid.unwrap_or(defaults.show_grid),
        show_spaces: query.spaces.unwrap_or(defaults.show_spaces),
        show_labels: query.labels.unwrap_or(defaults.show_labels),
    };
    let svg = render_storey_svg(&snapshot, &storey_id, &opts)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "image/svg+xml; charset=utf-8")],
        svg,
    )
        .into_response())
}

pub async fn put_asset(
    State(state): State<ServerState>,
    Path(format): Path<String>,
    body: Bytes,
) -> Result<Json<PutAssetResponse>, ApiError> {
    let clean_fmt = format.trim().to_ascii_lowercase();
    let byte_len = body.len();
    let sha256 = state.engine.put_asset(&clean_fmt, &body)?;
    Ok(Json(PutAssetResponse {
        sha256,
        format: clean_fmt,
        byte_len,
    }))
}

pub async fn post_asset(
    State(state): State<ServerState>,
    Query(query): Query<AssetUploadQuery>,
    body: Bytes,
) -> Result<Json<PutAssetResponse>, ApiError> {
    let clean_fmt = query
        .format
        .as_deref()
        .unwrap_or("glb")
        .trim()
        .to_ascii_lowercase();
    let byte_len = body.len();
    let sha256 = state.engine.put_asset(&clean_fmt, &body)?;
    Ok(Json(PutAssetResponse {
        sha256,
        format: clean_fmt,
        byte_len,
    }))
}

pub async fn get_asset(
    State(state): State<ServerState>,
    Path(sha256): Path<String>,
) -> Result<Response, ApiError> {
    let Some(blob) = state.engine.get_asset(&sha256)? else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "ASSET_NOT_FOUND",
            format!("asset '{sha256}' not found"),
        ));
    };
    let content_type = if blob.format == "glb" {
        "model/gltf-binary"
    } else {
        "application/octet-stream"
    };
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, content_type)],
        blob.data,
    )
        .into_response())
}

pub async fn get_missing_assets(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
) -> Result<Json<MissingAssetsResponse>, ApiError> {
    let missing_assets = state.engine.find_missing_assets_for_doc(&doc_id)?;
    Ok(Json(MissingAssetsResponse {
        doc_id,
        missing_assets,
    }))
}

pub async fn get_clashes(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<ClashesQuery>,
) -> Result<Json<ClashesResponse>, ApiError> {
    let clearance_m = query.clearance.unwrap_or(0.0).max(0.0);
    let clashes = state.engine.detect_clashes(&doc_id, clearance_m)?;
    let total = clashes.len();
    Ok(Json(ClashesResponse {
        doc_id,
        clearance_m,
        total,
        clashes,
    }))
}

pub async fn trace_mep_system(
    State(state): State<ServerState>,
    Path((doc_id, system_id)): Path<(String, String)>,
) -> Result<Json<MepSystemTrace>, ApiError> {
    let trace = state.engine.trace_mep_system(&doc_id, &system_id)?;
    Ok(Json(trace))
}

pub async fn get_quantities(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<QuantitiesQuery>,
) -> Result<Json<QuantityReport>, ApiError> {
    let report = state
        .engine
        .compute_quantities(&doc_id, query.phase_id.as_deref())?;
    Ok(Json(report))
}

pub async fn export_glb(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let opts = RenderPlanOptions {
        phase_id: query.phase_id,
        include_rebar: query.include_rebar.unwrap_or(false),
        include_grid: false,
        ..RenderPlanOptions::default()
    };
    let plan = build_render_plan(&snapshot, &opts);
    let bytes = export_render_plan_to_glb(&plan)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "model/gltf-binary")],
        bytes,
    )
        .into_response())
}

pub async fn export_ifc(
    State(state): State<ServerState>,
    Path(doc_id): Path<String>,
    Query(query): Query<ExportQuery>,
) -> Result<Response, ApiError> {
    let snapshot = state.engine.get_snapshot(&doc_id)?;
    let opts = RenderPlanOptions {
        phase_id: query.phase_id,
        include_rebar: query.include_rebar.unwrap_or(false),
        include_spaces: true,
        include_grid: false,
        ..RenderPlanOptions::default()
    };
    let plan = build_render_plan(&snapshot, &opts);
    let step = export_model_to_ifc43(&snapshot, &plan)?;
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/x-step; charset=utf-8")],
        step,
    )
        .into_response())
}
