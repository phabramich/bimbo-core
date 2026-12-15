// Entrypoint for the self-contained `.bimbo.html` bundle.
// Captures the clean HTML template and boots the embedded WASM engine BEFORE mounting the viewer UI.

import { initStandaloneRuntime } from './standalone';
import { bootstrap } from './main';

async function startStandalone(): Promise<void> {
  const root = document.getElementById('app');
  try {
    await initStandaloneRuntime();
    bootstrap();
  } catch (err) {
    if (root) {
      const box = document.createElement('div');
      box.style.cssText =
        'max-width:560px;margin:64px auto;padding:24px;font:14px/1.5 system-ui,sans-serif;border:1px solid #d7d7dc;border-radius:12px;background:#fff;color:#1b1d24;';
      const h = document.createElement('h2');
      h.textContent = 'BIMbo standalone startup error';
      h.style.marginTop = '0';
      const p = document.createElement('p');
      p.textContent = err instanceof Error ? err.message : String(err);
      box.append(h, p);
      root.replaceChildren(box);
    }
    console.error('BIMbo standalone startup error', err);
  }
}

void startStandalone();
