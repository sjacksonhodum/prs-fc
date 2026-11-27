export class Emitter {
  #l = new Map();
  on(ev, fn) {
    if (!this.#l.has(ev)) this.#l.set(ev, new Set());
    this.#l.get(ev).add(fn);
    return () => this.#l.get(ev)?.delete(fn);
  }
  emit(ev, ...args) {
    for (const fn of this.#l.get(ev) || []) {
      try { fn(...args); } catch (e) { console.error(e); }
    }
  }
}
