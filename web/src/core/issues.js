// Configuration checker. Every setup problem in the app comes from here, so
// the notification center, the per-tab issue bars and the pre-flight check
// all agree. Issues: { id, level: 'error'|'warn'|'info', tab, title, detail, fix? }
import { TRIGGER_ACTIONS, boardPads, padLabel } from '../shared/constants.js';

const SINGLE = { mavlink: 'MAVLink radio', gps: 'GPS', vtx_smartaudio: 'SmartAudio', vtx_tramp: 'Tramp', displayport: 'DisplayPort', runcam: 'RunCam', lora: 'LoRa' };

function assignUart(fn, baud) {
  return {
    label: 'Assign a free UART',
    apply(fc) {
      const i = fc.config.ports.uarts.findIndex((u) => u.function === 'none');
      if (i < 0) return 'No free UART. Free one in Ports & pins.';
      fc.set(`ports.uarts.${i}.function`, fn);
      fc.set(`ports.uarts.${i}.baud`, baud);
      return `UART${fc.config.ports.uarts[i].id} assigned`;
    },
  };
}

export function lintConfig(c) {
  const out = [];
  const add = (level, tab, id, title, detail = '', fix = null) => out.push({ id, level, tab, title, detail, fix });
  const uarts = c.ports.uarts;
  const has = (fn) => uarts.some((u) => u.function === fn);

  // ---- ports
  const counts = {};
  for (const u of uarts) counts[u.function] = (counts[u.function] || 0) + 1;
  for (const [fn, label] of Object.entries(SINGLE)) {
    if (counts[fn] > 1) add('error', 'ports', `dup-${fn}`, `${label} is assigned to ${counts[fn]} UARTs`, 'Only the first one will be used.');
  }
  if (!has('lora') && !has('mavlink')) add('warn', 'ports', 'no-rx', 'No radio link UART', 'No telemetry or radio commands. Assign the PRS LoRa radio or a MAVLink radio.', assignUart('lora', 230400));
  if (has('lora') && has('mavlink')) add('error', 'ports', 'two-links', 'LoRa and MAVLink are both assigned', 'The firmware runs one radio link: keep one of them.');

  // ---- pins: every output pin used once
  const pins = {};
  const claim = (pin, who) => {
    if (!pin) return;
    (pins[pin] ||= []).push(who);
  };
  for (const r of c.power.rails) if (r.enabled) {
    claim(r.pin, `rail "${r.name}"`);
    if (r.idleMode === 'standby') claim(r.standbyPin, `rail "${r.name}" standby`);
  }
  for (const s of c.servos.outputs) if (s.enabled) claim(s.pin, `servo "${s.name}"`);
  if (c.recording.method === 'gpio') claim(c.recording.pin, 'camera button');
  if (c.beeper.enabled) claim(c.beeper.pin, 'beeper');
  for (const o of c.io.outputs) if (o.enabled) claim(o.pin, `output "${o.name}"`);
  for (const i of c.io.inputs) if (i.enabled) claim(i.pin, `input "${i.name}"`);
  if (c.leds.enabled) claim(c.leds.pin, 'NeoPixel data');
  if (c.recording.dvr.enabled) claim(c.recording.dvr.pin, 'DVR trigger');
  for (const [pin, users] of Object.entries(pins)) {
    if (users.length > 1) add('error', 'io', `pin-${pin}`, `${pin} is used by ${users.length} functions`, users.join(', '));
  }
  if (c.recording.method === 'gpio' && !c.recording.pin) add('error', 'camera', 'cam-pin', 'Camera button control has no pin', 'Assign one in Pin I/O.');
  for (const r of c.power.rails) if (r.enabled && !r.pin) add('error', 'power', `rail-pin-${r.id}`, `Rail "${r.name}" has no pin`);
  for (const r of c.power.rails) if (r.enabled && r.idleMode === 'standby' && !r.standbyPin) add('warn', 'power', `rail-sb-${r.id}`, `Rail "${r.name}" idles to standby but has no standby pin`);
  for (const s of c.servos.outputs) if (s.enabled && !s.pin) add('error', 'servos', `servo-pin-${s.id}`, `Servo "${s.name}" has no pin`);
  for (const s of c.servos.outputs) if (s.enabled && !(s.min <= s.center && s.center <= s.max)) add('error', 'servos', `servo-ep-${s.id}`, `Servo "${s.name}" endpoints are out of order`, 'Min must be ≤ centre ≤ max.');
  if (c.beeper.enabled && !c.beeper.pin) add('error', 'beeper', 'beeper-pin', 'Beeper has no pin');

  // ---- GPIO, NeoPixel, DVR
  const pads = Object.fromEntries(boardPads(c.board.target).map((p) => [p.pin, p]));
  const fixedBoard = Object.keys(pads).length > 0;
  const hasTimer = (pin) => !fixedBoard || !!pads[pin]?.timer;
  const where = (pin) => (pads[pin] ? padLabel(pads[pin]) : pin);
  for (const o of c.io.outputs) {
    if (!o.enabled) continue;
    if (!o.pin) add('error', 'io', `out-pin-${o.id}`, `Output "${o.name}" has no pin`);
    else if (o.mode === 'pwm' && !hasTimer(o.pin)) add('error', 'io', `out-pwm-${o.id}`, `Output "${o.name}" uses PWM on ${where(o.pin)}, which has no timer`, 'Use a motor pad.');
  }
  for (const i of c.io.inputs) if (i.enabled && !i.pin) add('error', 'io', `in-pin-${i.id}`, `Input "${i.name}" has no pin`);
  for (const sv of c.servos.outputs) if (sv.enabled && sv.pin && !hasTimer(sv.pin)) add('error', 'servos', `servo-timer-${sv.id}`, `Servo "${sv.name}" is on ${where(sv.pin)}, which has no timer`, 'Servos need a motor pad or another timer pin.');
  if (c.leds.enabled) {
    if (!c.leds.pin) add('error', 'leds', 'led-pin', 'NeoPixels are enabled but have no data pin');
    else if (!hasTimer(c.leds.pin)) add('error', 'leds', 'led-timer', `NeoPixel data on ${where(c.leds.pin)} needs a timer pin`, 'WS2812 timing is generated with timer DMA. Use the LED pad or a motor pad.');
    if (c.leds.count * 60 * (c.leds.brightness / 100) > 1500) add('warn', 'leds', 'led-current', `${c.leds.count} LEDs at ${c.leds.brightness}% can draw over 1.5 A at full white`);
  }
  const inputOk = (id) => c.io.inputs.some((i) => i.enabled && i.id === Number(id));
  const dv = c.recording.dvr;
  if (dv.enabled && !dv.pin) add('error', 'camera', 'dvr-pin', 'DVR trigger is enabled but has no pin');
  if (dv.enabled && dv.statusInput && !inputOk(dv.statusInput)) add('error', 'camera', 'dvr-status', 'DVR status input is missing or disabled');
  if (dv.enabled && dv.drive === 'push_pull') add('info', 'camera', 'dvr-pp', 'DVR trigger drives push-pull', 'Fine for 3.3 V DVR inputs. Use open-drain if the DVR pulls up to 5 V.');
  const usesDebug = c.osd.profiles.some((p) => Object.values(p.layouts).some((l) => l.some((e) => e.id === 'debug_input')));
  if (usesDebug && !inputOk(c.osd.debugInput.input)) add('error', 'osd', 'osd-debug', 'DEBUGLEDINPUT shows an input that is missing or disabled');

  // ---- telemetry / video
  if (c.telemetry.lora.enabled && !has('lora')) add('error', 'telemetry', 'lora-uart', 'LoRa is enabled but no UART is assigned to it', 'Nothing will be transmitted.', assignUart('lora', 115200));
  if (!c.telemetry.lora.enabled && has('lora')) add('info', 'telemetry', 'lora-off', 'A UART is set to LoRa but LoRa telemetry is off');
  if (c.telemetry.lora.enabled && c.telemetry.lora.freqMHz >= 420 && c.telemetry.lora.freqMHz <= 450 && !c.telemetry.lora.callsign) add('warn', 'telemetry', 'lora-cs', 'No callsign for 433 MHz', '433 MHz is an amateur band in many countries.');
  if (['smartaudio', 'tramp'].includes(c.vtx.protocol) && !has(c.vtx.protocol === 'smartaudio' ? 'vtx_smartaudio' : 'vtx_tramp')) {
    add('warn', 'camera', 'vtx-uart', `VTX uses ${c.vtx.protocol === 'smartaudio' ? 'SmartAudio' : 'Tramp'} but no UART is assigned`, 'Pit mode and power changes will not reach the VTX.', assignUart(c.vtx.protocol === 'smartaudio' ? 'vtx_smartaudio' : 'vtx_tramp', c.vtx.protocol === 'smartaudio' ? 4800 : 9600));
  }
  if (c.osd.enabled && c.osd.mode === 'digital' && !has('displayport')) add('error', 'osd', 'osd-dp', 'Digital OSD needs a DisplayPort UART', '', assignUart('displayport', 115200));
  if (c.osd.switching.source === 'switch' && !has('mavlink')) add('warn', 'osd', 'osd-sw', 'OSD profiles follow a switch, but switches need a MAVLink radio (ExpressLRS in MAVLink mode)');
  for (const [i, p] of c.osd.profiles.entries()) if (c.osd.enabled && !(p.layouts[c.osd.mode] || []).length) add('info', 'osd', `osd-empty-${i}`, `OSD profile "${p.name}" is empty in ${c.osd.mode} mode`);

  // ---- camera
  const rc = c.recording;
  if (rc.method === 'rail' && !c.power.rails.some((r) => r.enabled && r.id === rc.railId)) add('error', 'camera', 'rec-rail', 'Camera rail is missing or disabled');
  if (rc.method === 'runcam' && !has('runcam')) add('error', 'camera', 'rec-runcam', 'RunCam control needs a UART', '', assignUart('runcam', 115200));
  if (!rc.timeout.enabled) add('info', 'camera', 'rec-timeout', 'Recording timeout is off', 'A lost rocket will record until the card or battery runs out.');

  // ---- sensors
  if (!has('gps')) add('warn', 'gps', 'no-gps', 'No GPS UART', 'No position, map, pad location or GPS telemetry.', assignUart('gps', 115200));
  if (c.board.sensors.imu.accRange < 16) add('info', 'imu', 'acc-range', 'Accelerometer range is ±8 g', 'Most motors exceed 8 g at ignition, which delays launch detection.');

  // ---- recovery
  const pyro = c.recovery.pyro.filter((p) => p.enabled);
  if (!pyro.length) add('warn', 'recovery', 'no-pyro', 'No deployment channels enabled');
  if (!pyro.some((p) => p.role.startsWith('drogue') || p.role.startsWith('main'))) add('warn', 'recovery', 'no-chute', 'No channel deploys a parachute');
  for (const p of pyro) if (p.event === 'altitude' && p.altitudeM <= 0) add('error', 'recovery', `pyro-alt-${p.id}`, `P${p.id} "${p.name}" fires at 0 m`, 'It would fire on the ground.');
  for (const p of pyro) if (!p.requireArmed) add('warn', 'recovery', `pyro-arm-${p.id}`, `P${p.id} "${p.name}" can fire while disarmed`);
  if (c.recovery.dryRun) add('warn', 'recovery', 'dry-run', 'Pyro dry run is on: no channel will fire', 'Only fly like this with motor ejection as the recovery.', { label: 'Turn off', apply: (fc) => { fc.set('recovery.dryRun', false); return 'Dry run off'; } });
  if (c.recovery.testFireAllowed) add('warn', 'recovery', 'test-fire', 'Bench test firing is enabled', 'Turn it off before flying.', { label: 'Turn off', apply: (fc) => { fc.set('recovery.testFireAllowed', false); return 'Test firing disabled'; } });
  if (c.flight.disarmInFlight) add('warn', 'recovery', 'disarm-flight', 'Disarming in flight is allowed', 'A bumped switch could disable deployment.', { label: 'Block it', apply: (fc) => { fc.set('flight.disarmInFlight', false); return 'Disarm in flight blocked'; } });

  // ---- triggers
  const railIds = new Set(c.power.rails.filter((r) => r.enabled).map((r) => r.id));
  const servoIds = new Set(c.servos.outputs.filter((s) => s.enabled).map((s) => s.id));
  for (const t of c.triggers) {
    if (!t.enabled) continue;
    if (!t.actions.length) add('warn', 'programmer', `trig-empty-${t.id}`, `Trigger "${t.name}" has no actions`);
    for (const a of t.actions) {
      if (a.type === 'rail' && !railIds.has(Number(a.params.rail))) add('error', 'programmer', `trig-rail-${t.id}`, `Trigger "${t.name}" uses a missing or disabled rail`);
      if (a.type === 'servo' && !servoIds.has(Number(a.params.servo))) add('error', 'programmer', `trig-servo-${t.id}`, `Trigger "${t.name}" uses a missing or disabled servo`);
      if (a.type === 'osd_profile' && !(Number(a.params.profile) < c.osd.profiles.length)) add('error', 'programmer', `trig-osd-${t.id}`, `Trigger "${t.name}" uses a missing OSD profile`);
      if (a.type === 'buzzer' && !c.beeper.enabled && t.enabled) add('warn', 'programmer', `trig-beep-${t.id}`, `Trigger "${t.name}" uses the beeper, which is disabled`);
      if (a.type === 'gpio' && !c.io.outputs.some((o) => o.enabled && o.id === Number(a.params.output))) add('error', 'programmer', `trig-gpio-${t.id}`, `Program "${t.name}" uses a missing or disabled output`);
      // Built-in LED programs just idle while the strip is off; only your own programs are flagged.
      if (a.type === 'led' && ((!c.leds.enabled && !t.builtin) || (c.leds.enabled && a.params.target !== 'all' && Number(a.params.target) > c.leds.count))) add('warn', 'programmer', `trig-led-${t.id}`, `Program "${t.name}" drives LEDs that are disabled or out of range`);
      if (a.type === 'dvr' && !dv.enabled && !t.builtin) add('info', 'programmer', `trig-dvr-${t.id}`, `Program "${t.name}" controls the DVR, which is disabled`);
      if (!TRIGGER_ACTIONS.some((x) => x.id === a.type)) add('error', 'programmer', `trig-unk-${t.id}`, `Trigger "${t.name}" has an unknown action`);
    }
    if ((t.event.type === 'pin_high' || t.event.type === 'pin_low') && !inputOk(t.event.params.input)) add('error', 'programmer', `trig-in-${t.id}`, `Program "${t.name}" waits on a missing or disabled input`);
    for (const cnd of t.conditions?.all || []) if (cnd.type === 'pin' && !inputOk(cnd.params.input)) add('error', 'programmer', `trig-cin-${t.id}`, `Program "${t.name}" checks a missing or disabled input`);
    if (t.event.type === 'aux' && !has('mavlink') && !t.builtin) add('warn', 'programmer', `trig-aux-${t.id}`, `Program "${t.name}" waits for a switch, but switches need a MAVLink radio`);
  }

  // ---- logging / beeper
  if (!c.blackbox.enabled) add('warn', 'blackbox', 'bb-off', 'Blackbox is off', 'Flights will not be logged.', { label: 'Turn on', apply: (fc) => { fc.set('blackbox.enabled', true); return 'Blackbox enabled'; } });
  else if (c.blackbox.startOn === 'manual') add('info', 'blackbox', 'bb-manual', 'Logging only starts manually');

  const order = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
