import {
  getClashes,
  getQuantities,
  inspectEntity,
  type ClashesResponse,
  type InspectResult,
  type Point3,
  type QuantityReport,
} from './api';
import type { BimViewport, PreviewLine, PreviewMesh } from './viewport';

export type { PreviewLine, PreviewMesh } from './viewport';

export interface ActiveStoreyInfo {
  id: string;
  elevation: number;
}

export interface BimboToolInfo {
  id: string;
  label: string;
  hotkey?: string;
  hint?: string;
}

export interface BimboTool extends BimboToolInfo {
  onActivate?: () => void | Promise<void>;
  onDeactivate?: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  onSelectionChange?: (entityId: string | null) => void;
  renderOptions?: (container: HTMLElement) => void;
}

export interface BimboSdkContext {
  getDocId: () => string | null;
  getRevision: () => number;
  getSelection: () => string | null;
  getActiveStorey: () => ActiveStoreyInfo | null;
  select: (entityId: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  viewport: BimViewport;
  onToolsChange?: () => void;
  onActiveToolChange?: (id: string, tool: BimboTool) => void;
  onStatus?: (text: string) => void;
}

export interface BimboSdk {
  docId: () => string | null;
  revision: () => number;
  getSelection: () => string | null;
  select: (entityId: string | null) => Promise<void>;
  onSelectionChange: (cb: (entityId: string | null) => void) => () => void;
  getActiveStorey: () => ActiveStoreyInfo | null;
  plan: (intent: unknown) => Promise<unknown>;
  commit: (intent: unknown, requestId?: string) => Promise<unknown>;
  undo: (requestId?: string) => Promise<unknown>;
  redo: (requestId?: string) => Promise<unknown>;
  query: (filter?: Record<string, unknown>) => Promise<unknown>;
  inspect: (id: string) => Promise<InspectResult>;
  clashes: (clearance?: number) => Promise<ClashesResponse>;
  quantities: (phaseId?: string) => Promise<QuantityReport>;
  pickEntity: () => Promise<string | null>;
  pickPoint: (
    zPlane?: number,
    onHover?: (pt: Point3) => void,
  ) => Promise<Point3 | null>;
  cancelPick: () => void;
  setPreview: (meshes: PreviewMesh[]) => void;
  setPreviewLines: (lines: PreviewLine[]) => void;
  clearPreview: () => void;
  showStatus: (text: string) => void;
  registerTool: (tool: BimboTool) => void;
  setActiveTool: (id: string) => void;
  getActiveTool: () => string;
  listTools: () => BimboToolInfo[];
}

declare global {
  interface Window {
    bimbo?: BimboSdk;
  }
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!resp.ok) {
    const msg =
      typeof parsed === 'object' &&
      parsed !== null &&
      'message' in parsed &&
      typeof (parsed as { message: unknown }).message === 'string'
        ? (parsed as { message: string }).message
        : `${resp.status} ${resp.statusText}`;
    throw new Error(msg);
  }
  return parsed;
}

function requireDocId(ctx: BimboSdkContext): string {
  const id = ctx.getDocId();
  if (!id) {
    throw new Error('No active document selected');
  }
  return id;
}

