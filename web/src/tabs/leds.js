import { h, text, fill } from '../ui/dom.js';
import { panel, field, number, select, toggle, segmented, button } from '../ui/components.js';
import { pageHeader } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { LED_ROLES } from '../shared/constants.js';
import { pinRef } from '../ui/pinref.js';
import { relatedPrograms } from '../ui/programs.js';
import { computeLeds, fadeToward, ledStateFromTelemetry, LED_PRESETS, rgbToHex } from '../shared/leds.js';

export default {
  id: 'leds',
  title: 'LEDs',
  icon: 'led',
  section: 'leds',
  mount(root, ctx) {
    const { fc } = ctx;
    const L = 'leds';
    const cfg = () => fc.config.leds;

    root.append(pageHeader('LEDs', 'WS2812 / NeoPixel strip. Each LED shows one thing; programs can take over.',
      button('Rainbow test', { onClick: () => fc.command('led', { target: 'all', effect: 'rainbow', seconds: 5 }) }),
      button('All white', { onClick: () => fc.command('led', { target: 'all', effect: 'solid', color: '#ffffff', seconds: 3 }) }),
      button('Back to auto', { variant: 'ghost', onClick: () => fc.command('led', { target: 'all', effect: 'auto' }) })));

    // ---------------------------------------------------------------- live strip
    const strip = h('div', { class: 'led-strip' });
    const stripNote = h('span', { class: 'panel-sub' });
    const preview = panel('Preview', { actions: stripNote }, strip,
      h('p', { class: 'small muted', style: { marginTop: '12px' } }, 'Driven by the same engine as the firmware, using live telemetry. Brightness is applied.'));
    let dots = [];
    function renderStrip() {
      const n = cfg().count;
      dots = Array.from({ length: n }, (_, i) => {
        const d = h('span', { class: 'led-dot' });
        const role = LED_ROLES.find((r) => r.id === (cfg().pixels[i]?.role || 'off'));
        strip.append();
        return { d, el: h('div', { class: 'led-cell' }, d, h('span', { class: 'led-idx mono' }, i + 1), h('span', { class: 'led-role' }, role?.label || 'Off')) };
      });
      fill(strip, dots.map((x) => x.el));
    }

    // ---------------------------------------------------------------- output
    const current = h('span', { class: 'small muted' });
    const renderCurrent = () => text(current, `Up to ${((cfg().count * 60 * cfg().brightness) / 100 / 1000).toFixed(2)} A at full white`);
    const output = panel('Output', {},
      h('div', { class: 'fields' },
        field('Enabled', toggle({ path: `${L}.enabled` })),
        field('Data pin', pinRef(ctx, cfg().pin), { help: 'WS2812 timing comes from a timer, so use the LED pad or a motor pad.' }),
        field('Number of LEDs', number({ path: `${L}.count`, min: 1, max: 64, onChange: () => { renderRoles(); renderStrip(); renderCurrent(); } })),
        field('Colour order', segmented({ path: `${L}.order`, small: true, options: ['GRB', 'RGB', 'GRBW'] }), { help: 'WS2812B is GRB. Pick RGB if red and green come out swapped.' }),
        field('Brightness', h('span', { class: 'slider' },
          (() => { const s = h('input', { type: 'range', min: 5, max: 100, value: cfg().brightness, class: 'grow' }); const v = h('span', { class: 'slider-val mono' }, `${cfg().brightness}%`); s.oninput = () => { fc.set(`${L}.brightness`, Number(s.value)); text(v, `${s.value}%`); renderCurrent(); }; return [s, v]; })())),
        field('Fade between colours', toggle({ path: `${L}.fade` }), { help: 'Smooth transitions, like the v1 firmware.' }),
        field('', current)));
    renderCurrent();

    // ---------------------------------------------------------------- roles
    const presetRow = h('div', { class: 'preset-chips', style: { marginBottom: '12px' } }, Object.entries(LED_PRESETS).map(([id, p]) =>
      h('button', { type: 'button', class: 'chip-toggle', title: p.desc, onclick: () => {
        const n = cfg().count;
        fc.set(`${L}.pixels`, Array.from({ length: n }, (_, i) => ({ role: p.pixels[Math.min(i, p.pixels.length - 1)], color: '#ffffff' })));
        renderRoles();
        renderStrip();
        toast(`${p.label} applied`, 'ok');
      } }, p.label)));
    const roleBody = h('tbody');
    function renderRoles() {
      const n = cfg().count;
      const px = cfg().pixels.slice(0, n);
      while (px.length < n) px.push({ role: 'off', color: '#ffffff' });
      if (px.length !== cfg().pixels.length) fc.set(`${L}.pixels`, px);
      fill(roleBody, px.map((p, i) => {
        const base = `${L}.pixels.${i}`;
        const role = LED_ROLES.find((r) => r.id === p.role) || LED_ROLES[0];
        const extra = h('span', { class: 'row' });
        const renderExtra = () => {
          const r = LED_ROLES.find((x) => x.id === fc.get(`${base}.role`));
          fill(extra,
            r?.param === 'rail' && select({ path: `${base}.rail`, value: p.rail || 1, options: fc.config.power.rails.filter((x) => x.enabled).map((x) => [x.id, x.name]) }),
            r?.param === 'input' && select({ path: `${base}.input`, options: fc.config.io.inputs.map((x) => [x.id, x.name]) }),
            r?.color && (() => { const c = h('input', { type: 'color', class: 'color-input', value: fc.get(`${base}.color`) || '#ffffff' }); c.oninput = () => fc.set(`${base}.color`, c.value); return c; })());
        };
        renderExtra();
        void role;
        return h('tr', {},
          h('td', { class: 'mono muted' }, i + 1),
          h('td', {}, select({ path: `${base}.role`, options: LED_ROLES.map((r) => [r.id, r.label]), onChange: () => { renderExtra(); renderStrip(); } })),
          h('td', {}, extra));
      }));
    }
    renderRoles();
    const roles = panel('What each LED shows', { cls: 'flush' }, h('div', { style: { padding: '12px 14px 0' } }, presetRow), h('table', { class: 'table table-compact' }, h('thead', h('tr', h('th', '#'), h('th', 'Role'), h('th', ''))), roleBody));

    const overlays = relatedPrograms(ctx, {
      title: 'LED programs',
      sub: 'Armed warning, landed strobe and more. Programs win over roles.',
      match: (t) => t.actions.some((a) => a.type === 'led'),
      recipes: [{ label: 'Recording: breathe red', make: () => ({ group: 'LEDs', name: 'Recording: LEDs breathe red', event: { type: 'record_start', params: {} }, actions: [{ type: 'led', params: { target: 'all', effect: 'breathe', color: '#ff1800', seconds: 0 } }] }) }],
    });

    const activeList = h('div', { class: 'stack', style: { gap: '6px' } });
    const active = panel('Programmer effects', { sub: 'Currently overriding' }, activeList);
    const renderActive = (s) => {
      const list = s?.ledOverrides || [];
      fill(activeList, list.length ? list.map((o) => h('div', { class: 'row-between small' },
        h('span', { class: 'row' }, h('span', { class: 'swatch', style: { background: o.color, width: '10px', height: '10px' } }), `${o.target === 'all' ? 'All LEDs' : `LED ${o.target}`}: ${o.effect}`),
        h('span', { class: 'row' }, h('span', { class: 'mono muted' }, o.remainMs ? `${(o.remainMs / 1000).toFixed(0)} s` : 'held'), button('Clear', { small: true, variant: 'ghost', onClick: () => fc.command('led', { target: o.target, effect: 'auto' }) }))))
        : h('span', { class: 'small muted' }, 'None. LEDs follow their roles.'));
    };
    renderActive(fc.status);
    ctx.on('status', renderActive);

    root.append(h('div', { class: 'stack' }, preview,
      h('div', { class: 'cols-2' }, h('div', { class: 'stack' }, roles, overlays), h('div', { class: 'stack' }, output, active))));
    renderStrip();

    // ---------------------------------------------------------------- animation
    let shown = [];
    let overrides = [];
    let statusAt = performance.now();
    const syncOverrides = (s) => {
      statusAt = performance.now();
      overrides = (s?.ledOverrides || []).map((o) => ({ ...o, until: o.remainMs ? statusAt + o.remainMs : 0 }));
    };
    syncOverrides(fc.status);
    ctx.on('status', syncOverrides);
    let raf;
    let last = 0;
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 33) return;
      last = now;
      const t = fc.telemetry;
      if (!t) return;
      const c = cfg();
      if (!c.enabled) {
        dots.forEach((x) => (x.d.style.background = '#111'));
        text(stripNote, 'Disabled');
        return;
      }
      const target = computeLeds(c, ledStateFromTelemetry(t, fc.config), now, overrides.filter((o) => !o.until || o.until > now));
      shown = target.map((col, i) => (c.fade && shown[i] ? fadeToward(shown[i], col, 90, 60) : col));
      const k = c.brightness / 100;
      dots.forEach((x, i) => {
        const col = shown[i] || [0, 0, 0];
        const lit = col.map((v) => v * (0.35 + 0.65 * k));
        x.d.style.background = rgbToHex(lit);
        x.d.style.boxShadow = `0 0 0 1px rgba(255,255,255,0.08), 0 0 ${8 + 10 * k}px ${rgbToHex(col.map((v) => v * 0.45 * k))}`;
      });
      text(stripNote, overrides.length ? 'Programmer effect active' : 'Live');
    };
    raf = requestAnimationFrame(tick);
    ctx.onDestroy(() => cancelAnimationFrame(raf));
  },
};
