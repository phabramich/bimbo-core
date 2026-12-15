import initWasm, { BimboWasmApp } from './wasm-pkg/bimbo_wasm';
import {
  registerStandaloneHost,
  type StandaloneHost,
  type StandaloneMutationEvent,
  type StandaloneSaveResult,
} from './standaloneHost';

const BUNDLE_ELEMENT_ID = 'bimbo-bundle';
const WASM_ELEMENT_ID = 'bimbo-wasm-bin';
const BUNDLE_PLACEHOLDER = '__BIMBO_BUNDLE_PAYLOAD_PLACEHOLDER__';

interface FileSystemWritable {
  write(data: string | Blob | ArrayBufferView): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemHandleLike {
  readonly name: string;
  createWritable(): Promise<FileSystemWritable>;
}

interface PickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemHandleLike>;
}

interface LoadedBundleInfo {
  title: string | null;
  activeDocId: string | null;
  docIds: string[];
  assetCount: number;
}

interface DocSummaryLike {
  id: string;
  name: string;
  revision: number;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function gunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream("gzip") required for standalone BIMbo.');
  }
  const stream = new Blob([compressed.buffer as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

function captureSelfTemplate(): { template: string; initialBundleJson: string } {
  const bundleEl = document.getElementById(BUNDLE_ELEMENT_ID);
  const initialBundleJson = bundleEl?.textContent ?? '{}';

  const clone = document.documentElement.cloneNode(true) as HTMLElement;
  const appEl = clone.querySelector('#app');
  if (appEl) appEl.replaceChildren();
  const cloneBundle = clone.querySelector('#' + BUNDLE_ELEMENT_ID);
  if (cloneBundle) {
    cloneBundle.textContent = BUNDLE_PLACEHOLDER;
  }
  // Remove any runtime-added dialogs or transient nodes outside #app/scripts.
  for (const dlg of Array.from(clone.querySelectorAll('dialog'))) {
    dlg.remove();
  }
  const template = '<!doctype html>\n' + clone.outerHTML;
  return { template, initialBundleJson };
}

function escapeJsonForScriptTag(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeFilename(raw: string): string {
  const clean = raw
    .replace(/[^\p{L}\p{N}._\- ]/gu, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 96);
  if (!clean) return 'model.bimbo.html';
  if (clean.toLowerCase().endsWith('.html')) return clean;
  return clean + '.bimbo.html';
}

function inferInitialFilename(title: string | null, activeDocId: string | null): string {
  try {
    const pathname = decodeURIComponent(window.location.pathname || '');
    const base = pathname.split('/').pop() ?? '';
    if (base.toLowerCase().endsWith('.html')) return base;
  } catch {
    // ignore malformed path
  }
  return sanitizeFilename(title || activeDocId || 'model');
}

function downloadHtmlBlob(filename: string, html: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function isInterceptedApiUrl(rawUrl: string): string | null {
  try {
    if (rawUrl.startsWith('/api/') || rawUrl === '/health' || rawUrl.startsWith('/health?')) {
      return rawUrl;
    }
    const parsed = new URL(rawUrl, window.location.href);
    if (parsed.protocol === 'file:' || parsed.origin === window.location.origin) {
      if (parsed.pathname.startsWith('/api/') || parsed.pathname === '/health') {
        return parsed.pathname + parsed.search;
      }
    }
  } catch {
    // ignore unparseable URL
  }
  return null;
}

async function readBodyBytes(init?: RequestInit, input?: RequestInfo | URL): Promise<Uint8Array> {
  const body = init?.body;
  if (body !== undefined && body !== null) {
    if (typeof body === 'string') return new TextEncoder().encode(body);
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) {
      return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    }
    if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    return new TextEncoder().encode(String(body));
  }
  if (input instanceof Request) {
    const ab = await input.clone().arrayBuffer();
    return new Uint8Array(ab);
  }
  return new Uint8Array(0);
}

export async function initStandaloneRuntime(): Promise<StandaloneHost> {
  const { template, initialBundleJson } = captureSelfTemplate();

  const wasmEl = document.getElementById(WASM_ELEMENT_ID);
  if (!wasmEl?.textContent) {
    throw new Error('Missing embedded BIMbo WebAssembly engine (#bimbo-wasm-bin).');
  }
  const encoding = (wasmEl.getAttribute('data-encoding') ?? '').toLowerCase();
  const rawWasmBytes = decodeBase64ToBytes(wasmEl.textContent);
  const wasmBytes = encoding.includes('gzip') ? await gunzipBytes(rawWasmBytes) : rawWasmBytes;

  await initWasm({ module_or_path: wasmBytes });
  const app = new BimboWasmApp();
  const loadedInfo = JSON.parse(app.load_bundle(initialBundleJson)) as LoadedBundleInfo;

  let activeDocId: string | null = loadedInfo.activeDocId;
  let bundleTitle: string | null = loadedInfo.title;
  let fileHandle: FileSystemHandleLike | null = null;
  let dirty = false;
  let savedSignature = computeDocStateSignature(app);
  let extraAssetMutations = 0;

  const dirtyListeners = new Set<(dirty: boolean) => void>();
  const mutationListeners = new Set<(event: StandaloneMutationEvent) => void>();

  function computeDocStateSignature(engine: BimboWasmApp): string {
    const resp = engine.request('GET', '/api/v1/docs', new Uint8Array(0));
    if (resp.status !== 200 || !resp.text) return '';
    const docs = JSON.parse(resp.text) as DocSummaryLike[];
    return JSON.stringify(
      docs
        .map((d) => [d.id, d.name, d.revision])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  }

  function recomputeDirty(): void {
    const currentSignature = computeDocStateSignature(app);
    const nextDirty = currentSignature !== savedSignature || extraAssetMutations > 0;
    if (nextDirty !== dirty) {
      dirty = nextDirty;
      for (const cb of dirtyListeners) {
        try {
          cb(dirty);
        } catch {
          // isolate listener errors
        }
      }
    }
  }

  function markSaved(): void {
    savedSignature = computeDocStateSignature(app);
    extraAssetMutations = 0;
    recomputeDirty();
  }

  function buildHtml(): string {
    const bundleJson = app.export_bundle(bundleTitle ?? undefined, activeDocId ?? undefined);
    const safePayload = escapeJsonForScriptTag(bundleJson);
    let html = template.replace(BUNDLE_PLACEHOLDER, () => safePayload);
    if (bundleTitle) {
      const escapedTitle = bundleTitle
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      html = html.replace(/<title>[^<]*<\/title>/i, () => `<title>${escapedTitle} · BIMbo</title>`);
    }
    return html;
  }

  const suggestedFilename = inferInitialFilename(loadedInfo.title, loadedInfo.activeDocId);

  async function save(opts?: { saveAs?: boolean }): Promise<StandaloneSaveResult> {
    const html = buildHtml();
    const saveAs = opts?.saveAs ?? false;
    const filename =
      fileHandle?.name ??
      (bundleTitle ? sanitizeFilename(bundleTitle) : suggestedFilename);

    if (!saveAs && fileHandle) {
      try {
        const writable = await fileHandle.createWritable();
        await writable.write(html);
        await writable.close();
        markSaved();
        return { saved: true, filename: fileHandle.name, mode: 'overwrite' };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return { saved: false, cancelled: true };
        }
        // Handle permission revoked or stale handle: fall through to picker/download.
        fileHandle = null;
      }
    }

    const pickerWin = window as PickerWindow;
    if (typeof pickerWin.showSaveFilePicker === 'function') {
      try {
        const handle = await pickerWin.showSaveFilePicker({
          suggestedName: filename,
          types: [
            {
              description: 'BIMbo Standalone HTML',
              accept: { 'text/html': ['.bimbo.html', '.html'] },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(html);
        await writable.close();
        fileHandle = handle;
        markSaved();
        return { saved: true, filename: handle.name, mode: 'picker' };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return { saved: false, cancelled: true };
        }
        // Fall back to classic download when File System Access is blocked (e.g. insecure context / iframe).
      }
    }

    downloadHtmlBlob(filename, html);
    markSaved();
    return { saved: true, filename, mode: 'download' };
  }

  // Intercept /api/* and /health requests so every module in the viewer works transparently offline.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const apiPath = isInterceptedApiUrl(rawUrl);
    if (!apiPath) {
      return nativeFetch(input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const bodyBytes = method === 'GET' || method === 'HEAD' ? new Uint8Array(0) : await readBodyBytes(init, input);
    const wasmResp = app.request(method, apiPath, bodyBytes);

    const status = wasmResp.status;
    const contentType = wasmResp.content_type;
    const mutatedDocId = wasmResp.mutated_doc_id ?? null;
    const newRevision = wasmResp.new_revision !== undefined ? Number(wasmResp.new_revision) : null;
    const invalidatedIds = JSON.parse(wasmResp.invalidated_ids_json || '[]') as string[];

    let payload: BodyInit | null = null;
    if (status !== 204) {
      if (wasmResp.is_binary) {
        const bytes = wasmResp.bytes ?? new Uint8Array(0);
        payload = new Uint8Array(bytes);
      } else {
        payload = wasmResp.text ?? '';
      }
    }
    wasmResp.free();

    if (mutatedDocId !== null) {
      recomputeDirty();
      for (const cb of mutationListeners) {
        try {
          cb({ docId: mutatedDocId, revision: newRevision, invalidatedIds });
        } catch {
          // isolate listener errors
        }
      }
    } else if (
      (method === 'POST' || method === 'PUT') &&
      apiPath.startsWith('/api/v1/assets') &&
      status >= 200 &&
      status < 300
    ) {
      extraAssetMutations += 1;
      recomputeDirty();
    }

    return new Response(payload, {
      status,
      headers: { 'Content-Type': contentType },
    });
  };

  // Prevent silently closing or reloading the tab when there are unsaved changes.
  window.addEventListener('beforeunload', (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  const host: StandaloneHost = {
    active: true,
    initialTitle: loadedInfo.title,
    initialActiveDocId: loadedInfo.activeDocId,
    suggestedFilename,
    isDirty: () => dirty,
    setActiveDocId: (id) => {
      activeDocId = id;
    },
    setTitle: (title) => {
      bundleTitle = title;
    },
    onDirtyChange: (cb) => {
      dirtyListeners.add(cb);
      return () => dirtyListeners.delete(cb);
    },
    onMutation: (cb) => {
      mutationListeners.add(cb);
      return () => mutationListeners.delete(cb);
    },
    buildHtml,
    save,
    markSaved,
  };

  registerStandaloneHost(host);
  return host;
}
