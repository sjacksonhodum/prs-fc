// Prints the CHANGELOG.md section for a version (release notes).
//   node scripts/changelog-section.mjs 0.2.0
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChangelog, sectionMarkdown } from '../src/shared/changelog.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const v = (process.argv[2] || '').replace(/^v/, '');
const md = sectionMarkdown(parseChangelog(readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')), v);
if (!md) {
  console.error(`CHANGELOG.md has no section for ${v}. Add "## [${v}] - <date>" before tagging.`);
  process.exit(1);
}
console.log(md);
