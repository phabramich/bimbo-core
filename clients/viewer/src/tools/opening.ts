import type { BimboTool } from '../sdk';
import { storeyContext, toLocal, toWorld } from './storey';
import { el, sdk, type Point2, type Point3 } from './helpers';

export function createOpeningTool(): BimboTool {
  let session = 0;
  let kind: 'door' | 'window' = 'door';
  let width = 0.9;
  let height = 2.1;
  let sillHeight = 0.0;

  const runLoop = async (token: number) => {
    const bimbo = sdk();
    let prompt = 'Select the wall for your opening';
    while (session === token) {
      bimbo.showStatus(prompt);
      prompt = 'Select the wall for your opening';
      const wallId = await bimbo.pickEntity();
      if (session !== token || !wallId) return;

      try {
        const insp = await bimbo.inspect(wallId);
        if (session !== token) return;
        if (insp.entity.type !== 'Wall') {
          prompt = `Select a wall instead of “${insp.entity.name}”`;
          continue;
        }
        await bimbo.select(wallId);
        if (session !== token) return;

        const curve = insp.entity.curve as { kind: string; start: Point2; end: Point2 };
        if (curve.kind !== 'line' || !insp.entity.parent) {
          prompt = 'Choose a straight wall';
          continue;
        }
        const { owner, frames, elevation } = await storeyContext(insp.entity.parent, insp.revision, []);
        if (token !== session) return;
        const frame = frames.get(owner.id)!;
        const z = elevation + Number(insp.entity.baseOffset ?? 0);
        const [x, y] = curve.start,
          dx = curve.end[0] - x,
          dy = curve.end[1] - y;
        const len = Math.hypot(dx, dy);
        function preview(point: Point3) {
          const [px, py] = toLocal(point, frame);
          const along = ((px - x) * dx + (py - y) * dy) / len;
          const distance = Math.abs((px - x) * dy - (py - y) * dx) / len;
          const offset = along - width * 0.5;
          if (distance > 0.6 || offset < 0 || offset + width > len) {
            bimbo.clearPreview();
            bimbo.showStatus('Point to the wall base · Keep the full opening inside the wall');
            return null;
          }
          const corner = (s: number, h: number): Point3 => {
            const [a, c] = toWorld([x + (dx * s) / len, y + (dy * s) / len, 0], frame);
            return [a, c, z + sillHeight + h];
          };
          const points = [
            corner(offset, 0),
            corner(offset + width, 0),
            corner(offset + width, height),
            corner(offset, height),
          ];
          bimbo.setPreview([
            {
              positions: points,
              normals: [],
              indices: [0, 1, 2, 0, 2, 3],
              color: '#2375fd',
              opacity: 0.55,
              overlay: true,
            },
          ]);
          bimbo.setPreviewLines([{ points, closed: true, color: '#125ee1' }]);
          bimbo.showStatus(insp.entity.name + ' · Offset ' + offset.toFixed(3) + ' m');
          return offset;
        }
        bimbo.showStatus(insp.entity.name + ' · Pick the centre along the base of this wall');
        let offsetAlongAxis: number | null = null;
        while (offsetAlongAxis === null) {
          const pt = await bimbo.pickPoint(z, preview);
          if (!pt || session !== token) return;
          offsetAlongAxis = preview(pt);
        }
        const accepted = await bimbo.review(
          'Add ' + kind + ' to ' + insp.entity.name + '?',
          width +
            ' × ' +
            height +
            ' m · Sill ' +
            sillHeight +
            ' m · Offset ' +
            offsetAlongAxis.toFixed(3) +
            ' m',
        );
        if (session !== token) return;
        if (!accepted) {
          bimbo.setActiveTool('select');
          return;
        }
        if (bimbo.revision() !== insp.revision) throw Error('Wall changed. Select again.');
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
        if (session === token) {
          bimbo.setActiveTool('select');
          bimbo.showStatus('Opening placed · Ctrl / ⌘ Z to undo');
        }
        return;
      } catch (err) {
        if (token !== session) return;
        bimbo.clearPreview();
        prompt = `Could not place opening · ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  };

  return {
    id: 'opening',
    label: 'Opening',
    hotkey: 'O',
    hint: 'Choose a door or window, select a wall, then click the opening centre.',
    onActivate: () => {
      void runLoop(++session);
    },
    onDeactivate: () => {
      ++session;
    },
    renderOptions: container => {
      const kindSelect = el('select', 'tool-opt-select');
      kindSelect.setAttribute('aria-label', 'Opening type');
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
        else wInput.value = String(width);
      });
      hInput.addEventListener('change', () => {
        const v = Number(hInput.value);
        if (Number.isFinite(v) && v > 0) height = v;
        else hInput.value = String(height);
      });
      sInput.addEventListener('change', () => {
        const v = Number(sInput.value);
        if (Number.isFinite(v) && v >= 0) sillHeight = v;
        else sInput.value = String(sillHeight);
      });

      const wLbl = el('label', 'tool-opt-label', 'Width (m)');
      wLbl.append(wInput);
      const hLbl = el('label', 'tool-opt-label', 'Height (m)');
      hLbl.append(hInput);
      const sLbl = el('label', 'tool-opt-label', 'Sill (m)');
      sLbl.title = 'Distance from the wall base to the bottom of the opening';
      sLbl.append(sInput);

      container.append(kindSelect, wLbl, hLbl, sLbl);
    },
  };
}
