// Point-mass rocket with a believable attitude model. This is ground truth for
// the simulated sensors; the simulated FC never reads it directly except
// through those sensors.
import { qAxisAngle, qMul, qRotate, qConj, qRates } from '../shared/quat.js';

export const G = 9.80665;
export const SITE = { lat: 40.88123, lon: -119.12145, elev: 1190 };

export const MOTORS = {
  F42: { label: 'F42 · 60 Ns', prop: 0.03, curve: [[0, 0], [0.05, 60], [0.3, 48], [1.0, 40], [1.3, 30], [1.45, 0]] },
  G80: { label: 'G80 · 120 Ns', prop: 0.0625, curve: [[0, 0], [0.04, 95], [0.2, 88], [0.6, 82], [1.0, 77], [1.3, 68], [1.45, 30], [1.55, 0]] },
  H128: { label: 'H128 · 230 Ns', prop: 0.11, curve: [[0, 0], [0.05, 170], [0.3, 150], [1.0, 135], [1.5, 110], [1.75, 40], [1.85, 0]] },
};

function interp(curve, t) {
  if (t <= 0 || t >= curve.at(-1)[0]) return 0;
  for (let i = 1; i < curve.length; i++) {
    if (t <= curve[i][0]) {
      const [t0, f0] = curve[i - 1];
      const [t1, f1] = curve[i];
      return f0 + ((f1 - f0) * (t - t0)) / (t1 - t0);
    }
  }
  return 0;
}

function impulse(curve, t) {
  let sum = 0;
  const dt = 0.005;
  for (let x = 0; x < t; x += dt) sum += interp(curve, x) * dt;
  return sum;
}

export const airDensity = (hMsl) => 1.225 * Math.exp(-hMsl / 8500);
export const pressureAt = (hMsl) => 101325 * Math.pow(1 - 2.25577e-5 * hMsl, 5.25588);

const RAD = Math.PI / 180;
const DROGUE_CDA = 0.047;
const MAIN_CDA = 0.5;
const BODY_CDA = 0.45 * Math.PI * 0.027 ** 2;

export class Rocket {
  constructor() {
    this.motorId = 'G80';
    this.dryMass = 0.85;
    this.wind = { speed: 4, dir: 250 }; // m/s, degrees the wind comes FROM
    this.railTilt = 3;
    this.railAz = 70;
    this.railLength = 1.5;
    this.reset();
  }

  setMotor(id) {
    if (!MOTORS[id]) return;
    this.motorId = id;
    const m = MOTORS[id];
    this.totalImpulse = impulse(m.curve, 10);
  }

  reset() {
    this.setMotor(this.motorId);
    this.t = 0;
    this.pos = [0, 0, 0];
    this.vel = [0, 0, 0];
    this.accWorld = [0, 0, 0];
    this.tIgn = null;
    this.chute = { drogue: null, main: null };
    this.landed = false;
    this.flown = false;
    this.roll = 0;
    this.tilt = this.railTilt * RAD;
    this.az = this.railAz * RAD;
    this.impulseUsed = 0;
    this.q = this.#attitude(this.tilt, this.az, 0);
    this.rates = [0, 0, 0];
  }

  ignite() {
    if (this.tIgn !== null || this.flown) return false;
    this.tIgn = this.t;
    this.flown = true;
    return true;
  }

  deploy(kind) {
    if (this.tIgn === null || this.landed) return;
    if (this.chute[kind] === null) this.chute[kind] = this.t;
  }

  get burning() {
    return this.tIgn !== null && this.t - this.tIgn < MOTORS[this.motorId].curve.at(-1)[0];
  }

