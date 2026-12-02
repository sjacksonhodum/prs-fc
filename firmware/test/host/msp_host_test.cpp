// Host harness for src/msp_host.cpp: the real MSP server compiled on the PC
// against stubbed drivers. Sends a scripted set of configurator requests and
// prints every reply as "<label> <hex>" for check_msp.mjs, which decodes them
// with the web configurator's own parsers.
#include <Arduino.h>
#include "state.h"
#include "system.h"
#include "imu.h"
#include "gps.h"
#include "link.h"
#include "flashlog.h"
#include "logger.h"
#include "logrec.h"
#include "console.h"
#include "pdb.h"
#include "osd_screens.h"
#include "osd_layout.h"
#include "json_util.h"
#include "io_core.h"
#include "msp_host.h"

FakeSerial Serial;
Rocket R;
static uint32_t s_now = 100000;
uint32_t millis() { return s_now; }
uint32_t micros() { return s_now * 1000; }

// ---- driver stubs
namespace imu { const char* typeName() { return "MPU6000"; } }
namespace gps { const char* statusText() { return "UBX 115200"; } }
GPIO_TypeDef g_gpioB, g_gpioC, g_gpioE;
namespace sys { void watchdogKick() {} }
// in-memory settings store for src/pdb.cpp
namespace store {
static std::string s_blob;
size_t load(uint32_t, void* out, size_t cap) { size_t n = std::min(cap, s_blob.size()); memcpy(out, s_blob.data(), n); return n; }
bool save(uint32_t, const void* d, size_t n) { s_blob.assign((const char*)d, n); return true; }
}
// OSD settings stub (osd.cpp needs the UART + SPI hardware)
namespace osd {
static bool s_analog = false; static uint8_t s_sys = 0; static int s_fontWrites = 0;
bool analogMode() { return s_analog; }
uint8_t analogSystem() { return s_sys; }
bool metric() { return true; }
bool analogPresent() { return true; }
bool applyJson(const char* js) {
  char v[16];
  if (jsonStr(js, "mode", v, sizeof v)) s_analog = !strcmp(v, "analog");
  if (jsonStr(js, "analogSystem", v, sizeof v)) s_sys = !strcmp(v, "PAL") ? 1 : !strcmp(v, "NTSC") ? 2 : 0;
  char err[80];
  osd_screens::applyJson(js, err, sizeof err);        // the real profile parser
  return true;
}
bool save() { return true; }
bool writeFontChar(uint8_t, const uint8_t*) { s_fontWrites++; return true; }
}
namespace link {
// Radio passthrough stub: an echoing radio that answers "# OK <what it got>"
static std::string s_ptSent;
size_t passthrough(const uint8_t* in, size_t n, uint8_t* out, size_t cap) {
    s_ptSent.assign((const char*)in, n);
    std::string r = n ? "# OK " + s_ptSent : "";
    size_t k = r.size() < cap ? r.size() : cap;
    memcpy(out, r.data(), k);
    return k;
}
bool passthroughActive() { return !s_ptSent.empty(); }
static bool s_bridgeOn = false;
void bridgeBegin() { s_bridgeOn = true; }
bool bridging() { return s_bridgeOn; }
void bridgePoll() {}
uint32_t rate() { return 140; }
uint32_t goodFrames() { return 1234; }
int frameKinds() { return 2; }
bool frameStat(int i, FrameInfo& out) {
    static const uint8_t baro[] = {0xc8, 0x04, 0x09, 0x27, 0x15, 0x00};
    if (i != 1) return false;
    out = FrameInfo{"baro", 42, 1.5f, 120, baro, sizeof baro};
    return true;
}
}
uint16_t Rocket::flags() const { return armed ? proto::F_ARMED : 0; }
namespace flashlog {
uint8_t usedPercent() { return 9; }
uint32_t usedRecords() { return 3; }
uint32_t queued() { return 0; }
uint32_t capacityRecords() { return 16u * 1024 * 1024 / 64; }
bool full() { return false; }
bool erasing() { return false; }
bool readRecord(uint32_t i, uint8_t out[64]) {
    if (i >= 3) return false;
    logrec::Sample s{};
    s.t_ms = 1000 + i * 10;
    s.state = 2;
    s.alt_cm = (int32_t)i * 100;
    logrec::encodeSample(s, (uint8_t)i, out);
    return true;
}
void waitIdle(uint32_t) {}
}
namespace logger { bool active() { return true; } }
namespace sys {
uint32_t uniqueId() { return 0x12345678; }
const char* resetReasonName(uint8_t) { return "POWER_ON"; }
void reboot() {}
void rebootToDfu() {}
}
namespace console {
void execLine(const char* line, Print& out) { out.printf("PRS-FC console got '%s'\r\n", line); }
}
namespace io {
bool recording() { return false; }
uint32_t recElapsedMs() { return 0; }
uint8_t inputMask() { return 1; }
uint8_t outputMask() { return 0; }
uint8_t dvrBits() { return 0; }
uint32_t inputEdges(uint8_t id) { return id == 1 ? 4 : 0; }
bool command(const char* cmd, const char*, bool& ok, char* msg, size_t cap) {
    if (strcmp(cmd, "gpio")) return false;
    ok = false;
    snprintf(msg, cap, "Output 1 is not enabled");
    return true;
}
}
static int s_lastCmd = -1;
bool runCommand(const proto::CommandMsg& c, const char*) { s_lastCmd = c.cmd; return c.cmd == proto::CMD_ARM; }

