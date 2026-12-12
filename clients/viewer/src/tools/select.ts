import type { BimboTool } from '../sdk';

export function createSelectTool(): BimboTool {
  return {
    id: 'select',
    label: 'Select',
    hotkey: 'V',
    hint: 'Click to inspect · Drag to orbit · Scroll to zoom',
  };
}