  #attitude(tilt, az, roll) {
    const d = [Math.sin(az), Math.cos(az)];
    const k = [-d[1], d[0], 0];
    return qMul(qAxisAngle(k, tilt), qAxisAngle([0, 0, 1], roll));
  }

  #windAt(z) {
    const s = this.wind.speed * Math.pow(Math.max(z, 2) / 10, 0.14);
    const to = (this.wind.dir + 180) * RAD;
    return [Math.sin(to) * s, Math.cos(to) * s, 0];
  }

  step(dt) {
    const prevQ = this.q;
    this.t += dt;

    if (this.tIgn === null || this.landed) {
      this.accWorld = [0, 0, 0];
      this.vel = [0, 0, 0];
      if (this.landed) this.q = this.#attitude(Math.PI / 2 - 0.08, this.az, this.roll);
      this.rates = qRates(prevQ, this.q, dt);
      return;
    }

    const m = MOTORS[this.motorId];
    const tb = this.t - this.tIgn;
    const thrust = interp(m.curve, tb);
    this.impulseUsed += thrust * dt;
    const mass = this.dryMass + m.prop * (1 - Math.min(1, this.impulseUsed / this.totalImpulse));

    const wind = this.#windAt(this.pos[2]);
    const vAir = this.vel.map((v, i) => v - wind[i]);
    const speed = Math.hypot(...vAir);
    const hMsl = SITE.elev + this.pos[2];
    const rho = airDensity(hMsl);

    let cda = BODY_CDA;
    const ramp = (t0) => (t0 === null ? 0 : Math.min(1, (this.t - t0) / 0.8));
    cda += DROGUE_CDA * ramp(this.chute.drogue) + MAIN_CDA * ramp(this.chute.main);

    // Attitude
    const railTravel = Math.hypot(...this.pos);
    const onRail = railTravel < this.railLength && tb < 1;
    const underChute = this.chute.drogue !== null || this.chute.main !== null;
    if (!onRail && !underChute && speed > 5) {
      const tTilt = Math.acos(Math.max(-1, Math.min(1, vAir[2] / speed)));
      const tAz = Math.atan2(vAir[0], vAir[1]);
      const k = Math.min(1, dt * 6);
      this.tilt += (tTilt - this.tilt) * k;
      let dAz = tAz - this.az;
      dAz = Math.atan2(Math.sin(dAz), Math.cos(dAz));
      this.az += dAz * k * (this.tilt > 0.05 ? 1 : 0.1);
    } else if (underChute) {
      const main = this.chute.main !== null;
      const target = (main ? 100 : 75) * RAD + Math.sin(this.t * (main ? 1.1 : 2.3)) * (main ? 10 : 35) * RAD;
      this.tilt += (target - this.tilt) * Math.min(1, dt * 3);
      this.az += dt * (main ? 0.25 : 1.2);
    } else if (!onRail && speed <= 5 && this.pos[2] > 2) {
      this.tilt += (Math.PI * 0.9 - this.tilt) * Math.min(1, dt * 0.8); // tumble without a chute
    }
    const spinRate = this.burning ? 2.5 : underChute ? 0.4 : 1.2;
    this.roll += spinRate * dt;
    this.q = this.#attitude(this.tilt, this.az, this.roll);

    // Forces
    const nose = qRotate(this.q, [0, 0, 1]);
    const f = [0, 0, -G * mass];
    for (let i = 0; i < 3; i++) f[i] += nose[i] * thrust;
    if (speed > 0) {
      const drag = 0.5 * rho * speed * speed * cda;
      for (let i = 0; i < 3; i++) f[i] -= (drag * vAir[i]) / speed;
    }
    let a = f.map((v) => v / mass);

    if (onRail) {
      const railDir = qRotate(this.#attitude(this.railTilt * RAD, this.railAz * RAD, 0), [0, 0, 1]);
      const along = Math.max(0, a[0] * railDir[0] + a[1] * railDir[1] + a[2] * railDir[2]);
      a = railDir.map((v) => v * along);
    }

    this.accWorld = a;
    for (let i = 0; i < 3; i++) {
      this.vel[i] += a[i] * dt;
      this.pos[i] += this.vel[i] * dt;
    }

    if (this.pos[2] <= 0) {
      if (tb > 1.5) {
        this.pos[2] = 0;
        this.vel = [0, 0, 0];
        this.accWorld = [0, 0, 0];
        this.landed = true;
      } else {
        this.pos[2] = 0;
        this.vel[2] = Math.max(0, this.vel[2]);
      }
    }
    this.rates = qRates(prevQ, this.q, dt);
  }

  // Specific force in body frame, in g.
  specificForceBody() {
    const sf = [this.accWorld[0], this.accWorld[1], this.accWorld[2] + G];
    return qRotate(qConj(this.q), sf).map((v) => v / G);
  }
}
