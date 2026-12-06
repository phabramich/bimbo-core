import './style.css';
import {
  BimboWsClient,
  HttpStatusError,
  fetchRenderPlanBinary,
  getClashes,
  getQuantities,
  getRenderPlan,
  getStoreySvg,
  getSummary,
  inspectEntity,
  listDocs,
  queryAllCompactEntities,
  queryPhases,
  type ClashReport,
  type CompactEntity,
  type DocumentSummary,
  type DocumentSummaryView,
  type InspectResult,
  type PhaseEntity,
  type QuantityReport,
  type RenderPlan,
  type RenderPlanOptions,
  type StoreyOverview,
  type WsConnectionStatus,
} from './api';
import { BimViewport, type CameraMode } from './viewport';
import { createBimboSdk, type BimboSdkHandle } from './sdk';
import { registerBaseTools } from './tools';

interface AppState {
  docs: DocumentSummary[];
  docId: string | null;
  revision: number;
  summary: DocumentSummaryView | null;
  phases: PhaseEntity[];
  entities: CompactEntity[];
  clashes: ClashReport[];
  quantities: QuantityReport | null;
  selectedEntityId: string | null;
  inspected: InspectResult | null;
  showRawJson: boolean;
  storeyFilter: string;
  phaseFilter: string;
  showSpaces: boolean;
  showGrid: boolean;
  includeRebar: boolean;
  showClashes: boolean;
  showEdges: boolean;
  treeSearch: string;
  collapsedIds: Set<string>;
  wsStatus: WsConnectionStatus;
}

