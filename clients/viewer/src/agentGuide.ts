// Self-contained format and workflow documentation exposed to WebMCP agents via `bimbo_guide`.
// Agents running against a standalone `.bimbo.html` file do not have access to the source repo,
// so this guide provides the canonical conventions, geometry shapes, incremental workflow, and examples.

export type GuideTopic =
  | 'all'
  | 'overview'
  | 'explore'
  | 'workflow'
  | 'geometry'
  | 'intents'
  | 'patch'
  | 'examples';

const EXPLORE = {
  usage: 'Call bimbo_explore with a path OR code. Paths are virtual views over the same document. No navigation is required before writing.',
  paths: ['/', '/tree/{parentId}', '/types', '/types/Wall', '/entities/{id}/placement/width',
    '/guide/examples', '/schema/intent/createWall/properties', '/reports/checks/diagnostics'],
  find: { path: '/entities', grep: 'width', limit: 10 },
  sample: 'On a model listing use limit:1 to see up to 20 real field paths from one object. On a directory fields:["key"] lists only names, fields:["value.code"] extracts report codes.',
  select: { path: '/types/Opening', where: [
    { field: 'kind', op: '=', value: 'door' }, { field: 'placement.width', op: '<', value: 0.8 },
  ], fields: ['id', 'parent', 'placement.width', 'storey.elevation'], limit: 10 },
  count: { path: '/types/Opening', where: [{ field: 'kind', op: '=', value: 'door' }], count: true },
  filter: 'Use filter for types, parentId, storeyId, buildingId, sectionId, zoneId, systemId, typeId, nameContains, bbox, mark, domain, structuralOnly, asOfPhaseId. Lengths in meters.',
  search: 'grep shows the first matching key or value per entity. where combines =, !=, contains, exists and numeric comparisons on canonical fields. Missing fields fail except exists:false. fields returns only requested columns, accepts dotted paths, array indices and storey.* via ownership. Missing columns are null.',
  next: 'Default 20, max 100. Pass result.next unchanged until null, even for an empty page. Offset counts candidates, not hits. Unknown total is null. With count:true sum result.count over pages. Restart if revision changes.',
  code: 'let n = 0; for await (const rows of bim.pages("Opening", {}, 500)) n += rows.filter(o => o.kind === "door").length; return n',
  ownership: 'Use (await bim.storeyOf(entity))?.elevation for the owning floor. Follow parent links. Never infer ownership from an ID.',
  helpers: 'await bim.page(path, options), bim.pages(type, filter, size) via for await (full entities), bim.get(id), bim.storeyOf(entity), bim.query(filter) (compact by default, use compact:false for details), bim.inspect(id), bim.summary(), bim.report(name), bim.schema(type, entity=false), bim.design(options), bim.plan(intent).',
  preview: 'bim.plan(intent) in code returns counts and up to 20 IDs per change kind. Use bim.plan(intent,{compact:false}) to filter full diagnostics in code. bimbo_plan, bimbo_commit and window.bimbo.plan default to full, accept compact:true.',
  limits: 'Read-only JavaScript body. Return JSON up to 16000 bytes. Up to 32 reads. No network, DOM or writes. Use bimbo_plan and bimbo_commit separately.',
};

