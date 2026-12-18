import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const target = process.env.VITE_BIMBO_SERVER ?? 'http://127.0.0.1:3000';
// Optional separate asset. Never inline the offline viewer into the normal page.
const path = resolve(__dirname, 'dist-standalone/bimbo-standalone.template.html');
const template = existsSync(path) ? readFileSync(path) : undefined;
const fileName = template
  ? `assets/bimbo-standalone-${createHash('sha256').update(template).digest('hex').slice(0, 16)}.html`
  : '';

export default defineConfig({
  define: { 'import.meta.env.BIMBO_EDITABLE_TEMPLATE': JSON.stringify(fileName) },
  plugins: [{
    name: 'bimbo-editable-download',
    generateBundle() {
      if (template) this.emitFile({ type: 'asset', fileName, source: template });
    },
    configureServer(server) {
      if (!template) return;
      server.middlewares.use('/' + fileName, (_req, res) => {
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        res.end(template);
      });
    },
  }],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target,
        changeOrigin: true,
        ws: true,
      },
      '/ws': {
        target,
        changeOrigin: true,
        ws: true,
      },
      '/health': {
        target,
        changeOrigin: true,
      },
    },
  },
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
