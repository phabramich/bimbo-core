import type { BimboTool } from '../sdk';
import { storeyContext, toLocal } from './storey';
import { el, sdk, previewBoxes, type Point3 } from './helpers';

function displacement([dx, dy, dz]: Point3): string {
  const distance = Math.hypot(dx, dy, dz);
  return `${distance.toFixed(2)} m · ΔX ${dx.toFixed(2)} · ΔY ${dy.toFixed(2)} · ΔZ ${dz.toFixed(2)}`;
}

export function createMoveTool(): BimboTool {
  let session = 0;
  let stretchConnected = true;
  const surface = el('input');
  surface.type = 'checkbox';

  const runLoop = async (token: number) => {
    const bimbo = sdk();
    let prompt = 'Select an element to move';
    while (token === session) {
      bimbo.showStatus(prompt);
      prompt = 'Select an element to move';
      const entityId = await bimbo.pickEntity();
      if (token !== session || !entityId) return;

      const revision = bimbo.revision();
      const insp = await bimbo.inspect(entityId);
      if (token !== session) return;
      const floor = insp.parent?.type === 'Storey' ? insp.parent.id : bimbo.getActiveStorey()?.id;
      const context = floor ? await storeyContext(floor, revision, []) : null;
      if (token !== session) return;
      const frame =
        context?.frames.get(insp.parent?.type === 'Storey' ? context.owner.id : (insp.entity.parent ?? '')) ??
        [];
      await bimbo.select(entityId);
      if (token !== session) return;
      bimbo.showStatus('Choose a reference point for the move');
      const basePt = await bimbo.pickPoint();
      if (token !== session || !basePt) continue;

      bimbo.showStatus('Click where the reference point should go');
      surface.disabled = true;
      const preview = (hover: Point3) => {
        if (token !== session) return;
        const dx = hover[0] - basePt[0];
        const dy = hover[1] - basePt[1];
        const dz = hover[2] - basePt[2];
        if (insp.aabb) {
          const { min, max } = insp.aabb;
          previewBoxes([
            [min[2], max[2]].flatMap<Point3>(z => [
              [min[0] + dx, min[1] + dy, z + dz],
              [max[0] + dx, min[1] + dy, z + dz],
              [max[0] + dx, max[1] + dy, z + dz],
              [min[0] + dx, max[1] + dy, z + dz],
            ]),
          ]);
        }
        bimbo.setPreviewLines([{ start: basePt, end: hover, color: '#145ad3', dashed: true }]);
        bimbo.showStatus(displacement([dx, dy, dz]) + ' · Click to preview');
      };
      const targetPt = await bimbo.pickPoint(surface.checked ? undefined : basePt[2], preview);
      if (token !== session || !targetPt) return;
      surface.disabled = false;

      const from = toLocal(basePt, frame),
        to = toLocal(targetPt, frame);
      const delta: Point3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
      if (Math.hypot(delta[0], delta[1], delta[2]) < 1e-6) {
        bimbo.clearPreview();
        prompt = 'The points coincide · Select an element to try again';
        continue;
      }

      try {
        preview(targetPt);
        const accepted = await bimbo.review(
          'Move ' + insp.entity.name + '?',
          displacement(delta) + (stretchConnected ? ' · Keep connections' : ''),
        );
        if (token !== session) return;
        if (!accepted) {
          bimbo.setActiveTool('select');
          return;
        }
        if (revision !== bimbo.revision()) throw Error('Model changed. Select again.');
        await bimbo.commit({
          type: 'moveEntity',
          entityId,
          delta,
          stretchConnected,
        });
        if (token === session) {
          bimbo.setActiveTool('select');
          bimbo.showStatus('Moved ' + displacement(delta));
        }
        return;
      } catch (err) {
        if (token !== session) return;
        bimbo.clearPreview();
        prompt = `Could not move element · ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  };

  return {
    id: 'move',
    label: 'Move',
    hotkey: 'M',
    hint: 'Select an element, then pick a reference point and its destination.',
    onActivate: () => {
      void runLoop(++session);
    },
    onDeactivate: () => {
      ++session;
    },
    renderOptions: container => {
      const lbl = el('label', 'tool-opt-check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = stretchConnected;
      cb.addEventListener('change', () => {
        stretchConnected = cb.checked;
      });
      lbl.title = 'Move adjoining wall ends and the network nodes attached to free equipment';
      lbl.append(cb, 'Keep connections');
      const mode = el('label', 'tool-opt-check');
      surface.disabled = false;
      mode.append(surface, '3D surfaces');
      mode.title = 'Use surface hits for the destination. Leave off to move on the horizontal plane.';
      container.append(lbl, mode);
    },
  };
}