const OVERVIEW = {
  format: 'bimbo',
  summary:
    'BIMbo is a flat, strictly-typed transactional BIM format. Every document is a single-root ownership tree under one root Site entity (newly created docs use "site:main"; imported docs may use another ID — check with bimbo_query({ filter: { types: ["Site"] } })) with append-only revision history (undo/redo create revision + 1).',
  coordinateSystem: {
    axes: 'Right-handed Z-up Cartesian: +X East, +Y North, +Z Up.',
    units: {
      length: 'meters (f64)',
      angle: 'radians (f64, positive = CCW from +Z)',
      density: 'kg/m3',
      thermalConductivity: 'W/(m*K)',
      pressure: 'Pa',
      flow: 'm3/s',
      power: 'VA',
    },
    colors: 'Hex string #RRGGBB (e.g. "#BFBFBF").',
    ids: 'ASCII [A-Za-z0-9:_-], length 1..=128, must NOT start with "$". Recommended prefixes: site:, bldg:, sect:, storey:, grid:, space:, zone:, mat:, asm:, prof:, otype:, wall:, open:, slab:, roof:, col:, mem:, mass:, selem:, phase:, sys:, mnode:, mseg:, fam:, inst:.',
    numbers: 'Every f64 must be finite (no NaN or Infinity). Minimum segment length is 1e-4 m, minimum polygon area is 1e-6 m2.',
  },
  threeRelationshipsOnly: [
    'parent: strict ownership tree reaching the single root Site (no cycles; every entity except Site has a parent).',
    'typeId: catalog reference from an instance (e.g. Wall, Slab, Opening, Column, SiteElement) to a catalog type under Site (AssemblyType, OpeningType, ProfileType, FamilyType, etc.).',
    'Explicit typed references: named ID fields like materialId, topStoreyId, wallId, hostId, startNodeId, endNodeId, systemId. Never invent generic join entities or untyped property bags.',
  ],
  entityHierarchy: {
    Site: [
      'Material',
      'AssemblyType (usage: wall|slab|roof|ceiling|covering|terrain)',
      'ProfileType',
      'OpeningType',
      'CurtainWallType',
      'StairType',
      'FamilyType',
      'Phase',
      'ModelLink',
      'Terrain',
      'SiteElement',
      'Mass (also under Building|Section|Storey)',
      'FamilyInstance (also under Storey)',
      'Group (also under Building|Section|Storey)',
      'MepSystem (also under Building|Section) -> MepNode, MepSegment',
      'Building -> GridAxis, Zone, Shaft, Section, Storey',
    ],
    Storey: [
      'Wall -> Opening',
      'CurtainWall',
      'Slab -> Opening',
      'Roof -> Opening',
      'Space',
      'Column',
      'Member',
      'Footing',
      'Stair',
      'Ramp',
      'Railing',
      'Covering',
      'Reinforcement',
      'FamilyInstance',
      'Mass',
      'Group',
    ],
  },
  hardVsSoftValidation:
    'Commits fail (hard validation) if ownership, references, geometry winding, finite numbers, or IDs are invalid. Soft engineering diagnostics are checked separately via bimbo_report({ report: "checks" }) and never block valid commits.',
};

const WORKFLOW = {
  goldenRule:
    'DO NOT try to build or rewrite an entire model in one giant transaction. Work incrementally in small, logical commits! Each commit produces a new revision (baseRevision + 1) and immediately updates the 3D view so you can verify progress, inspect IDs, and catch validation errors early.',
  incrementalStepsFromScratch: [
    '1. Read state first: call bimbo_context() (and bimbo_list_docs() if needed). Make sure writable === true (the user must click "Allow agent editing" in the WebMCP panel).',
    '2. Create a new document (if building from scratch): call bimbo_create_doc({ name: "My Project", id: "my-project" }). It starts at revision 0 with root Site "site:main".',
    '3. Commit catalog types first (1 small commit): create Material, AssemblyType (for walls/slabs/roofs), OpeningType, ProfileType, or Phase entities. Save/note their IDs.',
    '4. Commit spatial structure next (1 small commit): create Building, optional Section(s), Storeys (with elevation & height), and GridAxis lines.',
    '5. Commit geometry level-by-level or discipline-by-discipline: e.g. one commit per storey or logical group (exterior walls + slab, then interior partitions + spaces, then openings, then roof/stairs, then MEP or site elements).',
    '6. Inspect and verify between steps: use bimbo_query, bimbo_inspect, and bimbo_report({ report: "checks" | "clashes" | "quantities" | "coordination" | "norms" }).',
    '7. On every commit/patch/undo/redo: pass the latest docId, the exact current revision as baseRevision, and a fresh unique requestId (e.g. "step-3-ground-walls"). Never reuse a requestId with different content.',
  ],
  editingExistingModels: [
    '1. Call bimbo_context() to get docId and revision.',
    '2. Locate targets with bimbo_query({ filter: { types: ["Wall"], storeyId: "..." } }) or inspect the user selection.',
    '3. Read full fields of a target with bimbo_inspect({ id: "..." }).',
    '4. Prefer typed update intents via bimbo_commit (e.g. updateWall, updateMass, moveEntity, pushPullEntity, updateSpace, deleteEntity) — they only require the fields you want to change.',
    '5. Use bimbo_patch ONLY when replacing/deleting full canonical entities directly (must pass the ENTIRE entity object from bimbo_inspect, never partial fields).',
    '6. Make focused changes in separate commits rather than batching unrelated edits together, so individual steps can be undone cleanly.',
  ],
  standaloneSaving:
    'When opened from a self-contained .bimbo.html file, all edits run locally in browser memory (WASM engine). The viewer protects against losing unsaved changes on tab close and lets the user save an updated self-contained .bimbo.html file (Cmd/Ctrl+S or the Save button).',
};

