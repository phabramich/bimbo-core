import { el } from '../tools/helpers';
import { button } from '../forms';
import { icon } from '../icons';
import { type EntityRecord, type RenderPlan } from '../api';
import { Light, Shot, studio } from './scene';
import { Finish } from './model';
import { coordinates, example, mapCenter, fetchDistrict, readMap, valid, type Anchor } from './site';
import { path } from './assets';
import './style.css';

function toggle(label: string, initial: boolean, change: (show: boolean) => void) {
  const field = el('label', 'presentation-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = initial;
  input.onchange = () => change(input.checked);
  field.append(input, label);
  return field;
}

function slider(label: string, start: number, min: number, max: number, change: (value: number) => void) {
  const field = el('label', 'presentation-slider', label);
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.value = String(start);
  input.oninput = () => change(input.valueAsNumber);
  field.append(input);
  return field;
}

function options<T extends string>(label: string, values: T[], apply: (v: T) => void, initial = values[0]) {
  const group = el('div', 'presentation-options');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const value of values) {
    const item = button(value, () => {
      for (const b of group.children) b.setAttribute('aria-pressed', String(item === b));
      apply(value);
    });
    item.dataset.preset = value;
    item.setAttribute('aria-pressed', String(value === initial));
    group.append(item);
  }
  return group;
}

function coordinate(label: string, value: number, min: number, max: number) {
  const field = el('label', '', label);
  const input = el('input');
  input.type = 'number';
  input.step = 'any';
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.required = true;
  field.append(input);
  return { field, input };
}

