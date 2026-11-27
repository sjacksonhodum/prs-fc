import { h, text, fill } from '../ui/dom.js';
import { panel, select, toggle, button, number } from '../ui/components.js';
import { pageHeader, eventLog } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { icon } from '../ui/icons.js';
import { paramControls } from '../ui/params.js';
import { TRIGGER_EVENTS, TRIGGER_ACTIONS, TRIGGER_CONDITIONS, PHASES, PHASE_LABEL } from '../shared/constants.js';
import { defaultPrograms } from '../shared/defaults.js';

const GROUP_ORDER = ['Recording', 'DVR', 'Switches', 'Power', 'Recovery', 'Beeper', 'LEDs', 'Custom'];

// ---- plain-English summaries --------------------------------------------------
// lower-case the first letter unless it starts an acronym (VTX, GPS, OSD, DVR)
const lc = (s) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

function paramText(defs, params, cfg) {
  return (defs || []).map((d) => {
    const v = params?.[d.key];
    if (v == null || v === '') return '';
    switch (d.kind) {
      case 'rail': return cfg.power.rails.find((r) => r.id === Number(v))?.name || `rail ${v}`;
      case 'servo': return cfg.servos.outputs.find((r) => r.id === Number(v))?.name || `servo ${v}`;
      case 'input': return `"${cfg.io.inputs.find((r) => r.id === Number(v))?.name || `input ${v}`}"`;
      case 'output': return `"${cfg.io.outputs.find((r) => r.id === Number(v))?.name || `output ${v}`}"`;
      case 'osdprofile': return cfg.osd.profiles[Number(v)]?.name || `profile ${v}`;
      case 'ledtarget': return v === 'all' ? 'all LEDs' : `LED ${v}`;
      case 'color': return '';
      default: return `${v}${d.unit && !d.unit.includes('(') ? ` ${d.unit}` : ''}`;
    }
  }).filter(Boolean).join(' ');
}

export function describeProgram(t, cfg) {
  const ev = TRIGGER_EVENTS.find((e) => e.id === t.event.type);
  const ep = t.event.params || {};
  let s = t.event.type === 'aux' || t.event.type === 'aux_off'
    ? `When channel ${ep.channel} ${t.event.type === 'aux' ? 'enters' : 'leaves'} ${ep.min}–${ep.max} µs`
    : `When ${lc(ev?.label || t.event.type)}${ev?.params ? ` ${paramText(ev.params, ep, cfg)}` : ''}`;
  const conds = [];
  if (t.conditions?.phases?.length) conds.push(`phase is ${t.conditions.phases.join('/')}`);
  if (t.conditions?.armed && t.conditions.armed !== 'any') conds.push(t.conditions.armed);
  for (const c of t.conditions?.all || []) {
    const d = TRIGGER_CONDITIONS.find((x) => x.id === c.type);
    if (d) conds.push(`${lc(d.label)} ${paramText(d.params, c.params, cfg)}`);
  }
  if (conds.length) s += `, if ${conds.join(' and ')}`;
  const steps = t.actions.map((a) => {
    const d = TRIGGER_ACTIONS.find((x) => x.id === a.type);
    if (!d) return a.type;
    if (a.type === 'wait') return `wait ${(Number(a.params?.ms) / 1000).toFixed(1)} s`;
    return `${lc(d.label)} ${paramText(d.params, a.params, cfg)}`.trim();
  });
  if (t.delayMs) steps.unshift(`wait ${(t.delayMs / 1000).toFixed(1)} s`);
  return `${s} → ${steps.join(', then ') || 'nothing'}`;
}

