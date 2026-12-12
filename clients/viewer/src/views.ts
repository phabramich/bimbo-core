import { Context, View } from './coordination';
import { button, draft } from './forms';
import { el } from './tools/helpers';
import type { CameraPose } from './viewport';

interface SavedView {
  title: string;
  pose: CameraPose;
  storey: string;
  phase: string;
  axis: number;
  cut: number;
  view: View;
  system: string;
  context: Context;
  zone: string;
  edges: boolean;
  spaces: boolean;
  clashes: boolean;
  grid: boolean;
  rebar: boolean;
}

function valid(v: SavedView) {
  const pt = (p: number[]) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  return (
    v &&
    v.pose &&
    ['perspective', 'orthographic'].includes(v.pose.mode) &&
    pt(v.pose.position) &&
    pt(v.pose.target) &&
    Number.isFinite(v.pose.halfHeight) &&
    v.pose.halfHeight > 0 &&
    [v.title, v.storey, v.phase, v.system, v.zone].every(s => typeof s === 'string') &&
    Object.values(View).includes(v.view) &&
    Object.values(Context).includes(v.context) &&
    [0, 1, 2, 3].includes(v.axis) &&
    Number.isFinite(v.cut) &&
    [v.edges, v.spaces, v.clashes, v.grid, v.rebar].every(b => typeof b === 'boolean')
  );
}

export function savedViews(
  host: HTMLElement,
  capture: () => Omit<SavedView, 'title'>,
  restore: (v: SavedView) => void,
) {
  function load(doc: string | null) {
    host.replaceChildren();
    if (!doc) return;
    const key = 'bimbo.views.1.' + doc;
    let items: SavedView[] = [];
    try {
      const data = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (!Array.isArray(data) || !data.every(valid)) throw Error();
      items = data;
    } catch {
      host.append(el('div', 'edit-note', 'Local views unavailable in this browser.'));
      return;
    }
    const save = (next: SavedView[]) => {
      localStorage.setItem(key, JSON.stringify(next));
      load(doc);
    };
    const add = button('Save view…', () => {
      const v = capture();
      const d = draft('Save 3D view', 'Save view');
      const title = d.text('View name', v.view + ' ' + (items.length + 1));
      d.note('Keeps the camera, section and filters for this project in this browser.');
      d.open(async () => {
        const name = title.value.trim();
        if (items.some(s => s.title === name)) throw Error('Choose a different name.');
        save([...items, { ...v, title: name }]);
      });
    });
    host.append(add);
    for (const item of items) {
      const row = el('div', 'saved-view');
      const recall = button(item.title, () => restore(item));
      const remove = button('×', () => {
        const d = draft('Remove saved view?', 'Remove');
        d.note(item.title);
        d.open(async () => save(items.filter(v => v !== item)));
      });
      remove.setAttribute('aria-label', 'Remove view ' + item.title);
      row.append(recall, remove);
      host.append(row);
    }
  }
  return load;
}
