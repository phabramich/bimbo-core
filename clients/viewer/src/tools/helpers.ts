import type { BimboSdk } from '../sdk';

export type Point2 = [number, number];
export type Point3 = [number, number, number];

export function sdk(): BimboSdk {
  if (!window.bimbo) {
    throw new Error('window.bimbo SDK is not initialized');
  }
  return window.bimbo;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface QueryResponse {
  items?: Array<Record<string, unknown>>;
}

export async function ensureAssemblyType(
  usage: 'wall' | 'slab',
  defaultName: string,
  defaultThickness: number,
): Promise<string> {
  const bimbo = sdk();
  const res = (await bimbo.query({
    types: ['AssemblyType'],
    compact: false,
    limit: 200,
  })) as QueryResponse;

  const existing = (res.items ?? []).find((item) => item.usage === usage);
  if (existing && typeof existing.id === 'string') {
    return existing.id;
  }

  const matRes = (await bimbo.query({
    types: ['Material'],
    compact: false,
    limit: 50,
  })) as QueryResponse;
  const firstMat = (matRes.items ?? [])[0];
  const existingMatId =
    firstMat && typeof firstMat.id === 'string' ? firstMat.id : null;

  const items: Array<Record<string, unknown>> = [];
  let materialRef = existingMatId;
  if (!materialRef) {
    materialRef = '$auto_mat';
    items.push({
      as: materialRef,
      intent: {
        type: 'createMaterial',
        name: 'Default Concrete',
        category: 'concrete',
        color: '#cbd5e1',
        opacity: 1.0,
      },
    });
  }

  items.push({
    as: '$auto_type',
    intent: {
      type: 'createAssemblyType',
      name: defaultName,
      usage,
      layers: [
        {
          materialId: materialRef,
          thickness: defaultThickness,
          role: 'structure',
        },
      ],
    },
  });

  const commitRes = (await bimbo.commit({
    type: 'batch',
    items,
  })) as { compiled?: { refMap?: Record<string, string> } };

  const createdId = commitRes.compiled?.refMap?.['$auto_type'];
  if (!createdId) {
    throw new Error(`Failed to create default ${usage} AssemblyType`);
  }
  return createdId;
}