const GEOMETRY = {
  windingAndPolygons:
    'Polygon2 = { outer: [[x, y], ...], holes?: [[[x, y], ...]] }. Rings are OPEN (do NOT repeat the first point at the end), >= 3 points, simple (no self-intersections). CRITICAL: outer ring MUST be counter-clockwise (CCW, positive area); every hole ring MUST be clockwise (CW, negative area) and strictly inside outer.',
  region2: {
    polygon: '{ "kind": "polygon", "outer": [[0, 0], [10, 0], [10, 8], [0, 8]] }',
    polygonWithHole:
      '{ "kind": "polygon", "outer": [[0,0],[10,0],[10,8],[0,8]], "holes": [[[2,2],[2,4],[4,4],[4,2]]] }',
    curved:
      '{ "kind": "curved", "outer": [{ "kind": "line", "start": [0,0], "end": [4,0] }, { "kind": "arc", "start": [4,0], "end": [0,0], "bulge": 1.0 }] }',
    note: 'Region2 is tagged with "kind": "polygon" | "curved". Used by Slab.geometry, Space.geometry, MassForm.extruded.base, SiteElement.geometry (area), Shaft.geometry, Roof.',
  },
  curve2: {
    line: '{ "kind": "line", "start": [0, 0], "end": [6, 0] }',
    arc: '{ "kind": "arc", "start": [0, 0], "end": [4, 0], "bulge": 0.41421356 } (bulge = tan(sweepAngle / 4), +CCW / -CW)',
    note: 'For createWall you may pass either start + end shorthand OR curve.',
  },
  curve3: {
    line: '{ "kind": "line", "start": [0, 0, 2.6], "end": [6, 0, 2.6] }',
    arc: '{ "kind": "arc", "start": [0, 0, 2.6], "mid": [2, 1, 2.6], "end": [4, 0, 2.6] }',
  },
  verticalSpan: {
    fixed: '{ "mode": "fixed", "height": 3.0 }',
    toStorey: '{ "mode": "toStorey", "topStoreyId": "storey:2", "topOffset": -0.2 }',
    note: 'VerticalSpan is tagged with "mode". Used on Wall, Column, CurtainWall.',
  },
  massForm: {
    extruded:
      '{ "mode": "extruded", "base": { "kind": "polygon", "outer": [[0,0],[12,0],[12,8],[0,8]] }, "baseOffset": 0.0, "height": 3.0 }',
    lofted:
      '{ "mode": "lofted", "base": { "outer": [[0,0],[12,0],[12,8],[0,8]] }, "top": { "outer": [[1,1],[11,1],[11,7],[1,7]] }, "baseOffset": 0.0, "height": 9.0 }',
    note: 'MassForm is tagged with "mode": "extruded" | "lofted" | "freeform". Extruded.base is Region2 (needs "kind":"polygon"); Lofted.base/top are Polygon2 (no "kind").',
  },
  profile2:
    'Tagged with "kind": "rect" ({width,height}), "circle" ({radius}), "hollowRect" ({width,height,wallThickness}), "pipe" ({outerDiameter,wallThickness}), "iShape", "cShape", "lShape", "tShape", "custom" ({region}).',
  placement: {
    placement2: '{ "position": [x, y, z], "rotationZ": 0.0 }',
    placement3: '{ "position": [x, y, z], "rotation": [0, 0, 0, 1] } (unit quaternion [x,y,z,w])',
  },
};

