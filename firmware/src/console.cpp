#include "console.h"
#include "state.h"
#include "flashlog.h"
#include "logrec.h"
#include "imu.h"
#include "baro.h"
#include "gps.h"
#include "osd.h"
#include "link.h"
#include "prs_board.h"
#include "version.h"
#include "settings.h"
#include "boardcfg.h"
#include "system.h"
#include "config.h"
#include "io_core.h"
#include "msp_host.h"
#include <string.h>

using namespace proto;

static char s_line[64];
static Print* s_out = &Serial;          // where command output goes (USB, or a CLI capture buffer)
static bool s_remote = false;           // running a CLI line from the configurator
#define OUT (*s_out)
static uint8_t s_len = 0;

static void printStatus() {
    const FlightComputer& fc = R.fc;
    uint32_t now = millis();
    OUT.printf("PRS-FC %s  boot #%u  reset=%s  up %lus\r\n", PRS_VERSION, R.bootCount,
                  sys::resetReasonName(R.resetReason), (unsigned long)(now / 1000));
    OUT.printf("state %-8s armed=%d sim=%d warm=%d  loop avg %luus max %luus\r\n", stateName(fc.state()), R.armed,
                  R.sim, R.warmRestart, (unsigned long)R.loopAvgUs, (unsigned long)R.loopMaxUs);
    OUT.printf("CPU  load %u%%  main loop %lu passes/s  flight control %lu Hz\r\n", R.cpuPct, (unsigned long)R.loopHz,
               (unsigned long)R.imuHz);
    OUT.printf("IMU  %-9s ok=%d err=%lu  acc %.2f %.2f %.2f m/s2  axial %.2fg tilt %.1f\r\n", imu::typeName(),
                  R.imuOk, (unsigned long)imu::errors(), fc.lastAcc[0], fc.lastAcc[1], fc.lastAcc[2], fc.axialG(),
                  fc.tiltDeg());
    OUT.printf("BARO id=%02X coefsrc=%02X  ", baro::productId(), baro::coefSrc());
    OUT.printf("BARO DPS310    ok=%d err=%lu  %.1f Pa %.2f C  P0 %.1f  alt %.2f m  vel %.2f m/s\r\n", R.baroOk,
                  (unsigned long)baro::errors(), fc.pressurePa(), fc.baroTempC(), fc.groundPa(), fc.altM(),
                  fc.velMs());
    OUT.printf("     baro temp comp %.2f Pa/degC (learned on the pad)\r\n", fc.tempCoef());
    OUT.printf("GPS  %-12s present=%d fix=%d sats=%u  %.7f %.7f  alt %.1f m hdop %.1f\r\n", gps::statusText(),
                  R.gps.present, R.gps.fix, R.gps.sats, R.gps.latE7 * 1e-7, R.gps.lonE7 * 1e-7,
                  R.gps.altMslCm * 0.01f, R.gps.hdopX10 * 0.1f);
    OUT.printf("PAD  set=%d  dist %.0f m  bearing %.0f\r\n", R.padPosSet, R.padDistM, R.padBearingDeg);
    OUT.printf("BATT %.2f V  %uS  %.2f A  %.0f mAh  low=%d\r\n", R.power.vbat, R.power.cells, R.power.current,
                  R.power.mah, R.power.low);
    OUT.printf("LINK mode=%s baud %lu  rx raw %lu B  good frames %lu\r\n",
                  link::mode() == LINK_MODE_MAVLINK ? "MAVLINK" : "LORA", (unsigned long)link::baud(),
                  (unsigned long)link::rawRxBytes(), (unsigned long)link::goodFrames());
    OUT.printf("     last frame %ld ms ago  LQ %u RSSI %d  tx %lu B  crc err %lu\r\n",
                  R.link.lastFrameMs ? (long)(now - R.link.lastFrameMs) : -1L, R.link.lq, R.link.rssiDbm,
                  (unsigned long)R.link.txBytes, (unsigned long)R.link.crcErrors);
    if (link::mode() == LINK_MODE_LORA)
        OUT.printf("     LoRa radio %s  budget %lu B/s\r\n",
                   R.link.lastRadioMs && now - R.link.lastRadioMs < 2000 ? "OK" : "NOT HEARD (check wiring / Heltec firmware)",
                   (unsigned long)link::rate());
    else
        OUT.printf("     radio status %s  budget %lu B/s  RC %s\r\n",
                   R.link.lastRadioMs && now - R.link.lastRadioMs < 3000 ? "OK" : "none (radio sends no RADIO_STATUS)",
                   (unsigned long)link::rate(), R.link.lastRcMs && now - R.link.lastRcMs < 2000 ? "OK" : "none");
    OUT.printf("     uplink RSSI %4d dBm  SNR %3d   downlink RSSI %4d dBm\r\n", R.link.rssiDbm, R.link.snr, R.link.downRssiDbm);
    if (settings::needsReboot()) OUT.print("     settings changed: reboot to apply the UART / link changes\r\n");
    OUT.printf("OSD  air unit linked=%d\r\n", osd::linked());
    OUT.printf("LOG  ok=%d jedec %06lX  %lu/%lu records (%u%%)  queued %lu dropped %lu erasing=%d\r\n",
                  flashlog::ok(), (unsigned long)flashlog::jedecId(), (unsigned long)flashlog::usedRecords(),
                  (unsigned long)flashlog::capacityRecords(), flashlog::usedPercent(),
                  (unsigned long)flashlog::queued(), (unsigned long)flashlog::droppedRecords(), flashlog::erasing());
    OUT.printf("MAX  alt %.1f m  vel %.1f m/s  acc %.1f g  apogee T+%.1fs\r\n", fc.maxAltM(), fc.maxVelMs(),
                  fc.maxAccG(), fc.apogeeTimeMs() * 0.001f);
}