export function mount(
  dialog: HTMLDialogElement,
  title: string,
  plan: RenderPlan,
  items: EntityRecord[],
  signal: AbortSignal,
  services: boolean,
) {
  const host = el('div', 'presentation-render');
  const status = el('div', 'presentation-status');
  status.setAttribute('role', 'status');
  const notice = (message: string) => {
    status.textContent = message;
  };
  const header = el('header', 'presentation-header');
  const exit = button('Back', () => dialog.close());
  exit.prepend(icon('back'));
  exit.title = 'Back to workspace (Esc)';
  const project = el('div', 'presentation-project');
  project.append(el('strong', '', title), el('small', '', 'Presentation · Revision ' + plan.revision));
  const panel = el('aside', 'presentation-panel');
  panel.hidden = true;
  const settings = button('Scene', () => showPanel(panel.hidden));
  settings.prepend(icon('settings'));
  const close = button('', () => showPanel(false));
  close.append(icon('close'));
  close.setAttribute('aria-label', 'Close scene settings');
  const showPanel = (open: boolean) => {
    panel.hidden = !open;
    settings.setAttribute('aria-expanded', String(open));
  };
  const top = el('div', 'presentation-title');
  top.append(el('strong', '', 'Scene settings'), close);
  panel.append(top);
  header.append(exit, project, settings);
  const credit = el('div', 'presentation-credit');
  const label = el('span');
  const attribution = el('a', '', '© OpenStreetMap contributors');
  attribution.href = 'https://www.openstreetmap.org/copyright';
  attribution.target = '_blank';
  attribution.rel = 'noopener noreferrer';
  credit.append(label, attribution);
  attribution.hidden = true;
  dialog.replaceChildren(host, header, panel, status, credit);
  const scene = studio(
    host,
    plan,
    items.filter(i => i.type === 'Material'),
    signal,
    notice,
  );
  if (services) scene.model.services.visible = true;
  const projectSite = items.find(i => i.type === 'Site');
  const site = coordinates(projectSite);
  // An offline viewer bundle may carry an OSM extract for one specific Site.
  // Treat it like a local file. No document field or URL can initiate a map request.
  const map = document.querySelector<HTMLScriptElement>('script[type="application/json"][data-bimbo-osm]');
  const bundled = site && map && map.dataset.bimboOsm === projectSite?.id ? map.textContent : null;
  if (bundled) scene.site.props.visible = false;
  // Keep the address bar useful for sharing presets. Never encode the site,
  // the imported map or coordinates, and never let a link request external data.
  const [view, timeOfDay] = new URLSearchParams(location.hash.slice(1)).get('visualize')?.split(',') ?? [];
  let shot = Object.values(Shot).find(s => s === view) ?? Shot.Perspective;
  let light = Object.values(Light).find(l => l === timeOfDay) ?? Light.Day;
  function link() {
    if (!location.hash || location.hash.startsWith('#visualize='))
      history.replaceState(history.state, '', '#visualize=' + shot + ',' + light);
  }
  scene.lighting(light);
  scene.shot(shot);
  link();
  const time = options(
    'Lighting',
    Object.values(Light),
    value => {
      scene.lighting(value);
      light = value;
      link();
    },
    light,
  );
  const cameras = options(
    'Camera',
    Object.values(Shot),
    value => {
      scene.shot(value);
      shot = value;
      link();
    },
    shot,
  );
  const orbit = button('Orbit', () => {
    const active = orbit.getAttribute('aria-pressed') !== 'true';
    orbit.setAttribute('aria-pressed', String(active));
    scene.orbit(active);
  });
  orbit.prepend(icon('reset'));
  orbit.setAttribute('aria-pressed', 'false');
  cameras.append(orbit);
  cameras.classList.add('presentation-camera');
  time.classList.add('presentation-light');
  header.insertBefore(time, settings);
  const clean = button('', () => cleanView(!dialog.classList.contains('clean')));
  clean.append(icon('fit'));
  clean.classList.add('presentation-clean');
  const cleanView = (active: boolean) => {
    if (active) showPanel(false);
    dialog.classList.toggle('clean', active);
    clean.setAttribute('aria-pressed', String(active));
    clean.setAttribute('aria-label', active ? 'Show controls' : 'Hide controls');
    clean.title = (active ? 'Show controls' : 'Hide controls') + ' (F)';
  };
  cleanView(false);
  dialog.addEventListener('keydown', e => {
    if (
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.repeat &&
      e.code === 'KeyF' &&
      !(e.target instanceof HTMLInputElement)
    ) {
      e.preventDefault();
      clean.click();
    }
  });
  dialog.append(cameras, clean);
  panel.append(
    el('h3', '', 'Light'),
    slider('Sun direction', -57, -180, 180, scene.sun),
    slider('Exposure', 100, 40, 190, v => scene.exposure(v / 100)),
    el('h3', '', 'Wall finish'),
    options('Wall finish', Object.values(Finish), v => {
      scene.model.finish(v);
      scene.redraw();
    }),
  );
  if (scene.model.services.children.length)
    panel.append(
      toggle('Show building services', scene.model.services.visible, show => {
        scene.model.services.visible = show;
        scene.redraw();
      }),
    );
  if (scene.site.props.children.length)
    panel.append(
      toggle('Garden & path', scene.site.props.visible, show => {
        scene.site.props.visible = show;
        scene.redraw();
      }),
    );

  const info = el('div', 'presentation-map-info');
  const mapLabel = el('div', 'presentation-note');
  const origin = site ?? example;
  const lat = coordinate('Latitude', origin.latitude, -90, 90);
  const lon = coordinate('Longitude', origin.longitude, -180, 180);
  const north = coordinate(
    'True north (°)',
    Number(((origin.trueNorthRad * 180) / Math.PI).toFixed(7)),
    -360,
    360,
  );
  const fields = el('div', 'presentation-position');
  fields.append(lat.field, lon.field, north.field);
  const originType = el('select');
  originType.setAttribute('aria-label', 'Map origin');
  originType.add(new Option('Building centre', 'building'));
  originType.add(new Option('Model origin (0, 0)', 'model'));
  originType.value = site ? 'model' : 'building';
  const actions = el('div', 'presentation-actions');
  let reset: HTMLButtonElement | undefined;
  const local = button('Example', () => void load(Source.Demo));
  const clear = button('No map', () => {
    pending?.abort();
    pending = undefined;
    originType.disabled = lat.input.disabled = lon.input.disabled = north.input.disabled = false;
    scene.replace([]);
    info.textContent = '';
    label.textContent = 'Garden';
    attribution.hidden = true;
    mapLabel.textContent = 'No map loaded.';
    download.disabled = false;
    if (reset) reset.disabled = false;
  });
  const download = button('Load OSM', () => void load(Source.Online));
  const file = el('input');
  file.type = 'file';
  file.accept = '.json,application/json';
  file.hidden = true;
  const open = button('Open JSON…', () => file.click());
  file.onchange = () => {
    const f = file.files?.[0];
    if (f) void load(Source.File, f);
    file.value = '';
  };
  actions.append(download, open, local, clear, file);
  panel.append(
    el('h3', '', 'Surroundings'),
    info,
    fields,
    originType,
    actions,
    mapLabel,
    el(
      'div',
      'presentation-note',
      'Load OSM sends a 420 m map area to VK Maps Overpass. You can also open a local OSM JSON extract. Heights without survey data are approximate.',
    ),
  );
  if (site) {
    label.textContent = 'Site coordinates available';
    mapLabel.textContent = 'Site coordinates filled from this project.';
    reset = button('Use project coordinates', () => {
      setInputs(site, 'model');
      mapLabel.textContent = 'Select Load OSM to update.';
    });
    panel.append(reset);
  }
  function setInputs(a: Anchor, mode: string) {
    lat.input.value = String(a.latitude);
    lon.input.value = String(a.longitude);
    north.input.value = String((a.trueNorthRad * 180) / Math.PI);
    originType.value = mode;
  }
  enum Source {
    Online,
    Demo,
    File,
  }
  let pending: AbortController | undefined;
  signal.addEventListener('abort', () => pending?.abort(), { once: true });
  async function load(source: Source, f?: File) {
    const sample = source === Source.Demo;
    if (sample) setInputs(example, 'building');
    const anchor = {
      latitude: lat.input.valueAsNumber,
      longitude: lon.input.valueAsNumber,
      trueNorthRad: (north.input.valueAsNumber * Math.PI) / 180,
    };
    if ([lat, lon, north].some(field => !field.input.reportValidity()) || !valid(anchor)) return;
    const origin = originType.value === 'model' ? { x: 0, y: 0 } : scene.center;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    const timeout = setTimeout(() => request.abort(), 42000);
    originType.disabled = lat.input.disabled = lon.input.disabled = north.input.disabled = true;
    if (reset) reset.disabled = true;
    download.disabled = true;
    mapLabel.textContent = 'Loading streets and buildings…';
    try {
      if (f && f.size > 16 * 1024 * 1024) throw Error('Choose a smaller local map (up to 16 MB).');
      let raw: unknown;
      if (f) raw = JSON.parse(await f.text());
      else if (sample)
        raw = await fetch(path + 'khamovniki.json', { signal: request.signal }).then(r => r.json());
      else raw = await fetchDistrict(mapCenter(anchor, origin, scene.center), request.signal);
      if (pending !== request || signal.aborted) return;
      request.signal.throwIfAborted();
      const features = readMap(raw, anchor, origin);
      if (
        !features.some(f => f.points.some(p => Math.hypot(p.x - scene.center.x, p.y - scene.center.y) < 420))
      )
        throw Error('Map lies outside the scene. Check the centre and origin.');
      const next = scene.replace(features);
      if (!next) return;
      label.textContent = sample
        ? 'Moscow · Example'
        : (f ? 'Local map · ' : '') + anchor.latitude.toFixed(5) + ', ' + anchor.longitude.toFixed(5);
      attribution.hidden = false;
      info.textContent = next.buildings + ' buildings · ' + next.streets + ' street segments';
      mapLabel.textContent = sample ? 'Khamovniki, Moscow · Example location' : 'Map loaded for this view.';
    } catch (error) {
      if (pending !== request || signal.aborted) return;
      mapLabel.textContent =
        error instanceof TypeError || request.signal.aborted
          ? 'Could not reach Overpass. Retry or open a local OSM JSON file.'
          : String(error);
      if (sample && attribution.hidden) label.textContent = 'Example unavailable';
    } finally {
      clearTimeout(timeout);
      if (pending === request) {
        originType.disabled =
          lat.input.disabled =
          lon.input.disabled =
          north.input.disabled =
          download.disabled =
            false;
        if (reset) reset.disabled = false;
        pending = undefined;
      }
    }
  }
  if (!site) void load(Source.Demo);
  else if (bundled) void load(Source.File, new File([bundled], 'district.osm.json'));
  dialog.addEventListener('cancel', e => {
    if (!panel.hidden) {
      e.preventDefault();
      showPanel(false);
    } else if (dialog.classList.contains('clean')) {
      e.preventDefault();
      cleanView(false);
    }
  });
  host.onpointerdown = () => showPanel(false);
  exit.focus();
}