const INTENTS = {
  discovery:
    'Call bimbo_schema() with no arguments to list all intent type names and shared definitions. Call bimbo_schema({ type: "createWall" }) for exact fields of one intent, or bimbo_schema({ definition: "Region2" }) for a shared type. Pass entity: true to inspect raw entity schemas for bimbo_patch.',
  dryRun:
    'Use bimbo_plan({ docId, baseRevision, intent }) before committing a complex or uncertain intent to verify compilation and diagnostics without modifying the document.',
  batching: {
    syntax:
      '{ "type": "batch", "items": [{ "as": "$mat", "intent": { ... } }, { "intent": { "materialId": "$mat", ... } }] }',
    guidance:
      'Keep batches small and cohesive (e.g. one storey or one group of related catalog types). You can either pass explicit readable IDs (like "mat:concrete", "storey:1") or omit IDs and bind them with "as": "$alias" for references inside the same batch. Across separate commits, use the real IDs returned in createdIds / refMap.',
  },
  commonIntentsByCategory: {
    spatial: [
      'updateSite',
      'createBuilding',
      'updateBuilding',
      'createSection',
      'createStorey',
      'updateStorey',
      'resizeStorey',
      'createGridAxis',
      'createSpace',
      'updateSpace',
      'createZone',
    ],
    catalog: [
      'createMaterial',
      'updateMaterial',
      'createAssemblyType',
      'updateAssemblyType',
      'createOpeningType',
      'createProfileType',
      'createCurtainWallType',
      'createStairType',
      'createFamilyType',
    ],
    architecture: [
      'createWall',
      'updateWall',
      'createWallChain',
      'createOpening',
      'updateOpening',
      'createSlab',
      'updateSlab',
      'createRoof',
      'createCurtainWall',
      'createStair',
      'createRamp',
      'createRailing',
      'createShaft',
      'createCovering',
    ],
    structure: ['createColumn', 'createMember', 'createFooting', 'createReinforcement'],
    massingAndSite: [
      'createMass',
      'updateMass',
      'createSiteElement',
      'updateSiteElement',
      'createTerrain',
      'addTerrainPoints',
      'excavateTerrain',
      'createPhase',
    ],
    mepAndInstances: [
      'createMepSystem',
      'routeMepPolyline',
      'createFamilyInstance',
      'createGroup',
      'syncGroupFromTemplate',
    ],
    transformsAndDelete: ['moveEntity', 'pushPullEntity', 'deleteEntity'],
  },
};

const PATCH = {
  rule: 'PatchTransaction supports ONLY two atomic ops: replaceEntities (map of id -> FULL canonical Entity JSON) and deleteEntities (list of entity IDs). NEVER send partial objects in replaceEntities — missing required fields will fail validation, and omitted optional fields will be reset.',
  safePattern: [
    '1. Call bimbo_inspect({ id }) to read the complete canonical entity.',
    '2. Clone/modify the exact fields you want to update (keeping id, type, parent, and all existing fields intact).',
    '3. Call bimbo_patch({ docId, baseRevision, requestId, ops: [{ op: "replaceEntities", entities: { [id]: fullEntity } }] }).',
  ],
  deleteRule:
    'Deleting an entity with children or incoming references will be rejected unless all dependent entities are also deleted or updated in the same patch (or use bimbo_commit with { type: "deleteEntity", id, cascade: true }).',
};