// ---- request driver
static uint8_t crc8(uint8_t crc, uint8_t b) {
    crc ^= b;
    for (int i = 0; i < 8; i++) crc = (crc & 0x80) ? (uint8_t)((crc << 1) ^ 0xD5) : (uint8_t)(crc << 1);
    return crc;
}

static void send(const char* label, uint16_t cmd, const uint8_t* p, size_t n) {
    uint8_t h[8] = {'$', 'X', '<', 0, (uint8_t)cmd, (uint8_t)(cmd >> 8), (uint8_t)n, (uint8_t)(n >> 8)};
    uint8_t c = 0;
    for (int i = 3; i < 8; i++) c = crc8(c, h[i]);
    for (size_t i = 0; i < n; i++) c = crc8(c, p[i]);
    Serial.out.clear();
    for (uint8_t b : h) msphost::feed(b, true);
    for (size_t i = 0; i < n; i++) msphost::feed(p[i], true);
    msphost::feed(c, true);
    printf("%s ", label);
    for (unsigned char ch : Serial.out) printf("%02x", ch);
    printf("\n");
}
static void sendText(const char* label, uint16_t cmd, const char* s) { send(label, cmd, (const uint8_t*)s, strlen(s)); }

int main() {
    // A board sitting on the pad with a GPS fix and a live ELRS link.
    R.imuOk = R.baroOk = R.flashOk = true;
    R.gps.present = R.gps.fix = true;
    R.gps.fixType = 3;
    R.gps.sats = 11;
    R.gps.latE7 = 375551234;
    R.gps.lonE7 = -1221234567;
    R.padPosSet = true;
    R.padLatE7 = R.gps.latE7;
    R.padLonE7 = R.gps.lonE7;
    R.power.vbat = 16.4f;
    R.power.cells = 4;
    R.link.lastFrameMs = s_now - 100;
    R.link.lq = 100;
    R.link.rssiDbm = -40;
    R.loopAvgUs = 250;
    R.cpuPct = 23;
    R.imuHz = 500;

    pdb::earlyInit();
    pdb::begin();
    printf("pdb_boot %d %u\n", (int)g_gpioB.odr, (unsigned)pdb::mask());   // CH1 (PB1) on at power-up, nothing else
    sendText("info", 0x5001, "");
    sendText("config", 0x5010, "");
    sendText("config_receiver", 0x5010, "receiver");
    sendText("telemetry", 0x5002, "");
    sendText("status", 0x5005, "");
    sendText("downlink", 0x5006, "");
    sendText("loglist", 0x5030, "");
    uint8_t rd[8] = {1, 0, 0, 0, 0, 0, 0, 1};   // id 1, offset 0, len 256
    send("logread", 0x5031, rd, sizeof rd);
    // Same read with a USB queue of only 64 B that drops overflow: must still arrive whole
    Serial.strict = true;
    Serial.room = 64;
    send("logread_tight", 0x5031, rd, sizeof rd);
    Serial.strict = false;
    Serial.room = 127;
    sendText("cmd_arm", 0x5020, "{\"cmd\":\"arm\"}");
    printf("ran_cmd %d\n", s_lastCmd);
    sendText("cmd_findme", 0x5020, "{\"cmd\":\"buzzer\",\"pattern\":\"beacon\"}");
    printf("ran_cmd %d\n", s_lastCmd);
    sendText("cmd_gpio", 0x5020, "{\"cmd\":\"gpio\",\"id\":1,\"state\":\"on\"}");
    sendText("cmd_vtx", 0x5020, "{\"cmd\":\"vtx\",\"mode\":\"pit\"}");
    sendText("config_set", 0x5011, "{\"section\":\"board\",\"data\":{}}");
    sendText("cli", 0x5040, "version");
    sendText("radio_pt", 0x5070, "@PRS CFG?\n");
    sendText("cfg_set_power", 0x5011, "{\"section\":\"power\",\"data\":{\"cells\":4,\"rails\":[{\"id\":2,\"name\":\"Nose cam \\\"A\\\"\",\"short\":\"NCAMX\",\"boot\":\"off\",\"record\":true,\"pin\":\"PA0\"},{\"id\":1,\"name\":\"VTX\",\"boot\":\"on\",\"record\":false}]}}");
    sendText("cfg_save", 0x5012, "");
    pdb::begin();                                       // as after a reboot: reloads what was saved
    sendText("config_power", 0x5010, "power");
    sendText("cmd_rail", 0x5020, "{\"cmd\":\"rail\",\"rail\":4,\"state\":\"on\"}");
    printf("ran_cmd %d\n", s_lastCmd);
    sendText("cfg_set_other", 0x5011, "{\"section\":\"flight\",\"data\":{}}");
    sendText("cfg_set_osd", 0x5011, "{\"section\":\"osd\",\"data\":{\"mode\":\"analog\",\"analogSystem\":\"NTSC\",\"units\":\"metric\"}}");
    sendText("config_osd", 0x5010, "osd");
    // OSD profiles from the configurator: Pad / Flight / Recovery, switched by phase
    sendText("cfg_set_profiles", 0x5011, "{\"section\":\"osd\",\"data\":{\"mode\":\"digital\",\"switching\":{\"source\":\"phase\",\"fixed\":1,\"channel\":10,\"phase\":{\"SAFE\":0,\"PAD\":0,\"BOOST\":1,\"COAST\":1,\"APOGEE\":1,\"DROGUE\":2,\"MAIN\":2,\"LANDED\":2}},\"profiles\":["
        "{\"name\":\"Pad\",\"preset\":\"pad\",\"layouts\":{\"analog\":[{\"id\":\"armed\",\"x\":12,\"y\":6}],\"digital\":[{\"id\":\"armed\",\"x\":24,\"y\":8},{\"id\":\"rails\",\"x\":2,\"y\":2},{\"id\":\"nonsense\",\"x\":1,\"y\":1}]}},"
        "{\"name\":\"Flight\",\"layouts\":{\"analog\":[],\"digital\":[{\"id\":\"alt\",\"x\":2,\"y\":9}]}},"
        "{\"name\":\"Recovery\",\"layouts\":{\"analog\":[],\"digital\":[{\"id\":\"gps_lat\",\"x\":2,\"y\":17},{\"id\":\"rec\",\"x\":40,\"y\":1},{\"id\":\"pad_dir\",\"x\":20,\"y\":10},{\"id\":\"apogee\",\"x\":15,\"y\":2}]}}]}}");
    sendText("config_osd2", 0x5010, "osd");
    {
      OsdCanvas c;
      c.setSize(53, 20);
      osd_screens::render(c, false);                      // calibrating -> SAFE -> profile 1 (Pad)
      printf("osd_pad_row8 [%s]\n", c.row(8));
      printf("osd_pad_row2 [%s]\n", c.row(2));
      osd_screens::setOverride(2);                        // "Show on FC": Recovery
      osd_screens::render(c, false);
      printf("osd_rec_row1 [%s]\n", c.row(1));
      printf("osd_rec_row10 [%s]\n", c.row(10));
      printf("osd_rec_row2 [%s]\n", c.row(2));
    }
    sendText("status_osd", 0x5005, "");
    sendText("cmd_osd_auto", 0x5020, "{\"cmd\":\"osd_profile\",\"profile\":null}");
    uint8_t glyph[55] = {0x41};
    send("font_write", 0x5060, glyph, sizeof glyph);
    send("font_short", 0x5060, glyph, 10);
    sendText("unknown", 0x5fff, "");
    uint8_t hz[2] = {30, 0};
    send("stream_set", 0x5003, hz, 2);
    Serial.out.clear();
    s_now += 40;
    msphost::poll();
    msphost::pushEvent(proto::EV_APOGEE, proto::SEV_INFO, "APOGEE 512M \"quoted\"");
    printf("stream ");
    for (unsigned char ch : Serial.out) printf("%02x", ch);
    printf("\n");
    // A corrupted frame (bad CRC) gets no reply.
    Serial.out.clear();
    const uint8_t bad[] = {'$', 'X', '<', 0, 0x01, 0x50, 0, 0, 0x00};
    for (uint8_t b : bad) msphost::feed(b, true);
    printf("badcrc %zu\n", Serial.out.size());
    return 0;
}
