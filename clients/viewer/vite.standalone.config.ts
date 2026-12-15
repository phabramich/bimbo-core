import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';

function escapeInlineScript(code: string): string {
  // Prevent any embedded HTML string literals (such as edition/reader.html) from prematurely closing <script>.
  return code
    .replace(/\b__VITE_PRELOAD__\b/g, 'void 0')
    .replace(/<\/(script)/gi, '<\\/$1')
    .replace(/<!--/g, '<\\!--');
}

function stripWasmFallbackUrlPlugin(): Plugin {
  return {
    name: 'bimbo-strip-wasm-fallback-url',
    enforce: 'pre',
    transform(code, id) {
      // We embed gzipped WASM separately in #bimbo-wasm-bin; strip wasm-bindgen's fallback URL
      // BEFORE Vite's asset plugin inlines a second uncompressed 8.8 MB base64 copy.
      if (id.endsWith('/wasm-pkg/bimbo_wasm.js')) {
        return code.replace(/new URL\(['"]bimbo_wasm_bg\.wasm['"],\s*import\.meta\.url\)/g, 'undefined');
      }
      return null;
    },
  };
}

function inlineStandaloneHtmlPlugin(wasmPath: string, faviconPath: string): Plugin {
  return {
    name: 'bimbo-inline-standalone-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlKey = Object.keys(bundle).find((k) => k.endsWith('.html'));
      if (!htmlKey) return;
      const htmlAsset = bundle[htmlKey];
      if (!htmlAsset || htmlAsset.type !== 'asset') return;

      let html = String(htmlAsset.source);
      const cssContents: string[] = [];
      const jsContents: string[] = [];
      const toRemove: string[] = [];

      for (const [fileName, item] of Object.entries(bundle)) {
        if (fileName === htmlKey) continue;
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          cssContents.push(String(item.source));
          toRemove.push(fileName);
        } else if (item.type === 'chunk' && item.isEntry) {
          jsContents.push(item.code);
          toRemove.push(fileName);
        }
      }

      // Remove external stylesheet and module script tags emitted by Vite.
      html = html.replace(/<link[^>]+rel=["']stylesheet["'][^>]*>\s*/gi, '');
      html = html.replace(/<link[^>]+rel=["']modulepreload["'][^>]*>\s*/gi, '');
      html = html.replace(/<script[^>]+type=["']module["'][^>]+src=["'][^"']+["'][^>]*><\/script>\s*/gi, '');

      const faviconSvg = readFileSync(faviconPath, 'utf8');
      const faviconDataUri = 'data:image/svg+xml;base64,' + Buffer.from(faviconSvg, 'utf8').toString('base64');
      const styleBlock = cssContents.length > 0 ? `<style>${cssContents.join('\n')}</style>\n` : '';

      html = html.replace(
        '</head>',
        () => `    <link rel="icon" type="image/svg+xml" href="${faviconDataUri}" />\n${styleBlock}  </head>`,
      );

      const wasmRaw = readFileSync(wasmPath);
      const wasmGzipBase64 = gzipSync(wasmRaw, { level: 9 }).toString('base64');
      const wasmTag = `<script id="bimbo-wasm-bin" type="text/plain" data-encoding="gzip+base64">${wasmGzipBase64}</script>`;
      const scriptTag = `<script type="module">${escapeInlineScript(jsContents.join('\n'))}</script>`;

      html = html.replace('</body>', () => `    ${wasmTag}\n    ${scriptTag}\n  </body>`);

      // Verify there are no stray </script> closing tags inside the inline JS/WASM/JSON payloads.
      const closeScripts = (html.match(/<\/script>/gi) ?? []).length;
      if (closeScripts !== 3) {
        throw new Error(`Expected exactly 3 </script> tags in standalone HTML (bundle, wasm, app), got ${closeScripts}`);
      }

      for (const key of toRemove) {
        delete bundle[key];
      }
      delete bundle[htmlKey];
      this.emitFile({
        type: 'asset',
        fileName: 'bimbo-standalone.template.html',
        source: html,
      });
    },
  };
}

export default defineConfig({
  base: './',
  resolve: {
    alias: [
      {
        find: /^\.\/createWorker$/,
        replacement: resolve(__dirname, 'src/plugins/createWorker.standalone.ts'),
      },
    ],
  },
  worker: {
    format: 'iife',
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  build: {
    outDir: 'dist-standalone',
    emptyOutDir: true,
    copyPublicDir: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: resolve(__dirname, 'index.standalone.html'),
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  plugins: [
    stripWasmFallbackUrlPlugin(),
    inlineStandaloneHtmlPlugin(
      resolve(__dirname, 'src/wasm-pkg/bimbo_wasm_bg.wasm'),
      resolve(__dirname, 'src/wordmark-tab.svg'),
    ),
  ],
});
