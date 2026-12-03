// Same rules as scripts/version.py.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export function version() {
  const base = readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
  let sha;
  try { sha = git('rev-parse', '--short=7', 'HEAD'); } catch { return `${base}-dev`; }
  const dirty = !!git('status', '--porcelain', '--untracked-files=no');
  if (git('tag', '--points-at', 'HEAD').split(/\s+/).includes(`v${base}`) && !dirty) return base;
  let n;
  try { n = git('rev-list', '--count', `${git('describe', '--tags', '--match', 'v*', '--abbrev=0')}..HEAD`); } catch { n = git('rev-list', '--count', 'HEAD'); }
  return `${base}-dev.${n}+${sha}${dirty ? '.dirty' : ''}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(version());
