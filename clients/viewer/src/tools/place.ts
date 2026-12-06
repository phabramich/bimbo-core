import type { BimboTool } from '../sdk';
import { el, sdk } from './helpers';

interface FamilyTypeItem {
  id: string;
  name: string;
}

export function createPlaceTool(): BimboTool {
  let active = false;
  let familyTypes: FamilyTypeItem[] = [];
  let selectedTypeId = '';
  let selectEl: HTMLSelectElement | null = null;

  const populateDropdown = async () => {
    const bimbo = sdk();
    try {
      const res = (await bimbo.query({
        types: ['FamilyType'],
        compact: false,
        limit: 200,
      })) as { items?: Array<{ id?: unknown; name?: unknown }> };

      familyTypes = (res.items ?? [])
        .filter((it) => typeof it.id === 'string')
        .map((it) => ({
          id: it.id as string,
          name: typeof it.name === 'string' ? it.name : (it.id as string),
        }));

      if (!selectedTypeId && familyTypes[0]) {
        selectedTypeId = familyTypes[0].id;
      }
      if (selectEl) {
        selectEl.replaceChildren();
        if (familyTypes.length === 0) {
          const opt = el('option', undefined, '(no FamilyType)');
          opt.value = '';
          selectEl.append(opt);
          selectEl.disabled = true;
        } else {
          selectEl.disabled = false;
          for (const ft of familyTypes) {
            const opt = el('option', undefined, `${ft.name} (${ft.id})`);
            opt.value = ft.id;
            if (ft.id === selectedTypeId) opt.selected = true;
            selectEl.append(opt);
          }
        }
      }
    } catch {
      // ignore when no document open
    }
  };

  const runLoop = async () => {
    const bimbo = sdk();
    await populateDropdown();
    while (active) {
      const storey = bimbo.getActiveStorey();
      if (!storey) {
        bimbo.showStatus('No active storey in document');
        return;
      }
      if (!selectedTypeId) {
        bimbo.showStatus('No FamilyType found in document');
        return;
      }
      bimbo.showStatus(
        `Place (${selectedTypeId}, z=${storey.elevation.toFixed(2)}m): click placement point`,
      );
      const pt = await bimbo.pickPoint(storey.elevation);
      if (!active || !pt) return;

      const ft = familyTypes.find((f) => f.id === selectedTypeId);
      try {
        await bimbo.commit({
          type: 'placeFamilyInstance',
          storeyId: storey.id,
          typeId: selectedTypeId,
          name: ft?.name ?? 'Family Instance',
          placement: {
            mode: 'free',
            placement: {
              position: [pt[0], pt[1], 0],
              rotation: [0, 0, 0, 1],
            },
          },
        });
        bimbo.showStatus(`Placed ${ft?.name ?? selectedTypeId}`);
      } catch (err) {
        bimbo.showStatus(
          `Place failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  return {
    id: 'place',
    label: 'Place',
    hotkey: 'F',
    hint: 'Select FamilyType -> click point on active storey to place',
    onActivate: () => {
      active = true;
      void runLoop();
    },
    onDeactivate: () => {
      active = false;
      selectEl = null;
    },
    renderOptions: (container) => {
      const lbl = el('label', 'tool-opt-label', 'Type');
      selectEl = el('select', 'tool-opt-select');
      selectEl.addEventListener('change', () => {
        selectedTypeId = selectEl?.value ?? '';
      });
      lbl.append(selectEl);
      container.append(lbl);
      void populateDropdown();
    },
  };
}
