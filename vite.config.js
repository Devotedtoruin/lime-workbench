import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderThemeMeta, sha256, verifyThemeMeta } from './tools/gen-theme-meta.mjs';

// A previously installed cache-first shell may prevent src/main.js in dev from loading.
// Browser update checks still request the script directly. Retire it without reloading
// open editors; the next navigation goes to Vite. configureServer never runs in preview.
const retireDevWorker = {
  name: 'lime-retire-dev-worker',
  apply: 'serve',
  configureServer({ config, middlewares }) {
    middlewares.use((req, res, next) => {
      if (req.method !== 'GET' || req.url !== `${config.base}sw.js`) return next();
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(`
        const scope = self.registration.scope;
        if (new URL('./', self.location.href).href !== scope) throw new Error('Unexpected worker scope');
        self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
        self.addEventListener('activate', event => event.waitUntil((async () => {
          await self.registration.unregister();
          const prefix = 'lime-workbench-' + encodeURIComponent(scope) + '-';
          const keys = await caches.keys();
          await Promise.all(keys.filter(key => key.startsWith(prefix)).map(key => caches.delete(key)));
        })()));
      `);
    });
  }
};

// Vite serves /assets from the project root in dev. Emit the same paths in production
// without duplicating the library under public/ or creating a second hashed favicon.
function offlineShell() {
  return {
    name: 'lime-offline-shell',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return renderThemeMeta(html).replace(/<link rel="(icon|apple-touch-icon|manifest)"/g,
          '<link vite-ignore rel="$1"');
      }
    },
    generateBundle: {
      // Vite rewrites dynamic preload dependencies in generateBundle. Hash the final bytes.
      order: 'post',
      handler(_, bundle) {
        const { publicDir, root } = this.environment.config;
        const shell = bundle['index.html'];
        shell.source = shell.source.replace(/<link\s+rel="manifest"/g, '<link rel="manifest"');
        verifyThemeMeta(shell.source);
        const chunks = {};
        for (const file of Object.values(bundle)) {
          if (file.type === 'chunk' || file.fileName.endsWith('.css')) {
            chunks[`./${file.fileName}`] = sha256(file.type === 'chunk' ? file.code : file.source);
          }
        }
        const images = readdirSync(publicDir).filter(path => /\.(svg|png)$/.test(path)).map(path => `./${path}`);
        for (const path of readdirSync(resolve(root, 'assets'), { recursive: true })) {
          if (!/\.(svg|png)$/.test(path)) continue;
          const fileName = `assets/${path.replaceAll('\\', '/')}`;
          this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve(root, fileName)) });
          images.push(`./${fileName}`);
        }
        images.sort();
        const manifest = { html: sha256(shell.source), chunks, images };
        const worker = readFileSync(resolve(publicDir, 'sw.js'), 'utf8');
        this.emitFile({ type: 'asset', fileName: 'sw.js',
          source: `self.__LIME_PRECACHE = ${JSON.stringify(manifest)};\n${worker}` });
      }
    }
  };
}

export default defineConfig({
  plugins: [vue(), retireDevWorker, offlineShell()],
  base: './',
  publicDir: 'public',
  server: {
    host: '0.0.0.0', port: 3000, strictPort: true,
    // The editor/agent writes temporary sibling directories next to a file while saving. On
    // Windows those can stay locked for a moment, and Vite's watcher then crashes with EBUSY.
    watch: { ignored: ['**/*.tmpdir/**', '**/.*.tmpdir/**'] }
  },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2020' }
});