const EXAMPLES = {
  note: 'All examples below are valid against the live BIMbo engine and demonstrate building a small house incrementally across separate commits rather than one giant transaction.',
  step0_createDoc: {
    tool: 'bimbo_create_doc',
    input: { id: 'house-demo', name: 'Small House Demo' },
    resultRevision: 0,
  },
  step1_catalog: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 0,
      requestId: 'step-1-catalog',
      intent: {
        type: 'batch',
        items: [
          {
            intent: {
              type: 'createMaterial',
              id: 'mat:concrete',
              name: 'Concrete C25',
              category: 'concrete',
              color: '#C8C8C4',
              opacity: 1.0,
            },
          },
          {
            intent: {
              type: 'createAssemblyType',
              id: 'asm:wall-250',
              name: 'Exterior Wall 250',
              usage: 'wall',
              layers: [{ materialId: 'mat:concrete', thickness: 0.25, role: 'structure' }],
            },
          },
          {
            intent: {
              type: 'createAssemblyType',
              id: 'asm:slab-200',
              name: 'Floor Slab 200',
              usage: 'slab',
              layers: [{ materialId: 'mat:concrete', thickness: 0.2, role: 'structure' }],
            },
          },
          {
            intent: {
              type: 'createOpeningType',
              id: 'otype:door-900',
              name: 'Entry Door 900x2100',
              kind: 'door',
              defaultWidth: 0.9,
              defaultHeight: 2.1,
              defaultSill: 0.0,
              operation: 'singleSwing',
            },
          },
        ],
      },
    },
    resultRevision: 1,
  },
  step2_buildingAndStorey: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 1,
      requestId: 'step-2-structure',
      intent: {
        type: 'batch',
        items: [
          {
            intent: {
              type: 'createBuilding',
              id: 'bldg:main',
              name: 'Main House',
              kind: 'residential',
            },
          },
          {
            intent: {
              type: 'createStorey',
              id: 'storey:1',
              buildingId: 'bldg:main',
              name: 'Ground Floor',
              elevation: 0.0,
              height: 3.0,
              kind: 'ground',
            },
          },
        ],
      },
    },
    resultRevision: 2,
  },
  step3_wallsAndSlab: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 2,
      requestId: 'step-3-shell',
      intent: {
        type: 'batch',
        items: [
          {
            intent: {
              type: 'createSlab',
              id: 'slab:ground',
              storeyId: 'storey:1',
              typeId: 'asm:slab-200',
              name: 'Ground Slab',
              kind: 'floor',
              geometry: {
                kind: 'polygon',
                outer: [
                  [0, 0],
                  [8, 0],
                  [8, 6],
                  [0, 6],
                ],
              },
              structural: true,
            },
          },
          {
            intent: {
              type: 'createWallChain',
              storeyId: 'storey:1',
              typeId: 'asm:wall-250',
              namePrefix: 'Ext Wall',
              points: [
                [0, 0],
                [8, 0],
                [8, 6],
                [0, 6],
              ],
              closed: true,
              height: 3.0,
              structural: true,
            },
          },
        ],
      },
    },
    resultRevision: 3,
  },
  step4_spaceAndOpening: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 3,
      requestId: 'step-4-room-door',
      intent: {
        type: 'batch',
        items: [
          {
            intent: {
              type: 'createSpace',
              id: 'space:living',
              storeyId: 'storey:1',
              name: 'Living Room',
              function: 'living',
              number: '101',
              geometry: {
                kind: 'polygon',
                outer: [
                  [0.15, 0.15],
                  [7.85, 0.15],
                  [7.85, 5.85],
                  [0.15, 5.85],
                ],
              },
            },
          },
          {
            intent: {
              type: 'createOpening',
              id: 'open:entry',
              wallId: '<ID of south wall returned in step-3 createdIds>',
              name: 'Entry Door',
              kind: 'door',
              typeId: 'otype:door-900',
              offsetAlongAxis: 2.0,
              sillHeight: 0.0,
            },
          },
        ],
      },
    },
    resultRevision: 4,
  },
  conceptualMassExample: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 4,
      requestId: 'step-5-mass',
      intent: {
        type: 'createMass',
        id: 'mass:annex',
        parentId: 'storey:1',
        name: 'Garden Pavilion Mass',
        usage: 'residential',
        form: {
          mode: 'extruded',
          base: {
            kind: 'polygon',
            outer: [
              [10, 0],
              [14, 0],
              [14, 4],
              [10, 4],
            ],
          },
          baseOffset: 0.0,
          height: 2.8,
        },
      },
    },
  },
  editExistingExample: {
    tool: 'bimbo_commit',
    input: {
      docId: 'house-demo',
      baseRevision: 5,
      requestId: 'step-6-resize-mass',
      intent: {
        type: 'pushPullEntity',
        entityId: 'mass:annex',
        deltaHeight: 0.6,
      },
    },
  },
};

export function getAgentGuide(topic: string = 'all'): Record<string, unknown> {
  const key = (topic || 'all').toLowerCase() as GuideTopic;
  switch (key) {
    case 'explore':
      return { topic: 'explore', explore: EXPLORE };
    case 'overview':
      return { topic: 'overview', overview: OVERVIEW };
    case 'workflow':
      return { topic: 'workflow', workflow: WORKFLOW };
    case 'geometry':
      return { topic: 'geometry', geometry: GEOMETRY };
    case 'intents':
      return { topic: 'intents', intents: INTENTS };
    case 'patch':
      return { topic: 'patch', patch: PATCH };
    case 'examples':
      return { topic: 'examples', examples: EXAMPLES };
    case 'all':
    default:
      return {
        topic: 'all',
        availableTopics: ['overview', 'explore', 'workflow', 'geometry', 'intents', 'patch', 'examples'],
        explore: EXPLORE,
        overview: OVERVIEW,
        workflow: WORKFLOW,
        geometry: GEOMETRY,
        intents: INTENTS,
        patch: PATCH,
        examples: EXAMPLES,
      };
  }
}
