import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBetaflightVtxTable, toBetaflightVtxTable, defaultTable } from '../src/shared/vtxtable.js';

const BF = `# a few lines from diff all
vtxtable bands 5
vtxtable channels 8
vtxtable band 1 BOSCAM_A A FACTORY 5865 5845 5825 5805 5785 5765 5745 5725
vtxtable band 2 BOSCAM_B B FACTORY 5733 5752 5771 5790 5809 5828 5847 5866
vtxtable band 3 BOSCAM_E E FACTORY 5705 5685 5665 0 5885 5905 0 0
vtxtable band 4 FATSHARK F FACTORY 5740 5760 5780 5800 5820 5840 5860 5880
vtxtable band 5 RACEBAND R FACTORY 5658 5695 5732 5769 5806 5843 5880 5917
vtxtable powerlevels 4
vtxtable powervalues 14 20 26 29
vtxtable powerlabels 25 100 400 800`;

test('Betaflight vtxtable import', () => {
  const t = parseBetaflightVtxTable(BF);
  assert.equal(t.bands.length, 5);
  assert.deepEqual([t.bands[2].name, t.bands[2].letter, t.bands[2].freqs[3]], ['BOSCAM_', 'E', 0]);
  assert.deepEqual(t.powers, [{ label: '25', value: 14 }, { label: '100', value: 20 }, { label: '400', value: 26 }, { label: '800', value: 29 }]);
  assert.throws(() => parseBetaflightVtxTable('set foo = 1'), /No "vtxtable band"/);
});

test('export and re-import keeps the table', () => {
  const t = defaultTable();
  t.bands[5].freqs[0] = 5333;
  const back = parseBetaflightVtxTable(toBetaflightVtxTable(t));
  assert.deepEqual(back.bands.map((b) => b.freqs), t.bands.map((b) => b.freqs));
  assert.deepEqual(back.powers, t.powers);
  assert.match(toBetaflightVtxTable(t), /band 6 LOWRACE L CUSTOM 5333/);
});