// CSV dump of the whole log. Lines:  S,... samples   E,... events   B,... boots
static void dump() {
    flashlog::waitIdle(3000);
    uint32_t n = flashlog::usedRecords();
    Serial.printf("#BEGIN records=%lu\r\n", (unsigned long)n);
    Serial.print("#S,idx,t_ms,state,flags,alt_m,vel_ms,pressure_pa,baro_temp_c,ax_g,ay_g,az_g,gx_dps,gy_dps,gz_dps,"
                 "qw,qx,qy,qz,lat,lon,gps_alt_m,sats,fix,vbat_v,current_a,tilt_deg,rssi_dbm,lq\r\n");
    Serial.print("#E,idx,t_ms,code,severity,state,value,text\r\n");
    Serial.print("#B,idx,t_ms,fw,reset_reason,boot_count,imu_type,baro_ok,ground_pa,note\r\n");
    uint8_t r[64];
    uint32_t bad = 0;
    for (uint32_t i = 0; i < n; i++) {
        if ((i & 63) == 0) sys::watchdogKick();
        if (!flashlog::readRecord(i, r)) break;
        if (!logrec::valid(r)) { bad++; continue; }
        if (r[0] == logrec::T_SAMPLE) {
            logrec::Sample s;
            logrec::decodeSample(r, s);
            Serial.printf("S,%lu,%lu,%u,%u,%.2f,%.1f,%lu,%.2f,%.3f,%.3f,%.3f,%.1f,%.1f,%.1f,%.4f,%.4f,%.4f,%.4f,"
                          "%.7f,%.7f,%d,%u,%u,%.3f,%.2f,%.2f,%d,%u\r\n",
                          (unsigned long)i, (unsigned long)s.t_ms, s.state, s.flags, s.alt_cm * 0.01f,
                          s.vel_dms * 0.1f, (unsigned long)s.pressure_pa, s.baro_temp_cdeg * 0.01f,
                          s.acc_mg[0] * 0.001f, s.acc_mg[1] * 0.001f, s.acc_mg[2] * 0.001f, s.gyro_ddps[0] * 0.1f,
                          s.gyro_ddps[1] * 0.1f, s.gyro_ddps[2] * 0.1f, s.quat[0] * 1e-4f, s.quat[1] * 1e-4f,
                          s.quat[2] * 1e-4f, s.quat[3] * 1e-4f, s.lat_e7 * 1e-7, s.lon_e7 * 1e-7, s.gps_alt_m,
                          s.sats, s.fix_type, s.vbat_mv * 0.001f, s.current_ca * 0.01f, s.tilt_cdeg * 0.01f,
                          s.rssi_dbm, s.lq);
        } else if (r[0] == logrec::T_EVENT) {
            logrec::Event e;
            logrec::decodeEvent(r, e);
            for (char* p = e.text; *p; p++) if (*p == ',') *p = ';';
            Serial.printf("E,%lu,%lu,%u,%u,%u,%ld,%s\r\n", (unsigned long)i, (unsigned long)e.t_ms, e.code,
                          e.severity, e.state, (long)e.value, e.text);
        } else if (r[0] == logrec::T_SESSION) {
            logrec::Session s;
            logrec::decodeSession(r, s);
            Serial.printf("B,%lu,%lu,%u,%u,%u,%u,%u,%lu,%s\r\n", (unsigned long)i, (unsigned long)s.t_ms,
                          s.fw_version, s.reset_reason, s.boot_count, s.imu_type, s.baro_ok,
                          (unsigned long)s.ground_pa, s.note);
        }
    }
    Serial.printf("#END bad=%lu\r\n", (unsigned long)bad);
}

