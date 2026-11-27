import { h, download, fill } from '../ui/dom.js';
import { panel, button } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { toast } from '../ui/toast.js';

const history = [];

export default {
  id: 'cli',
  title: 'CLI',
  icon: 'cli',
  group: 'Tools',
  mount(root, ctx) {
    const { fc } = ctx;
    const out = h('div', { class: 'cli-out', role: 'log', 'aria-live': 'polite' });
    const input = h('input', { class: 'input', placeholder: 'Type a command, e.g. help', spellcheck: false, autocomplete: 'off', 'aria-label': 'CLI command' });
    let hi = history.length;

    const print = (s, cls) => {
      out.append(h('div', { class: cls }, s));
      out.scrollTop = out.scrollHeight;
    };
    const run = async (line) => {
      line = line.trim();
      if (!line) return;
      if (history.at(-1) !== line) history.push(line);
      hi = history.length;
      print(line, 'cmd');
      if (line === 'clear') return fill(out);
      try {
        print(await fc.cli(line));
      } catch (e) {
        print(`error: ${e.message}`);
      }
      if (/^(set|defaults|save)\b/.test(line)) fc.reloadConfig().catch(() => {});
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        run(input.value);
        input.value = '';
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        hi = Math.max(0, hi - 1);
        input.value = history[hi] ?? '';
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        hi = Math.min(history.length, hi + 1);
        input.value = history[hi] ?? '';
      }
    });

    root.append(pageHeader('CLI', 'Changes made with set are live. Type save to keep them.',
      ...['help', 'status', 'diff', 'dump'].map((c) => button(c, { small: true, variant: 'ghost', onClick: () => run(c) })),
      button('Copy', { small: true, icon: 'copy', onClick: () => { navigator.clipboard?.writeText(out.innerText); toast('Copied', 'ok'); } }),
      button('Save to file', { small: true, icon: 'download', onClick: () => download(`${fc.config.board.name}-cli.txt`, out.innerText, 'text/plain') }),
      button('Paste script', { small: true, onClick: async () => {
        const txt = await navigator.clipboard?.readText().catch(() => null);
        if (!txt) return toast('Clipboard is empty or blocked', 'warn');
        for (const line of txt.split('\n')) if (line.trim() && !line.trim().startsWith('#')) await run(line);
      } })));

    root.append(panel(null, { cls: 'flush' }, h('div', { class: 'cli' }, out, h('div', { class: 'cli-in' }, input, button('Send', { variant: 'primary', onClick: () => { run(input.value); input.value = ''; } })))));
    print(`PRS-FC ${fc.info.fw} on ${fc.info.boardLabel || fc.info.board}. Type help for commands.`);
    requestAnimationFrame(() => input.focus());
  },
};
