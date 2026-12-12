import type { Diagnostic, EntityRecord, InspectResult, Point3 } from './api';
import { button, draft, functions } from './forms';
import { words } from './coordination';
import { el, sdk } from './tools/helpers';

interface Layer {
  materialId: string;
  role: string;
  thickness: number;
}
interface Plan {
  patch: { baseRevision: number };
  updatedIds: string[];
  createdIds: string[];
  diagnostics: Diagnostic[];
}
const supported = new Set([
  'Space',
  'Wall',
  'Roof',
  'Slab',
  'Opening',
  'FamilyInstance',
  'MepSystem',
  'MepSegment',
]);
const mm = (metres: number) => Number((metres * 1000).toFixed(3));

export function properties(
  host: HTMLElement,
  row: HTMLElement | null,
  inspected: InspectResult,
  name: (id: string) => string,
) {
  const { entity, typeEntity: t } = inspected;
  const layers = t?.type === 'AssemblyType' ? (t.layers as Layer[]) : [];
  if (layers.length) {
    const stack = el('details', 'assembly');
    const total = mm(layers.reduce((sum, l) => sum + l.thickness, 0));
    stack.append(el('summary', '', t!.name + ' · ' + total + ' mm'));
    for (const l of layers) {
      const line = el('div');
      line.append(
        el('span', '', words(l.role) + ' · ' + name(l.materialId)),
        el('strong', '', mm(l.thickness) + ' mm'),
      );
      stack.append(line);
    }
    host.append(stack);
  }
  if (row && supported.has(entity.type)) {
    row.append(button('Edit properties', () => edit(inspected, layers, name)));
  }
}

function edit(
  { entity: e, revision, typeEntity: t }: InspectResult,
  layers: Layer[],
  material: (id: string) => string,
) {
  const b = sdk(),
    doc = b.docId();
  const d = draft('Edit ' + (e.type === 'Space' ? 'room' : words(e.type).toLowerCase()), 'Apply');
  const readers = new Map<string, () => unknown>();
  const field = (key: string, caption: string, value: unknown, min?: number) => {
    if (typeof value !== 'number') return;
    const input = d.number(caption, value, min);
    const original = input.valueAsNumber;
    readers.set(key, () => (input.valueAsNumber === original ? undefined : input.valueAsNumber));
  };
  const flag = (key: string, caption: string, source: EntityRecord = e) => {
    const old = Boolean(source[key]);
    const input = d.check(caption, old);
    readers.set(key, () => (input.checked === old ? undefined : input.checked));
  };
  const name = d.text('Name', e.name);
  readers.set('name', () => (name.value === e.name ? undefined : name.value.trim()));
  let position: () => number[] | undefined = () => undefined;
  switch (e.type) {
    case 'Wall': {
      const span = e.span as { mode: string; height?: number };
      if (span.mode === 'fixed') field('height', 'Height (m)', span.height, 0.001);
      field('baseOffset', 'Base offset (m)', e.baseOffset);
      flag('structural', 'Load bearing');
      break;
    }
    case 'Space': {
      const number = d.text('Room number', String(e.number ?? ''), false);
      const use = d.select('Use', String(e.function), functions);
      readers.set('number', () =>
        number.value === (e.number ?? '') ? undefined : number.value.trim() || null,
      );
      readers.set('function', () => (!use.value || use.value === e.function ? undefined : use.value));
      field('height', 'Height (m)', e.height, 0.001);
      field('baseOffset', 'Base offset (m)', e.baseOffset);
      flag('unheated', 'Unheated');
      break;
    }
    case 'Opening': {
      const p = e.placement as Record<string, unknown>;
      if (p.host === 'wall') {
        field('offsetAlongAxis', 'From wall start (m)', p.offsetAlongAxis, 0);
        field('sillHeight', 'Sill (m)', p.sillHeight, 0);
        if (!t?.familyTypeId) {
          field('width', 'Width (m)', p.width, 0.001);
          field('height', 'Height (m)', p.height, 0.001);
        }
        flag('flipHand', 'Reverse hand');
        flag('flipFacing', 'Reverse facing');
      }
      break;
    }
    case 'Roof':
    case 'Slab':
      field('elevationOffset', 'Elevation offset (m)', e.elevationOffset);
      break;
    case 'MepSegment':
      field('insulationThickness', 'Insulation (m)', e.insulationThickness ?? 0, 0);
      break;
    case 'MepSystem': {
      const color = el('input');
      color.type = 'color';
      color.value = String(e.color);
      const initial = color.value;
      d.field('System colour', color);
      readers.set('color', () => (initial === color.value ? undefined : color.value));
      break;
    }
    case 'FamilyInstance': {
      const p = e.placement as { mode: string; placement?: { position: Point3 } };
      if (p.mode === 'free' && p.placement) {
        d.note('Local coordinates in metres. Attached service connections follow this object.');
        const fields = p.placement.position.map((n, i) => d.number(['X (m)', 'Y (m)', 'Z (m)'][i]!, n));
        const initial = fields.map(f => f.valueAsNumber);
        position = () => {
          const delta = fields.map((f, i) => f.valueAsNumber - initial[i]!);
          return delta.some(n => n !== 0) ? delta : undefined;
        };
      }
    }
  }
  if (layers.length)
    d.note('Thickness in mm · Changing a layer creates a separate type for this object only.');
  const thickness = layers.map((l, i) =>
    d.number(i + 1 + ' · ' + material(l.materialId) + ' (mm)', mm(l.thickness), 0.001),
  );
  const guard = () => {
    if (b.docId() !== doc || b.revision() !== revision || b.getSelection() !== e.id)
      throw Error('Project or selection changed. Reopen properties before editing.');
  };
  function request() {
    guard();
    const update: Record<string, unknown> = {};
    for (const [key, read] of readers) {
      const value = read();
      if (value !== undefined) update[key] = value;
    }
    const items: { as?: string; intent: Record<string, unknown> }[] = [];
    if (t && layers.some((l, i) => mm(l.thickness) !== thickness[i]!.valueAsNumber)) {
      const modified = layers.map((l, i) =>
        mm(l.thickness) === thickness[i]!.valueAsNumber
          ? l
          : { ...l, thickness: thickness[i]!.valueAsNumber / 1000 },
      );
      items.push({
        as: '$copy',
        intent: {
          type: 'createAssemblyType',
          name: t.name + ' · ' + name.value.trim(),
          usage: t.usage,
          layers: modified,
          fireRating: t.fireRating,
          acousticRwDb: t.acousticRwDb,
        },
      });
      update.typeId = '$copy';
    }
    if (Object.keys(update).length) items.push({ intent: { type: 'update' + e.type, id: e.id, ...update } });
    const delta = position();
    if (delta) items.push({ intent: { type: 'moveEntity', entityId: e.id, delta, stretchConnected: true } });
    if (!items.length) throw Error('No changes to apply.');
    return items.length === 1 ? items[0]!.intent : { type: 'batch', items };
  }
  d.open(
    async () => {
      await b.commit(request());
    },
    async () => {
      const result = (await b.plan(request())) as Plan;
      guard();
      if (result.patch.baseRevision !== revision) throw Error('Project changed. Reopen properties.');
      const ids = new Set([...result.updatedIds, ...result.createdIds]);
      return [
        result.updatedIds.length + ' updated · ' + result.createdIds.length + ' created',
        ...result.diagnostics.filter(w => w.entityIds.some(id => ids.has(id))).map(w => w.message),
      ].join('\n');
    },
  );
}