static void help() {
    OUT.print(
        "Commands:\r\n"
        "  status            full system status\r\n"
        "  version           firmware version and board\r\n"
        "  osd [options on|off|res N]  air unit link diagnostics / DisplayPort tweaks\r\n"
        "  probe             IMU SPI diagnostic (chip ID registers)\r\n"
        "  pins              check the receiver and OSD UART pins are on their UARTs\r\n"
        "  tlmrate N         telemetry budget in bytes/s until reboot (default from config.h)\r\n"
        "  linkbaud N        change the receiver UART baud until reboot (420000 CRSF / 460800 Airport)\r\n"
        "  dump              print the flight log as CSV (use ground/download_log.py)\r\n"
        "  erase YES         erase the flight log (pad/landed only)\r\n"
        "  arm / disarm      launch-ready flag (drives DJI auto-record + beeps)\r\n"
        "  zero              re-zero altitude (pad only)\r\n"
        "  findme on|off     recovery buzzer\r\n"
        "  sim               run a simulated flight (bench test, data flagged SIM)\r\n"
        "  log on|off        force high-rate logging\r\n"
        "  rec [on|off]      recording on/off/toggle (DVR + Programmer)\r\n"
        "  reboot            restart\r\n"
        "  dfu               reboot into the USB bootloader for flashing\r\n");
}

