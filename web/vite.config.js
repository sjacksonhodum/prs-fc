import { defineConfig } from 'vite';
import { version as projectVersion } from './scripts/version.mjs';

let version = 'dev';
try { version = projectVersion(); } catch {}

export default defineConfig({
  base: './',
  server: { port: 5173, host: 'localhost', fs: { allow: ['..'] } },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  define: { __APP_VERSION__: JSON.stringify(version) },
});