// ---- recipes ------------------------------------------------------------------
const A = (type, params = {}) => ({ type, params });
const RECIPES = [
  { cat: 'Recording', name: 'Start the DVR when recording starts', make: () => ({ event: { type: 'record_start', params: {} }, actions: [A('dvr', { state: 'start' })] }) },
  { cat: 'Recording', name: 'Stop the DVR when recording stops', make: () => ({ event: { type: 'record_stop', params: {} }, actions: [A('dvr', { state: 'stop' })] }) },
  { cat: 'Recording', name: 'LEDs breathe red while recording', make: () => ({ event: { type: 'record_start', params: {} }, actions: [A('led', { target: 'all', effect: 'breathe', color: '#ff1800', seconds: 0 })] }) },
  { cat: 'Recording', name: 'LEDs back to normal when recording stops', make: () => ({ event: { type: 'record_stop', params: {} }, actions: [A('led', { target: 'all', effect: 'auto', color: '#ffffff', seconds: 0 })] }) },
  { cat: 'Recording', name: 'Recording starts: switch on output 1 (e.g. a fan)', make: () => ({ event: { type: 'record_start', params: {} }, actions: [A('gpio', { output: 1, state: 'on' })] }) },
  { cat: 'Recording', name: 'Timeout: OSD notice, idle camera, beep', make: () => ({ event: { type: 'record_timeout', params: {} }, actions: [A('osd_message', { text: 'REC TIMEOUT', seconds: 5 }), A('rail', { rail: 1, state: 'idle' }), A('buzzer', { pattern: 'short' })] }) },
  { cat: 'Recovery', name: 'Landed: strobe LEDs, beacon, VTX pit', make: () => ({ event: { type: 'landed', params: {} }, delayMs: 10000, once: true, actions: [A('led', { target: 'all', effect: 'strobe', color: '#ffffff', seconds: 0 }), A('buzzer', { pattern: 'beacon' }), A('vtx', { mode: 'pit' })] }) },
  { cat: 'Recovery', name: 'Main deployed: switch OSD to recovery', make: () => ({ event: { type: 'main_deploy', params: {} }, actions: [A('osd_profile', { profile: 2 })] }) },
  { cat: 'Recovery', name: 'While landed, beep every 10 s', make: () => ({ event: { type: 'every', params: { seconds: 10 } }, conditions: { phases: ['LANDED'], armed: 'any', all: [] }, actions: [A('buzzer', { pattern: 'short' }), A('wait', { ms: 300 }), A('buzzer', { pattern: 'off' })] }) },
  { cat: 'Inputs', name: 'Status LED goes high: log marker', make: () => ({ event: { type: 'pin_high', params: { input: 1 } }, actions: [A('log_marker', { text: 'LED HIGH' })] }) },
  { cat: 'Inputs', name: 'Switch toggles a GPIO output', make: () => ({ event: { type: 'aux', params: { channel: 9, min: 1700, max: 2100 } }, actions: [A('gpio', { output: 1, state: 'toggle' })] }) },
  { cat: 'Inputs', name: 'Input high while armed: pulse output', make: () => ({ event: { type: 'pin_high', params: { input: 1 } }, conditions: { phases: [], armed: 'armed', all: [] }, actions: [A('gpio', { output: 1, state: 'pulse' })] }) },
  { cat: 'Power', name: 'Low battery: idle, amber LEDs', make: () => ({ event: { type: 'vbat_below', params: { volts: 6.8 } }, once: true, actions: [A('system_idle'), A('led', { target: 'all', effect: 'blink', color: '#ff9000', seconds: 0 })] }) },
  { cat: 'Safety', name: 'Armed: LED 1 solid red', make: () => ({ event: { type: 'arm', params: {} }, actions: [A('led', { target: '1', effect: 'solid', color: '#ff0000', seconds: 0 })] }) },
  { cat: 'Safety', name: 'Disarmed: LEDs back to normal', make: () => ({ event: { type: 'disarm', params: {} }, actions: [A('led', { target: 'all', effect: 'auto', color: '#ffffff', seconds: 0 })] }) },
];

