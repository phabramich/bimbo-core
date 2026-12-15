//! Layer 4: In-browser WebAssembly adapter for self-contained `.bimbo.html` documents.

pub mod bundle;
pub mod router;

#[cfg(target_arch = "wasm32")]
pub mod wasm_api;

pub use bundle::{
    decode_base64, encode_base64, export_bundle_from_engine, load_bundle_into_engine,
    BimboHtmlBundle, BundleAsset, BundleDocument, BundleError, LoadedBundleInfo,
    HTML_BUNDLE_FORMAT, HTML_BUNDLE_VERSION,
};
pub use router::{ResponseBody, RouterResponse, StandaloneRouter};

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use serde_json::{json, Value};

    use super::*;

    fn text_json(resp: &RouterResponse) -> Value {
        match &resp.body {
            ResponseBody::Text(t) => serde_json::from_str(t).unwrap(),
            ResponseBody::Bytes(_) => panic!("expected text JSON body"),
        }
    }

    #[test]
    fn standalone_router_full_incremental_lifecycle_and_bundle_roundtrip() {
        let router = StandaloneRouter::new();

        // 1. Create document from scratch
        let create_body = serde_json::to_vec(&json!({
            "id": "demo",
            "name": "Demo House"
        }))
        .unwrap();
        let created = router.handle("POST", "/api/v1/docs", &create_body);
        assert_eq!(created.status, 201);
        assert_eq!(created.mutated_doc_id.as_deref(), Some("demo"));
        assert_eq!(created.new_revision, Some(0));

        // 2. Step 1: create building in first transaction
        let step1 = serde_json::to_vec(&json!({
            "requestId": "req-1",
            "baseRevision": 0,
            "actor": "webmcp",
            "intent": { "type": "createBuilding", "id": "bldg:1", "name": "Tower" }
        }))
        .unwrap();
        let r1 = router.handle("POST", "/api/v1/docs/demo/commit/intent", &step1);
        assert_eq!(r1.status, 200);
        assert_eq!(r1.new_revision, Some(1));

        // 3. Step 2: create storey in a separate transaction
        let step2 = serde_json::to_vec(&json!({
            "requestId": "req-2",
            "baseRevision": 1,
            "actor": "webmcp",
            "intent": {
                "type": "createStorey",
                "id": "st:1",
                "buildingId": "bldg:1",
                "name": "Level 1",
                "elevation": 0.0,
                "height": 3.0
            }
        }))
        .unwrap();
        let r2 = router.handle("POST", "/api/v1/docs/demo/commit/intent", &step2);
        assert_eq!(r2.status, 200);
        assert_eq!(r2.new_revision, Some(2));

        // 4. Step 3: add mass in a separate transaction
        let step3 = serde_json::to_vec(&json!({
            "requestId": "req-3",
            "baseRevision": 2,
            "actor": "webmcp",
            "intent": {
                "type": "createMass",
                "id": "mass:1",
                "parentId": "st:1",
                "name": "Core",
                "form": {
                    "mode": "extruded",
                    "height": 3.0,
                    "baseOffset": 0.0,
                    "base": { "kind": "polygon", "outer": [[0.0, 0.0], [10.0, 0.0], [10.0, 8.0], [0.0, 8.0]] }
                }
            }
        }))
        .unwrap();
        let r3 = router.handle("POST", "/api/v1/docs/demo/commit/intent", &step3);
        assert_eq!(r3.status, 200, "r3 failed: {:?}", r3.body);
        assert_eq!(r3.new_revision, Some(3));

        // 5. Binary render plan v2 and diff v2
        let plan_bin = router.handle(
            "GET",
            "/api/v1/docs/demo/render-plan.bin?v=2&quality=interactive",
            &[],
        );
        assert_eq!(plan_bin.status, 200);
        assert!(matches!(plan_bin.body, ResponseBody::Bytes(ref b) if b.starts_with(b"BMBP")));

        let diff_bin = router.handle(
            "GET",
            "/api/v1/docs/demo/render-plan-diff.bin?sinceRevision=2&v=2",
            &[],
        );
        assert_eq!(diff_bin.status, 200);
        assert!(matches!(diff_bin.body, ResponseBody::Bytes(ref b) if b.starts_with(b"BMBP")));

        // 6. Schema, check, quantities, coordination, norms, svg
        let schema = router.handle("GET", "/api/v1/schema", &[]);
        assert_eq!(schema.status, 200);
        let schema_json = text_json(&schema);
        assert!(schema_json.get("intent").is_some());
        assert!(schema_json.get("entity").is_some());

        let svg = router.handle(
            "GET",
            "/api/v1/docs/demo/storeys/st%3A1/svg?width=800&height=600",
            &[],
        );
        assert_eq!(svg.status, 200);
        assert!(matches!(svg.body, ResponseBody::Text(ref s) if s.contains("<svg")));

        let check = router.handle("GET", "/api/v1/docs/demo/check", &[]);
        assert_eq!(check.status, 200);

        let norms = router.handle("GET", "/api/v1/docs/demo/norms", &[]);
        assert_eq!(norms.status, 200);

        // 7. Export bundle and reload into a fresh router (simulating save -> reopen)
        let exported = router
            .export_bundle_json(Some("Demo House".to_owned()), Some("demo".to_owned()))
            .unwrap();

        let reloaded = StandaloneRouter::new();
        let info = reloaded.load_bundle(&exported).unwrap();
        assert_eq!(info.active_doc_id.as_deref(), Some("demo"));
        assert_eq!(info.doc_ids, vec!["demo".to_owned()]);

        let docs_after = text_json(&reloaded.handle("GET", "/api/v1/docs", &[]));
        assert_eq!(docs_after.as_array().unwrap().len(), 1);
        assert_eq!(docs_after[0]["revision"], 3);
    }

    #[test]
    fn base64_roundtrip_all_remainders() {
        for len in 0..=17 {
            let data: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            let enc = encode_base64(&data);
            let dec = decode_base64(&enc).unwrap();
            assert_eq!(dec, data);
        }
    }
}
