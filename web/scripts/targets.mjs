// Validates targets/*.json and writes web/public/targets.json for the flasher.
//   node scripts/targets.mjs          (also runs before dev and build)
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTarget, targetEntry } from '../src/shared/targets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '../../targets');
const out = path.join(here, '../public/targets.json');
const list = [];
let bad = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && !x.startsWith('_')).sort()) {
  let t;
  try { t = JSON.parse(readFileSync(path.join(dir, f), 'utf8')); } catch (e) { console.error(`${f}: ${e.message}`); bad++; continue; }
  const errs = validateTarget(t, f);
  if (errs.length) { console.error(`${f}:\n  ${errs.join('\n  ')}`); bad++; continue; }
  if (list.some((x) => x.id === t.id)) { console.error(`${f}: duplicate id ${t.id}`); bad++; continue; }
  list.push(targetEntry(t));
}
if (bad) process.exit(1);
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(list, null, 1)}\n`);
console.log(`${list.length} board targets`);
