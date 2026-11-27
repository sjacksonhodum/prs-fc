// 12-column widget grid: collision push-down and upward compaction.
// Items: { i, type, x, y, w, h } in grid cells. Pure functions (tested in node).
export const COLS = 12;

const hit = (a, b) => a.i !== b.i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function clampItem(it, min = { w: 2, h: 2 }) {
  const w = Math.max(min.w, Math.min(COLS, Math.round(it.w)));
  const h = Math.max(min.h, Math.round(it.h));
  return { ...it, w, h, x: Math.max(0, Math.min(COLS - w, Math.round(it.x))), y: Math.max(0, Math.round(it.y)) };
}

// Place `fixedId` where it is; push anything it overlaps downward, then compact.
export function resolve(layout, fixedId) {
  const items = layout.map((it) => ({ ...it }));
  const fixed = items.find((it) => it.i === fixedId);
  const order = items.filter((it) => it !== fixed).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed = fixed ? [fixed] : [];
  for (const it of order) {
    while (placed.some((p) => hit(p, it))) it.y++;
    placed.push(it);
  }
  return compact(placed, fixedId);
}

// Slide every item up as far as it can go (the fixed item stays put).
export function compact(layout, fixedId) {
  const out = [];
  for (const it of [...layout].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const c = { ...it };
    if (c.i !== fixedId) while (c.y > 0 && !out.some((p) => hit(p, { ...c, y: c.y - 1 }))) c.y--;
    out.push(c);
  }
  return out;
}

export function overlaps(layout) {
  for (let a = 0; a < layout.length; a++) for (let b = a + 1; b < layout.length; b++) if (hit(layout[a], layout[b])) return true;
  return false;
}

// First free spot for a new w×h item, scanning top-down.
export function findSpot(layout, w, h) {
  for (let y = 0; y < 500; y++) {
    for (let x = 0; x + w <= COLS; x++) {
      const probe = { i: '__new', x, y, w, h };
      if (!layout.some((p) => hit(p, probe))) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}
