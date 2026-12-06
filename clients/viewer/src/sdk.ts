import {
  getClashes,
  getQuantities,
  inspectEntity,
  type ClashesResponse,
  type InspectResult,
  type Point3,
  type QuantityReport,
} from './api';
import type { BimViewport, PreviewMesh } from './viewport';

export type { PreviewMesh } from './viewport';

export interface BimboSdkContext {
  getDocId: () => string | null;
  getRevision: () => number;
  getSelection: () => string | null;
  select: (entityId: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  viewport: BimViewport;
}

export interface BimboSdk {
  docId: () => string | null;
  revision: () => number;
  getSelection: () => string | null;
  select: (entityId: string | null) => Promise<void>;
  plan: (intent: unknown) => Promise<unknown>;
  commit: (intent: unknown, requestId?: string) => Promise<unknown>;
  undo: (requestId?: string) => Promise<unknown>;
  redo: (requestId?: string) => Promise<unknown>;
  query: (filter?: Record<string, unknown>) => Promise<unknown>;
  inspect: (id: string) => Promise<InspectResult>;
  clashes: (clearance?: number) => Promise<ClashesResponse>;
  quantities: (phaseId?: string) => Promise<QuantityReport>;
  pickEntity: () => Promise<string | null>;
  pickPoint: (zPlane?: number) => Promise<Point3 | null>;
  setPreview: (meshes: PreviewMesh[]) => void;
  clearPreview: () => void;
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

export function createBimboSdk(ctx: BimboSdkContext): BimboSdk {
  const sdk: BimboSdk = {
    docId: () => ctx.getDocId(),
    revision: () => ctx.getRevision(),
    getSelection: () => ctx.getSelection(),
    select: (entityId) => ctx.select(entityId),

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
    pickPoint: (zPlane = 0) => ctx.viewport.pickPoint(zPlane),
    setPreview: (meshes) => ctx.viewport.setPreview(meshes),
    clearPreview: () => ctx.viewport.clearPreview(),
  };

  window.bimbo = sdk;
  return sdk;
}
