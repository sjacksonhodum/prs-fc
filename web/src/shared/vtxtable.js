// VTX table: bands of 8 frequencies and labelled power levels, like
// Betaflight's vtxtable. Power values are what the VTX takes: SmartAudio 2.0
// uses indexes 0-3, SmartAudio 2.1 uses dBm.
export const FACTORY_BANDS = [
  { name: 'BAND_A', letter: 'A', freqs: [5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725] },
  { name: 'BAND_B', letter: 'B', freqs: [5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866] },
  { name: 'BAND_E', letter: 'E', freqs: [5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945] },
  { name: 'FATSHRK', letter: 'F', freqs: [5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880] },
  { name: 'RACE', letter: 'R', freqs: [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917] },
  { name: 'LOWRACE', letter: 'L', freqs: [5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621] },
];

export const POWER_PRESETS = {
  sa20: { label: 'SmartAudio 2.0', powers: [{ label: '25', value: 0 }, { label: '200', value: 1 }, { label: '500', value: 2 }, { label: '800', value: 3 }] },
  sa21: { label: 'SmartAudio 2.1', powers: [{ label: '25', value: 14 }, { label: '100', value: 20 }, { label: '400', value: 26 }, { label: '800', value: 29 }] },
};

export const defaultTable = () => ({ bands: structuredClone(FACTORY_BANDS), powers: structuredClone(POWER_PRESETS.sa20.powers) });

// Betaflight CLI "vtxtable ..." lines (from `diff all`) -> table. Throws on nonsense.
export function parseBetaflightVtxTable(text) {
  const bands = [];
  let values = null, labels = null;
  for (const raw of text.split('\n')) {
    const w = raw.trim().split(/\s+/);
    if (w[0] !== 'vtxtable') continue;
    if (w[1] === 'band') {
      const freqs = w.slice(6, 14).map(Number);
      if (freqs.length !== 8 || freqs.some((f) => !Number.isFinite(f))) throw new Error(`Bad band line: ${raw.trim()}`);
      bands.push({ name: w[3].slice(0, 7), letter: w[4][0], freqs });
    } else if (w[1] === 'powervalues') values = w.slice(2).map(Number);
    else if (w[1] === 'powerlabels') labels = w.slice(2);
  }
  if (!bands.length) throw new Error('No "vtxtable band" lines found. Paste the vtxtable part of Betaflight\'s `diff all`.');
  const powers = (values || []).map((value, i) => ({ label: String(labels?.[i] ?? value).slice(0, 4), value }));
  return { bands: bands.slice(0, 6), powers: powers.slice(0, 8) };
}

export function toBetaflightVtxTable(t) {
  const lines = [`vtxtable bands ${t.bands.length}`, 'vtxtable channels 8'];
  t.bands.forEach((b, i) => lines.push(`vtxtable band ${i + 1} ${b.name} ${b.letter} ${FACTORY_BANDS.some((f) => f.letter === b.letter && f.freqs.join() === b.freqs.join()) ? 'FACTORY' : 'CUSTOM'} ${b.freqs.join(' ')}`));
  lines.push(`vtxtable powerlevels ${t.powers.length}`, `vtxtable powervalues ${t.powers.map((p) => p.value).join(' ')}`, `vtxtable powerlabels ${t.powers.map((p) => p.label).join(' ')}`);
  return lines.join('\n');
}
