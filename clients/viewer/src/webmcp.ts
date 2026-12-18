import { getChecks, getNorms, listDocs, type DocumentSummary } from './api';
import { getAgentGuide } from './agentGuide';
import { browse, compactChanges, comparisons } from './explore';
import { analyze } from './plugins/runtime';
import type { createPlugins } from './plugins';
import type { BimboSdkHandle } from './sdk';
import { t } from './i18n';
import { el } from './tools/helpers';

export enum Change {
  Intent = 'commit/intent',
  Patch = 'commit/patch',
  Undo = 'undo',
  Redo = 'redo',
}

type Args = Record<string, unknown>;
interface Tool {
  name: string;
  description: string;
  inputSchema: Args;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  execute(input: Args): Promise<unknown>;
}
interface ModelContext {
  registerTool(tool: Tool, options: { signal: AbortSignal }): Promise<void> | void;
}
interface Schema {
  oneOf: { properties: { type: { enum: string[] } } }[];
  definitions: Args;
}

export interface AgentHost {
  listDocs(): DocumentSummary[];
  createDoc(name: string, id?: string, switchTo?: boolean): Promise<DocumentSummary>;
  switchDoc(docId: string): Promise<void>;
  isStandalone?(): boolean;
  isDirty?(): boolean;
}

async function describe({ type, definition, entity }: Args) {
  const resp = await fetch('/api/v1/schema');
  if (!resp.ok) throw Error(resp.statusText);
  const schema: Schema = (await resp.json())[entity ? 'entity' : 'intent'];
  if (typeof definition === 'string' && Object.hasOwn(schema.definitions, definition))
    return schema.definitions[definition];
  const types = schema.oneOf.map((row) => row.properties.type.enum[0]);
  return schema.oneOf[types.indexOf(String(type))] ?? { types, definitions: Object.keys(schema.definitions) };
}

const str = { type: 'string', minLength: 1 };
const obj = { type: 'object' };
const base = { docId: str, baseRevision: { type: 'integer', minimum: 0 } };
const edit = { ...base, requestId: str };
const expect = Object.keys(base);
const write = Object.keys(edit);

export interface AgentBridge {
  tools: Tool[];
  execute(name: string, input?: Args): Promise<unknown>;
}

