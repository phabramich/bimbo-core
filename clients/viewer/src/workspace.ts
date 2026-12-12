import { el } from './tools/helpers';
import { icon } from './icons';
import { choice } from './schedules';

export enum Panel {
  Closed = '',
  Browse = 'Browse',
  Details = 'Details',
  Checks = 'Checks',
}

function action(label: string, artwork: string, text = '', className = '') {
  const button = el('button', 'action ' + className);
  button.setAttribute('aria-label', label);
  button.append(icon(artwork));
  if (text) button.append(el('span', '', text));
  else button.title = label;
  return button;
}

function heading(label: string, close: HTMLButtonElement) {
  const header = el('div', 'section-header');
  header.append(el('strong', '', label), close);
  return header;
}

export function buildShell(root: HTMLElement) {
  const shell = el('div', 'shell');
  const topbar = el('header', 'topbar');
  const project = el('div', 'project');
  const brand = el('div', 'brand');
  brand.append(icon('brand'), el('span', '', 'BIMbo'));
  const docSelect = el('select');
  docSelect.title = 'Active document';
  docSelect.setAttribute('aria-label', 'Active document');
  const wsDot = el('span', 'ws-dot disconnected');
  const wsLabel = el('span', '', 'Offline');
  const revBadge = el('span', 'revision');
  const status = el('button', 'sync');
  status.title = 'Connection and model information';
  status.setAttribute('aria-label', status.title);
  status.append(wsDot);
  const newDoc = action('New project','plus');
  project.append(brand, docSelect, status, newDoc);

  const switcher = el('nav', 'switcher');
  switcher.setAttribute('aria-label', 'Drawing mode');
  const svgCloseBtn = action('3D model', 'model', '3D model');
  const svgModalBtn = action('Floor plan', 'plan', 'Floor plan');
  const visualize = action('Visualize', 'visualize', 'Visualize', 'visualize');
  visualize.title = 'Visualize · Lighting, materials and surroundings';
  visualize.disabled = true;
  switcher.append(svgCloseBtn, svgModalBtn, visualize);
  const right = el('div', 'top-actions');
  const undo = action('Undo', 'undo');
  const redo = action('Redo', 'redo');
  const commands = action('Commands', 'search');
  commands.title = 'Find tools and objects (⌘ K or Ctrl K)';
  const leftBtn = action('Browse', 'browse', 'Browse');
  const rightBtn = action('Details', 'details');
  const history = el('div', 'history');
  history.append(undo, redo);
  const editMode = action('Edit model','select','Edit model','edit-mode');
  undo.title = 'Undo (Ctrl / ⌘ Z)';
  redo.title = 'Redo (Ctrl / ⌘ Shift Z)';
  right.append(history, editMode, commands, leftBtn, rightBtn);
  topbar.append(project, switcher, right);

  const workspace = el('main', 'workspace');
  const vpWrap = el('div', 'viewport-wrap');
  const viewportHost = el('div', 'viewport-canvas-host');
  const toastEl = el('div', 'viewport-toast');
  toastEl.setAttribute('role', 'status');
  const tools = el('div', 'tool-dock');
  const toolOptionsEl = el('div', 'tool-options-strip');
  const toolBarEl = el('div', 'tool-bar');
  toolBarEl.setAttribute('role', 'group');
  toolBarEl.setAttribute('aria-label', 'Modeling tools');
  const toolStatusEl = el('div', 'tool-status');
  toolStatusEl.setAttribute('role', 'status');
  const toolInfo = el('div', 'tool-info');
  const activeLabel = el('strong');
  const stopTool = action('Finish using tool', 'close');
  stopTool.title = 'Return to Select (Esc)';
  const snapLabel=el('label','tool-opt-check');
  const snap=el('input');
  snap.type='checkbox';
  snapLabel.title='Round X and Y to the nearest 100 mm in world coordinates';
  snapLabel.append(snap,'Snap 100 mm');
  toolInfo.append(activeLabel, toolStatusEl, snapLabel, stopTool);
  const toolContext = el('div', 'tool-context surface');
  toolContext.append(toolInfo, toolOptionsEl);
  tools.append(toolContext, toolBarEl);

  // The drawing never depends on which panels are visible.
  const filters = el('div', 'filters surface');
  const storeySelect = el('select');
  const floor = el('label', 'floor');
  floor.append(icon('storey'), storeySelect);
  const settings = action('View settings', 'settings', 'View');
  const viewLabel = settings.querySelector('span')!;
  const resetView = action('Reset view', 'reset');
  const viewPopup = el('div', 'view-popup surface');
  const closeView = action('Close settings', 'close');
  const viewBar = el('div', 'view-bar');
  const phaseSelect = el('select');
  const cutAxis = choice('Section axis', ['No cut', 'Cut X', 'Cut Y', 'Cut Z']);
  const cutPosition = el('input');
  cutPosition.type = 'range';
  cutPosition.setAttribute('aria-label', 'Cut position');
  cutPosition.step = '0.01';
  cutPosition.hidden = true;
  const cutValue = el('output', 'measure');
  const section = el('div', 'section-tools');
  section.append(cutAxis, cutPosition, cutValue);
  const toggleChipsHost = el('div', 'toggle-chips');
  const camGroup = el('div', 'segmented');
  const perspBtn = el('button', 'btn is-active', 'Perspective');
  const orthoBtn = el('button', 'btn', 'Orthographic');
  camGroup.append(perspBtn, orthoBtn);
  const views = el('div', 'segmented');
  const isoBtn = el('button', 'btn', 'Isometric');
  const topBtn = el('button', 'btn', 'Top');
  const frontBtn = el('button', 'btn', 'Front');
  views.append(isoBtn, topBtn, frontBtn);
  const elevations = el('div','segmented');
  const bookmarks=el('div','view-bookmarks');
  const restore = el('button', 'btn', 'Restore defaults');
  restore.onclick = () => resetView.click();
  viewPopup.append(heading('View settings', closeView),
    el('div', 'group-title', 'Show'), viewBar, phaseSelect, toggleChipsHost,
    el('div', 'group-title', 'Section'), section,
    el('div', 'group-title', 'Camera'), camGroup, views, elevations, bookmarks, restore);
  filters.append(floor, settings, resetView);
  const showSettings = (show: boolean) => {
    viewPopup.hidden = !show;
    settings.setAttribute('aria-expanded', String(show));
  };
  settings.onclick = () => showSettings(viewPopup.hidden);
  closeView.onclick = () => { showSettings(false); settings.focus(); };
  document.addEventListener('pointerdown', event => {
    if (event.target instanceof Node && !viewPopup.hidden &&
        !viewPopup.contains(event.target) && !settings.contains(event.target)) showSettings(false);
  });
  showSettings(false);

  const compass = action('Isometric view', 'model', '', 'compass');
  compass.title = 'Return to isometric view';
  compass.replaceChildren();
  const axes = ['x', 'y', 'z'].map(axis => {
    const line = el('span', 'axis ' + axis);
    const label = el('b', '', axis.toUpperCase());
    line.append(label);
    compass.append(line);
    return { line, label };
  });
  const zoom = el('div', 'zoom surface');
  const fitBtn = action('Fit model', 'fit');
  const closer = action('Zoom in', 'plus');
  const farther = action('Zoom out', 'minus');
  zoom.append(closer, farther, fitBtn);
  const empty = el('div', 'empty-scene');
  empty.hidden = true;
  const refreshDocsBtn = action('Refresh documents and model', 'refresh', 'Refresh');
  const hudEl = el('div', 'viewport-hud');

  const panel = el('aside', 'panel');
  const closePanel = action('Close panel', 'close');
  const back = action('Back to list', 'back');
  const panelTitle = heading('', closePanel);
  panelTitle.prepend(back);
  const panelName = panelTitle.querySelector('strong')!;
  const treeSec = el('section', 'sidebar-left');
  const treeHdr = el('div', 'navigation');
  const treeSearchInput = el('input', 'tree-search');
  treeSearchInput.type = 'search';
  treeSearchInput.setAttribute('aria-label', 'Search list');
  const treeHost = el('div', 'tree-scroll');
  treeSec.append(treeHdr, treeSearchInput, treeHost);

  const details = el('section', 'sidebar-right');
  const rawToggleBtn = el('button', 'btn', 'Raw JSON');
  const inspectorHost = el('div', 'inspector-scroll');
  const quantitiesHost = el('div', 'quantities');
  const more = el('details', 'model-info');
  const syncRow = el('div', 'sync-row');
  syncRow.append(wsLabel, revBadge, refreshDocsBtn);
  more.append(el('summary', '', 'Model information'), syncRow, hudEl);
  more.append(rawToggleBtn);
  details.append(inspectorHost, quantitiesHost, more);
  const issues = el('section', 'checks');
  const clashHdr = el('div', 'section-header');
  const clashCountBadge = el('span', 'badge-count', '0');
  const issuesTab = choice('Issue type', ['Clashes', 'Model checks']);
  clashHdr.append(issuesTab, clashCountBadge);
  const clashesHost = el('div', 'clash-list');
  issues.append(clashHdr, clashesHost);
  const footer = el('div', 'panel-footer');
  const checksButton = action('Checks', 'issues', 'Checks');
  const overview = action('Project overview', 'details', 'Overview');
  const room = action('Add room','plan','Room');
  footer.append(overview, room, checksButton);
  panel.append(panelTitle, treeSec, details, issues, footer);

  let current = Panel.Closed;
  let previous = Panel.Closed;
  const showPanel = (next: Panel) => {
    if (next !== current) {
      previous = next === Panel.Details ? current : Panel.Closed;
      current = next;
    }
    showSettings(false);
    panel.hidden = current === Panel.Closed;
    panelName.textContent = current;
    panel.setAttribute('aria-label', current);
    back.hidden = previous === Panel.Closed;
    treeSec.hidden = current !== Panel.Browse;
    details.hidden = current !== Panel.Details;
    issues.hidden = current !== Panel.Checks;
    leftBtn.setAttribute('aria-pressed', String(current === Panel.Browse));
    rightBtn.setAttribute('aria-pressed', String(current === Panel.Details));
    checksButton.setAttribute('aria-pressed', String(current === Panel.Checks));
  };
  const toggle = (next: Panel) => showPanel(current === next ? Panel.Closed : next);
  leftBtn.onclick = () => toggle(Panel.Browse);
  rightBtn.onclick = () => toggle(Panel.Details);
  checksButton.onclick = () => showPanel(Panel.Checks);
  closePanel.onclick = () => showPanel(Panel.Closed);
  back.onclick = () => showPanel(previous);
  status.onclick = () => {
    showPanel(Panel.Details);
    more.open = true;
    more.scrollIntoView({ block: 'nearest' });
  };
  showPanel(Panel.Closed);

  // A plan takes the place of the model, with the same project and details controls.
  const svgBackdrop = el('div', 'modal-backdrop');
  const svgHeader = el('div', 'modal-header');
  const svgStoreySelect = el('select');
  const layers = action('Plan layers','storey','Layers');
  const planFit = action('Fit plan','fit');
  const scope = el('span','plan-scope');
  const svgExport = action('Save SVG', 'download', 'Save SVG');
  const svgSystem = choice('Plan systems', []);
  const zoomIn = action('Zoom in on plan', 'plus');
  const zoomOut = action('Zoom out of plan', 'minus');
  svgHeader.append(svgStoreySelect, scope, layers,
    svgSystem, zoomOut, zoomIn, planFit, svgExport);
  const svgBody = el('div', 'modal-body');
  svgBackdrop.append(svgHeader, svgBody);
  const setPlanOpen = (open: boolean) => {
    showSettings(false);
    svgBackdrop.classList.toggle('open', open);
    svgModalBtn.setAttribute('aria-pressed', String(open));
    svgCloseBtn.setAttribute('aria-pressed', String(!open));
    for (const control of [tools, filters, compass, zoom, viewportHost]) control.inert = open;
  };
  setPlanOpen(false);
  vpWrap.append(viewportHost, empty, filters, viewPopup, compass, zoom, tools, svgBackdrop, toastEl);
  workspace.append(vpWrap, panel);
  shell.append(topbar, workspace);
  root.replaceChildren(shell);

  return {
    shell, visualize, editMode, history, newDoc, room, undo, redo, commands, showPanel, panel: () => current, previous: () => previous, overview,
    details, elevations, bookmarks, viewPopup, showSettings, settings, filters, empty, closer, farther, axes, compass,
    viewBar, cutAxis, cutPosition, cutValue, treeHdr, treeSec, issuesTab, viewLabel, resetView,
    svgSystem, svgExport, zoomIn, zoomOut, docSelect, refreshDocsBtn, wsDot, wsLabel,
    revBadge, status, perspBtn, orthoBtn, fitBtn, isoBtn, topBtn, frontBtn, svgModalBtn,
    storeySelect, phaseSelect, toggleChipsHost, treeSearchInput, treeHost, viewportHost, hudEl,
    toastEl, toolOptionsEl, toolBarEl, toolStatusEl, snap, snapLabel, toolContext, stopTool, activeLabel, inspectorHost,
    rawToggleBtn, quantitiesHost, clashCountBadge, clashesHost, svgBackdrop, svgStoreySelect,
    layers, planFit, scope, svgCloseBtn, svgBody, setPlanOpen,
  };
}
