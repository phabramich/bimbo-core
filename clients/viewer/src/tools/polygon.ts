import type { BimboTool } from '../sdk';
import { el, ensureAssemblyType, sdk, type Point2, type Point3 } from './helpers';

type PolygonMode = 'slab' | 'space' | 'mass';

export function createPolygonTool(): BimboTool {
  let active = false;
  let mode: PolygonMode = 'slab';
  let height = 3.0;
  let points: Point2[] = [];
  let elev = 0;

  const updatePreview = (hover?: Point3) => {
    const bimbo = sdk();
    const pts3: Point3[] = points.map(([x, y]) => [x, y, elev]);
    if (hover) pts3.push([hover[0], hover[1], elev]);
    if (pts3.length >= 2) {
      bimbo.setPreviewLines([
        { points: pts3, color: '#22c55e', closed: pts3.length >= 3 },
      ]);
    } else {
      bimbo.setPreviewLines([]);
    }
  };

  const commitPolygon = async () => {
    if (points.length < 3) return;
    const bimbo = sdk();
    const storey = bimbo.getActiveStorey();
    if (!storey && mode !== 'mass') {
      bimbo.showStatus('No active storey in document');
      return;
    }
    const outer = [...points];
    points = [];
    bimbo.setPreviewLines([]);
    bimbo.showStatus(`Creating ${mode}...`);
    try {
      if (mode === 'slab' && storey) {
        const typeId = await ensureAssemblyType('slab', 'Default Slab 250', 0.25);
        await bimbo.commit({
          type: 'createSlab',
          storeyId: storey.id,
          typeId,
          name: 'Slab',
          kind: 'floor',
          geometry: { kind: 'polygon', outer, holes: [] },
        });
      } else if (mode === 'space' && storey) {
        await bimbo.commit({
          type: 'createSpace',
          storeyId: storey.id,
          name: 'Space',
          function: 'living',
          geometry: { kind: 'polygon', outer, holes: [] },
          height,
        });
      } else {
        await bimbo.commit({
          type: 'createMass',
          name: 'Mass',
          form: {
            mode: 'extruded',
            base: { kind: 'polygon', outer, holes: [] },
            baseOffset: storey?.elevation ?? 0,
            height,
          },
        });
      }
      bimbo.showStatus(`Created ${mode} · click next polygon`);
    } catch (err) {
      bimbo.showStatus(
        `Polygon (${mode}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const runLoop = async () => {
    const bimbo = sdk();
    while (active) {
      const storey = bimbo.getActiveStorey();
      elev = storey?.elevation ?? 0;
      bimbo.showStatus(
        points.length < 3
          ? `Polygon (${mode}, z=${elev.toFixed(2)}m): click ${3 - points.length}+ vertices`
          : `Polygon (${mode}, ${points.length} pts): click vertex or Enter to create`,
      );

      const pt = await bimbo.pickPoint(elev, (hover) => {
        if (!active || points.length === 0) return;
        updatePreview(hover);
      });
      if (!active) return;
      if (!pt) {
        if (points.length > 0) {
          points = [];
          bimbo.setPreviewLines([]);
          continue;
        }
        return;
      }
      points.push([pt[0], pt[1]]);
      updatePreview();
    }
  };

  return {
    id: 'polygon',
    label: 'Polygon',
    hotkey: 'S',
    hint: 'Click 3+ vertices on active storey · Enter creates Slab/Space/Mass',
    onActivate: () => {
      active = true;
      points = [];
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
      points = [];
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter' && points.length >= 3) {
        e.preventDefault();
        sdk().cancelPick();
        void commitPolygon().then(() => {
          if (active) void runLoop();
        });
      }
    },
    renderOptions: (container) => {
      const modeSelect = el('select', 'tool-opt-select');
      for (const m of ['slab', 'space', 'mass'] as const) {
        const opt = el(
          'option',
          undefined,
          m === 'slab' ? 'Slab' : m === 'space' ? 'Space' : 'Mass',
        );
        opt.value = m;
        if (m === mode) opt.selected = true;
        modeSelect.append(opt);
      }
      modeSelect.addEventListener('change', () => {
        mode = modeSelect.value as PolygonMode;
      });

      const hLbl = el('label', 'tool-opt-label', 'H(m)');
      const hInput = el('input', 'tool-opt-input');
      hInput.type = 'number';
      hInput.step = '0.25';
      hInput.min = '0.2';
      hInput.value = String(height);
      hInput.addEventListener('change', () => {
        const v = Number(hInput.value);
        if (Number.isFinite(v) && v > 0) height = v;
      });
      hLbl.append(hInput);

      const finishBtn = el('button', 'btn', 'Finish (Enter)');
      finishBtn.addEventListener('click', () => {
        if (points.length >= 3) {
          sdk().cancelPick();
          void commitPolygon().then(() => {
            if (active) void runLoop();
          });
        }
      });

      container.append(modeSelect, hLbl, finishBtn);
    },
  };
}
