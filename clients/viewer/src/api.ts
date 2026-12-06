export type Point3 = [number, number, number];

export interface Aabb3 {
  min: Point3;
  max: Point3;
}

export interface DocumentSummary {
  id: string;
  name: string;
  revision: number;
  entityCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface StoreyOverview {
  id: string;
  name: string;
  sectionId?: string | null;
  elevation: number;
  height: number;
  countsByType: Record<string, number>;
}

export interface SectionOverview {
  id: string;
  name: string;
  sectionCode?: string | null;
  storeys: StoreyOverview[];
  gridAxisCount: number;
  zoneCount: number;
}

export interface BuildingOverview {
  id: string;
  name: string;
  sections: SectionOverview[];
  storeys: StoreyOverview[];
  gridAxisCount: number;
  zoneCount: number;
}

export interface DocumentSummaryView {
  docId: string;
  name: string;
  revision: number;
  countsByType: Record<string, number>;
  sectionCount: number;
  zoneCount: number;
  buildings: BuildingOverview[];
  worldAabb: Aabb3 | null;
}

export interface RenderMesh {
  entityId: string;
  entityType: string;
  name: string;
  buildingId: string | null;
  storeyId: string | null;
  materialId: string | null;
  color: string;
  opacity: number;
  positions: Point3[];
  normals: Point3[];
  indices: number[];
  aabb: Aabb3;
}

export interface RenderLine {
  entityId: string;
  entityType: string;
  label: string;
  buildingId: string | null;
  start: Point3;
  end: Point3;
  color: string;
}

export interface InstanceMeshRef {
  entityId: string;
  sha256: string;
  format: string;
  transform: number[];
  mirrored: boolean;
  materialOverrideColor?: string | null;
  bbox: Aabb3;
}

export interface RenderPlan {
  revision: number;
  meshes: RenderMesh[];
  instances?: InstanceMeshRef[];
  lines: RenderLine[];
  worldAabb: Aabb3 | null;
}

export interface RenderPlanOptions {
  storeyIds?: string[];
  spaces?: boolean;
  openings?: boolean;
  grid?: boolean;
  phaseId?: string;
  includeRebar?: boolean;
  maxChordErr?: number;
}

export type ClashKind = 'mepStructural' | 'mepArchitectural' | 'mepMep';

export interface ClashReport {
  kind: ClashKind;
  entityA: string;
  entityB: string;
  penetrationM: number;
  point: Point3;
}

export interface ClashesResponse {
  docId: string;
  clearanceM: number;
  total: number;
  clashes: ClashReport[];
}

export interface QuantityReport {
  docId: string;
  revision: number;
  asOfPhaseId?: string | null;
  totalGrossFloorAreaM2: number;
  totalSpaceAreaM2: number;
  massVolumeByUsage: Record<string, number>;
  rebarMassKg: number;
  entityCounts: Record<string, number>;
}

export interface CompactEntity {
  id: string;
  type: string;
  name: string;
  parent: string | null;
  mark?: string;
  typeId?: string;
  aabb?: Aabb3;
}

export interface EntityRecord {
  id: string;
  type: string;
  name: string;
  parent: string | null;
  [key: string]: unknown;
}

export interface PhaseEntity extends EntityRecord {
  type: 'Phase';
  order: number;
  kind: string;
}

export interface QueryResult<T = CompactEntity> {
  revision: number;
  total: number;
  items: T[];
}

export interface InspectResult {
  revision: number;
  entity: EntityRecord;
  aabb: Aabb3 | null;
  parent: EntityRecord | null;
  children: EntityRecord[];
  typeEntity: EntityRecord | null;
  instanceIds: string[];
}

export interface ChangeSet {
  docId: string;
  requestId: string;
  revision: number;
  actor: string;
  kind: 'commit' | 'undo' | 'redo';
  transaction: unknown;
}

export type WsServerMessage =
  | { type: 'snapshot'; docId: string; model: { revision: number } }
  | {
      type: 'changeSet';
      docId: string;
      changeSet: ChangeSet;
      invalidatedIds: string[];
    }
  | { type: 'resyncRequired'; docId: string; currentRevision: number }
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string };

