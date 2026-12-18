# BIMbo Core

[Download an editable building](https://github.com/phabramich/bimbo-core/releases/download/swiss-dwellings-18565/swiss-dwellings-18565.bimbo.html) · [Run locally](examples/coordination.md) · [Model specification](docs/SPEC.md) · [BIMbo Factory](https://github.com/phabramich/bimbo-factory)

**BIMbo Core is a building information model format and a transactional engine written in Rust.** The format describes a building as a set of related elements with stable IDs. The engine validates changes, records each revision and lets you recover earlier work. Studio, the browser editor, is one client of that engine. Programs and AI agents can use it directly.

## What changes when agents do the modelling?

In software, it has become practical to ask an agent to implement an idea just to see whether it works. We expect the same shift in architecture and engineering. As the cost of modelling another option falls, the most valuable design work moves upstream to framing the question and downstream to judging the result.

Take the water supply for a residential tower. Could moving a riser reduce the number of openings through structural walls? A useful comparison needs two routes through the same building, the same apartments served and a record of what else changed. Fewer openings might come at the cost of longer pipe runs or a valve nobody can reach.

That changes what we want on screen. We expect to spend less time drawing every segment by hand. We still need to follow a route through a section, measure a clearance, correct a connection and point a colleague to the exact place where a decision is needed. **The model has to be easy to inspect, question and correct.**

It also changes what we need to keep. A team may want to try three routes, take one further and return to a discarded option when the brief changes. Each alternative needs a known starting point. Each revision needs a record of the checks it passed and the decisions people made about it.

[![Northlight Studio in BIMbo, with the roof omitted to show the ductwork and structural frame](docs/journal/coordination/studio.jpg)](examples/coordination.md)

## One model, many alternatives

**Core records the history of one model.** A transaction names its starting revision and replaces or deletes whole elements. A pipe, its end nodes and the opening it passes through can change together. The engine checks the resulting model before accepting the entire transaction. A stale write fails. Undo and redo append new revisions, so the history survives a correction. Plans, 3D geometry and schedules are views of that same model.

**[BIMbo Factory](https://github.com/phabramich/bimbo-factory) tracks the tree of alternatives.** Branches share a common ancestor. Reviewers can compare quantities and geometry, pin a discussion to an element and merge the chosen proposal. A team can require automated checks for clashes and project standards before a merge. The [Swiss Dwellings review](https://github.com/phabramich/bimbo-factory#run-the-demo) shows a saved proposal for water supply and drainage.

Core can run in a browser with WebAssembly, locally with SQLite or on a shared server. Multiple clients can submit edits over HTTP and follow revisions over WebSocket. That gives a cloud application a basis for multi-user editing. The bundled server listens on localhost by default. A hosted deployment needs its own authentication and access controls.

## Try it locally

Install stable Rust, Node.js and pnpm. From the repository root, load the included [Northlight Studio model](examples/coordination.intent.json) into a temporary SQLite database.

```sh
cargo build -p bimbo-cli
pnpm --dir clients/viewer install --frozen-lockfile
pnpm --dir clients/viewer build
db="$(mktemp -d)/studio.db"
target/debug/bimbo --db "$db" init --name "Northlight Studio" --id studio
target/debug/bimbo --db "$db" commit studio --base-rev 0 --file examples/coordination.intent.json
target/debug/bimbo --db "$db" serve --viewer-dir clients/viewer/dist --port 7331
```

Open [Northlight Studio](http://127.0.0.1:7331/?doc=studio). Follow the supply air duct from the equipment to its outlets, then open the floor plan and select the same elements. The [walkthrough](examples/coordination.md) covers all five rooms and eight networks, including how to draw and undo a route.

To start from scratch, choose **BIMbo → New project**. The editor and the local checks work without an AI service.

For a larger example, open [Swiss Dwellings · Building 18565](examples/swiss-dwellings/). This 22-level model was adapted from [Archilyse’s Swiss Dwellings v3.0.0](https://doi.org/10.5281/zenodo.7788422) by Matthias Standfest and co-authors under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The example includes [conversion notes and full credits](examples/swiss-dwellings/README.md#attribution).

<details>
<summary><strong>Studio guide</strong> · Inspect, edit and share models</summary>

## Working in the editor

The [light workspace](docs/journal/2026-12-12-modeling-workspace.md) opens to the building. Pick an object for its dimensions, open **Browse** for rooms and systems, or press **⌘K** / **Ctrl+K** to find an object or tool. In **Edit model**, use **Create** for drawing tools and extensions registered with `window.bimbo.registerTool`. They are also available in search.

### Review a model with an agent

The compact toolbar has **Select** (V), **Pan** (H), **Tape** (T), **Sections** and **Exploded view**. Find **Checks** beside **Browse** or in the sidebar. Click an active tool again to hide or reopen its right-hand settings without losing points. Use **Alt** to bypass snapping. **View settings** contains zoom, fit, camera presets and saved views. The **BIMbo** menu contains project overview and refresh, command search, and full screen where supported.

Toggle **Exploded view** to separate storeys on the same canvas. Adjust the extra spacing between levels from 0 to 5 m, or toggle **Open facade**. Pick a level number for its rooms and plan. Pick an object to locate it on the mini-plan. Toggle the stack again to return to the original camera and storey filter. Measurement and drawing automatically restore model coordinates.

Open **WebMCP** to review recent edits or grant write access to the current project in this tab. The architect can stay in view mode. Edits save immediately. Changing projects or reloading revokes access. A compatible agent can use the native browser tools, or an automation client in the same page can use `window.bimbo.agent`. See [tool contracts, examples, limitations and verification](docs/journal/2026-12-13-review.md).

For a small read, try `await window.bimbo.explore({path: "/types/Opening", limit: 1})` in the open project. This is the same read-only tool as `bimbo_explore`. It can search by name, field or value, page through results, and run JavaScript analysis inside QuickJS. See the [query examples and agent measurements](docs/journal/2026-12-18-agent-explore.md).

### Build personal tools

Click the puzzle icon for **My tools**. Try **Room areas**, **Wall height** or **Two-point mass**. Adapt an example, import a JSON tool or grant **Allow tool creation** in WebMCP and ask a compatible agent to build a side menu. Each tool can use tabs, form fields, model picks, JavaScript analysis and intent previews. Use **Save tool** to reuse it in this browser profile on the same origin. Export the definition for another browser.

The agent's model write permission is independent. A plugin action can propose a change. Review the affected objects before applying it. See [the plugin guide, WebMCP API and verification](docs/journal/2026-12-13-plugins.md).

### Present a model

Choose **Showcase → Download HTML** for a [standalone presentation](docs/journal/2026-12-13-islands.md) of all storeys in the current phase. The file opens offline. Use the arrow keys to browse storeys and switch between cutaway, facade, floor plan and separated levels. Drag to pan, scroll to zoom, press **0** to reset and use the browser's print command for the current sheet. Anyone with the file can see the drawings, project and room names and calculated areas.

### Self-contained editable HTML (`.bimbo.html`)

For **BIMbo → Save copy… (.bimbo.html)** in the server viewer, run `./scripts/build-standalone-viewer.sh` before `pnpm --dir clients/viewer build`. Rebuild both together when you update Studio. The browser downloads the active document and its assets as an independent, editable snapshot. Saving the copy leaves the server document unchanged.

For single-file portable projects outside a running server, `bimbo` can package one or more documents together with the full 3D viewer and WebAssembly engine (`crates/bimbo-wasm`) into a single `.bimbo.html` file:

```bash
./scripts/build-standalone-viewer.sh
bimbo --db project.db export-html project.bimbo.html --active my-doc
# Or create an empty standalone editor for building from scratch:
bimbo export-html blank.bimbo.html --empty
# Import an edited .bimbo.html back into SQLite:
bimbo --db project.db import project.bimbo.html --all
```

Opening the `.bimbo.html` file directly in a browser loads the model offline with full UI, editing, and **WebMCP** support (including `bimbo_guide` built-in format docs, `bimbo_create_doc`, `bimbo_switch_doc`, and incremental commits). Unsaved edits guard against accidental tab closure (`beforeunload`), and **Save** (**⌘S** / **Ctrl+S**) writes back a self-contained `.bimbo.html` with the updated model.

Choose **Visualize** for a [read-only architectural view](docs/journal/2026-12-13-presentation.md). Try **Street** at **Sunset**, switch to **District** to see the neighbourhood, or press **F** to hide the controls. Copy the address to reopen the same camera preset and light. **Back** returns to the workspace with your draft intact.

[![Street view at sunset with example surroundings in Moscow. Map data © OpenStreetMap contributors](docs/journal/presentation/sunset.jpg)](docs/journal/2026-12-13-presentation.md)

**Scene** offers wall finishes, building services, landscaping and [OpenStreetMap](https://www.openstreetmap.org/copyright) surroundings. Without site coordinates the viewer starts with an offline example. **Load OSM** sends a bounding box to VK Maps Overpass only when clicked. **Open JSON…** loads a local extract. These choices last for the current presentation.

An offline presentation can include one OSM extract in its own copy of the built `index.html`. Use a `script` element with `type="application/json"` and `data-bimbo-osm` set to the Site ID. Serialize the extract as JSON and escape every `<` as `\u003c`. The viewer opens it as a local file for a matching georeferenced Site and turns off the sample garden. Anyone with access to that HTML can read the entire extract. Keep site-specific bundles outside this repository.

### Editing a model

Open an existing project in view mode. Use **New project** to create storeys and optionally a first room. **Edit model** enables drawing, property changes and history. Open **Create** to choose a tool. While drawing, use the arrow next to the active tool to switch. Select a 3D object for actions such as **Move**, **Push/Pull** or **Opening** in the sidebar. **Done editing** returns to viewing. Each applied change is already saved.

| Goal | Action |
| --- | --- |
| Draw on a level | Select a storey and choose **Wall**, **Polygon** or **Route**. Review the blue XY grid and cursor height. Optionally snap X and Y to 100 mm. Click **Finish** or press **Enter** to save. |
| Correct a point | **Ctrl+Z** / **⌘Z** retracts a point. Add **Shift** to restore it. **Esc** drops the draft. |
| Correct a saved change | Return to **Select**. Use the same shortcuts or the undo and redo buttons. Changes from another session require confirmation. |
| Change a component | Select it on the plan or in 3D. Use **Edit properties** and optionally **Check changes**. Changing an assembly layer makes a separate type for that instance. |
| Revisit a section | Open **View settings** and choose **Save view**. Saved views are local to this project and browser. |

See the [architect workflow notes](docs/journal/2026-12-12-architect-workflows.md) for limits and browser tests.

The [coordination review](docs/journal/2026-12-12-coordination.md) covers the workflows, read API, verified results, current limits and next design priorities.

</details>

## Architecture (4 layers)

```text
  [4. Interfaces]   bimbo-cli · bimbo-mcp (stdio MCP) · bimbo-server (HTTP/WS) · live 3D viewer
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
├── bimbo-wasm/          # Layer 4: In-browser WebAssembly adapter for self-contained .bimbo.html files
└── bimbo-cli/           # Single standalone binary: `bimbo`
docs/
├── VISION.md                        # BIM-as-OS concept: rock-solid core + vibe-coded tools
├── SPEC.md                          # Model contract, 38 entity types
├── ROADMAP.md                       # Development roadmap
├── journal/                         # Lightweight lab journal (decisions, progress, checks)
└── epochs/
    ├── 00-foundation.md             # Epoch 0 (v0.1.0, 11 entities) — done
    ├── 01-thin-viewer.md            # Epoch 1 (clients/viewer, Three.js live 3D viewer)
    ├── 02-ar-kr-core.md             # Epoch 2 / Tier 1 (v0.2.0, 25 entities) — done
    ├── 03-families-assets.md        # Epoch 3 / Tier 2 (v0.3.0, 27 entities) — done
    ├── 04-mep-graph.md                          # Epoch 4 / Tier 3 (v0.4.0, 30 entities) — done
    ├── 05-site-massing-lifecycle.md             # Epoch 5 / Tier 4 (v0.5.0, 38 entities) — done
    ├── 06-interop-and-sdk.md                    # Epoch 6 (glTF, IFC 4.3, bimbo schema, SDK) — done
    ├── 07-sketchup-tools-and-binary-render.md   # Epoch 7 (8 SketchUp tools + BMBP binary) — done
    ├── 08-incremental-render-plan.md            # Epoch 8 (incremental updates, batching and scale)
    ├── 09-coordination.md                      # Epoch 9 (room and MEP coordination)
    └── 10-modeling-workspace.md                # Epoch 10 (light modeling workspace)
```

## Prerequisites

- Rust toolchain via `rustup` (stable, `rustc >= 1.82`, `cargo`, `rustfmt`, `clippy`).
- No system SQLite required (`rusqlite` uses `bundled`).

## Development workflow

1. Architect produces an epoch plan in `docs/epochs/XX-name.md` with atomic tasks, DAG, exact contracts, and acceptance checks.
2. Worker agents implement tasks according to `AGENTS.md`, `docs/SPEC.md`, and the epoch plan.
3. Architect validates the completed tasks against the plan's checklist (`cargo clippy`, `cargo test`, contract invariants, and edge cases).
4. Repeat for the next epoch.

Run `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace` from the repository root. The CLI test fixtures are included in [examples](examples/).
