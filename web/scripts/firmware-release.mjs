// Publish firmware builds to the web flasher's release list.
//   cd firmware && pio run          (every board env: .pio/build/<env>/firmware.bin)
//   cd lora && pio run              (Heltec V3 radios: .pio/build/heltec_*/firmware-merged.bin)
//   cd web && npm run firmware:release
//
// Writes public/firmware/<file> and public/firmware/releases.json. Local builds
// are "dev" (or "stable" when built from a release tag). If the latest GitHub
// release was downloaded into public/firmware/stable/ (the Pages workflow does
// this), its images are listed as "stable" too.
//
//   --manifest <dir>   also copy the images to <dir> with a release.json, for
//                      attaching to a GitHub release (the Release workflow)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { version as projectVersion } from './version.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');
const outDir = path.join(here, '../public/firmware');
const manifestArg = process.argv.indexOf('--manifest');
const manifestDir = manifestArg > 0 ? path.resolve(process.argv[manifestArg + 1]) : null;

let version = 'dev';
try { version = projectVersion(); } catch {}
const channel = version.includes('-') ? 'dev' : 'stable';
const date = new Date().toISOString().slice(0, 10);

// Every flight-controller env in firmware/platformio.ini is a board target:
// env foxeer_h743 -> target FOXEER_H743 (BOARD_TARGETS in src/shared/constants.js).
const fcEnvs = [...readFileSync(path.join(root, 'firmware/platformio.ini'), 'utf8').matchAll(/^\[env:([\w-]+)\]/gm)].map((m) => m[1]);
const BUILDS = [
  ...fcEnvs.map((env) => ({ target: env.toUpperCase(), kind: 'fc', src: `firmware/.pio/build/${env}/firmware.bin`, file: `prs3-${env}.bin`, dfu: true })),
  { target: 'HELTEC_ROCKET', kind: 'radio', src: 'lora/.pio/build/heltec_rocket/firmware-merged.bin', file: 'prs-lora-rocket.bin' },
  { target: 'HELTEC_GROUND', kind: 'radio', src: 'lora/.pio/build/heltec_ground/firmware-merged.bin', file: 'prs-lora-ground.bin' },
];

mkdirSync(outDir, { recursive: true });
if (manifestDir) mkdirSync(manifestDir, { recursive: true });
const releases = [];
const manifest = [];
for (const b of BUILDS) {
  const src = path.join(root, b.src);
  if (!existsSync(src)) {
    console.warn(`skip ${b.target}: no build at ${b.src}`);
    continue;
  }
  let bin = readFileSync(src);
  const n = bin.length;
  // strip a DfuSe suffix (dfu-suffix adds 16 bytes ending in "UFD" + length 16)
  if (b.dfu && n > 16 && bin.subarray(n - 8, n - 5).toString('latin1') === 'UFD' && bin[n - 5] === 16) bin = bin.subarray(0, n - 16);
  writeFileSync(path.join(outDir, b.file), bin);
  releases.push({ target: b.target, kind: b.kind, version, channel, date, url: `./firmware/${b.file}`, size: bin.length });
  if (manifestDir) {
    writeFileSync(path.join(manifestDir, b.file), bin);
    manifest.push({ target: b.target, kind: b.kind, file: b.file, size: bin.length });
  }
  console.log(`Published ${b.file} (${bin.length} bytes) as ${version} (${channel})`);
}

// The latest GitHub release, if the workflow downloaded it.
const stableDir = path.join(outDir, 'stable');
const stableManifest = path.join(stableDir, 'release.json');
if (existsSync(stableManifest)) {
  const rel = JSON.parse(readFileSync(stableManifest, 'utf8'));
  for (const f of rel.files) {
    if (releases.some((r) => r.target === f.target && r.version === rel.version)) continue;
    releases.push({ target: f.target, kind: f.kind, version: rel.version, channel: 'stable', date: rel.date, url: `./firmware/stable/${f.file}`, size: f.size });
  }
  console.log(`Listed stable release ${rel.version}`);
}

if (!releases.length) {
  console.error('Nothing built. Run "pio run" in firmware/ and/or lora/ first.');
  process.exit(1);
}
writeFileSync(path.join(outDir, 'releases.json'), `${JSON.stringify(releases, null, 2)}\n`);
if (manifestDir) {
  writeFileSync(path.join(manifestDir, 'release.json'), `${JSON.stringify({ version, date, files: manifest }, null, 2)}\n`);
  console.log(`Release assets in ${manifestDir}`);
}
