// Publish firmware builds to the web flasher's release list.
//   cd firmware && pio run          (every board env: .pio/build/<env>/firmware.bin)
//   cd lora && pio run              (Heltec V3 radios: .pio/build/heltec_*/firmware-merged.bin)
//   cd web && npm run firmware:release
// Copies the images to public/firmware/ and writes public/firmware/releases.json,
// which the Firmware flasher tab offers as "Release". Both are build output
// (git-ignored): the Pages workflow builds and publishes them on every push.
// Missing builds are skipped.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');
const outDir = path.join(here, '../public/firmware');

let version = 'local';
try {
  version = execFileSync('git', ['describe', '--always', '--dirty'], { cwd: here, encoding: 'utf8' }).trim();
} catch {}
const date = new Date().toISOString().slice(0, 10);

// Every flight-controller env in firmware/platformio.ini is a board target:
// env foxeer_h743 -> target FOXEER_H743 (BOARD_TARGETS in src/shared/constants.js).
const fcEnvs = [...readFileSync(path.join(root, 'firmware/platformio.ini'), 'utf8').matchAll(/^\[env:([\w-]+)\]/gm)].map((m) => m[1]);
const BUILDS = [
  ...fcEnvs.map((env) => ({ target: env.toUpperCase(), name: 'PRS3', src: `firmware/.pio/build/${env}/firmware.bin`, file: `prs3-${env}.bin`, dfu: true })),
  { target: 'HELTEC_ROCKET', name: 'LoRa rocket', src: 'lora/.pio/build/heltec_rocket/firmware-merged.bin', file: 'prs-lora-rocket.bin' },
  { target: 'HELTEC_GROUND', name: 'LoRa ground', src: 'lora/.pio/build/heltec_ground/firmware-merged.bin', file: 'prs-lora-ground.bin' },
];

mkdirSync(outDir, { recursive: true });
const releases = [];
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
  releases.push({ target: b.target, version: `${b.name} ${version}`, date, url: `./firmware/${b.file}`, size: bin.length });
  console.log(`Published ${b.file} (${bin.length} bytes) as ${b.name} ${version}`);
}
if (!releases.length) {
  console.error('Nothing built. Run "pio run" in firmware/ and/or lora/ first.');
  process.exit(1);
}
writeFileSync(path.join(outDir, 'releases.json'), `${JSON.stringify(releases, null, 2)}\n`);
