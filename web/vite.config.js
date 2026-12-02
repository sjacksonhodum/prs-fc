import { defineConfig } from 'vite';
import { execFileSync } from 'node:child_process';

let version = 'dev';
try { version = execFileSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' }).trim(); } catch {}

export default defineConfig({
  base: './',
  server: { port: 5173, host: 'localhost' },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  define: { __APP_VERSION__: JSON.stringify(version) },
});
