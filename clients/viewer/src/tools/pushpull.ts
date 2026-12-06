import type { BimboTool } from '../sdk';
import { el, sdk } from './helpers';

const PUSHPULL_TYPES = new Set([
  'Wall',
  'CurtainWall',
  'Column',
  'Stair',
  'Space',
  'Mass',
  'Slab',
  'Roof',
]);

export function createPushPullTool(): BimboTool {
  let active = false;
  let deltaHeight = 0.5;
  let targetId: string | null = null;
  let targetLabelEl: HTMLElement | null = null;

  const updateTargetUi = () => {
    if (targetLabelEl) {
      targetLabelEl.textContent = targetId ? targetId : '(none)';
    }
  };

  const applyDelta = async (dz: number) => {
    const bimbo = sdk();
    const id = targetId ?? bimbo.getSelection();
    if (!id) {
      bimbo.showStatus('Push/Pull: pick a Wall/Column/Space/Mass/Slab first');
      return;
    }
    try {
      await bimbo.commit({
        type: 'pushPullEntity',
        entityId: id,
        deltaHeight: dz,
      });
      bimbo.showStatus(
        `Push/Pull ${id}: Δz=${dz >= 0 ? '+' : ''}${dz.toFixed(2)}m`,
      );
    } catch (err) {
      bimbo.showStatus(
        `Push/Pull failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const runLoop = async () => {
    const bimbo = sdk();
    const cur = bimbo.getSelection();
    if (cur) {
      targetId = cur;
      updateTargetUi();
    }
    while (active) {
      bimbo.showStatus(
        targetId
          ? `Push/Pull (${targetId}): use ±0.5m / Apply or pick another entity`
          : 'Push/Pull: click Wall / Column / Space / Mass / Slab',
      );
      const picked = await bimbo.pickEntity();
      if (!active || !picked) return;
      try {
        const insp = await bimbo.inspect(picked);
        if (!PUSHPULL_TYPES.has(insp.entity.type)) {
          bimbo.showStatus(
            `Push/Pull does not support ${insp.entity.type}`,
          );
          continue;
        }
        targetId = picked;
        updateTargetUi();
        await bimbo.select(picked);
      } catch (err) {
        bimbo.showStatus(
          `Inspect failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  return {
    id: 'pushpull',
    label: 'Push/Pull',
    hotkey: 'P',
    hint: 'Pick Wall/Column/Space/Mass/Slab -> adjust height Δz (m)',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
      targetLabelEl = null;
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter' && (targetId || sdk().getSelection())) {
        e.preventDefault();
        void applyDelta(deltaHeight);
      }
    },
    renderOptions: (container) => {
      targetLabelEl = el('span', 'tool-opt-tag', targetId ?? '(none)');

      const dzLbl = el('label', 'tool-opt-label', 'Δz(m)');
      const dzInput = el('input', 'tool-opt-input');
      dzInput.type = 'number';
      dzInput.step = '0.1';
      dzInput.value = String(deltaHeight);
      dzInput.addEventListener('change', () => {
        const v = Number(dzInput.value);
        if (Number.isFinite(v)) deltaHeight = v;
      });
      dzLbl.append(dzInput);

      const minusBtn = el('button', 'btn', '-0.5m');
      minusBtn.addEventListener('click', () => {
        void applyDelta(-0.5);
      });
      const plusBtn = el('button', 'btn', '+0.5m');
      plusBtn.addEventListener('click', () => {
        void applyDelta(0.5);
      });
      const applyBtn = el('button', 'btn', 'Apply');
      applyBtn.addEventListener('click', () => {
        const v = Number(dzInput.value);
        if (Number.isFinite(v) && Math.abs(v) > 1e-9) {
          deltaHeight = v;
          void applyDelta(v);
        }
      });

      container.append(targetLabelEl, minusBtn, plusBtn, dzLbl, applyBtn);
    },
  };
}
