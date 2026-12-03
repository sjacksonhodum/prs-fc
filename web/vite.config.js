import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { version as projectVersion } from './scripts/version.mjs';

// Emits sw.js with every built file in its precache list.
function serviceWorker(version) {
  return {
    name: 'prs-service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['./', ...Object.keys(bundle).map((f) => `./${f}`),
        './favicon.svg', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
      const src = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
        .replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(files, null, 1));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

let version = 'dev';
try { version = projectVersion(); } catch {}

export default defineConfig({
  base: './',
  server: { port: 5173, host: 'localhost', fs: { allow: ['..'] } },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [serviceWorker(version)],
});
