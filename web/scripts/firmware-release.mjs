// Publish the Foxeer H743 firmware build to the web flasher's release list.
//   cd firmware && pio run          (builds .pio/build/foxeer_h743/firmware.bin)
//   cd web && npm run firmware:release
// Copies the image to public/firmware/ and writes public/firmware/releases.json,
// which the Firmware flasher tab offers as "Release". Both files are build
// output (git-ignored); deploy them with the site.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '../../firmware/.pio/build/foxeer_h743/firmware.bin');
const outDir = path.join(here, '../public/firmware');
if (!existsSync(src)) {
  console.error(`No build at ${path.relative(process.cwd(), src)}. Run "pio run" in firmware/ first.`);
  process.exit(1);
}
let bin = readFileSync(src);
const n = bin.length;
if (n > 16 && bin.subarray(n - 8, n - 5).toString('latin1') === 'UFD' && bin[n - 5] === 16) bin = bin.subarray(0, n - 16);

let version = 'local';
try {
  version = execFileSync('git', ['describe', '--always', '--dirty'], { cwd: here, encoding: 'utf8' }).trim();
} catch {}
const file = 'prs3-foxeer_h743.bin';
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, file), bin);
const release = { target: 'FOXEER_H743', version: `PRS3 ${version}`, date: new Date().toISOString().slice(0, 10), url: `./firmware/${file}`, size: bin.length };
writeFileSync(path.join(outDir, 'releases.json'), `${JSON.stringify([release], null, 2)}\n`);
console.log(`Published ${file} (${bin.length} bytes) as ${release.version}`);
