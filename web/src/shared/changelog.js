// CHANGELOG.md (Keep a Changelog style) -> [{ version, date, sections: { Added: [..] } }].
export function parseChangelog(md) {
  const out = [];
  let cur = null, sec = null;
  for (const line of String(md).split('\n')) {
    const v = /^## \[([^\]]+)\](?:\s*-\s*(\S+))?/.exec(line);
    if (v) {
      cur = { version: v[1], date: v[2] || null, sections: {} };
      out.push(cur);
      sec = null;
      continue;
    }
    const s = /^### (.+)/.exec(line);
    if (s && cur) { sec = s[1].trim(); cur.sections[sec] = []; continue; }
    const item = /^[-*] (.+)/.exec(line);
    if (item && cur && sec) cur.sections[sec].push(item[1].trim());
    else if (/^\s{2,}\S/.test(line) && cur && sec && cur.sections[sec].length) cur.sections[sec][cur.sections[sec].length - 1] += ` ${line.trim()}`;
  }
  return out;
}

// Markdown for one version, for GitHub release notes.
export function sectionMarkdown(entries, version) {
  const e = entries.find((x) => x.version === version);
  if (!e) return null;
  return Object.entries(e.sections).map(([k, items]) => `### ${k}\n${items.map((i) => `- ${i}`).join('\n')}`).join('\n\n');
}
