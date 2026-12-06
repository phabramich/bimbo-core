import type { BimboTool } from '../sdk';
import { sdk, type Point3 } from './helpers';

function formatMeasure(a: Point3, b: Point3): string {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  return `L=${len.toFixed(3)}m · Δx=${dx.toFixed(3)}m · Δy=${dy.toFixed(3)}m · Δz=${dz.toFixed(3)}m`;
}

export function createTapeTool(): BimboTool {
  let active = false;

  const runLoop = async () => {
    const bimbo = sdk();
    while (active) {
      bimbo.showStatus('Tape: pick first 3D point');
      const p1 = await bimbo.pickPoint();
      if (!active || !p1) return;

      bimbo.showStatus('Tape: pick second 3D point');
      const p2 = await bimbo.pickPoint(undefined, (hover) => {
        if (!active) return;
        bimbo.setPreviewLines([
          { start: p1, end: hover, color: '#eab308', dashed: true },
        ]);
        bimbo.showStatus(`Tape: ${formatMeasure(p1, hover)}`);
      });
      if (!active || !p2) {
        bimbo.setPreviewLines([]);
        continue;
      }

      bimbo.setPreviewLines([{ start: p1, end: p2, color: '#eab308' }]);
      bimbo.showStatus(`Tape: ${formatMeasure(p1, p2)}`);
    }
  };

  return {
    id: 'tape',
    label: 'Tape',
    hotkey: 'T',
    hint: 'Pick 2 points in 3D to measure L, Δx, Δy, Δz (no DB writes)',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
    },
  };
}
