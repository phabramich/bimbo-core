import type { BimboTool } from '../sdk';
import { el, sdk, type Point2 } from './helpers';

export function createOpeningTool(): BimboTool {
  let active = false;
  let kind: 'door' | 'window' = 'door';
  let width = 0.9;
  let height = 2.1;
  let sillHeight = 0.0;

  const runLoop = async () => {
    const bimbo = sdk();
    while (active) {
      bimbo.showStatus(`Opening (${kind}): click a host Wall`);
      const wallId = await bimbo.pickEntity();
      if (!active || !wallId) return;

      try {
        const insp = await bimbo.inspect(wallId);
        if (insp.entity.type !== 'Wall') {
          bimbo.showStatus(`Expected a Wall, picked ${insp.entity.type}`);
          continue;
        }
        await bimbo.select(wallId);

        const elev = bimbo.getActiveStorey()?.elevation ?? 0;
        bimbo.showStatus(`Opening (${kind}): click placement point along wall`);
        const pt = await bimbo.pickPoint(elev);
        if (!active || !pt) continue;

        const curve = insp.entity.curve as
          | { kind?: string; start?: Point2; end?: Point2 }
          | undefined;
        let offsetAlongAxis = 0.2;
        if (curve?.start && curve?.end) {
          const dx = curve.end[0] - curve.start[0];
          const dy = curve.end[1] - curve.start[1];
          const len = Math.hypot(dx, dy);
          if (len > width) {
            const proj =
              ((pt[0] - curve.start[0]) * dx + (pt[1] - curve.start[1]) * dy) /
              len;
            offsetAlongAxis = Math.max(
              0.05,
              Math.min(len - width - 0.05, proj - width * 0.5),
            );
          } else {
            offsetAlongAxis = 0;
          }
        }

        await bimbo.commit({
          type: 'createOpening',
          wallId,
          name: kind === 'door' ? 'Door' : 'Window',
          kind,
          offsetAlongAxis,
          sillHeight,
          width,
          height,
        });
        bimbo.showStatus(`Placed ${kind} on ${insp.entity.name}`);
      } catch (err) {
        bimbo.showStatus(
          `Opening failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  return {
    id: 'opening',
    label: 'Opening',
    hotkey: 'O',
    hint: 'Click a Wall, then click point along wall to place door/window',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
    },
    renderOptions: (container) => {
      const kindSelect = el('select', 'tool-opt-select');
      for (const optVal of ['door', 'window'] as const) {
        const opt = el('option', undefined, optVal === 'door' ? 'Door' : 'Window');
        opt.value = optVal;
        if (optVal === kind) opt.selected = true;
        kindSelect.append(opt);
      }

      const wInput = el('input', 'tool-opt-input');
      wInput.type = 'number';
      wInput.step = '0.1';
      wInput.min = '0.2';
      wInput.value = String(width);

      const hInput = el('input', 'tool-opt-input');
      hInput.type = 'number';
      hInput.step = '0.1';
      hInput.min = '0.2';
      hInput.value = String(height);

      const sInput = el('input', 'tool-opt-input');
      sInput.type = 'number';
      sInput.step = '0.1';
      sInput.min = '0';
      sInput.value = String(sillHeight);

      kindSelect.addEventListener('change', () => {
        kind = kindSelect.value as 'door' | 'window';
        if (kind === 'door') {
          width = 0.9;
          height = 2.1;
          sillHeight = 0.0;
        } else {
          width = 1.5;
          height = 1.4;
          sillHeight = 0.9;
        }
        wInput.value = String(width);
        hInput.value = String(height);
        sInput.value = String(sillHeight);
      });

      wInput.addEventListener('change', () => {
        const v = Number(wInput.value);
        if (Number.isFinite(v) && v > 0) width = v;
      });
      hInput.addEventListener('change', () => {
        const v = Number(hInput.value);
        if (Number.isFinite(v) && v > 0) height = v;
      });
      sInput.addEventListener('change', () => {
        const v = Number(sInput.value);
        if (Number.isFinite(v) && v >= 0) sillHeight = v;
      });

      const wLbl = el('label', 'tool-opt-label', 'W');
      wLbl.append(wInput);
      const hLbl = el('label', 'tool-opt-label', 'H');
      hLbl.append(hInput);
      const sLbl = el('label', 'tool-opt-label', 'Sill');
      sLbl.append(sInput);

      container.append(kindSelect, wLbl, hLbl, sLbl);
    },
  };
}
