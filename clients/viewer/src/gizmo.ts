import { t as tx } from './i18n';
import type { BimViewport, ViewAxis } from './viewport';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SIZE = 92;
const CENTER = SIZE / 2;
const RADIUS = 31;

interface AxisDef {
  id: ViewAxis;
  base: 'x' | 'y' | 'z';
  sign: 1 | -1;
  label: string;
  viewName: string;
  color: string;
}

const AXES: readonly AxisDef[] = [
  { id: 'x', base: 'x', sign: 1, label: 'X', viewName: 'Right', color: '#df554f' },
  { id: '-x', base: 'x', sign: -1, label: '-X', viewName: 'Left', color: '#df554f' },
  { id: 'y', base: 'y', sign: 1, label: 'Y', viewName: 'Rear', color: '#2da06a' },
  { id: '-y', base: 'y', sign: -1, label: '-Y', viewName: 'Front', color: '#2da06a' },
  { id: 'z', base: 'z', sign: 1, label: 'Z', viewName: 'Top', color: '#3b82e6' },
  { id: '-z', base: 'z', sign: -1, label: '-Z', viewName: 'Bottom', color: '#3b82e6' },
];

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  }
  return node;
}

export function createNavGizmo(host: HTMLElement, viewport: BimViewport): { update: () => void } {
  host.replaceChildren();
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', tx('Navigation gizmo'));

  const svg = svgEl('svg', {
    class: 'gizmo-svg',
    viewBox: `0 0 ${SIZE} ${SIZE}`,
    width: String(SIZE),
    height: String(SIZE),
  });
  host.append(svg);

  // Subtle center hit target for resetting to isometric view.
  const originDot = svgEl('circle', {
    class: 'gizmo-origin',
    cx: String(CENTER),
    cy: String(CENTER),
    r: '3.2',
  });
  const originTitle = svgEl('title');
  originTitle.textContent = tx('Return to isometric view');
  originDot.append(originTitle);

  const lines = new Map<'x' | 'y' | 'z', SVGLineElement>();
  for (const def of AXES.filter((a) => a.sign === 1)) {
    const line = svgEl('line', {
      class: `gizmo-line gizmo-${def.base}`,
      x1: String(CENTER),
      y1: String(CENTER),
      x2: String(CENTER),
      y2: String(CENTER),
      stroke: def.color,
    });
    lines.set(def.base, line);
  }

  const handles = new Map<
    ViewAxis,
    { def: AxisDef; group: SVGGElement; circle: SVGCircleElement; text: SVGTextElement }
  >();
  for (const def of AXES) {
    const group = svgEl('g', {
      class: `gizmo-handle ${def.sign === 1 ? 'is-pos' : 'is-neg'} gizmo-${def.base}`,
      'data-axis': def.id,
      role: 'button',
      tabindex: '0',
      'aria-label': `${def.label} · ${tx(def.viewName)}`,
    });
    const title = svgEl('title');
    title.textContent = `${def.label} · ${tx(def.viewName)}`;
    const circle = svgEl('circle', {
      class: 'gizmo-dot',
      r: def.sign === 1 ? '10.5' : '8.2',
      style: `--axis-color:${def.color}`,
    });
    const text = svgEl('text', {
      class: 'gizmo-label',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    text.textContent = def.label;
    group.append(title, circle, text);
    group.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        viewport.alignViewAxis(def.id);
      }
    });
    handles.set(def.id, { def, group, circle, text });
  }

  // Interactive pointer handling: click an axis handle to align (repeat click flips),
  // drag anywhere on the gizmo to orbit the camera smoothly, click center for iso.
  let pointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragging = false;
  let hitAxis: ViewAxis | null = null;

  svg.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    pointerId = ev.pointerId;
    startX = lastX = ev.clientX;
    startY = lastY = ev.clientY;
    dragging = false;
    const handleEl = ev.target instanceof Element ? ev.target.closest<SVGGElement>('[data-axis]') : null;
    hitAxis = (handleEl?.dataset.axis as ViewAxis | undefined) ?? null;
    svg.setPointerCapture(ev.pointerId);
  });

  svg.addEventListener('pointermove', (ev) => {
    if (pointerId !== ev.pointerId) return;
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
      dragging = true;
      host.classList.add('is-dragging');
    }
    if (dragging) {
      viewport.orbitBy(dx, dy);
    }
  });

  const endPointer = (ev: PointerEvent, cancelled: boolean) => {
    if (pointerId !== ev.pointerId) return;
    pointerId = null;
    if (svg.hasPointerCapture(ev.pointerId)) {
      svg.releasePointerCapture(ev.pointerId);
    }
    host.classList.remove('is-dragging');
    if (cancelled || dragging) {
      dragging = false;
      hitAxis = null;
      return;
    }
    if (hitAxis) {
      viewport.alignViewAxis(hitAxis);
    } else {
      const rect = svg.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      if (Math.hypot(ev.clientX - cx, ev.clientY - cy) <= 16) {
        viewport.setViewPreset('iso');
      }
    }
    hitAxis = null;
  };

  svg.addEventListener('pointerup', (ev) => endPointer(ev, false));
  svg.addEventListener('pointercancel', (ev) => endPointer(ev, true));
  svg.addEventListener('dblclick', (ev) => {
    ev.stopPropagation();
    viewport.setViewPreset('iso');
  });

  let lastKey = '';
  const update = () => {
    const projected = viewport.viewAxes();
    const key = [
      projected.x[0].toFixed(3),
      projected.x[1].toFixed(3),
      projected.x[2].toFixed(3),
      projected.y[0].toFixed(3),
      projected.y[1].toFixed(3),
      projected.y[2].toFixed(3),
      projected.z[0].toFixed(3),
      projected.z[1].toFixed(3),
      projected.z[2].toFixed(3),
    ].join(',');
    if (key === lastKey) return;
    lastKey = key;

    const drawList: Array<{ depth: number; node: SVGElement }> = [{ depth: 0, node: originDot }];

    for (const base of ['x', 'y', 'z'] as const) {
      const [vx, vy, vz] = projected[base];
      const px = CENTER + vx * RADIUS;
      const py = CENTER + vy * RADIUS;
      const line = lines.get(base)!;
      const len = Math.hypot(px - CENTER, py - CENTER);
      // Stop the line at the edge of the positive dot so it never pokes through.
      if (len > 10) {
        const trim = Math.max(0, len - 10) / len;
        line.setAttribute('x2', (CENTER + (px - CENTER) * trim).toFixed(2));
        line.setAttribute('y2', (CENTER + (py - CENTER) * trim).toFixed(2));
        line.style.display = '';
      } else {
        line.style.display = 'none';
      }
      const lineDepth = vz * 0.5;
      line.setAttribute('opacity', (0.42 + 0.58 * Math.max(0, Math.min(1, (vz + 1) * 0.5))).toFixed(2));
      drawList.push({ depth: lineDepth, node: line });
    }

    for (const def of AXES) {
      const [bx, by, bz] = projected[def.base];
      const vx = bx * def.sign;
      const vy = by * def.sign;
      const vz = bz * def.sign;
      const px = CENTER + vx * RADIUS;
      const py = CENTER + vy * RADIUS;
      const entry = handles.get(def.id)!;
      entry.group.setAttribute('transform', `translate(${px.toFixed(2)} ${py.toFixed(2)})`);
      const frontFactor = Math.max(0, Math.min(1, (vz + 1) * 0.5));
      const opacity = def.sign === 1 ? 0.52 + 0.48 * frontFactor : 0.36 + 0.6 * frontFactor;
      entry.group.style.opacity = opacity.toFixed(2);
      entry.group.classList.toggle('is-back', vz < -0.15);
      drawList.push({ depth: vz, node: entry.group });
    }

    drawList.sort((a, b) => a.depth - b.depth);
    for (const item of drawList) {
      svg.append(item.node);
    }
  };

  update();
  return { update };
}