export default {
  id: 'programmer',
  title: 'Programmer',
  icon: 'triggers',
  section: 'triggers',
  mount(root, ctx) {
    const { fc } = ctx;
    const list = () => fc.config.triggers;
    let selId = list()[0]?.id ?? null;
    try {
      const want = Number(sessionStorage.getItem('prs.prog.sel'));
      if (want && list().some((t) => t.id === want)) selId = want;
      sessionStorage.removeItem('prs.prog.sel');
    } catch {}
    const selIdx = () => list().findIndex((t) => t.id === selId);

    function add(partial = {}) {
      const id = Math.max(0, ...list().map((t) => t.id)) + 1;
      const t = { id, enabled: true, once: false, group: 'Custom', name: partial.name || 'New program', event: { type: 'record_start', params: {} }, delayMs: 0, conditions: { phases: [], armed: 'any', all: [] }, actions: [A('led', { target: 'all', effect: 'breathe', color: '#ff1800', seconds: 0 })], ...partial };
      t.conditions = { phases: [], armed: 'any', all: [], ...(partial.conditions || {}) };
      fc.set('triggers', [...list(), t]);
      selId = id;
      renderAll();
    }

    root.append(pageHeader('Programmer', 'Everything automatic is a program here, including the defaults. Pyro and the arm switch are not programmable.',
      button('Restore defaults', { variant: 'ghost', onClick: () => {
        const have = new Set(list().filter((t) => t.builtin).map((t) => t.name));
        const missing = defaultPrograms().filter((t) => !have.has(t.name));
        if (!missing.length) return toast('All default programs are present', 'info');
        let id = Math.max(0, ...list().map((t) => t.id));
        fc.set('triggers', [...list(), ...missing.map((t) => ({ ...t, id: ++id }))]);
        renderAll();
        toast(`Restored ${missing.length} default program${missing.length > 1 ? 's' : ''}`, 'ok');
      } }),
      button('Recipes', { icon: 'checklist', onClick: () => openRecipes() }),
      button('New program', { variant: 'primary', icon: 'plus', onClick: () => add() })));

    // ---------------------------------------------------------------- list
    const listEl = h('div', { class: 'prog-list' });
    function renderList() {
      const groups = {};
      for (const t of list()) (groups[t.group || 'Custom'] ||= []).push(t);
      const order = [...GROUP_ORDER, ...Object.keys(groups).filter((g) => !GROUP_ORDER.includes(g))].filter((g) => groups[g]);
      fill(listEl, list().length ? order.flatMap((g) => [h('div', { class: 'prog-group' }, g, h('span', groups[g].length)), ...groups[g].map((t) => h('div', {
        class: ['prog-row', t.id === selId && 'active', !t.enabled && 'off'], tabindex: 0,
        onclick: () => { selId = t.id; renderAll(); },
        onkeydown: (e) => e.key === 'Enter' && (selId = t.id, renderAll()),
      },
      h('div', { class: 'prog-row-h' }, h('span', { class: 'prog-name' }, t.name), !t.enabled && h('span', { class: 'tiny muted' }, 'off'), t.once && h('span', { class: 'tiny muted' }, 'once'), t.builtin && h('span', { class: 'tiny muted' }, 'default')),
      h('div', { class: 'prog-sentence' }, describeProgram(t, fc.config))))])
        : h('div', { class: 'empty' }, h('div', { class: 'empty-title' }, 'No programs'), h('p', 'Start from a recipe or a blank program.')));
    }

    // ---------------------------------------------------------------- editor
    const editor = h('div');
    function renderEditor() {
      const i = selIdx();
      if (i < 0) return fill(editor, panel(null, {}, h('div', { class: 'empty' }, h('div', { class: 'empty-title' }, 'Select a program'))));
      const t = list()[i];
      const base = `triggers.${i}`;
      const refresh = () => { renderList(); text(sentence, describeProgram(fc.get(base), fc.config)); };

      // WHEN
      const evParams = h('span', { class: 'row' });
      const renderEv = () => fill(evParams, paramControls(fc, TRIGGER_EVENTS.find((e) => e.id === fc.get(`${base}.event.type`))?.params, `${base}.event.params`));
      const groups = {};
      for (const e of TRIGGER_EVENTS) (groups[e.group] ||= []).push(e);
      const evSel = h('select', { class: 'input select' }, Object.entries(groups).map(([g, evs]) => h('optgroup', { label: g }, evs.map((e) => h('option', { value: e.id, selected: e.id === t.event.type }, e.label)))));
      evSel.onchange = () => { fc.set(`${base}.event`, { type: evSel.value, params: {} }); renderEv(); refresh(); };
      renderEv();

      // ONLY IF
      const phaseChips = h('div', { class: 'row', style: { gap: '4px' } }, PHASES.map((p) => {
        const on = () => fc.get(`${base}.conditions.phases`).includes(p);
        const b = h('button', { type: 'button', class: ['chip-toggle', on() && 'on'], title: PHASE_LABEL[p] }, p);
        b.onclick = () => { const cur = fc.get(`${base}.conditions.phases`); fc.set(`${base}.conditions.phases`, on() ? cur.filter((x) => x !== p) : [...cur, p]); b.classList.toggle('on', on()); refresh(); };
        return b;
      }));
      const condList = h('div', { class: 'stack', style: { gap: '6px', width: '100%' } });
      const renderConds = () => {
        const conds = fc.get(`${base}.conditions.all`) || [];
        fill(condList, conds.map((c, k) => h('div', { class: 'action-row' },
          h('span', { class: 'idx' }, 'and'),
          select({ path: `${base}.conditions.all.${k}.type`, options: TRIGGER_CONDITIONS.map((x) => [x.id, x.label]), onChange: () => { fc.set(`${base}.conditions.all.${k}.params`, {}); renderConds(); refresh(); } }),
          paramControls(fc, TRIGGER_CONDITIONS.find((x) => x.id === c.type)?.params, `${base}.conditions.all.${k}.params`),
          h('span', { class: 'grow' }),
          button('', { icon: 'x', small: true, variant: 'ghost', title: 'Remove condition', onClick: () => { fc.set(`${base}.conditions.all`, conds.filter((_, j) => j !== k)); renderConds(); refresh(); } }))),
        h('div', {}, button('Add condition', { icon: 'plus', small: true, variant: 'ghost', onClick: () => { fc.set(`${base}.conditions.all`, [...(conds || []), { type: 'recording', params: { is: 'on' } }]); renderConds(); refresh(); } })));
      };
      renderConds();

      // THEN
      const steps = h('div', { class: 'stack', style: { gap: '6px', width: '100%' } });
      const renderSteps = () => {
        const acts = fc.get(`${base}.actions`);
        let n = 0;
        fill(steps, acts.map((a, k) => {
          const ap = `${base}.actions.${k}`;
          const isWait = a.type === 'wait';
          return h('div', { class: ['action-row', isWait && 'action-wait'] },
            h('span', { class: 'idx' }, isWait ? icon('clock', 13) : ++n),
            isWait ? h('span', { class: 'small dim' }, 'Wait') : select({ path: `${ap}.type`, options: TRIGGER_ACTIONS.filter((x) => x.id !== 'wait').map((x) => [x.id, x.label]), onChange: () => { fc.set(`${ap}.params`, {}); renderSteps(); refresh(); } }),
            paramControls(fc, TRIGGER_ACTIONS.find((x) => x.id === a.type)?.params, `${ap}.params`),
            h('span', { class: 'grow' }),
            button('', { icon: 'chevron', small: true, variant: 'ghost', title: 'Move down', disabled: k === acts.length - 1, onClick: () => { const nx = [...acts]; [nx[k], nx[k + 1]] = [nx[k + 1], nx[k]]; fc.set(`${base}.actions`, nx); renderSteps(); refresh(); } }),
            button('', { icon: 'x', small: true, variant: 'ghost', title: 'Remove', onClick: () => { fc.set(`${base}.actions`, acts.filter((_, j) => j !== k)); renderSteps(); refresh(); } }));
        }), h('div', { class: 'row', style: { gap: '4px' } },
          button('Add action', { icon: 'plus', small: true, variant: 'ghost', onClick: () => { fc.set(`${base}.actions`, [...fc.get(`${base}.actions`), A('osd_message', { text: 'NOTICE', seconds: 5 })]); renderSteps(); refresh(); } }),
          button('Add wait', { icon: 'clock', small: true, variant: 'ghost', onClick: () => { fc.set(`${base}.actions`, [...fc.get(`${base}.actions`), A('wait', { ms: 1000 })]); renderSteps(); refresh(); } })));
      };
      renderSteps();

      const sentence = h('div', { class: 'prog-summary' }, describeProgram(t, fc.config));
      fill(editor, h('div', { class: ['card', 'prog-editor', !t.enabled && 'disabled'] },
        h('div', { class: 'card-h' },
          toggle({ path: `${base}.enabled`, onChange: () => { renderList(); renderEditor(); } }),
          h('input', { class: 'title-input', value: t.name, maxlength: 48, onchange: (e) => { fc.set(`${base}.name`, e.target.value); renderList(); } }),
          toggle({ path: `${base}.once`, label: 'Once per flight', onChange: renderList }),
          select({ path: `${base}.group`, value: t.group || 'Custom', options: GROUP_ORDER, onChange: renderList }),
          button('Run now', { small: true, variant: 'ghost', icon: 'play', onClick: async () => {
            if (fc.dirty.has('triggers')) toast('Runs the version saved on the FC. Save first to test your edits.', 'warn');
            const r = await fc.command('trigger_test', { id: t.id });
            toast(r.msg, r.ok ? 'ok' : 'error');
          } }),
          button('', { icon: 'copy', small: true, variant: 'ghost', title: 'Duplicate', onClick: () => add({ ...structuredClone(fc.get(base)), name: `${t.name} (copy)` }) }),
          button('', { icon: 'trash', small: true, variant: 'ghost', title: 'Delete', onClick: () => { fc.set('triggers', list().filter((_, k) => k !== i)); selId = list()[0]?.id ?? null; renderAll(); } })),
        h('div', { class: 'card-b' },
          sentence,
          h('div', { class: 'rule' }, h('span', { class: 'rule-k' }, 'WHEN'), h('div', { class: 'rule-v' }, evSel, evParams,
            h('span', { class: 'muted small' }, 'then wait'), number({ path: `${base}.delayMs`, min: 0, max: 3600000, step: 500, unit: 'ms', onChange: refresh }))),
          h('div', { class: 'rule' }, h('span', { class: 'rule-k' }, 'ONLY IF'), h('div', { class: 'rule-v', style: { flexDirection: 'column', alignItems: 'flex-start' } },
            h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Phase'), phaseChips),
            h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'and'), select({ path: `${base}.conditions.armed`, options: [['any', 'armed or not'], ['armed', 'armed'], ['disarmed', 'disarmed']], onChange: refresh })),
            condList)),
          h('div', { class: 'rule' }, h('span', { class: 'rule-k' }, 'THEN'), h('div', { class: 'rule-v' }, steps)))));
    }

    // ---------------------------------------------------------------- recipes
    function openRecipes() {
      const close = () => overlay.remove();
      const cats = [...new Set(RECIPES.map((r) => r.cat))];
      const overlay = h('div', { class: 'modal-overlay', onclick: (e) => e.target === overlay && close() },
        h('div', { class: 'modal recipes', role: 'dialog', 'aria-label': 'Recipes' },
          h('div', { class: 'row-between', style: { marginBottom: '12px' } }, h('h3', 'Recipes'), button('', { icon: 'x', small: true, variant: 'ghost', title: 'Close', onClick: close })),
          h('div', { class: 'recipes-body' }, cats.map((c) => h('div', {},
            h('div', { class: 'recipe-cat' }, c),
            RECIPES.filter((r) => r.cat === c).map((r) => {
              const t = { event: { type: 'arm', params: {} }, actions: [], conditions: { phases: [], armed: 'any', all: [] }, delayMs: 0, ...r.make() };
              return h('button', { type: 'button', class: 'recipe', onclick: () => { add({ name: r.name, ...r.make() }); close(); toast(`Added "${r.name}"`, 'ok'); } },
                h('b', r.name), h('span', describeProgram(t, fc.config)));
            }))))));
      document.body.append(overlay);
      overlay.addEventListener('keydown', (e) => e.key === 'Escape' && close());
    }

    // ---------------------------------------------------------------- side
    const pending = h('div', { class: 'stack', style: { gap: '6px' } });
    const renderPending = (s) => {
      const p = s?.pendingTriggers || [];
      fill(pending, p.length ? p.map((x) => h('div', { class: 'row-between small' }, h('span', { class: 'row' }, icon('triggers', 14), x.name), h('span', { class: 'mono muted' }, `${(x.inMs / 1000).toFixed(1)} s`))) : h('span', { class: 'small muted' }, 'Nothing waiting'));
    };
    renderPending(fc.status);
    ctx.on('status', renderPending);

    root.append(h('div', { class: 'prog-layout' },
      h('div', { class: 'stack' }, panel('Programs', { cls: 'flush', sub: `${list().length}` }, listEl), panel('Waiting to run', {}, pending), panel('Activity', { cls: 'flush' }, eventLog(ctx, { max: 60, filter: (e) => e.level === 'trigger' || e.level === 'event' }))),
      editor));

    function renderAll() {
      renderList();
      renderEditor();
    }
    renderAll();
  },
};
