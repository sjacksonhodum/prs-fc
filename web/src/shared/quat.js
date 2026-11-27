// Quaternions as [w, x, y, z].

export const qIdentity = () => [1, 0, 0, 0];

export function qMul(a, b) {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

export const qConj = ([w, x, y, z]) => [w, -x, -y, -z];

export function qNorm(q) {
  const n = Math.hypot(...q) || 1;
  return q.map((v) => v / n);
}

export function qAxisAngle(axis, angle) {
  const n = Math.hypot(...axis) || 1;
  const s = Math.sin(angle / 2) / n;
  return [Math.cos(angle / 2), axis[0] * s, axis[1] * s, axis[2] * s];
}

export function qRotate(q, v) {
  const p = qMul(qMul(q, [0, v[0], v[1], v[2]]), qConj(q));
  return [p[1], p[2], p[3]];
}

// Body rates (rad/s) that take q0 to q1 over dt seconds.
export function qRates(q0, q1, dt) {
  let d = qMul(qConj(q0), q1);
  if (d[0] < 0) d = d.map((v) => -v);
  const s = Math.hypot(d[1], d[2], d[3]);
  if (s < 1e-9 || dt <= 0) return [0, 0, 0];
  const angle = 2 * Math.atan2(s, d[0]);
  const k = angle / s / dt;
  return [d[1] * k, d[2] * k, d[3] * k];
}

// Euler (roll, pitch, yaw) in degrees, aerospace ZYX.
export function qToEuler([w, x, y, z]) {
  const r = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y));
  const p = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
  const yw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  const d = 180 / Math.PI;
  return [r * d, p * d, yw * d];
}
