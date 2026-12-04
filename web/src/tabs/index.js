import dashboard from './dashboard.js';
import checklist from './preflight.js';
import setup from './setup.js';
import recovery from './recovery.js';
import programmer from './programmer.js';
import receiver from './receiver.js';
import telemetry from './telemetry.js';
import camera from './recording.js';
import osd from './osd.js';
import imu from './imu.js';
import baro from './baro.js';
import gps from './gps.js';
import modules from './modules.js';
import ports from './ports.js';
import io from './io.js';
import power from './power.js';
import servos from './servos.js';
import leds from './leds.js';
import beeper from './beeper.js';
import blackbox from './blackbox.js';
import logs from './logs.js';
import cli from './cli.js';
import flasher from './flasher.js';
import pins from './pins.js';
import settings from './settings.js';
import { composite } from './composite.js';

ports.title = 'Ports & buses';
ports.section = ['ports', 'board'];
blackbox.title = 'Logging setup';

const preflight = composite({ id: 'preflight', title: 'Pre-flight', icon: 'checklist', subs: [['checklist', 'Checklist', checklist], ['setup', 'Board setup', setup]] });
const link = composite({ id: 'link', title: 'Link', icon: 'receiver', subs: [['receiver', 'Radio', receiver], ['telemetry', 'Telemetry', telemetry]] });
const sensors = composite({ id: 'sensors', title: 'Sensors', icon: 'imu', subs: [['imu', 'IMU', imu], ['baro', 'Barometer', baro], ['gps', 'GPS', gps]] });
const hardware = composite({ id: 'hardware', title: 'Ports & modules', icon: 'ports', subs: [['modules', 'Modules', modules], ['ports', 'Ports & buses', ports], ['pins', 'Board pins', pins]] });
const outputs = composite({ id: 'outputs', title: 'Outputs', icon: 'led', subs: [['servos', 'Servos', servos], ['leds', 'LEDs', leds], ['beeper', 'Beeper', beeper]] });
const data = composite({ id: 'data', title: 'Blackbox', icon: 'blackbox', offline: true, subs: [['logs', 'Logs', logs], ['blackbox', 'Logging setup', blackbox]] });

export const NAV = [
  ['Fly', [dashboard, preflight]],
  ['Flight logic', [recovery, programmer]],
  ['Radio & video', [link, camera, osd]],
  ['Hardware', [sensors, hardware, io, power, outputs]],
  ['Data & tools', [data, cli, flasher, settings]],
];

export const TABS = NAV.flatMap(([group, tabs]) => tabs.map((t) => Object.assign(t, { group })));
export const GROUPS = NAV.map(([g]) => g);

// Old tab ids (links, issues, palette) -> [tab, sub-tab]
export const ALIASES = {};
for (const t of TABS) for (const [sid, label, mod] of t.subs || []) ALIASES[sid] = { tab: t.id, sub: sid, title: label, icon: mod.icon || t.icon, parent: t.title };
ALIASES.system = { ...ALIASES.setup };
ALIASES.triggers = { tab: 'programmer' };
ALIASES.recording = { tab: 'camera' };

export function titleOf(id) {
  const t = TABS.find((x) => x.id === id);
  if (t) return t.title;
  const a = ALIASES[id];
  return a ? (a.parent ? `${a.parent} · ${a.title}` : TABS.find((x) => x.id === a.tab)?.title || id) : id;
}
