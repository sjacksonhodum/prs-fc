import test from 'node:test';
import assert from 'node:assert/strict';
import { OSD_SYSTEMS, OSD_PRESETS, OSD_SAMPLE, osdElements, applyPreset, elementWidth } from '../src/shared/osd.js';
import { makeDefaults } from '../src/shared/defaults.js';

const cfg = makeDefaults();
const els = osdElements(cfg.power.rails);
const byId = Object.fromEntries(els.map((e) => [e.id, e]));
const ctx = { units: 'metric', name: 'PRS-1', rails: cfg.power.rails, pyro: cfg.recovery.pyro, cells: 2 };

for (const [mode, grids] of Object.entries(OSD_SYSTEMS)) {
  for (const g of grids) {
    for (const id of Object.keys(OSD_PRESETS)) {
      test(`preset ${id} fits ${mode} ${g.id} without overlaps`, () => {
        const layout = applyPreset(id, g, els, OSD_SAMPLE, ctx);
        const occ = new Map();
        for (const it of layout) {
          const w = elementWidth(byId[it.id], OSD_SAMPLE, ctx);
          assert.ok(it.x >= 0 && it.x + w <= g.cols, `${it.id} out of bounds`);
          assert.ok(it.y >= 0 && it.y < g.rows, `${it.id} row out of bounds`);
          for (let k = 0; k < w; k++) {
            const key = `${it.x + k},${it.y}`;
            assert.ok(!occ.has(key), `${it.id} overlaps ${occ.get(key)} at ${key}`);
            occ.set(key, it.id);
          }
        }
      });
    }
  }
}
