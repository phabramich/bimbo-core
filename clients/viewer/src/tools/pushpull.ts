import type { BimboTool } from '../sdk';
import { el, sdk } from './helpers';

const PUSHPULL_TYPES = new Set(['Wall', 'CurtainWall', 'Column', 'Stair', 'Space', 'Mass', 'Slab', 'Roof']);

export function createPushPullTool(): BimboTool {
  let session = 0;
  let deltaHeight = 0.5;
  let targetId: string | null = null;
  let revision = -1;
  let targetName = '';
  let targetLabelEl: HTMLElement | null = null;

  const updateTargetUi = () => {
    if (targetLabelEl) {
      targetLabelEl.textContent = targetId ? targetName || 'Selected element' : 'No selection';
      targetLabelEl.title = targetId ?? '';
    }
  };

  const applyDelta = async (dz: number) => {
    const bimbo = sdk();
    const id = targetId;
    const token = session;
    if (!id) {
      bimbo.showStatus('Select an element to adjust its height or elevation');
      return;
    }
    try {
      const ok = await bimbo.review(
        'Adjust ' + targetName + '?',
        'Height or elevation change · ' + dz + ' m',
      );
      if (token !== session) return;
      if (!ok) {
        bimbo.setActiveTool('select');
        return;
      }
      if (revision !== bimbo.revision()) throw Error('Selection changed. Select again.');
      await bimbo.commit({
        type: 'pushPullEntity',
        entityId: id,
        deltaHeight: dz,
      });
      if (token === session) {
        bimbo.setActiveTool('select');
        bimbo.showStatus('Applied ' + dz + ' m · Ctrl / ⌘ Z to undo');
      }
    } catch (err) {
      if (token !== session) return;
      bimbo.showStatus(`Could not adjust element · ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const runLoop = async (token: number) => {
    const bimbo = sdk();
    targetId = null;
    targetName = '';
    updateTargetUi();
    let prompt = '';
    while (token === session) {
      bimbo.showStatus(
        prompt ||
          (targetId
            ? 'Use ±0.5 m, apply a custom change or select another element'
            : 'Select a wall, column, stair, room, mass, slab or roof'),
      );
      prompt = '';
      const picked = await bimbo.pickEntity();
      if (token !== session || !picked) return;
      targetId = null;
      updateTargetUi();
      try {
        const insp = await bimbo.inspect(picked);
        if (token !== session) return;
        if (!PUSHPULL_TYPES.has(insp.entity.type)) {
          prompt = `Cannot adjust “${insp.entity.name}” · Select another element`;
          continue;
        }
        revision = insp.revision;
        targetId = picked;
        targetName = insp.entity.name;
        updateTargetUi();
        await bimbo.select(picked);
      } catch (err) {
        prompt = `Could not inspect element · ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  };

  return {
    id: 'pushpull',
    label: 'Push/Pull',
    hotkey: 'P',
    hint: 'Adjust height, or change the elevation of a slab or roof.',
    onActivate: () => {
      void runLoop(++session);
    },
    onDeactivate: () => {
      ++session;
      targetId = null;
      targetName = '';
      targetLabelEl = null;
    },
    onKeyDown: e => {
      if (e.key === 'Enter' && !e.repeat && targetId) {
        e.preventDefault();
        void applyDelta(deltaHeight);
      }
    },
    renderOptions: container => {
      targetLabelEl = el('span', 'tool-opt-tag');
      targetLabelEl.setAttribute('role', 'status');
      updateTargetUi();

      const dzLbl = el('label', 'tool-opt-label', 'Change (m)');
      dzLbl.title = 'Enter a positive value to raise or a negative value to lower';
      const dzInput = el('input', 'tool-opt-input');
      dzInput.type = 'number';
      dzInput.step = '0.1';
      dzInput.value = String(deltaHeight);
      dzInput.addEventListener('change', () => {
        const v = Number(dzInput.value);
        if (Number.isFinite(v)) deltaHeight = v;
      });
      dzLbl.append(dzInput);

      const minusBtn = el('button', 'btn', '−0.5 m');
      minusBtn.setAttribute('aria-label', 'Decrease by 0.5 m');
      minusBtn.addEventListener('click', () => {
        void applyDelta(-0.5);
      });
      const plusBtn = el('button', 'btn', '+0.5 m');
      plusBtn.setAttribute('aria-label', 'Increase by 0.5 m');
      plusBtn.addEventListener('click', () => {
        void applyDelta(0.5);
      });
      const applyBtn = el('button', 'btn', 'Apply');
      applyBtn.setAttribute('aria-keyshortcuts', 'Enter');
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