static void exec(char* l) {
    if (!strcmp(l, "rec") || !strncmp(l, "rec ", 4)) {      // recording (drives the DVR via the Programmer)
        const char* a = l[3] ? l + 4 : "";
        bool on = !strcmp(a, "on") ? true : !strcmp(a, "off") ? false : !io::recording();
        io::setRecording(on);
        OUT.printf("recording %s\r\n", on ? "ON" : "OFF");
        return;
    }
    while (*l == ' ') l++;
    char* arg = strchr(l, ' ');
    if (arg) { *arg++ = 0; while (*arg == ' ') arg++; } else arg = (char*)"";
    CommandMsg c{0, 0, 0, 0};
    if (!strcmp(l, "help") || !strcmp(l, "?")) help();
    else if (!strcmp(l, "status") || !strcmp(l, "s")) printStatus();
    else if (!strcmp(l, "osd")) osd::command(arg, OUT);
    else if (!strcmp(l, "version")) OUT.printf("PRS-FC %s, " BOARD_LABEL " (" BOARD_MCU "), built %s %s\r\n", PRS_VERSION, __DATE__, __TIME__);
    else if (!strcmp(l, "dump")) {
        if (s_remote) OUT.print("dump prints CSV straight to USB; use the Logs tab (or tools/ground/download_log.py) instead\r\n");
        else dump();
    }
    else if (!strcmp(l, "probe")) imu::probe(OUT);
    else if (!strcmp(l, "tlmrate")) {
        long b = atol(arg);
        if (b >= 10 && b <= 5000) { link::setRate(b); OUT.printf("telemetry budget now %ld B/s (until reboot)\r\n", b); }
        else OUT.printf("telemetry budget is %lu B/s. usage: tlmrate 50..5000\r\n", (unsigned long)link::rate());
    }
    else if (!strcmp(l, "pins")) {
        // Actual hardware configuration of the receiver and OSD UART pins
        // (all of USART1/2/3 and UART7 sit on AF7 on the H743).
        const char* modes[] = {"INPUT", "OUTPUT", "ALT-FUNC", "ANALOG"};
        struct PinMapUart { GPIO_TypeDef* port; char name; int tx, rx; };
        auto mapFor = [](int uart) -> PinMapUart {
            switch (uart) {
                case 7: return {GPIOE, 'E', 8, 7};
                case 3: return {GPIOB, 'B', 10, 11};
                case 2: return {GPIOA, 'A', 2, 3};
                default: return {GPIOA, 'A', 9, 10};
            }
        };
        auto check = [&](const char* who, int uart) {
            if (!uart) return;
            PinMapUart m = mapFor(uart);
            int pins[2] = {m.tx, m.rx};
            for (int i = 0; i < 2; i++) {
                int pin = pins[i];
                uint32_t mode = (m.port->MODER >> (pin * 2)) & 3;
                uint32_t af = (m.port->AFR[pin >> 3] >> ((pin & 7) * 4)) & 0xF;
                OUT.printf("P%c%d (%s %s): mode %s  AF%lu  %s\r\n", m.name, pin, i == 0 ? "TX ->" : "RX <-", who,
                           modes[mode], (unsigned long)af, (mode == 2 && af == 7) ? "OK" : "WRONG - not on the UART!");
            }
        };
        const Settings& cfg = settings::boot();
        const BoardUart* ou = boardUart(cfg.osdUart);
        OUT.printf("%s on %s,  OSD on %s\r\n", link::modeName(), link::pads(), ou ? ou->pads : "none");
        check("radio", cfg.linkUart);
        check("air unit", cfg.osdUart);
        check("SmartAudio", cfg.vtxUart);
    }
    else if (!strcmp(l, "linkbaud")) {
        long b = atol(arg);
        if (b >= 9600 && b <= 2000000) { link::setBaud(b); OUT.printf("link baud now %ld (until reboot)\r\n", b); }
        else OUT.printf("link baud is %lu. usage: linkbaud 57600|230400|460800\r\n", (unsigned long)link::baud());
    }
    else if (!strcmp(l, "erase")) {
        if (strcmp(arg, "YES")) { OUT.print("type: erase YES\r\n"); return; }
        c.cmd = CMD_ERASE_LOG; c.key = DANGER_KEY; runCommand(c, "USB");
    }
    else if (!strcmp(l, "arm")) { c.cmd = CMD_ARM; c.arg = 1; runCommand(c, "USB"); }
    else if (!strcmp(l, "disarm")) { c.cmd = CMD_ARM; c.arg = 0; runCommand(c, "USB"); }
    else if (!strcmp(l, "zero")) { c.cmd = CMD_ZERO_BARO; runCommand(c, "USB"); }
    else if (!strcmp(l, "findme")) { c.cmd = CMD_FINDME; c.arg = !strcmp(arg, "off") ? 0 : 1; runCommand(c, "USB"); }
    else if (!strcmp(l, "sim")) { c.cmd = CMD_SIM_START; c.key = DANGER_KEY; runCommand(c, "USB"); }
    else if (!strcmp(l, "log")) { c.cmd = !strcmp(arg, "off") ? CMD_LOG_STOP : CMD_LOG_START; runCommand(c, "USB"); }
    else if (!strcmp(l, "reboot")) { c.cmd = CMD_REBOOT; c.key = DANGER_KEY; runCommand(c, "USB"); }
    else if (!strcmp(l, "dfu")) {
        if (R.fc.inFlight()) { OUT.print("refused: in flight\r\n"); return; }
        OUT.print("rebooting to DFU...\r\n");
        if (!s_remote) Serial.flush();
        flashlog::waitIdle(2000);
        sys::rebootToDfu();
    }
    else if (*l) OUT.printf("unknown '%s' (try help)\r\n", l);
}

namespace console {

void execLine(const char* line, Print& out) {
    char buf[sizeof(s_line)];
    strncpy(buf, line, sizeof buf - 1);
    buf[sizeof buf - 1] = 0;
    for (char* p = buf; *p; p++) if (*p == '\r' || *p == '\n') *p = 0;
    Print* prev = s_out;
    s_out = &out;
    s_remote = true;
    exec(buf);
    s_remote = false;
    s_out = prev;
}

void poll() {
    int budget = 256;
    while (Serial.available() && budget--) {
        uint8_t ch = Serial.read();
        // MSP v2 frames from the web configurator share the port with the
        // text console. A console line never starts with '$'.
        if (msphost::feed(ch, s_len == 0)) continue;
        if (ch == '\r' || ch == '\n') {
            s_line[s_len] = 0;
            if (s_len) exec(s_line);
            s_len = 0;
        } else if (s_len < sizeof(s_line) - 1) {
            s_line[s_len++] = ch;
        }
    }
    msphost::poll();
}

}  // namespace console