export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, init);
  if (!resp.ok) {
    let detail = `${resp.status} ${resp.statusText}`;
    try {
      const errBody = (await resp.json()) as { message?: string; code?: string };
      if (errBody.message) {
        detail = errBody.code ? `${errBody.code}: ${errBody.message}` : errBody.message;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(detail);
  }
  return (await resp.json()) as T;
}

export function assetUrl(sha256: string): string {
  return `/api/assets/${encodeURIComponent(sha256)}`;
}

export async function listDocs(): Promise<DocumentSummary[]> {
  return fetchJson<DocumentSummary[]>('/api/v1/docs');
}

export async function getSummary(docId: string): Promise<DocumentSummaryView> {
  return fetchJson<DocumentSummaryView>(
    `/api/v1/docs/${encodeURIComponent(docId)}/summary`,
  );
}

export async function getRenderPlan(
  docId: string,
  opts: RenderPlanOptions,
): Promise<RenderPlan> {
  const params = new URLSearchParams();
  if (opts.storeyIds && opts.storeyIds.length > 0) {
    params.set('storeyIds', opts.storeyIds.join(','));
  }
  if (opts.spaces !== undefined) {
    params.set('spaces', String(opts.spaces));
  }
  if (opts.openings !== undefined) {
    params.set('openings', String(opts.openings));
  }
  if (opts.grid !== undefined) {
    params.set('grid', String(opts.grid));
  }
  if (opts.phaseId) {
    params.set('phaseId', opts.phaseId);
  }
  if (opts.includeRebar !== undefined) {
    params.set('includeRebar', String(opts.includeRebar));
  }
  if (opts.maxChordErr !== undefined) {
    params.set('maxChordErr', String(opts.maxChordErr));
  }
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return fetchJson<RenderPlan>(
    `/api/v1/docs/${encodeURIComponent(docId)}/render-plan${suffix}`,
  );
}

export async function getClashes(
  docId: string,
  clearance = 0,
): Promise<ClashesResponse> {
  const params = new URLSearchParams({ clearance: String(clearance) });
  return fetchJson<ClashesResponse>(
    `/api/v1/docs/${encodeURIComponent(docId)}/clashes?${params.toString()}`,
  );
}

export async function getQuantities(
  docId: string,
  phaseId?: string,
): Promise<QuantityReport> {
  const params = new URLSearchParams();
  if (phaseId) {
    params.set('phaseId', phaseId);
  }
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return fetchJson<QuantityReport>(
    `/api/v1/docs/${encodeURIComponent(docId)}/quantities${suffix}`,
  );
}

export async function inspectEntity(
  docId: string,
  entityId: string,
): Promise<InspectResult> {
  return fetchJson<InspectResult>(
    `/api/v1/docs/${encodeURIComponent(docId)}/entities/${encodeURIComponent(entityId)}?parent=true&children=true&type=true&instances=true`,
  );
}

export async function queryAllCompactEntities(
  docId: string,
  asOfPhaseId?: string,
): Promise<CompactEntity[]> {
  const all: CompactEntity[] = [];
  let offset = 0;
  const limit = 1000;

  while (true) {
    const body: Record<string, unknown> = {
      compact: true,
      offset,
      limit,
    };
    if (asOfPhaseId) {
      body.asOfPhaseId = asOfPhaseId;
    }
    const page = await fetchJson<QueryResult<CompactEntity>>(
      `/api/v1/docs/${encodeURIComponent(docId)}/query`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    all.push(...page.items);
    if (all.length >= page.total || page.items.length === 0) {
      break;
    }
    offset += page.items.length;
  }

  return all;
}

export async function queryPhases(docId: string): Promise<PhaseEntity[]> {
  const res = await fetchJson<QueryResult<PhaseEntity>>(
    `/api/v1/docs/${encodeURIComponent(docId)}/query`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        types: ['Phase'],
        compact: false,
        limit: 1000,
      }),
    },
  );
  return [...res.items].sort((a, b) => a.order - b.order);
}

export async function getStoreySvg(
  docId: string,
  storeyId: string,
  opts: {
    width?: number;
    height?: number;
    grid?: boolean;
    spaces?: boolean;
    labels?: boolean;
  } = {},
): Promise<string> {
  const params = new URLSearchParams();
  params.set('width', String(opts.width ?? 1200));
  params.set('height', String(opts.height ?? 800));
  params.set('grid', String(opts.grid ?? true));
  params.set('spaces', String(opts.spaces ?? true));
  params.set('labels', String(opts.labels ?? true));
  const resp = await fetch(
    `/api/v1/docs/${encodeURIComponent(docId)}/storeys/${encodeURIComponent(storeyId)}/svg?${params.toString()}`,
  );
  if (!resp.ok) {
    throw new Error(`SVG request failed (${resp.status})`);
  }
  return resp.text();
}

export interface WsClientCallbacks {
  onStatusChange: (status: WsConnectionStatus) => void;
  onSnapshot: (docId: string, revision: number) => void;
  onChangeSet: (docId: string, revision: number, invalidatedIds: string[]) => void;
  onResyncRequired: (docId: string, currentRevision: number) => void;
  onError: (code: string, message: string) => void;
}

export class BimboWsClient {
  private ws: WebSocket | null = null;
  private docId: string | null = null;
  private reconnectDelayMs = 500;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private disposed = false;
  private readonly callbacks: WsClientCallbacks;

  constructor(callbacks: WsClientCallbacks) {
    this.callbacks = callbacks;
  }

  connect(): void {
    if (this.disposed) return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.clearReconnectTimer();
    this.callbacks.onStatusChange('connecting');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws || this.disposed) return;
      this.reconnectDelayMs = 500;
      this.callbacks.onStatusChange('connected');
      if (this.docId) {
        this.send({ type: 'subscribe', docId: this.docId });
      }
      this.startPing();
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws || typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as WsServerMessage;
        switch (msg.type) {
          case 'snapshot':
            this.callbacks.onSnapshot(msg.docId, msg.model.revision);
            break;
          case 'changeSet':
            this.callbacks.onChangeSet(
              msg.docId,
              msg.changeSet.revision,
              msg.invalidatedIds ?? [],
            );
            break;
          case 'resyncRequired':
            this.callbacks.onResyncRequired(msg.docId, msg.currentRevision);
            break;
          case 'error':
            this.callbacks.onError(msg.code, msg.message);
            break;
          case 'pong':
            break;
        }
      } catch {
        // ignore malformed WS frames
      }
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      this.callbacks.onStatusChange('disconnected');
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      ws.close();
    });
  }

  subscribe(docId: string | null): void {
    const prev = this.docId;
    if (prev === docId) return;
    if (prev && this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: 'unsubscribe', docId: prev });
    }
    this.docId = docId;
    if (docId && this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: 'subscribe', docId });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.stopPing();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private send(payload: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'ping' });
    }, 25_000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, 15_000);
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }
}
