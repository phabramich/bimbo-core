import type { BimboTool } from '../sdk';
import { el, ensureAssemblyType, sdk, type Point2, type Point3 } from './helpers';

export function createWallTool(): BimboTool {
  let active = false;
  let points: Point2[] = [];
  let elev = 0;
  let wallHeight = 3.0;
  let closed = false;

  const updatePreview = (hover?: Point3) => {
    const bimbo = sdk();
    const pts3: Point3[] = points.map(([x, y]) => [x, y, elev]);
    if (hover) pts3.push([hover[0], hover[1], elev]);
    if (pts3.length >= 2) {
      bimbo.setPreviewLines([{ points: pts3, color: '#38bdf8', closed }]);
    } else {
      bimbo.setPreviewLines([]);
    }
  };

  const commitChain = async () => {
    if (points.length < 2) return;
    const bimbo = sdk();
    const storey = bimbo.getActiveStorey();
    if (!storey) {
      bimbo.showStatus('No active storey in document');
      return;
    }
    const pts = [...points];
    points = [];
    bimbo.setPreviewLines([]);
    bimbo.showStatus(`Creating wall chain (${pts.length} pts)...`);
    try {
      const typeId = await ensureAssemblyType('wall', 'Default Wall 200', 0.2);
      await bimbo.commit({
        type: 'createWallChain',
        storeyId: storey.id,
        typeId,
        namePrefix: 'Wall',
        points: pts,
        closed,
        height: wallHeight,
      });
      bimbo.showStatus(`Created wall chain · click next start point`);
    } catch (err) {
      bimbo.showStatus(
        `Wall failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const runLoop = async () => {
    const bimbo = sdk();
    while (active) {
      const storey = bimbo.getActiveStorey();
      if (!storey) {
        bimbo.showStatus('Create or select a Storey to draw walls');
        return;
      }
      elev = storey.elevation;
      bimbo.showStatus(
        points.length === 0
          ? `Wall (z=${elev.toFixed(2)}m): click start point`
          : `Wall (${points.length} pts): click next point · Enter to finish`,
      );

      const pt = await bimbo.pickPoint(elev, (hover) => {
        if (!active || points.length === 0) return;
        updatePreview(hover);
        const last = points[points.length - 1]!;
        const segLen = Math.hypot(hover[0] - last[0], hover[1] - last[1]);
        bimbo.showStatus(
          `Wall (${points.length} pts): seg=${segLen.toFixed(2)}m · Enter to commit`,
        );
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
    id: 'wall',
    label: 'Wall',
    hotkey: 'W',
    hint: 'Click points on active storey · Enter commits wall chain',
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
      if (e.key === 'Enter' && points.length >= 2) {
        e.preventDefault();
        sdk().cancelPick();
        void commitChain().then(() => {
          if (active) void runLoop();
        });
      }
    },
    renderOptions: (container) => {
      const hLbl = el('label', 'tool-opt-label', 'H(m)');
      const hInput = el('input', 'tool-opt-input');
      hInput.type = 'number';
      hInput.step = '0.1';
      hInput.min = '0.2';
      hInput.value = String(wallHeight);
      hInput.addEventListener('change', () => {
        const v = Number(hInput.value);
        if (Number.isFinite(v) && v > 0) wallHeight = v;
      });
      hLbl.append(hInput);

      const closedLbl = el('label', 'tool-opt-check');
      const closedCb = el('input');
      closedCb.type = 'checkbox';
      closedCb.checked = closed;
      closedCb.addEventListener('change', () => {
        closed = closedCb.checked;
        updatePreview();
      });
      closedLbl.append(closedCb, 'Closed');

      const finishBtn = el('button', 'btn', 'Finish (Enter)');
      finishBtn.addEventListener('click', () => {
        if (points.length >= 2) {
          sdk().cancelPick();
          void commitChain().then(() => {
            if (active) void runLoop();
          });
        }
      });

      container.append(hLbl, closedLbl, finishBtn);
    },
  };
}
