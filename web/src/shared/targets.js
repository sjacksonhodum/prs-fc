// Community board targets (targets/*.json): one generic firmware + a pin map.
import { PIN_KEYS, MCUS, BAROS, lintPins, normPin } from './bfimport.js';

// Problems with a target file; empty when it can be merged.
export function validateTarget(t, fileName) {
  const errs = [];
  if (!t || typeof t !== 'object') return ['not a JSON object'];
  if (!/^[A-Z0-9_]{3,19}$/.test(t.id || '')) errs.push('id: 3-19 capital letters, digits or _');
  if (fileName && fileName !== `${(t.id || '').toLowerCase()}.json`) errs.push(`file name must be ${(t.id || '').toLowerCase()}.json`);
  if (!t.name || t.name.length > 23) errs.push('name: 1-23 characters');
  if (!MCUS[t.mcu]) errs.push(`mcu must be one of ${Object.keys(MCUS).join(', ')}`);
  else if (t.firmware !== MCUS[t.mcu]) errs.push(`firmware must be ${MCUS[t.mcu]} for ${t.mcu}`);
  if (!['community', 'verified'].includes(t.status)) errs.push('status: community or verified');
  const p = t.pins;
  if (!p || typeof p !== 'object') return [...errs, 'pins missing'];
  if (p.id !== t.id) errs.push('pins.id must equal id');
  if (p.baroType != null && !BAROS.some(([v]) => v === p.baroType)) errs.push(`pins.baroType must be one of ${BAROS.map(([v]) => v).join(', ')}`);
  for (const k of PIN_KEYS) if (p[k] != null && normPin(p[k]) !== p[k]) errs.push(`pins.${k}: "${p[k]}" is not a pin like PA4`);
  for (const u of p.uarts || []) if (!(u.id >= 1 && u.id <= 8) || normPin(u.rx) !== u.rx || normPin(u.tx) !== u.tx) errs.push(`pins.uarts: bad entry ${JSON.stringify(u)}`);
  for (const pd of p.pads || []) if (!/^[A-Z0-9]{1,3}$/.test(pd.name || '') || normPin(pd.pin) !== pd.pin) errs.push(`pins.pads: bad entry ${JSON.stringify(pd)}`);
  for (const i of lintPins({ uarts: [], pads: [], ...p })) if (/used by|IMU|barometer|UART/.test(i)) errs.push(`pins: ${i}`);
  return errs;
}

// The flasher's board list entry for a target.
export const targetEntry = (t) => ({ id: t.id, label: t.name, mcu: t.mcu, firmware: t.firmware, status: t.status, pins: t.pins });
