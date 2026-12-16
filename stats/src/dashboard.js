export function dashboard() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PRS-FC usage</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1d21; --dim:#6b7078; --line:#e3e5e8; --bg:#f7f8f9; --card:#fff; --bar:#3a6ff7; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8eaed; --dim:#9aa0a8; --line:#2a2e34; --bg:#111316; --card:#181b1f; --bar:#6f95ff; } }
  body { font: 14px/1.4 system-ui, sans-serif; margin: 0; background: var(--bg); color: var(--fg); }
  main { max-width: 1100px; margin: 0 auto; padding: 24px; }
  header { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; }
  h1 { font-size: 20px; margin: 0; flex: 1; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: var(--dim); margin: 0 0 10px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .tile, .card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px; }
  .tile b { display: block; font-size: 26px; font-variant-numeric: tabular-nums; }
  .tile span { color: var(--dim); font-size: 12px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 4px 0; border-top: 1px solid var(--line); vertical-align: middle; }
  td.n { text-align: right; font-variant-numeric: tabular-nums; width: 60px; padding-left: 8px; }
  td.b { width: 35%; padding-left: 10px; }
  .bar { height: 8px; background: var(--bar); border-radius: 0 4px 4px 0; min-width: 2px; }
  .empty { color: var(--dim); }
  select { font: inherit; padding: 4px 8px; }
</style></head>
<body><main>
<header><h1>PRS-FC configurator usage</h1>
<select id="days"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last year</option><option value="3650">All time</option></select></header>
<div class="tiles" id="tiles"></div>
<div class="grid" id="cards"></div>
</main>
<script>
const key = new URLSearchParams(location.search).get('key');
const esc = (s) => String(s ?? '—').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tile = (label, v, sub) => '<div class="tile"><b>' + esc(v) + '</b><span>' + esc(label) + (sub ? ' · ' + esc(sub) : '') + '</span></div>';
function table(title, rows, cols) {
  if (!rows.length) return '<div class="card"><h2>' + title + '</h2><div class="empty">No data yet</div></div>';
  const max = Math.max(...rows.map((r) => r[cols[1]] || 0), 1);
  return '<div class="card"><h2>' + title + '</h2><table>' + rows.map((r) =>
    '<tr><td>' + esc(r[cols[0]]) + '</td><td class="n">' + esc(r[cols[1]]) + '</td><td class="b"><div class="bar" style="width:' + (100 * (r[cols[1]] || 0) / max) + '%"></div></td></tr>').join('') + '</table></div>';
}
function flashTable(rows) {
  if (!rows.length) return table('Firmware flashes', [], []);
  return '<div class="card"><h2>Firmware flashes</h2><table><tr><td><b>Target</b></td><td><b>Method</b></td><td class="n"><b>Started</b></td><td class="n"><b>Cancelled</b></td><td class="n"><b>OK</b></td><td class="n"><b>Failed</b></td></tr>' +
    rows.map((r) => '<tr><td>' + esc(r.target) + '</td><td>' + esc(r.via) + '</td><td class="n">' + r.started + '</td><td class="n">' + r.cancelled + '</td><td class="n">' + r.ok + '</td><td class="n">' + r.failed + '</td></tr>').join('') + '</table></div>';
}
function requests(rows) {
  if (!rows.length) return table('Recent board requests', [], []);
  return '<div class="card" style="grid-column: 1 / -1"><h2>Recent board requests</h2><table>' + rows.map((r) =>
    '<tr><td>' + esc(new Date(r.ts).toISOString().slice(0, 10)) + '</td><td><b>' + esc(r.board) + '</b> · ' + esc(r.mcu) + (r.target ? ' · ' + esc(r.target) : '') +
    (r.tester ? ' · <i>can test</i>' : '') + (r.link ? '<br>' + (/^https?:[/][/]/i.test(r.link) ? '<a href="' + esc(r.link) + '" rel="noopener noreferrer">' + esc(r.link) + '</a>' : esc(r.link)) : '') +
    (r.notes ? '<br>' + esc(r.notes) : '') + '</td><td class="n">' + esc(r.country) + '</td></tr>').join('') + '</table></div>';
}
const mins = (s) => (s >= 60 ? Math.round(s / 60) + ' min' : s + ' s');
async function load() {
  const days = document.getElementById('days').value;
  const d = await fetch('/api/summary?days=' + days + '&key=' + encodeURIComponent(key)).then((r) => r.json());
  document.getElementById('tiles').innerHTML =
    tile('Users', d.range.users, d.allTime.users + ' all time') +
    tile('New users', d.newUsers) +
    tile('Sessions', d.range.sessions, d.allTime.sessions + ' all time') +
    tile('Flight computers', d.range.devices, d.allTime.devices + ' all time') +
    tile('Avg session', mins(d.avgSessionS));
  document.getElementById('cards').innerHTML = [
    table('Users per day', d.daily.slice().reverse(), ['day', 'users']),
    table('Tabs opened', d.tabs, ['k', 'n']),
    table('Boards (unique)', d.boards, ['k', 'n']),
    table('FC firmware (unique boards)', d.firmware, ['k', 'n']),
    table('Connections', d.transports, ['k', 'n']),
    flashTable(d.flashes),
    table('Ground station radios', d.ground, ['k', 'n']),
    table('Features used', d.features, ['k', 'n']),
    table('Browsers', d.browsers, ['k', 'n']),
    table('Operating systems', d.os, ['k', 'n']),
    table('Countries', d.countries, ['k', 'n']),
    table('Configurator versions', d.apps, ['k', 'n']),
    table('Connect failures', d.fails, ['k', 'n']),
    table('Errors', d.errors, ['k', 'n']),
    table('Boards requested', d.boardsWanted, ['k', 'n']),
    requests(d.recentRequests),
  ].join('');
}
document.getElementById('days').onchange = load;
load();
</script></body></html>`;
}
