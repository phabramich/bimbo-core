import type { BimboTool } from '../sdk';
import { sdk } from './helpers';

export function createSelectTool(): BimboTool {
  return {
    id: 'select',
    label: 'Select',
    hotkey: 'V',
    hint: 'Click to select · Del delete · Cmd/Ctrl+Z undo · Cmd/Ctrl+Shift+Z redo',
    onKeyDown: (e) => {
      const bimbo = sdk();
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const entityId = bimbo.getSelection();
        if (!entityId) return;
        e.preventDefault();
        bimbo.showStatus(`Deleting ${entityId}...`);
        void bimbo
          .commit({ type: 'deleteEntity', id: entityId, cascade: true })
          .then(() => bimbo.showStatus(`Deleted ${entityId}`))
          .catch((err) =>
            bimbo.showStatus(
              `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        const op = e.shiftKey ? bimbo.redo() : bimbo.undo();
        void op
          .then(() => bimbo.showStatus(e.shiftKey ? 'Redid change' : 'Undid change'))
          .catch((err) =>
            bimbo.showStatus(
              `${e.shiftKey ? 'Redo' : 'Undo'} failed: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      }
    },
  };
}
