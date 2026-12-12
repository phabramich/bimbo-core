import type { BimboTool } from '../sdk';
import { sdk, type Point3 } from './helpers';

function formatMeasure(a: Point3, b: Point3): string {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  return `${len.toFixed(3)} m · ΔX ${dx.toFixed(3)} · ΔY ${dy.toFixed(3)} · ΔZ ${dz.toFixed(3)}`;
}

export function createTapeTool(): BimboTool {
  let active = false;

  const runLoop = async () => {
    const bimbo = sdk();
    let prompt = 'Choose the first point to measure';
    while (active) {
      bimbo.showStatus(prompt);
      const p1 = await bimbo.pickPoint();
      if (!active || !p1) return;

      bimbo.showStatus('Choose the second point');
      const p2 = await bimbo.pickPoint(undefined, (hover) => {
        if (!active) return;
        bimbo.setPreviewLines([
          { start: p1, end: hover, color: '#eab308', dashed: true },
        ]);
        bimbo.showStatus(`${formatMeasure(p1, hover)} · Click to measure`);
      });
      if (!active || !p2) {
        bimbo.setPreviewLines([]);
        prompt = 'Choose the first point to measure';
        continue;
      }

      bimbo.setPreviewLines([{ start: p1, end: p2, color: '#eab308' }]);
      prompt = `${formatMeasure(p1, p2)} · Click to measure again`;
    }
  };

  return {
    id: 'tape',
    label: 'Tape',
    hotkey: 'T',
    hint: 'Pick two points to measure 3D distance and offsets in metres. Measurements are temporary.',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
    },
  };
}