function makeRequestId(provided?: string): string {
  if (provided && provided.length > 0) return provided;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sdk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface BimboSdkHandle {
  sdk: BimboSdk;
  notifySelectionChange: (entityId: string | null) => void;
  getTool: (id: string) => BimboTool | undefined;
  handleKeyDown: (e: KeyboardEvent) => void;
}

export function createBimboSdk(ctx: BimboSdkContext): BimboSdkHandle {
  const tools = new Map<string, BimboTool>();
  const selectionListeners = new Set<(entityId: string | null) => void>();
  let activeToolId = 'select';
  let activationSeq = 0;

  const setActiveTool = (id: string): void => {
    const next = tools.get(id);
    if (!next) return;
    const prev = tools.get(activeToolId);
    activationSeq += 1;
    const mySeq = activationSeq;

    ctx.viewport.cancelPick();
    ctx.viewport.clearPreview();
    if (prev && prev.id !== id) {
      prev.onDeactivate?.();
    }
    activeToolId = id;
    ctx.onStatus?.(next.hint ?? next.label);
    ctx.onActiveToolChange?.(id, next);

    Promise.resolve(next.onActivate?.()).catch((err) => {
      if (mySeq === activationSeq) {
        ctx.onStatus?.(
          `${next.label} error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  };

  const sdk: BimboSdk = {
    docId: () => ctx.getDocId(),
    revision: () => ctx.getRevision(),
    getSelection: () => ctx.getSelection(),
    select: (entityId) => ctx.select(entityId),

    onSelectionChange: (cb) => {
      selectionListeners.add(cb);
      return () => {
        selectionListeners.delete(cb);
      };
    },

    getActiveStorey: () => ctx.getActiveStorey(),

    plan: (intent) => {
      const id = requireDocId(ctx);
      return postJson(`/api/v1/docs/${encodeURIComponent(id)}/plan`, {
        intent,
      });
    },

    commit: async (intent, requestId) => {
      const id = requireDocId(ctx);
      const res = await postJson(
        `/api/v1/docs/${encodeURIComponent(id)}/commit/intent`,
        {
          requestId: makeRequestId(requestId),
          baseRevision: ctx.getRevision(),
          actor: 'sdk',
          intent,
        },
      );
      await ctx.refresh();
      return res;
    },

    undo: async (requestId) => {
      const id = requireDocId(ctx);
      const res = await postJson(
        `/api/v1/docs/${encodeURIComponent(id)}/undo`,
        {
          requestId: makeRequestId(requestId),
          baseRevision: ctx.getRevision(),
          actor: 'sdk',
        },
      );
      await ctx.refresh();
      return res;
    },

    redo: async (requestId) => {
      const id = requireDocId(ctx);
      const res = await postJson(
        `/api/v1/docs/${encodeURIComponent(id)}/redo`,
        {
          requestId: makeRequestId(requestId),
          baseRevision: ctx.getRevision(),
          actor: 'sdk',
        },
      );
      await ctx.refresh();
      return res;
    },

    query: (filter = {}) => {
      const id = requireDocId(ctx);
      return postJson(`/api/v1/docs/${encodeURIComponent(id)}/query`, filter);
    },

    inspect: (entityId) => inspectEntity(requireDocId(ctx), entityId),
    clashes: (clearance = 0) => getClashes(requireDocId(ctx), clearance),
    quantities: (phaseId) => getQuantities(requireDocId(ctx), phaseId),

    pickEntity: () => ctx.viewport.pickEntity(),
    pickPoint: (zPlane, onHover) => ctx.viewport.pickPoint(zPlane, onHover),
    cancelPick: () => ctx.viewport.cancelPick(),
    setPreview: (meshes) => ctx.viewport.setPreview(meshes),
    setPreviewLines: (lines) => ctx.viewport.setPreviewLines(lines),
    clearPreview: () => ctx.viewport.clearPreview(),
    showStatus: (text) => ctx.onStatus?.(text),

    registerTool: (tool) => {
      tools.set(tool.id, tool);
      ctx.onToolsChange?.();
    },

    setActiveTool,
    getActiveTool: () => activeToolId,
    listTools: () =>
      Array.from(tools.values()).map(({ id, label, hotkey, hint }) => ({
        id,
        label,
        hotkey,
        hint,
      })),
  };

  window.bimbo = sdk;

  const notifySelectionChange = (entityId: string | null): void => {
    const active = tools.get(activeToolId);
    active?.onSelectionChange?.(entityId);
    for (const cb of selectionListeners) {
      cb(entityId);
    }
  };

  const handleKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    const active = tools.get(activeToolId);
    active?.onKeyDown?.(e);
    if (e.defaultPrevented) return;

    if (e.key === 'Escape' && activeToolId !== 'select' && tools.has('select')) {
      e.preventDefault();
      setActiveTool('select');
      return;
    }

    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1) {
      const upper = e.key.toUpperCase();
      for (const tool of tools.values()) {
        if (tool.hotkey && tool.hotkey.toUpperCase() === upper) {
          e.preventDefault();
          setActiveTool(tool.id);
          return;
        }
      }
    }
  };

  return {
    sdk,
    notifySelectionChange,
    getTool: (id) => tools.get(id),
    handleKeyDown,
  };
}
