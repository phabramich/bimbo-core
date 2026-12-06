import type { BimboTool } from '../sdk';
import { el, sdk, type Point3 } from './helpers';

export function createMoveTool(): BimboTool {
  let active = false;
  let stretchConnected = true;

  const runLoop = async () => {
    const bimbo = sdk();
    while (active) {
      bimbo.showStatus('Move: pick entity to move');
      const entityId = await bimbo.pickEntity();
      if (!active || !entityId) return;

      await bimbo.select(entityId);
      bimbo.showStatus(`Move (${entityId}): click base point`);
      const basePt = await bimbo.pickPoint();
      if (!active || !basePt) continue;

      bimbo.showStatus(`Move (${entityId}): click target point`);
      const targetPt = await bimbo.pickPoint(undefined, (hover: Point3) => {
        if (!active) return;
        bimbo.setPreviewLines([
          { start: basePt, end: hover, color: '#f59e0b', dashed: true },
        ]);
        const dx = hover[0] - basePt[0];
        const dy = hover[1] - basePt[1];
        const dz = hover[2] - basePt[2];
        const dist = Math.hypot(dx, dy, dz);
        bimbo.showStatus(
          `Move: Δ=[${dx.toFixed(2)}, ${dy.toFixed(2)}, ${dz.toFixed(2)}] m (d=${dist.toFixed(2)}m)`,
        );
      });
      bimbo.setPreviewLines([]);
      if (!active || !targetPt) continue;

      const delta: Point3 = [
        targetPt[0] - basePt[0],
        targetPt[1] - basePt[1],
        targetPt[2] - basePt[2],
      ];
      if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) {
        bimbo.showStatus('Move cancelled (zero delta)');
        continue;
      }

      try {
        await bimbo.commit({
          type: 'moveEntity',
          entityId,
          delta,
          stretchConnected,
        });
        bimbo.showStatus(
          `Moved ${entityId} by [${delta[0].toFixed(2)}, ${delta[1].toFixed(2)}, ${delta[2].toFixed(2)}]`,
        );
      } catch (err) {
        bimbo.showStatus(
          `Move failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  return {
    id: 'move',
    label: 'Move',
    hotkey: 'M',
    hint: 'Pick entity -> base point -> target point (stretches connected walls)',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
    },
    renderOptions: (container) => {
      const lbl = el('label', 'tool-opt-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = stretchConnected;
      cb.addEventListener('change', () => {
        stretchConnected = cb.checked;
      });
      lbl.append(cb, 'Stretch connected');
      container.append(lbl);
    },
  };
}
