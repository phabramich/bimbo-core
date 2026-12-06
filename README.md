# bimbo-core

Minimalist, **agent-first** standalone BIM format and engine (`format: "bimbo"`), written in Rust.

`bimbo` aims to model a complete building (architecture, structure, MEP systems, and families/external 3D assets) while keeping the document flat, canonical, small in tokens, and strictly validated under transactional CAS semantics.

## Architecture (4 layers)

```text
  [4. Interfaces]   bimbo-cli · bimbo-mcp (stdio MCP) · bimbo-server (HTTP/WS) · future viewers
                          │  Intent (write)        ▲  Query / Summary / RenderPlan (read)
                          ▼                        │
  [3. Intents]      bimbo-intents — pure compile_intent(model, intent) -> CompiledIntent
                    Supports atomic batches, temporary $refs, dry-run preview, soft checks
                          │  PatchTransaction (replaceEntities / deleteEntities)
                          ▼
  [2. Engine]       bimbo-engine — CAS (baseRevision), requestId idempotency, validate_model,
                    auto-inverse undo/redo, append-only revision log, SQLite + InMemory stores
                          │  Immutable Snapshot
                          ▼
  [1. Contract]     bimbo-schema — envelope, geometry primitives, discriminated Entity enum,
                    ModelIndex, hard invariants, auto-generated JSON Schema
```

`bimbo-render-plan` is a disposable, renderer-neutral one-way projection (`BIM -> RenderPlan`) producing triangulated 3D meshes, AABBs, semantic `entityId` tags, and 2D SVG floorplans without tying the core to any GUI or graphics engine.

## Workspace layout

```text
crates/
├── bimbo-schema/        # Layer 1: format contract, patch apply, ModelIndex, validators, JSON Schema
├── bimbo-engine/        # Layer 2: storage (Memory + SQLite), CAS, idempotency, auto-undo/redo, query API
├── bimbo-intents/       # Layer 3: deterministic Intent -> Patch compiler, batch $refs, soft checks
├── bimbo-render-plan/   # Projection: 3D RenderPlan + 2D SVG floorplan
├── bimbo-server/        # Layer 4: Axum HTTP API + WebSocket live pub/sub
├── bimbo-mcp/           # Layer 4: stdio JSON-RPC 2.0 MCP server (local SQLite or --server HTTP)
└── bimbo-cli/           # Single standalone binary: `bimbo`
docs/
├── VISION.md                        # BIM-as-OS concept: rock-solid core + vibe-coded tools
├── SPEC.md                          # Canonical full BIM specification (38 entities, v0.1 -> v1.0)
├── ROADMAP.md                       # Vertical epochs 0 -> 6
├── journal/                         # Lightweight lab journal (decisions, progress, checks)
└── epochs/
    ├── 00-foundation.md             # Epoch 0 (v0.1.0, 11 entities) — done
    ├── 01-thin-viewer.md            # Epoch 1 (clients/viewer, Three.js live 3D viewer)
    ├── 02-ar-kr-core.md             # Epoch 2 / Tier 1 (v0.2.0, 25 entities) — done
    ├── 03-families-assets.md        # Epoch 3 / Tier 2 (v0.3.0, 27 entities) — done
    ├── 04-mep-graph.md                          # Epoch 4 / Tier 3 (v0.4.0, 30 entities) — done
    ├── 05-site-massing-lifecycle.md             # Epoch 5 / Tier 4 (v0.5.0, 38 entities) — done
    ├── 06-interop-and-sdk.md                    # Epoch 6 (glTF, IFC 4.3, bimbo schema, SDK) — done
    └── 07-sketchup-tools-and-binary-render.md   # Epoch 7 (8 SketchUp tools + BMBP binary) — done
```

## Prerequisites

- Rust toolchain via `rustup` (stable, `rustc >= 1.82`, `cargo`, `rustfmt`, `clippy`).
- No system SQLite required (`rusqlite` uses `bundled`).

## Development workflow

1. Architect produces an epoch plan in `docs/epochs/XX-name.md` with atomic tasks, DAG, exact contracts, and acceptance checks.
2. Worker agents implement tasks according to `AGENTS.md`, `docs/SPEC.md`, and the epoch plan.
3. Architect validates the completed tasks against the plan's checklist (`cargo clippy`, `cargo test`, contract invariants, and edge cases).
4. Repeat for the next epoch.