// One implementation for native WebMCP and same-tab automation in older browsers.
// Permission belongs to this tab (and current document in server mode). Never infer it from human edit mode.
export function connectAgent(
  handle: BimboSdkHandle,
  ui: { agent: HTMLButtonElement; agentPanel: HTMLElement },
  plugins: ReturnType<typeof createPlugins>,
  ready: () => boolean,
  view: () => Args,
  notify: (message: string) => void,
  name: (id: string) => string,
  host?: AgentHost,
) {
  const b = handle.sdk;
  const tools: Tool[] = [];
  // In server mode, string scopes permission to one docId (or true when no doc is open yet).
  // In standalone single-file HTML mode, true scopes permission to the local in-memory file session.
  let allowed: string | boolean | null = null;
  let preserveOnSwitch = false;
  let latest = -1;
  let version = 0;
  let native = false;
  const isStandalone = () => host?.isStandalone?.() ?? false;
  const hasPermission = () => {
    if (!allowed) return false;
    if (allowed === true) return true;
    return allowed === b.docId();
  };
  const writable = () => hasPermission() && ready() && !document.querySelector('dialog[open]');
  const writableForDocMgmt = () => hasPermission() && !document.querySelector('dialog[open]');
  const allow = el('button', 'btn');
  const status = el('div', 'summary-line');
  const hint = el('div', 'summary-line');
  const log = el('div', 'agent-log');
  const undo = el('button', 'btn', t('Undo agent change'));
  ui.agentPanel.append(status, hint, allow, log, undo);
  function paint() {
    const active = hasPermission();
    ui.agent.setAttribute('aria-pressed', String(active));
    ui.agent.title = 'WebMCP · ' + (active ? t('Agent can edit this project') : t('Agent access'));
    allow.textContent = active ? t('Stop agent editing') : t('Allow agent editing');
    allow.disabled = false;
    allow.classList.toggle('primary-action', !active);
    status.textContent =
      (native ? 'WebMCP' : t('Browser SDK only')) +
      ' · ' +
      (active ? t('Editing enabled') : t('Read only')) +
      ' · ' +
      (b.docId() ?? '—');
    hint.textContent =
      (!native ? t('Native WebMCP is unavailable. Use window.bimbo.agent in this tab.') + ' ' : '') +
      (isStandalone()
        ? t('Changes stay in memory until you save the HTML file (Cmd/Ctrl+S).')
        : t('Edits are saved immediately. Access ends when you switch projects or reload this tab.'));
    plugins.refresh();
    undo.hidden = latest < 0;
    undo.disabled = !ready() || latest !== b.revision();
  }
  allow.onclick = () => {
    if (hasPermission()) {
      allowed = null;
    } else if (isStandalone() || !b.docId()) {
      allowed = true;
    } else {
      allowed = b.docId();
    }
    paint();
  };
  function guard(input: Args) {
    if (!ready() || !b.docId() || input.docId !== b.docId() || input.baseRevision !== b.revision())
      throw Error('Document or revision changed. Read bimbo_context again.');
  }
  async function change(kind: Change, input: Args, humanUndo = false) {
    guard(input);
    if (!(humanUndo && kind === Change.Undo && latest === b.revision()) && !writable())
      throw Error('Agent editing is off or paused. Only the user can enable it in WebMCP.');
    if (typeof input.requestId !== 'string' || !input.requestId.trim()) throw Error('Missing requestId');
    const before = version;
    const result = await handle.agentWrite(kind, input.requestId, input.intent, input.ops);
    const revision = Number(input.baseRevision) + 1;
    if (before === version) {
      latest = kind === Change.Undo ? -1 : revision;
      const title =
        kind === Change.Undo
          ? t('Undo')
          : kind === Change.Redo
            ? t('Redo')
            : kind === Change.Patch
              ? t('Model changes')
              : t('Agent edit');
      const text = 'WebMCP · r' + revision + ' · ' + title;
      const row = el('details');
      row.append(el('summary', '', 'r' + revision + ' · ' + title));
      const ids = [...(result.createdIds ?? []), ...(result.updatedIds ?? [])];
      const removed = result.deletedIds ?? [];
      row.append(
        el(
          'div',
          'summary-line',
          t('Written') + ' ' + ids.length + ' · ' + t('Deleted') + ' ' + removed.length,
        ),
      );
      // Large batches stay collapsed. Build their links only for an explicit review.
      row.ontoggle = () => {
        if (!row.open || row.childElementCount > 2) return;
        for (const id of ids) {
          const inspect = el('button', 'entity-link', name(id));
          inspect.append(el('small', '', id));
          inspect.title = id;
          inspect.onclick = () => {
            void b.select(id);
          };
          row.append(inspect);
        }
        for (const id of removed) row.append(el('del', '', id));
      };
      log.prepend(row);
      if (log.childElementCount > 6) log.lastChild?.remove();
      paint();
      notify(text);
    }
    const reply = kind === Change.Intent && input.compact === true ? compactChanges(result) : result;
    return { docId: input.docId, revision, requestId: input.requestId, ...reply };
  }
  undo.onclick = () => {
    void change(
      Change.Undo,
      { docId: b.docId(), baseRevision: latest, requestId: crypto.randomUUID() },
      true,
    ).catch((e) => notify(String(e)));
  };
  function add(
    name: string,
    description: string,
    properties: Args,
    required: string[],
    run: (input: Args) => unknown,
    readOnlyHint = true,
  ) {
    tools.push({
      name: 'bimbo_' + name,
      description,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      annotations: { readOnlyHint, untrustedContentHint: true },
      async execute(input = {}) {
        try {
          if (required.some((key) => input[key] === undefined))
            throw Error('Required: ' + required.join(', '));
          return await run(input);
        } catch (error) {
          // A thrown error becomes an opaque OperationError in Chrome.
          return {
            isError: true,
            error: error instanceof Error ? error.message : String(error),
            docId: b.docId(),
            revision: b.revision(),
          };
        }
      },
    });
  }
  add(
    'guide',
    'Read BIMbo documentation (Z-up meters). Choose one topic for targeted help. For individual fields or examples use bimbo_explore with /guide/{topic}/{key}.',
    {
      topic: {
        enum: ['all', 'overview', 'explore', 'workflow', 'geometry', 'intents', 'patch', 'examples'],
      },
    },
    [],
    ({ topic }) => getAgentGuide(typeof topic === 'string' ? topic : 'all'),
  );
  add(
    'context',
    'Read active BIM project, revision, available documents, write permission, selection, tools, and view state. Read before editing. You do NOT need to build or edit everything in one transaction — prefer small incremental commits and call bimbo_guide for format documentation.',
    {},
    [],
    () => ({
      docId: b.docId(),
      revision: b.revision(),
      ready: ready(),
      writable: writable(),
      canCreateDoc: writableForDocMgmt(),
      standalone: isStandalone(),
      dirty: host?.isDirty?.() ?? false,
      docs: host?.listDocs() ?? [],
      selection: b.getSelection(),
      storey: b.getActiveStorey(),
      tool: b.getActiveTool(),
      guideHint: 'Use bimbo_explore() for a compact inventory or pass code to analyze in one call. bimbo_guide({topic:"explore"}) shows examples.',
      ...view(),
    }),
  );
  add(
    'explore',
    'Read-only search. Jump to /tree, /types/Wall, /entities/{id}/field, /schema, /reports or /guide. grep finds keys and values (literal, case insensitive), where ANDs typed comparisons. fields selects columns including storey.elevation. limit caps hits, limit:1 samples field paths, count:true returns counts only. Pass result.next verbatim. For joins or aggregates pass code, an async JS body returning JSON via bim.pages, bim.get, bim.storeyOf, bim.query, bim.plan. See bimbo_guide({topic:"explore"}).',
    {
      ...base, path: str, filter: obj, grep: str,
      count: { type: 'boolean' },
      fields: { type: 'array', items: str, maxItems: 12 },
      where: {
        type: 'array', maxItems: 12, items: {
          type: 'object', required: ['field', 'op'], additionalProperties: false,
          properties: { field: str, op: { enum: comparisons }, value: {} },
        },
      },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      offset: { type: 'integer', minimum: 0 },
      code: { type: 'string', minLength: 1, maxLength: 16000 },
    },
    [],
    async input => {
      const docId = input.docId === undefined ? b.docId() : input.docId;
      const baseRevision = input.baseRevision === undefined ? b.revision() : input.baseRevision;
      const check = () => guard({ docId, baseRevision });
      if (!b.docId()) throw Error('Open a document or use bimbo_create_doc first.');
      const code = input.code;
      if (code === undefined) {
        const page = await browse(b, input, check);
        check();
        return { docId, revision: baseRevision, selection: b.getSelection(), writable: writable(), ...page };
      }
      if (Object.keys(input).some(k => !['docId', 'baseRevision', 'code'].includes(k)))
        throw Error('Use either a path query or code. Inside code use bim.page(path, options).');
      if (typeof code !== 'string' || !code.trim() || code.length > 16000)
        throw Error('Expected 1–16000 characters of JavaScript.');
      const { context, reads, value } = await analyze(b, code, check);
      if (value === undefined) throw Error('Return a JSON value from your script.');
      if (new TextEncoder().encode(JSON.stringify(value)).length > 16000)
        throw Error('Result exceeds 16000 bytes. Aggregate, select fields or return a sample.');
      return { docId, revision: baseRevision, selection: context.selection, writable: writable(), reads, result: value };
    },
  );
  add(
    'list_docs',
    'List all BIM documents loaded in this workspace/file with IDs, names, revisions, and entity counts.',
    {},
    [],
    async () => {
      const docs = await listDocs();
      return { activeDocId: b.docId(), docs };
    },
  );
  add(
    'create_doc',
    'Create a new empty BIM document from scratch (initialized with root Site "site:main" at revision 0) and optionally switch to it. After creating, build the model incrementally across multiple small bimbo_commit calls (catalog types -> building/storeys -> walls/slabs/masses -> openings/spaces -> MEP/site) rather than one giant transaction.',
    {
      name: str,
      id: str,
      switchTo: { type: 'boolean' },
    },
    ['name'],
    async (input) => {
      if (!writableForDocMgmt())
        throw Error('Agent editing is off or paused. Only the user can enable it in WebMCP.');
      if (!host) throw Error('Document creation is unavailable in this host.');
      const docName = String(input.name);
      const docId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined;
      const switchTo = input.switchTo !== false;
      preserveOnSwitch = true;
      try {
        const created = await host.createDoc(docName, docId, switchTo);
        if (switchTo && allowed !== true) allowed = created.id;
        paint();
        notify('WebMCP · ' + t('New project') + ' · ' + created.id);
        return {
          docId: created.id,
          name: created.name,
          revision: created.revision,
          rootSiteId: 'site:main',
          switched: switchTo,
          nextStep:
            'Now commit incrementally using bimbo_commit (baseRevision: 0): first catalog materials/types, then building & storeys, then geometry level by level. Call bimbo_guide({ topic: "examples" }) for runnable examples.',
        };
      } finally {
        preserveOnSwitch = false;
      }
    },
    false,
  );
  add(
    'switch_doc',
    'Switch the active document shown in the viewer to another existing document ID from bimbo_list_docs.',
    { docId: str },
    ['docId'],
    async ({ docId }) => {
      if (!host) throw Error('Document switching is unavailable in this host.');
      const target = String(docId);
      const docs = await listDocs();
      if (!docs.some((d) => d.id === target)) throw Error('Document not found: ' + target);
      const keep = isStandalone() && hasPermission();
      preserveOnSwitch = keep;
      try {
        await host.switchDoc(target);
        paint();
      } finally {
        preserveOnSwitch = false;
      }
      return {
        docId: b.docId(),
        revision: b.revision(),
        ready: ready(),
        writable: writable(),
      };
    },
    false,
  );
  add(
    'schema',
    'Inspect a schema by type (intent: createStorey, entity: Storey with entity=true) or definition name. Omit type to list names.',
    { type: str, definition: str, entity: { type: 'boolean' } },
    [],
    describe,
  );
  add(
    'query',
    'Find entities in the current document. Filter by types (PascalCase array), storeyId, parentId, nameContains, asOfPhaseId, offset, limit, compact. Defaults to 50 compact rows.',
    { filter: obj },
    [],
    ({ filter }) => b.query({ compact: true, limit: 50, ...(filter as Args) }),
  );
  add(
    'inspect',
    'Read one full canonical entity with its parent, children, type, instances, and bounds. Always call this before replacing an entity with bimbo_patch.',
    { id: str },
    ['id'],
    ({ id }) => b.inspect(String(id)),
  );
  add(
    'report',
    'Read soft diagnostics (checks), 3D clashes, room/MEP coordination, quantities, or building norms for the current model.',
    { report: { enum: ['checks', 'clashes', 'coordination', 'quantities', 'norms'] } },
    ['report'],
    ({ report }) => {
      if (!b.docId()) throw Error('No document');
      switch (report) {
        case 'checks':
          return getChecks(b.docId()!);
        case 'clashes':
          return b.clashes();
        case 'coordination':
          return b.coordination();
        case 'quantities':
          return b.quantities();
        case 'norms':
          return getNorms(b.docId()!);
        default:
          throw Error('Unknown report');
      }
    },
  );
  add(
    'plan',
    'Dry-run an intent without writing. Use compact:true for counts and first 20 IDs per change kind. Omit for the full patch and all diagnostics.',
    { ...base, intent: obj, compact: { type: 'boolean' } },
    [...expect, 'intent'],
    async (input) => {
      guard(input);
      const result = (await b.plan(input.intent, { compact: input.compact === true })) as { patch: { baseRevision: number } };
      guard(input);
      if (result.patch.baseRevision !== input.baseRevision) throw Error('Stale plan');
      return result;
    },
  );
  add(
    'commit',
    'Commit one BIM intent or a small batch {type:"batch",items:[{as?:"$ref",intent:{...}}]} as a new revision. IMPORTANT: You do NOT have to build or change the whole model in one transaction — prefer sequential small commits (e.g. catalog -> structure/storeys -> one floor/system at a time), passing the returned revision as the next baseRevision with a fresh unique requestId. Use bimbo_guide and bimbo_schema for exact fields.',
    { ...edit, intent: obj, compact: { type: 'boolean', description: 'Return counts and the first 20 IDs per change kind. Omit to receive all IDs, aliases and diagnostics.' } },
    [...write, 'intent'],
    (input) => change(Change.Intent, input),
    false,
  );
  add(
    'patch',
    'Apply full canonical entities atomically via replaceEntities (map of id -> COMPLETE entity) or deleteEntities (ids). Never send partial entities (inspect first!). Prefer small focused patches over one giant transaction; pass current docId, baseRevision, and unique requestId.',
    {
      ...edit,
      ops: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            op: { enum: ['replaceEntities', 'deleteEntities'] },
            entities: obj,
            ids: { type: 'array', items: str },
          },
          required: ['op'],
        },
      },
    },
    [...write, 'ops'],
    (input) => change(Change.Patch, input),
    false,
  );
  for (const kind of [Change.Undo, Change.Redo]) {
    add(
      kind,
      kind + ' the latest project change (creates a new append-only revision). Check revision and user intent first.',
      edit,
      write,
      (input) => change(kind, input),
      false,
    );
  }
  plugins.register(add);
  b.agent = {
    tools,
    async execute(name, input = {}) {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw Error('Unknown BIMbo tool');
      return tool.execute(input);
    },
  };
  const ctx =
    (document as Document & { modelContext?: ModelContext }).modelContext ??
    (navigator as Navigator & { modelContext?: ModelContext }).modelContext;
  if (ctx?.registerTool) {
    const controller = new AbortController();
    void Promise.all(tools.map(async (tool) => ctx.registerTool(tool, { signal: controller.signal })))
      .then(() => {
        native = true;
        paint();
      })
      .catch((err) => {
        controller.abort();
        console.warn('WebMCP registration failed', err);
      });
  }
  paint();
  return {
    paint,
    reset() {
      plugins.reset();
      version++;
      if (!preserveOnSwitch) {
        allowed = null;
      }
      latest = -1;
      log.replaceChildren();
      paint();
    },
  };
}
