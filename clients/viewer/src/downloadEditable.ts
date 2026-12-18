import { assetUrl } from './api';
import { t } from './i18n';
import { download } from './schedules';

const templatePath = import.meta.env.BIMBO_EDITABLE_TEMPLATE;
export const editableDownloadAvailable = !!templatePath;

interface Shape {
  kind: string;
  sha256: string;
  format: string;
}

interface Snapshot {
  format: string;
  revision: number;
  roots: string[];
  entities: Record<string, { type: string; name: string; shape?: Shape; form?: { shape?: Shape } }>;
}

// Keep in sync with bimbo-engine::collect_referenced_asset_sha256s.
async function collectAssets(model: Snapshot) {
  const refs = new Map<string, string>();
  for (const entity of Object.values(model.entities)) {
    const shape = entity.type === 'FamilyType' ? entity.shape : entity.form?.shape;
    if (shape?.kind === 'meshRef' || shape?.kind === 'brepRef') refs.set(shape.sha256, shape.format);
  }
  const assets = [];
  for (const [sha256, format] of refs) {
    try {
      const digest = sha256.replace(/../g, byte => String.fromCharCode(parseInt(byte, 16)));
      const res = await fetch(assetUrl(sha256), { integrity: 'sha256-' + btoa(digest) });
      if (!res.ok) throw Error(String(res.status));
      const bytes = new Uint8Array(await res.arrayBuffer());
      // Multiples of three keep padding confined to the final base64 chunk.
      const chunk = 3 * 8192;
      let dataBase64 = '';
      for (let i = 0; i < bytes.length; i += chunk) {
        dataBase64 += btoa(String.fromCharCode(...bytes.subarray(i, i + chunk)));
      }
      assets.push({ sha256, format, dataBase64 });
    } catch (error) {
      throw Error(t('Missing assets') + ' · ' + sha256 + ' · ' + String(error));
    }
  }
  return assets;
}

export async function downloadEditable(docId: string, revision: number): Promise<void> {
  if (!templatePath) throw Error(t('Failed to save HTML'));
  const snapshot = await fetch('/api/v1/docs/' + encodeURIComponent(docId), { cache: 'no-store' });
  if (!snapshot.ok) throw Error(t('Failed to save HTML') + ' · HTTP ' + snapshot.status);
  const model: Snapshot = await snapshot.json();
  if (model.revision !== revision) throw Error(t('Model updated. Reopen this view on the current revision.'));
  const site = model.entities[model.roots[0] ?? ''];
  if (model.format !== 'bimbo' || site?.type !== 'Site') throw Error(t('Failed to save HTML'));

  const response = await fetch(import.meta.env.BASE_URL + templatePath);
  if (!response.ok) throw Error(t('Failed to save HTML') + ' · HTTP ' + response.status);
  const template = await response.text();
  const marker = '<script id="bimbo-bundle" type="application/json">';
  const start = template.indexOf(marker);
  const end = template.indexOf('</script>', start + marker.length);
  if (start < 0 || end < 0) throw Error(t('Failed to save HTML'));

  const title = site.name || docId;
  const payload = JSON.stringify({
    format: 'bimbo-html-bundle', version: 1, title, activeDocId: docId,
    documents: [{ id: docId, model }], assets: await collectAssets(model),
  }).replace(/[<>\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const html = template.slice(0, start + marker.length) + payload + template.slice(end);
  const name = title.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 90) || 'BIMbo';
  download(name + ' · r' + revision + '.bimbo.html', 'text/html;charset=utf-8', html);
}