const state: AppState = {
  docs: [],
  docId: null,
  revision: 0,
  summary: null,
  phases: [],
  entities: [],
  clashes: [],
  quantities: null,
  selectedEntityId: null,
  inspected: null,
  showRawJson: false,
  storeyFilter: '',
  phaseFilter: '',
  showSpaces: true,
  showGrid: true,
  includeRebar: false,
  showClashes: true,
  showEdges: true,
  treeSearch: '',
  collapsedIds: new Set<string>(),
  wsStatus: 'disconnected',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildShell(root: HTMLElement): {
  docSelect: HTMLSelectElement;
  refreshDocsBtn: HTMLButtonElement;
  wsDot: HTMLElement;
  wsLabel: HTMLElement;
  revBadge: HTMLElement;
  perspBtn: HTMLButtonElement;
  orthoBtn: HTMLButtonElement;
  fitBtn: HTMLButtonElement;
  isoBtn: HTMLButtonElement;
  topBtn: HTMLButtonElement;
  frontBtn: HTMLButtonElement;
  svgModalBtn: HTMLButtonElement;
  storeySelect: HTMLSelectElement;
  phaseSelect: HTMLSelectElement;
  toggleChipsHost: HTMLElement;
  treeSearchInput: HTMLInputElement;
  treeHost: HTMLElement;
  viewportHost: HTMLElement;
  hudEl: HTMLElement;
  toastEl: HTMLElement;
  toolOptionsEl: HTMLElement;
  toolBarEl: HTMLElement;
  toolStatusEl: HTMLElement;
  inspectorHost: HTMLElement;
  rawToggleBtn: HTMLButtonElement;
  quantitiesHost: HTMLElement;
  clashCountBadge: HTMLElement;
  clashesHost: HTMLElement;
  svgBackdrop: HTMLElement;
  svgStoreySelect: HTMLSelectElement;
  svgGridCheck: HTMLInputElement;
  svgSpacesCheck: HTMLInputElement;
  svgCloseBtn: HTMLButtonElement;
  svgBody: HTMLElement;
} {
  const shell = el('div', 'shell');

  // Top bar
  const topbar = el('header', 'topbar');
  const leftTop = el('div', 'topbar-group');
  const brand = el('div', 'brand');
  brand.append(el('span', 'brand-mark'), el('span', undefined, 'BIMbo'));

  const docSelect = el('select');
  docSelect.title = 'Active document';
  const refreshDocsBtn = el('button', 'btn', 'Reload');

  const wsPill = el('span', 'ws-pill');
  const wsDot = el('span', 'ws-dot disconnected');
  const wsLabel = el('span', undefined, 'WS offline');
  wsPill.append(wsDot, wsLabel);

  const revBadge = el('span', 'rev-badge', 'rev #0');
  leftTop.append(brand, docSelect, refreshDocsBtn, wsPill, revBadge);

  const rightTop = el('div', 'topbar-group');
  const camGroup = el('div', 'btn-group');
  const perspBtn = el('button', 'btn is-active', 'Persp');
  const orthoBtn = el('button', 'btn', 'Ortho');
  camGroup.append(perspBtn, orthoBtn);

  const viewGroup = el('div', 'btn-group');
  const fitBtn = el('button', 'btn', 'Fit');
  const isoBtn = el('button', 'btn', 'Iso');
  const topBtn = el('button', 'btn', 'Top');
  const frontBtn = el('button', 'btn', 'Front');
  viewGroup.append(fitBtn, isoBtn, topBtn, frontBtn);

  const svgModalBtn = el('button', 'btn', '2D SVG');
  rightTop.append(camGroup, viewGroup, svgModalBtn);
  topbar.append(leftTop, rightTop);

  // Workspace
  const workspace = el('main', 'workspace');

  // Left sidebar
  const leftSide = el('aside', 'sidebar sidebar-left');
  const filterSec = el('section', 'panel-section');
  const filterHdr = el('div', 'section-header');
  filterHdr.append(el('span', undefined, 'Filters & Layers'));
  const filterGrid = el('div', 'filter-grid');
  const storeySelect = el('select');
  const phaseSelect = el('select');
  filterGrid.append(
    el('span', 'filter-label', 'Storey'),
    storeySelect,
    el('span', 'filter-label', 'Phase 4D'),
    phaseSelect,
  );
  const toggleChipsHost = el('div', 'toggle-chips');
  filterSec.append(filterHdr, filterGrid, toggleChipsHost);

  const treeSec = el('section', 'panel-section grow');
  const treeHdr = el('div', 'section-header');
  treeHdr.append(el('span', undefined, 'Model Tree'));
  const treeSearchInput = el('input', 'tree-search');
  treeSearchInput.type = 'text';
  treeSearchInput.placeholder = 'Filter entities by name, id, type...';
  const treeHost = el('div', 'tree-scroll');
  treeSec.append(treeHdr, treeSearchInput, treeHost);

  leftSide.append(filterSec, treeSec);

  // Center viewport
  const vpWrap = el('div', 'viewport-wrap');
  const viewportHost = el('div', 'viewport-canvas-host');
  const hudEl = el('div', 'viewport-hud', 'Z-UP · Ready');
  const toastEl = el('div', 'viewport-toast');
  const toolDock = el('div', 'tool-dock');
  const toolOptionsEl = el('div', 'tool-options-strip');
  const toolBarEl = el('div', 'tool-bar');
  const toolStatusEl = el('div', 'tool-status', 'Ready');
  toolDock.append(toolOptionsEl, toolBarEl, toolStatusEl);
  vpWrap.append(viewportHost, hudEl, toastEl, toolDock);

  // Right sidebar
  const rightSide = el('aside', 'sidebar sidebar-right');

  const inspectorSec = el('section', 'panel-section grow');
  const inspHdr = el('div', 'section-header');
  const rawToggleBtn = el('button', 'btn', 'Raw JSON');
  inspHdr.append(el('span', undefined, 'Inspector'), rawToggleBtn);
  const inspectorHost = el('div', 'inspector-scroll');
  inspectorSec.append(inspHdr, inspectorHost);

  const qtySec = el('section', 'panel-section');
  const qtyHdr = el('div', 'section-header');
  qtyHdr.append(el('span', undefined, 'Quantities / ТЭП'));
  const quantitiesHost = el('div');
  qtySec.append(qtyHdr, quantitiesHost);

  const clashSec = el('section', 'panel-section');
  const clashHdr = el('div', 'section-header');
  const clashCountBadge = el('span', 'badge-count', '0');
  clashHdr.append(el('span', undefined, 'Clashes'), clashCountBadge);
  const clashesHost = el('div', 'clash-list');
  clashSec.append(clashHdr, clashesHost);

  rightSide.append(inspectorSec, qtySec, clashSec);

  workspace.append(leftSide, vpWrap, rightSide);
  shell.append(topbar, workspace);

  // 2D SVG Floorplan Modal
  const svgBackdrop = el('div', 'modal-backdrop');
  const svgCard = el('div', 'modal-card');
  const svgHeader = el('div', 'modal-header');
  const svgTitleGroup = el('div', 'topbar-group');
  const svgStoreySelect = el('select');
  const svgGridCheck = el('input');
  svgGridCheck.type = 'checkbox';
  svgGridCheck.checked = true;
  const svgSpacesCheck = el('input');
  svgSpacesCheck.type = 'checkbox';
  svgSpacesCheck.checked = true;
  const gridLbl = el('label', 'chip-toggle checked', 'Grid');
  gridLbl.prepend(svgGridCheck);
  svgGridCheck.addEventListener('change', () => {
    gridLbl.classList.toggle('checked', svgGridCheck.checked);
  });
  const spacesLbl = el('label', 'chip-toggle checked', 'Spaces');
  spacesLbl.prepend(svgSpacesCheck);
  svgSpacesCheck.addEventListener('change', () => {
    spacesLbl.classList.toggle('checked', svgSpacesCheck.checked);
  });
  svgTitleGroup.append(
    el('strong', undefined, '2D Floorplan SVG'),
    svgStoreySelect,
    gridLbl,
    spacesLbl,
  );
  const svgCloseBtn = el('button', 'btn', 'Close');
  svgHeader.append(svgTitleGroup, svgCloseBtn);
  const svgBody = el('div', 'modal-body');
  svgCard.append(svgHeader, svgBody);
  svgBackdrop.append(svgCard);

  root.replaceChildren(shell, svgBackdrop);

  return {
    docSelect,
    refreshDocsBtn,
    wsDot,
    wsLabel,
    revBadge,
    perspBtn,
    orthoBtn,
    fitBtn,
    isoBtn,
    topBtn,
    frontBtn,
    svgModalBtn,
    storeySelect,
    phaseSelect,
    toggleChipsHost,
    treeSearchInput,
    treeHost,
    viewportHost,
    hudEl,
    toastEl,
    toolOptionsEl,
    toolBarEl,
    toolStatusEl,
    inspectorHost,
    rawToggleBtn,
    quantitiesHost,
    clashCountBadge,
    clashesHost,
    svgBackdrop,
    svgStoreySelect,
    svgGridCheck,
    svgSpacesCheck,
    svgCloseBtn,
    svgBody,
  };
}

function collectAllStoreys(summary: DocumentSummaryView | null): StoreyOverview[] {
  if (!summary) return [];
  const seen = new Map<string, StoreyOverview>();
  for (const bldg of summary.buildings) {
    for (const s of bldg.storeys) {
      seen.set(s.id, s);
    }
    for (const sec of bldg.sections) {
      for (const s of sec.storeys) {
        seen.set(s.id, s);
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.elevation - b.elevation);
}

function formatNum(n: number, decimals = 2): string {
  return Number.isFinite(n) ? n.toFixed(decimals) : '—';
}

function formatPoint(pt: [number, number, number]): string {
  return `[${pt[0].toFixed(2)}, ${pt[1].toFixed(2)}, ${pt[2].toFixed(2)}]`;
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;
  const ui = buildShell(root);

  let lastPlan: RenderPlan | null = null;
  let toastTimer: number | null = null;
  let refreshTimer: number | null = null;
  let refreshInFlight = false;
  let refreshQueued = false;
  let sdkHandle: BimboSdkHandle | null = null;

  const loadRenderPlanFast = async (
    docId: string,
    opts: RenderPlanOptions,
  ): Promise<RenderPlan> => {
    try {
      return await fetchRenderPlanBinary(docId, opts);
    } catch (err) {
      if (err instanceof HttpStatusError && err.status === 404) {
        return await getRenderPlan(docId, opts);
      }
      throw err;
    }
  };

  const showToast = (message: string) => {
    ui.toastEl.textContent = message;
    ui.toastEl.classList.add('visible');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      ui.toastEl.classList.remove('visible');
    }, 5000);
  };

  const updateHud = () => {
    if (!state.docId) {
      ui.hudEl.textContent = 'Z-UP · No document selected';
      return;
    }
    const meshes = lastPlan?.meshes.length ?? 0;
    const insts = lastPlan?.instances?.length ?? 0;
    const lines = lastPlan?.lines.length ?? 0;
    const sel = state.selectedEntityId ? ` · sel: ${state.selectedEntityId}` : '';
    ui.hudEl.textContent = `Z-UP · ${meshes} meshes · ${insts} inst · ${lines} axes${sel}`;
  };

  const viewport = new BimViewport(ui.viewportHost, {
    onSelectEntity: (entityId) => {
      void selectEntity(entityId);
    },
  });

  const renderToggleChips = () => {
    const defs: Array<{
      label: string;
      get: () => boolean;
      set: (v: boolean) => void;
      needsPlanReload: boolean;
    }> = [
      {
        label: 'Spaces',
        get: () => state.showSpaces,
        set: (v) => {
          state.showSpaces = v;
          viewport.setShowSpaces(v);
        },
        needsPlanReload: true,
      },
      {
        label: 'Grid',
        get: () => state.showGrid,
        set: (v) => {
          state.showGrid = v;
          viewport.setShowGrid(v);
        },
        needsPlanReload: true,
      },
      {
        label: 'Rebar',
        get: () => state.includeRebar,
        set: (v) => {
          state.includeRebar = v;
        },
        needsPlanReload: true,
      },
      {
        label: 'Clashes',
        get: () => state.showClashes,
        set: (v) => {
          state.showClashes = v;
          viewport.setShowClashes(v);
        },
        needsPlanReload: false,
      },
      {
        label: 'Edges',
        get: () => state.showEdges,
        set: (v) => {
          state.showEdges = v;
          viewport.setShowEdges(v);
        },
        needsPlanReload: false,
      },
    ];

    ui.toggleChipsHost.replaceChildren();
    for (const def of defs) {
      const lbl = el(
        'label',
        `chip-toggle${def.get() ? ' checked' : ''}`,
        def.label,
      );
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = def.get();
      cb.addEventListener('change', () => {
        def.set(cb.checked);
        lbl.classList.toggle('checked', cb.checked);
        if (def.needsPlanReload) {
          void reloadRenderPlanOnly();
        }
      });
      lbl.prepend(cb);
      ui.toggleChipsHost.append(lbl);
    }
  };

  const renderDocSelect = () => {
    ui.docSelect.replaceChildren();
    if (state.docs.length === 0) {
      const opt = el('option', undefined, '(no documents)');
      opt.value = '';
      ui.docSelect.append(opt);
      ui.docSelect.disabled = true;
      return;
    }
    ui.docSelect.disabled = false;
    for (const doc of state.docs) {
      const opt = el('option', undefined, `${doc.name} (${doc.id})`);
      opt.value = doc.id;
      if (doc.id === state.docId) opt.selected = true;
      ui.docSelect.append(opt);
    }
  };

  const renderStoreyAndPhaseFilters = () => {
    const storeys = collectAllStoreys(state.summary);
    ui.storeySelect.replaceChildren();
    const allOpt = el('option', undefined, 'All storeys');
    allOpt.value = '';
    ui.storeySelect.append(allOpt);
    for (const st of storeys) {
      const opt = el(
        'option',
        undefined,
        `${st.name} (${formatNum(st.elevation)}m)`,
      );
      opt.value = st.id;
      if (st.id === state.storeyFilter) opt.selected = true;
      ui.storeySelect.append(opt);
    }
    if (state.storeyFilter && !storeys.some((s) => s.id === state.storeyFilter)) {
      state.storeyFilter = '';
      ui.storeySelect.value = '';
    }

    ui.phaseSelect.replaceChildren();
    const allPhase = el('option', undefined, 'All phases');
    allPhase.value = '';
    ui.phaseSelect.append(allPhase);
    for (const ph of state.phases) {
      const opt = el('option', undefined, `${ph.order}. ${ph.name}`);
      opt.value = ph.id;
      if (ph.id === state.phaseFilter) opt.selected = true;
      ui.phaseSelect.append(opt);
    }
    if (state.phaseFilter && !state.phases.some((p) => p.id === state.phaseFilter)) {
      state.phaseFilter = '';
      ui.phaseSelect.value = '';
    }
  };

  const renderTree = () => {
    ui.treeHost.replaceChildren();
    if (state.entities.length === 0) {
      ui.treeHost.append(el('div', 'empty-hint', 'No entities in document.'));
      return;
    }

    const q = state.treeSearch.trim().toLowerCase();
    if (q.length > 0) {
      const matches = state.entities.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.id.toLowerCase().includes(q) ||
          e.type.toLowerCase().includes(q),
      );
      if (matches.length === 0) {
        ui.treeHost.append(el('div', 'empty-hint', 'No matching entities.'));
        return;
      }
      for (const item of matches.slice(0, 300)) {
        ui.treeHost.append(createTreeRow(item, 0, false));
      }
      return;
    }

    const byId = new Map<string, CompactEntity>();
    const childrenMap = new Map<string, CompactEntity[]>();
    const roots: CompactEntity[] = [];

    for (const item of state.entities) {
      byId.set(item.id, item);
    }
    for (const item of state.entities) {
      if (item.parent && byId.has(item.parent)) {
        const arr = childrenMap.get(item.parent) ?? [];
        arr.push(item);
        childrenMap.set(item.parent, arr);
      } else {
        roots.push(item);
      }
    }

    const sortItems = (arr: CompactEntity[]) =>
      arr.sort(
        (a, b) =>
          a.type.localeCompare(b.type) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id),
      );

    sortItems(roots);
    for (const arr of childrenMap.values()) sortItems(arr);

    const frag = document.createDocumentFragment();
    const visit = (item: CompactEntity, depth: number) => {
      const kids = childrenMap.get(item.id) ?? [];
      const hasKids = kids.length > 0;
      const isCollapsed = state.collapsedIds.has(item.id);
      frag.append(createTreeRow(item, depth, hasKids, isCollapsed));
      if (hasKids && !isCollapsed) {
        for (const kid of kids) {
          visit(kid, depth + 1);
        }
      }
    };
    for (const rootItem of roots) {
      visit(rootItem, 0);
    }
    ui.treeHost.append(frag);
  };

  const createTreeRow = (
    item: CompactEntity,
    depth: number,
    hasKids: boolean,
    isCollapsed = false,
  ): HTMLElement => {
    const row = el(
      'div',
      `tree-node-row${item.id === state.selectedEntityId ? ' selected' : ''}`,
    );
    row.style.paddingLeft = `${6 + depth * 14}px`;

    const twist = el(
      'span',
      'tree-twist',
      hasKids ? (isCollapsed ? '▶' : '▼') : '·',
    );
    if (hasKids) {
      twist.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (state.collapsedIds.has(item.id)) {
          state.collapsedIds.delete(item.id);
        } else {
          state.collapsedIds.add(item.id);
        }
        renderTree();
      });
    }

    const typeSpan = el('span', 'tree-type', item.type);
    const nameSpan = el('span', 'tree-name', item.name || item.id);
    nameSpan.title = `${item.type} · ${item.name} (${item.id})`;

    row.append(twist, typeSpan, nameSpan);
    row.addEventListener('click', () => {
      void selectEntity(item.id);
    });
    row.addEventListener('dblclick', () => {
      viewport.focusEntity(item.id);
    });
    return row;
  };

  const renderInspector = () => {
    ui.inspectorHost.replaceChildren();
    ui.rawToggleBtn.classList.toggle('is-active', state.showRawJson);

    if (!state.selectedEntityId) {
      ui.inspectorHost.append(
        el(
          'div',
          'empty-hint',
          'Click any 3D mesh, instance, or tree node to inspect its BIM data.',
        ),
      );
      return;
    }

    if (!state.inspected) {
      ui.inspectorHost.append(
        el('div', 'empty-hint', `Loading ${state.selectedEntityId}...`),
      );
      return;
    }

    const { entity, aabb, parent, children, typeEntity, instanceIds } =
      state.inspected;

    const header = el('div', 'entity-header');
    const badgeRow = el('div', 'entity-badge-row');
    const focusBtn = el('button', 'btn', 'Focus');
    focusBtn.addEventListener('click', () => {
      viewport.focusEntity(entity.id);
    });
    badgeRow.append(el('span', 'type-pill', entity.type), focusBtn);
    header.append(
      badgeRow,
      el('div', 'entity-title', entity.name || entity.id),
      el('div', 'mono-id', entity.id),
    );
    ui.inspectorHost.append(header);

    // Structured fields
    const table = el('table', 'kv-table');
    const addRow = (k: string, v: string) => {
      const tr = el('tr');
      tr.append(el('td', 'k', k), el('td', 'v', v));
      table.append(tr);
    };

    if (aabb) {
      addRow('bbox.min', formatPoint(aabb.min));
      addRow('bbox.max', formatPoint(aabb.max));
    }

    const skipKeys = new Set(['id', 'type', 'name', 'parent']);
    for (const [k, val] of Object.entries(entity)) {
      if (skipKeys.has(k) || val === null || val === undefined) continue;
      if (typeof val === 'object') {
        const s = JSON.stringify(val);
        addRow(k, s.length > 96 ? `${s.slice(0, 93)}...` : s);
      } else {
        addRow(k, String(val));
      }
    }
    ui.inspectorHost.append(table);

    // Relationships
    const links = el('div', 'link-list');
    const makeLink = (prefix: string, targetId: string, label?: string) => {
      const btn = el(
        'button',
        'entity-link',
        label ? `${prefix}: ${label}` : `${prefix}: ${targetId}`,
      );
      btn.addEventListener('click', () => {
        void selectEntity(targetId);
      });
      return btn;
    };

    if (parent) {
      links.append(makeLink('parent', parent.id, parent.name || parent.id));
    }
    if (typeEntity) {
      links.append(
        makeLink('type', typeEntity.id, typeEntity.name || typeEntity.id),
      );
    }
    for (const child of children.slice(0, 24)) {
      links.append(makeLink(child.type, child.id, child.name || child.id));
    }
    for (const iid of instanceIds.slice(0, 12)) {
      links.append(makeLink('inst', iid));
    }
    if (links.childElementCount > 0) {
      ui.inspectorHost.append(links);
    }

    if (state.showRawJson) {
      const pre = el(
        'pre',
        'raw-json',
        JSON.stringify(state.inspected, null, 2),
      );
      ui.inspectorHost.append(pre);
    }
  };

  const renderQuantities = () => {
    ui.quantitiesHost.replaceChildren();
    const q = state.quantities;
    if (!q) {
      ui.quantitiesHost.append(el('div', 'empty-hint', 'No quantities yet.'));
      return;
    }

    const grid = el('div', 'qty-grid');
    const addCard = (label: string, value: string) => {
      const card = el('div', 'qty-card');
      card.append(el('div', 'qty-label', label), el('div', 'qty-val', value));
      grid.append(card);
    };

    const totalCount = Object.values(q.entityCounts).reduce(
      (acc, n) => acc + n,
      0,
    );
    const totalMassVol = Object.values(q.massVolumeByUsage).reduce(
      (acc, n) => acc + n,
      0,
    );

    addCard('GFA', `${formatNum(q.totalGrossFloorAreaM2)} m²`);
    addCard('Space Area', `${formatNum(q.totalSpaceAreaM2)} m²`);
    addCard('Rebar', `${formatNum(q.rebarMassKg, 1)} kg`);
    addCard('Mass Vol', `${formatNum(totalMassVol)} m³`);
    addCard('Entities', String(totalCount));
    addCard('Rev', `#${q.revision}`);

    ui.quantitiesHost.append(grid);
  };

  const renderClashes = () => {
    ui.clashesHost.replaceChildren();
    ui.clashCountBadge.textContent = String(state.clashes.length);
    ui.clashCountBadge.classList.toggle(
      'has-clashes',
      state.clashes.length > 0,
    );

    if (state.clashes.length === 0) {
      ui.clashesHost.append(el('div', 'empty-hint', 'No clashes detected.'));
      return;
    }

    for (const clash of state.clashes) {
      const btn = el('button', 'clash-item');
      const head = el('div', 'clash-head');
      head.append(
        el('span', undefined, clash.kind),
        el('span', undefined, `${(clash.penetrationM * 1000).toFixed(1)} mm`),
      );
      const pair = el(
        'div',
        'clash-sub',
        `${clash.entityA} ↔ ${clash.entityB}`,
      );
      const coords = el('div', 'clash-sub', `@ ${formatPoint(clash.point)}`);
      btn.append(head, pair, coords);
      btn.addEventListener('click', () => {
        viewport.focusPoint(clash.point, 4.0);
        void selectEntity(clash.entityA);
      });
      ui.clashesHost.append(btn);
    }
  };

  const selectEntity = async (entityId: string | null) => {
    state.selectedEntityId = entityId;
    viewport.setSelectedEntity(entityId);
    renderTree();
    updateHud();
    sdkHandle?.notifySelectionChange(entityId);

    if (!entityId || !state.docId) {
      state.inspected = null;
      renderInspector();
      return;
    }

    state.inspected = null;
    renderInspector();
    try {
      const inspected = await inspectEntity(state.docId, entityId);
      if (state.selectedEntityId === entityId) {
        state.inspected = inspected;
        renderInspector();
      }
    } catch (err) {
      if (state.selectedEntityId === entityId) {
        state.inspected = null;
        renderInspector();
        showToast(
          `Inspect failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  const reloadRenderPlanOnly = async () => {
    if (!state.docId) return;
    try {
      const plan = await loadRenderPlanFast(state.docId, {
        storeyIds: state.storeyFilter ? [state.storeyFilter] : undefined,
        phaseId: state.phaseFilter || undefined,
        spaces: state.showSpaces,
        grid: state.showGrid,
        includeRebar: state.includeRebar,
        openings: true,
      });
      lastPlan = plan;
      state.revision = plan.revision;
      ui.revBadge.textContent = `rev #${plan.revision}`;
      await viewport.applyRenderPlan(plan);
      updateHud();
    } catch (err) {
      showToast(
        `RenderPlan failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const refreshActiveDocument = async () => {
    if (!state.docId) return;
    if (refreshInFlight) {
      refreshQueued = true;
      return;
    }
    refreshInFlight = true;
    const docId = state.docId;

    try {
      const [summary, phases, entities, clashesRes, quantities, plan] =
        await Promise.all([
          getSummary(docId),
          queryPhases(docId),
          queryAllCompactEntities(docId, state.phaseFilter || undefined),
          getClashes(docId, 0),
          getQuantities(docId, state.phaseFilter || undefined),
          loadRenderPlanFast(docId, {
            storeyIds: state.storeyFilter ? [state.storeyFilter] : undefined,
            phaseId: state.phaseFilter || undefined,
            spaces: state.showSpaces,
            grid: state.showGrid,
            includeRebar: state.includeRebar,
            openings: true,
          }),
        ]);

      if (state.docId !== docId) return;

      state.summary = summary;
      state.phases = phases;
      state.entities = entities;
      state.clashes = clashesRes.clashes;
      state.quantities = quantities;
      state.revision = plan.revision;
      lastPlan = plan;

      ui.revBadge.textContent = `rev #${plan.revision}`;
      renderStoreyAndPhaseFilters();
      renderTree();
      renderQuantities();
      renderClashes();
      viewport.setClashes(state.clashes);
      await viewport.applyRenderPlan(plan);
      updateHud();

      if (state.selectedEntityId) {
        try {
          state.inspected = await inspectEntity(docId, state.selectedEntityId);
        } catch {
          state.selectedEntityId = null;
          state.inspected = null;
          viewport.setSelectedEntity(null);
        }
        renderInspector();
      } else {
        renderInspector();
      }
    } catch (err) {
      showToast(
        `Sync failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      refreshInFlight = false;
      if (refreshQueued) {
        refreshQueued = false;
        void refreshActiveDocument();
      }
    }
  };

  const scheduleDebouncedRefresh = () => {
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      void refreshActiveDocument();
    }, 100);
  };

  const wsClient = new BimboWsClient({
    onStatusChange: (status) => {
      state.wsStatus = status;
      ui.wsDot.className = `ws-dot ${status}`;
      ui.wsLabel.textContent =
        status === 'connected'
          ? 'WS live'
          : status === 'connecting'
            ? 'WS connecting'
            : 'WS offline';
    },
    onSnapshot: (docId, revision) => {
      if (docId !== state.docId) return;
      if (revision !== state.revision) {
        scheduleDebouncedRefresh();
      }
    },
    onChangeSet: (docId) => {
      if (docId !== state.docId) return;
      scheduleDebouncedRefresh();
    },
    onResyncRequired: (docId) => {
      if (docId !== state.docId) return;
      scheduleDebouncedRefresh();
    },
    onError: (code, message) => {
      showToast(`WS ${code}: ${message}`);
    },
  });

  const switchDocument = async (nextDocId: string | null) => {
    state.docId = nextDocId;
    state.selectedEntityId = null;
    state.inspected = null;
    state.storeyFilter = '';
    state.phaseFilter = '';
    state.collapsedIds.clear();
    viewport.setSelectedEntity(null);
    viewport.resetInitialFit();
    wsClient.subscribe(nextDocId);
    renderInspector();

    if (nextDocId) {
      await refreshActiveDocument();
    } else {
      lastPlan = null;
      state.summary = null;
      state.entities = [];
      state.clashes = [];
      state.quantities = null;
      renderTree();
      renderQuantities();
      renderClashes();
      updateHud();
    }
  };

  const loadDocs = async () => {
    try {
      const docs = await listDocs();
      state.docs = docs;
      renderDocSelect();
      const first = docs[0];
      if (!state.docId && first) {
        await switchDocument(first.id);
      } else if (state.docId && !docs.some((d) => d.id === state.docId)) {
        await switchDocument(first ? first.id : null);
      }
    } catch (err) {
      showToast(
        `Failed to list documents: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  // SVG Modal logic
  const loadStoreySvgIntoModal = async () => {
    const docId = state.docId;
    const storeyId = ui.svgStoreySelect.value;
    if (!docId || !storeyId) {
      ui.svgBody.replaceChildren(
        el('div', 'empty-hint', 'No storey available to render.'),
      );
      return;
    }
    ui.svgBody.replaceChildren(el('div', 'empty-hint', 'Rendering SVG...'));
    try {
      const svgText = await getStoreySvg(docId, storeyId, {
        width: 1200,
        height: 800,
        grid: ui.svgGridCheck.checked,
        spaces: ui.svgSpacesCheck.checked,
        labels: true,
      });
      const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml');
      const svgNode = parsed.documentElement;
      if (svgNode.nodeName.toLowerCase() === 'svg') {
        ui.svgBody.replaceChildren(document.importNode(svgNode, true));
      } else {
        ui.svgBody.replaceChildren(
          el('div', 'empty-hint', 'Invalid SVG response.'),
        );
      }
    } catch (err) {
      ui.svgBody.replaceChildren(
        el(
          'div',
          'empty-hint',
          err instanceof Error ? err.message : String(err),
        ),
      );
    }
  };

  const openSvgModal = () => {
    const storeys = collectAllStoreys(state.summary);
    ui.svgStoreySelect.replaceChildren();
    for (const st of storeys) {
      const opt = el(
        'option',
        undefined,
        `${st.name} (${formatNum(st.elevation)}m)`,
      );
      opt.value = st.id;
      ui.svgStoreySelect.append(opt);
    }
    if (
      state.storeyFilter &&
      storeys.some((s) => s.id === state.storeyFilter)
    ) {
      ui.svgStoreySelect.value = state.storeyFilter;
    }
    ui.svgBackdrop.classList.add('open');
    void loadStoreySvgIntoModal();
  };

  // Wire UI events
  ui.docSelect.addEventListener('change', () => {
    const val = ui.docSelect.value || null;
    void switchDocument(val);
  });
  ui.refreshDocsBtn.addEventListener('click', () => {
    void loadDocs();
  });

  const setCameraUi = (mode: CameraMode) => {
    viewport.setCameraMode(mode);
    ui.perspBtn.classList.toggle('is-active', mode === 'perspective');
    ui.orthoBtn.classList.toggle('is-active', mode === 'orthographic');
  };
  ui.perspBtn.addEventListener('click', () => setCameraUi('perspective'));
  ui.orthoBtn.addEventListener('click', () => setCameraUi('orthographic'));

  ui.fitBtn.addEventListener('click', () => viewport.fitToModel());
  ui.isoBtn.addEventListener('click', () => viewport.setViewPreset('iso'));
  ui.topBtn.addEventListener('click', () => viewport.setViewPreset('top'));
  ui.frontBtn.addEventListener('click', () => viewport.setViewPreset('front'));

  ui.storeySelect.addEventListener('change', () => {
    state.storeyFilter = ui.storeySelect.value;
    void reloadRenderPlanOnly();
  });
  ui.phaseSelect.addEventListener('change', () => {
    state.phaseFilter = ui.phaseSelect.value;
    void refreshActiveDocument();
  });
  ui.treeSearchInput.addEventListener('input', () => {
    state.treeSearch = ui.treeSearchInput.value;
    renderTree();
  });
  ui.rawToggleBtn.addEventListener('click', () => {
    state.showRawJson = !state.showRawJson;
    renderInspector();
  });

  ui.svgModalBtn.addEventListener('click', openSvgModal);
  ui.svgCloseBtn.addEventListener('click', () =>
    ui.svgBackdrop.classList.remove('open'),
  );
  ui.svgBackdrop.addEventListener('click', (ev) => {
    if (ev.target === ui.svgBackdrop) {
      ui.svgBackdrop.classList.remove('open');
    }
  });
  ui.svgStoreySelect.addEventListener('change', () => {
    void loadStoreySvgIntoModal();
  });
  ui.svgGridCheck.addEventListener('change', () => {
    void loadStoreySvgIntoModal();
  });
  ui.svgSpacesCheck.addEventListener('change', () => {
    void loadStoreySvgIntoModal();
  });

  const renderToolbar = () => {
    if (!sdkHandle) return;
    const tools = sdkHandle.sdk.listTools();
    const activeId = sdkHandle.sdk.getActiveTool();
    ui.toolBarEl.replaceChildren();
    for (const t of tools) {
      const btn = el(
        'button',
        `tool-btn${t.id === activeId ? ' is-active' : ''}`,
      );
      btn.title = t.hint ? `${t.label} (${t.hotkey ?? ''}): ${t.hint}` : t.label;
      btn.append(el('span', undefined, t.label));
      if (t.hotkey) {
        btn.append(el('span', 'tool-hotkey', t.hotkey));
      }
      btn.addEventListener('click', () => {
        sdkHandle?.sdk.setActiveTool(t.id);
      });
      ui.toolBarEl.append(btn);
    }

    const activeTool = sdkHandle.getTool(activeId);
    ui.toolOptionsEl.replaceChildren();
    if (activeTool?.renderOptions) {
      activeTool.renderOptions(ui.toolOptionsEl);
    }
    ui.toolOptionsEl.classList.toggle(
      'visible',
      ui.toolOptionsEl.childElementCount > 0,
    );
  };

  sdkHandle = createBimboSdk({
    getDocId: () => state.docId,
    getRevision: () => state.revision,
    getSelection: () => state.selectedEntityId,
    getActiveStorey: () => {
      const storeys = collectAllStoreys(state.summary);
      if (storeys.length === 0) return null;
      const picked = state.storeyFilter
        ? storeys.find((s) => s.id === state.storeyFilter)
        : storeys[0];
      const target = picked ?? storeys[0];
      return target ? { id: target.id, elevation: target.elevation } : null;
    },
    select: (entityId) => selectEntity(entityId),
    refresh: () => refreshActiveDocument(),
    viewport,
    onToolsChange: renderToolbar,
    onActiveToolChange: renderToolbar,
    onStatus: (text) => {
      ui.toolStatusEl.textContent = text;
    },
  });

  registerBaseTools();
  sdkHandle.sdk.setActiveTool('select');
  window.addEventListener('keydown', sdkHandle.handleKeyDown);

  renderToggleChips();
  renderInspector();
  renderQuantities();
  renderClashes();
  wsClient.connect();
  void loadDocs();
}

bootstrap();
