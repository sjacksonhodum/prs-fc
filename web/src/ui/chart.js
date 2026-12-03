// Canvas line chart: live (rolling window) or static (log viewer, with
// drag-to-zoom). Single y-axis by design; legend always shown for >= 2 series.
import { h, fill } from './dom.js';

// Categorical slots per theme, validated (dataviz validate_palette.js) against
// #14171a (dark) and #ffffff (light). Light slots 2-5 sit under 3:1 contrast,
// so every chart keeps a legend with live values in text colour.
const SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const SERIES_LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const currentSeries = () => (document.documentElement.dataset.theme === 'light' ? SERIES_LIGHT : SERIES_DARK);
export const SERIES = SERIES_DARK;

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class LineChart {
  constructor(container, opts) {
    this.o = { windowMs: 10000, height: 180, decimals: 2, unit: '', min: null, max: null, symmetric: false, mode: 'live', capacity: 4000, ...opts };
    this.series = this.o.series.map((s, i) => ({ color: currentSeries()[s.slot ?? i], ...s }));
    this.t = [];
    this.data = this.series.map(() => []);
    this.bands = [];
    this.markers = [];
    this.view = null;
    this.hoverX = null;

    this.legendVals = [];
    const legend = h('div', { class: 'chart-legend' },
      this.series.map((s, i) => {
        const v = h('span', { class: 'chart-legend-v' }, '—');
        this.legendVals[i] = v;
        return h('span', { class: 'chart-legend-item' }, h('span', { class: 'swatch', style: { background: s.color } }), h('span', s.label), v);
      }),
      this.o.unit && h('span', { class: 'chart-unit' }, this.o.unit));
    if (this.series.length < 2 && !this.o.forceLegend) legend.classList.add('chart-legend-single');
    this.canvas = h('canvas', { class: 'chart-canvas', role: 'img', 'aria-label': this.o.label || this.series.map((s) => s.label).join(', ') });
    this.tip = h('div', { class: 'chart-tip', hidden: true });
    this.sel = h('div', { class: 'chart-sel', hidden: true });
    this.wrap = h('div', { class: 'chart', style: { height: `${this.o.height}px` } }, this.canvas, this.sel, this.tip);
    this.el = h('div', { class: 'chart-root' }, legend, this.wrap);
    container.append(this.el);

    this.ro = new ResizeObserver(() => this.#resize());
    this.ro.observe(this.wrap);
    this.canvas.addEventListener('pointermove', (e) => this.#hover(e));
    this.canvas.addEventListener('pointerleave', () => { this.hoverX = null; this.tip.hidden = true; this.request(); });
    if (this.o.mode === 'static') this.#enableZoom();
    this.colors = { grid: css('--chart-grid') || '#22272c', axis: css('--text-3') || '#6b737b', text: css('--text-2') || '#a4abb2', band: css('--chart-band') || 'rgba(255,255,255,.03)', cross: css('--text-3') };
  }

  #resize() {
    const r = this.wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx = this.canvas.getContext('2d');
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  push(t, values) {
    this.t.push(t);
    values.forEach((v, i) => this.data[i].push(v));
    if (this.t.length > this.o.capacity) {
      const n = this.t.length - this.o.capacity;
      this.t.splice(0, n);
      this.data.forEach((d) => d.splice(0, n));
    }
    this.request();
  }

  setData(t, data, { bands = [], markers = [] } = {}) {
    this.t = t;
    this.data = data;
    this.bands = bands;
    this.markers = markers;
    this.view = null;
    this.request();
  }

  clear() {
    this.t = [];
    this.data = this.series.map(() => []);
    this.request();
  }

  request() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      this.draw();
    });
  }

  #range() {
    const n = this.t.length;
    if (!n) return null;
    let t1 = this.t[n - 1];
    let t0 = this.o.mode === 'live' ? t1 - this.o.windowMs : this.t[0];
    if (this.view) [t0, t1] = this.view;
    if (t1 <= t0) t1 = t0 + 1;
    let i0 = 0;
    while (i0 < n - 1 && this.t[i0] < t0) i0++;
    i0 = Math.max(0, i0 - 1);
    let i1 = n - 1;
    while (i1 > 0 && this.t[i1] > t1) i1--;
    i1 = Math.min(n - 1, i1 + 1);
    let lo = Infinity;
    let hi = -Infinity;
    for (let s = 0; s < this.data.length; s++) {
      if (this.series[s].hidden) continue;
      const d = this.data[s];
      for (let i = i0; i <= i1; i++) {
        const v = d[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (this.o.min != null) lo = Math.min(this.o.min, lo);
    if (this.o.max != null) hi = Math.max(this.o.max, hi);
    if (this.o.fixed) [lo, hi] = [this.o.min, this.o.max];
    if (this.o.symmetric) {
      const m = Math.max(Math.abs(lo), Math.abs(hi));
      lo = -m;
      hi = m;
    }
    if (!Number.isFinite(lo)) [lo, hi] = [0, 1];
    if (hi - lo < (this.o.minSpan ?? 1e-6)) {
      const mid = (hi + lo) / 2;
      const s = (this.o.minSpan ?? 1) / 2;
      lo = mid - s;
      hi = mid + s;
    }
    const pad = (hi - lo) * 0.08;
    return { t0, t1, i0, i1, lo: lo - pad, hi: hi + pad };
  }

  draw() {
    const { ctx, w, h: H } = this;
    if (!ctx || !w) return;
    ctx.clearRect(0, 0, w, H);
    const L = 44;
    const R = 8;
    const T = 6;
    const B = 18;
    const pw = w - L - R;
    const ph = H - T - B;
    const r = this.#range();
    this.layout = { L, R, T, B, pw, ph, r };
    ctx.font = '10px ui-monospace, "SF Mono", Menlo, monospace';
    ctx.textBaseline = 'middle';
    if (!r) {
      ctx.fillStyle = this.colors.axis;
      ctx.textAlign = 'center';
      ctx.fillText('waiting for data', L + pw / 2, T + ph / 2);
      return;
    }
    const x = (t) => L + ((t - r.t0) / (r.t1 - r.t0)) * pw;
    const y = (v) => T + ph - ((v - r.lo) / (r.hi - r.lo)) * ph;

    // bands (flight phases)
    for (const b of this.bands) {
      const a = Math.max(L, x(b.t0));
      const z = Math.min(L + pw, x(b.t1));
      if (z <= a) continue;
      ctx.fillStyle = b.color || this.colors.band;
      ctx.fillRect(a, T, z - a, ph);
      if (b.label && z - a > 40) {
        ctx.fillStyle = this.colors.axis;
        ctx.textAlign = 'left';
        ctx.fillText(b.label, a + 4, T + 8);
      }
    }

    // grid + y labels
    const ticks = niceTicks(r.lo, r.hi, Math.max(2, Math.floor(ph / 36)));
    ctx.strokeStyle = this.colors.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = this.colors.axis;
    ctx.textAlign = 'right';
    for (const v of ticks) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(L, yy);
      ctx.lineTo(L + pw, yy);
      ctx.stroke();
      ctx.fillText(fmtTick(v), L - 6, yy);
    }
    // x labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const span = r.t1 - r.t0;
    const xt = niceTicks(r.t0 / 1000, r.t1 / 1000, Math.max(2, Math.floor(pw / 90)));
    for (const s of xt) {
      const xx = x(s * 1000);
      if (xx < L || xx > L + pw) continue;
      const label = this.o.mode === 'live' ? `${((s * 1000 - r.t1) / 1000).toFixed(span < 5000 ? 1 : 0)}s` : `${s.toFixed(span < 10000 ? 1 : 0)}s`;
      ctx.fillText(label, xx, T + ph + 4);
    }

    // markers
    ctx.save();
    ctx.setLineDash([2, 3]);
    for (const m of this.markers) {
      const xx = Math.round(x(m.t)) + 0.5;
      if (xx < L || xx > L + pw) continue;
      ctx.strokeStyle = this.colors.axis;
      ctx.beginPath();
      ctx.moveTo(xx, T);
      ctx.lineTo(xx, T + ph);
      ctx.stroke();
    }
    ctx.restore();

    // replay cursor
    if (this.cursor != null) {
      const xx = Math.round(x(this.cursor)) + 0.5;
      if (xx >= L && xx <= L + pw) {
        ctx.save();
        ctx.strokeStyle = this.colors.text || '#888';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(xx, T);
        ctx.lineTo(xx, T + ph);
        ctx.stroke();
        ctx.restore();
      }
    }

    // series (decimate to ~2 points per pixel)
    ctx.save();
    ctx.beginPath();
    ctx.rect(L, T, pw, ph);
    ctx.clip();
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const n = r.i1 - r.i0 + 1;
    const stride = Math.max(1, Math.floor(n / (pw * 2)));
    for (let s = 0; s < this.data.length; s++) {
      if (this.series[s].hidden) continue;
      const d = this.data[s];
      ctx.strokeStyle = this.series[s].color;
      ctx.beginPath();
      let first = true;
      for (let i = r.i0; i <= r.i1; i += stride) {
        const xx = x(this.t[i]);
        const yy = y(d[i]);
        if (first) { ctx.moveTo(xx, yy); first = false; } else ctx.lineTo(xx, yy);
      }
      ctx.stroke();
    }
    ctx.restore();

    // crosshair
    const idx = this.hoverX != null ? this.#indexAt(this.hoverX) : this.t.length - 1;
    if (this.hoverX != null && idx >= 0) {
      const xx = Math.round(x(this.t[idx])) + 0.5;
      ctx.strokeStyle = this.colors.cross;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xx, T);
      ctx.lineTo(xx, T + ph);
      ctx.stroke();
      for (let s = 0; s < this.data.length; s++) {
        if (this.series[s].hidden) continue;
        ctx.fillStyle = this.series[s].color;
        ctx.strokeStyle = css('--bg-1') || '#14171a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(xx, y(this.data[s][idx]), 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    if (idx >= 0) this.legendVals.forEach((el, i) => (el.textContent = fmtVal(this.data[i][idx], this.o.decimals)));
  }

  #indexAt(px) {
    const { L, pw, r } = this.layout || {};
    if (!r) return -1;
    const t = r.t0 + ((px - L) / pw) * (r.t1 - r.t0);
    let lo = 0;
    let hi = this.t.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(this.t[lo - 1] - t) < Math.abs(this.t[lo] - t)) lo--;
    return lo;
  }

  #hover(e) {
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const { L, pw } = this.layout || {};
    if (!pw || px < L || px > L + pw) {
      this.hoverX = null;
      this.tip.hidden = true;
      return this.request();
    }
    this.hoverX = px;
    const i = this.#indexAt(px);
    if (i < 0) return;
    const r = this.layout.r;
    const tLabel = this.o.mode === 'live' ? `${((this.t[i] - r.t1) / 1000).toFixed(2)} s` : `${(this.t[i] / 1000).toFixed(2)} s`;
    const marker = this.markers.find((m) => Math.abs(m.t - this.t[i]) < (r.t1 - r.t0) / pw * 4);
    fill(this.tip, 
      h('div', { class: 'chart-tip-t' }, tLabel),
      this.series.map((s, k) => !s.hidden && h('div', { class: 'chart-tip-row' }, h('span', { class: 'swatch', style: { background: s.color } }), h('span', s.label), h('b', `${fmtVal(this.data[k][i], this.o.decimals)}${this.o.unit ? ` ${this.o.unit}` : ''}`))),
      marker && h('div', { class: 'chart-tip-ev' }, marker.label));
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    this.tip.style.left = `${px + 12 + tw > this.w ? px - tw - 12 : px + 12}px`;
    this.tip.style.top = '8px';
    this.request();
  }

  #enableZoom() {
    let start = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      start = e.clientX - rect.left;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (start == null) return;
      const rect = this.canvas.getBoundingClientRect();
      const cur = e.clientX - rect.left;
      this.sel.hidden = false;
      this.sel.style.left = `${Math.min(start, cur)}px`;
      this.sel.style.width = `${Math.abs(cur - start)}px`;
    });
    this.canvas.addEventListener('pointerup', (e) => {
      if (start == null) return;
      const rect = this.canvas.getBoundingClientRect();
      const end = e.clientX - rect.left;
      this.sel.hidden = true;
      const { L, pw, r } = this.layout;
      if (Math.abs(end - start) > 8 && r) {
        const tAt = (px) => r.t0 + ((Math.max(L, Math.min(L + pw, px)) - L) / pw) * (r.t1 - r.t0);
        this.view = [tAt(Math.min(start, end)), tAt(Math.max(start, end))];
        this.o.onZoom?.(this.view);
        this.request();
      }
      start = null;
    });
    this.canvas.addEventListener('dblclick', () => {
      this.view = null;
      this.o.onZoom?.(null);
      this.request();
    });
  }

  // Vertical line at time t (static charts, replay); null hides it.
  setCursor(t) {
    if (this.cursor === t) return;
    this.cursor = t;
    this.request();
  }

  setView(v) {
    this.view = v;
    this.request();
  }

  setHidden(i, hidden) {
    this.series[i].hidden = hidden;
    this.request();
  }

  destroy() {
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
    this.el.remove();
  }
}

function niceTicks(lo, hi, count) {
  const span = hi - lo;
  if (span <= 0 || !Number.isFinite(span)) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function fmtTick(v) {
  const a = Math.abs(v);
  if (a >= 10000) return `${(v / 1000).toFixed(0)}k`;
  if (a >= 100 || v === 0) return v.toFixed(0);
  if (a >= 1) return v.toFixed(a % 1 ? 1 : 0);
  return v.toFixed(2);
}

function fmtVal(v, d) {
  return Number.isFinite(v) ? v.toFixed(d) : '—';
}
