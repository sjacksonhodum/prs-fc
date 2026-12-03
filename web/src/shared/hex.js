// "c8 0c 80 ..." <-> bytes
export const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
export const fromHex = (s) => new Uint8Array(s.split(' ').filter(Boolean).map((x) => parseInt(x, 16)));
