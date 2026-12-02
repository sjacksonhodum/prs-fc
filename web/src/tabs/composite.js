// A tab made of sub-tabs (e.g. Sensors = IMU | Barometer | GPS). Each sub-tab
// is an ordinary tab module; the last one used is remembered per tab.
import { h, fill } from '../ui/dom.js';
import { tabsBar } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { track } from '../core/stats.js';

export const subKey = (id) => `prs.sub.${id}`;

export function composite({ id, title, icon, offline = false, subs }) {
  return {
    id, title, icon, offline, subs,
    section: subs.flatMap(([, , m]) => [].concat(m.section || [])),
    issueTabs: [id, ...subs.map(([sid]) => sid)],
    mount(root, ctx) {
      let saved = null;
      try { saved = sessionStorage.getItem(subKey(id)); } catch {}
      let cur = subs.find(([sid]) => sid === saved)?.[0] ?? subs[0][0];
      const body = h('div', { class: 'sub-body' });
      root.append(pageHeader(title, null), tabsBar(subs.map(([sid, label]) => [sid, label]), cur, (v) => {
        cur = v;
        try { sessionStorage.setItem(subKey(id), v); } catch {}
        show();
      }), body);

      let cleanup = null;
      function show() {
        cleanup?.();
        fill(body);
        const [, , mod] = subs.find(([sid]) => sid === cur);
        track('tab', `${id}/${cur}`);
        if (!ctx.fc.connected && !mod.offline) {
          body.append(h('div', { class: 'empty' }, h('div', { class: 'empty-title' }, 'Connect to use this'), h('p', 'This part needs a flight computer or the simulator.')));
          return;
        }
        const own = [];
        const sctx = {
          ...ctx,
          on: (ev, fn) => own.push(ctx.fc.on(ev, fn)),
          every: (ms, fn) => { const t = setInterval(fn, ms); own.push(() => clearInterval(t)); },
          onDestroy: (fn) => own.push(fn),
          rerender: () => show(),
        };
        mod.mount(body, sctx);
        body.querySelector('.page-h h1')?.remove(); // the composite already has the title
        cleanup = () => own.forEach((f) => f());
      }
      ctx.onDestroy(() => cleanup?.());
      show();
    },
  };
}
