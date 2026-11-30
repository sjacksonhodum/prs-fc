// PRS LoRa — rocket radio.
//
// Sits between the flight computer's link UART and the SX1262:
//   FC -> radio : CRSF frames (fast / status / event telemetry). Queued and
//                 packed into LoRa packets as fast as the air time allows.
//   radio -> FC : whatever the ground sends (command frames), byte for byte,
//                 plus a RadioStatus frame 4x a second that tells the FC how
//                 many bytes/s to send and how well the ground is heard.
// After every second packet (every packet for 3 s after the ground spoke)
// the radio listens for a short window, which is when the ground transmits.
// No flight logic runs here: if this board resets, the FC flies on.
//
// FC passthrough: on the bench the configurator can reach this board through
// the FC's USB (MSP RADIO_PT). Those arrive on the FC UART as text lines
// starting with "@PRS " (settings, firmware update; common/console.h), and
// the replies go back the same way.
#include <Arduino.h>
#include "common/board.h"
#include "common/settings.h"
#include "common/radio.h"
#include "common/view.h"
#include "common/console.h"
#include "crsf.h"
#include "rocket_proto.h"

static HardwareSerial& FC = Serial1;
static crsf::Parser fcParser;
static RocketView view;

// ---- outgoing frame queue
struct QFrame { uint8_t len; bool event; uint8_t data[crsf::MAX_FRAME]; };
static constexpr int QN = 32;
static QFrame q[QN];
static int qHead = 0, qCount = 0;
static uint32_t qOldestMs = 0;
static size_t qBytes = 0;
static uint32_t dropped = 0;

static void qPush(const uint8_t* f, size_t n, bool event) {
    if (qCount == QN) {
        // full: drop the oldest telemetry frame (keep events)
        int victim = -1;
        for (int i = 0; i < qCount; i++) {
            int k = (qHead + i) % QN;
            if (!q[k].event) { victim = i; break; }
        }
        if (victim < 0) victim = 0;
        for (int i = victim; i > 0; i--) q[(qHead + i) % QN] = q[(qHead + i - 1) % QN];
        qBytes -= q[qHead].len;
        qHead = (qHead + 1) % QN;
        qCount--;
        dropped++;
    }
    if (qCount == 0) qOldestMs = millis();
    QFrame& e = q[(qHead + qCount) % QN];
    e.len = (uint8_t)n;
    e.event = event;
    memcpy(e.data, f, n);
    qCount++;
    qBytes += n;
}

// ---- radio state
enum class RS { IDLE, TX, WINDOW };
static RS rs = RS::IDLE;
static uint8_t txBuf[air::MAX_PACKET];
static uint8_t rxBuf[256];
static uint8_t txSeq = 0;
static uint32_t txPackets = 0, txBytesTotal = 0, txStartMs = 0, lastTxMs = 0, txTimeouts = 0;
static uint32_t windowEndMs = 0, fastWindowsUntil = 0;
static bool txWindow = false;

// ground as heard by us
static uint32_t upTimes[16];
static int upIdx = 0;
static uint32_t upPackets = 0, lastUpMs = 0;
static float upRssi = 0, upSnr = 0;

// FC link stats
static uint32_t fcFrames = 0, lastFcMs = 0, fcBytesSec = 0, fcBytesAcc = 0, fcRateMs = 0;
static uint32_t txRatePk = 0, txRateAcc = 0;

static uint8_t upLq() {
    uint32_t now = millis();
    int n = 0;
    for (uint32_t t : upTimes) if (t && now - t < 10000) n++;
    return (uint8_t)min(100, n * 10);   // ground sends >= 1 packet per second
}

static uint16_t budgetBps() {
    if (!prsradio::ok()) return 0;
    // Full packets back to back, with a listen window after every second one.
    float tPacket = prsradio::airtimeUs(air::MAX_PACKET) / 1000.0f + prsradio::windowMs() / 2.0f + 4;
    float cap = (air::MAX_PACKET - air::HDR) * 1000.0f / tPacket;
    return (uint16_t)(cap * 0.8f);
}

static void sendRadioStatus() {
    proto::RadioStatus r{};
    r.budget_bps = budgetBps();
    uint8_t lq = upLq();
    r.up_lq = lq;
    r.gnd_rssi_dbm = lq ? (int8_t)constrain((int)upRssi, -128, 0) : 0;
    r.gnd_snr_db = lq ? (int8_t)constrain((int)upSnr, -30, 30) : 0;
    r.flags = prsradio::ok() ? 1 : 0;
    uint8_t pl[16];
    size_t pn = proto::encodeRadio(r, pl, sizeof pl);
    crsf::FrameBuilder b;
    b.begin(crsf::T_CUSTOM);
    b.bytes(pl, pn);
    size_t n = b.finish();
    if (n && FC.availableForWrite() >= (int)n) FC.write(b.data(), n);
}

static void startTx() {
    uint32_t now = millis();
    txWindow = (txPackets % 2 == 0) || now < fastWindowsUntil;
    size_t n = 0;
    txBuf[n++] = S.net;
    txBuf[n++] = air::flags(txWindow ? air::F_WINDOW : 0);
    txBuf[n++] = txSeq++;
    while (qCount && n + q[qHead].len <= air::MAX_PACKET) {
        memcpy(txBuf + n, q[qHead].data, q[qHead].len);
        n += q[qHead].len;
        qBytes -= q[qHead].len;
        qHead = (qHead + 1) % QN;
        qCount--;
    }
    if (qCount) qOldestMs = now;
    prsradio::irq = false;
    int st = radio.startTransmit(txBuf, n);
    if (st != RADIOLIB_ERR_NONE) { rs = RS::IDLE; return; }
    rs = RS::TX;
    txStartMs = now;
    lastTxMs = now;
    txPackets++;
    txRateAcc++;
    txBytesTotal += n;
    digitalWrite(PIN_LED, HIGH);
}

static void handleUplink() {
    size_t len = radio.getPacketLength();
    if (len > sizeof rxBuf) len = sizeof rxBuf;
    int st = radio.readData(rxBuf, len);
    if (st != RADIOLIB_ERR_NONE || len < air::HDR) return;
    if (rxBuf[0] != S.net || !air::versionOk(rxBuf[1]) || !(rxBuf[1] & air::F_UPLINK)) return;
    uint32_t now = millis();
    upRssi = radio.getRSSI();
    upSnr = radio.getSNR();
    upTimes[upIdx++ % 16] = now;
    upPackets++;
    lastUpMs = now;
    if (len > air::HDR) {
        FC.write(rxBuf + air::HDR, len - air::HDR);   // commands, straight to the FC
        fastWindowsUntil = now + 3000;                 // follow-ups (retries, more commands) get through quickly
    }
}

static void radioPoll() {
    uint32_t now = millis();
    if (!prsradio::ok()) return;
    switch (rs) {
    case RS::IDLE: {
        bool full = qBytes >= (air::MAX_PACKET - air::HDR) / 2;
        bool waited = qCount && now - qOldestMs >= 30;
        bool beacon = now - lastTxMs >= 1000;   // keeps the ground's windows coming with no FC data
        if (full || waited || beacon) startTx();
        break;
    }
    case RS::TX:
        if (prsradio::irq) {
            prsradio::irq = false;
            radio.finishTransmit();
            digitalWrite(PIN_LED, LOW);
            if (txWindow) {
                radio.startReceive();
                windowEndMs = millis() + prsradio::windowMs();
                rs = RS::WINDOW;
            } else rs = RS::IDLE;
        } else if (now - txStartMs > prsradio::airtimeUs(air::MAX_PACKET) / 1000 * 2 + 100) {
            txTimeouts++;
            radio.standby();
            digitalWrite(PIN_LED, LOW);
            rs = RS::IDLE;
        }
        break;
    case RS::WINDOW:
        if (prsradio::irq) {
            prsradio::irq = false;
            handleUplink();
            radio.standby();
            rs = RS::IDLE;
        } else if ((int32_t)(now - windowEndMs) > 0) {
            radio.standby();
            prsradio::irq = false;
            rs = RS::IDLE;
        }
        break;
    }
}

static uint32_t ptQuietUntil = 0;     // no RadioStatus frames while a passthrough session talks

static void fcLine(const char* line) {
    bool changed;
    ptQuietUntil = millis() + 5000;
    if (consoleLine(line, FC, changed)) {
        if (changed) {
            rs = RS::IDLE;
            prsradio::begin();
        }
    } else {
        FC.print("# unknown command\n");
    }
}

static void fcPoll() {
    static char line[1200];
    static size_t ln = 0;
    int budget = 1200;
    while (FC.available() && budget--) {
        uint8_t b = FC.read();
        fcBytesAcc++;
        // Passthrough text lines next to the CRSF frames. A line must start
        // with "@PRS " and be printable ASCII, so telemetry bytes that happen
        // to look like '@' never start one.
        static const char PFX[] = "@PRS ";
        if (b == '\n' && ln >= 5) {
            line[ln] = 0;
            ln = 0;
            fcLine(line);
        } else if (b == '\r') {
        } else if (ln < 5 ? b == (uint8_t)PFX[ln] : (b >= 0x20 && b < 0x7f && ln < sizeof line - 1)) {
            line[ln++] = (char)b;
        } else {
            ln = b == '@' ? 1 : 0;
            if (ln) line[0] = '@';
        }
        if (fcParser.feed(b)) {
            fcFrames++;
            lastFcMs = millis();
            uint8_t type = fcParser.type();
            const uint8_t* p = fcParser.payload();
            size_t n = fcParser.payloadLen();
            view.feed(type, p, n);
            bool ev = type == crsf::T_CUSTOM && n && p[0] == proto::SUB_EVENT;
            qPush(fcParser.frame(), fcParser.frameLen(), ev);
        }
    }
}

// ---- USB console
static void usbPoll() {
    static char line[160];
    static size_t n = 0;
    while (Serial.available()) {
        char c = Serial.read();
        if (c == '\r') continue;
        if (c != '\n') { if (n < sizeof line - 1) line[n++] = c; continue; }
        line[n] = 0;
        n = 0;
        bool changed;
        if (consoleLine(line, Serial, changed)) {
            if (changed) {
                rs = RS::IDLE;
                int st = prsradio::begin();
                if (st) Serial.printf("# radio init failed (%d)\n", st);
            }
        } else if (!strcmp(line, "STAT?")) {
            Serial.printf("# rocket tx=%lu q=%d drop=%lu fc=%lu up=%lu up_rssi=%.0f up_snr=%.1f lq=%u budget=%u\n",
                          (unsigned long)txPackets, qCount, (unsigned long)dropped, (unsigned long)fcFrames,
                          (unsigned long)upPackets, upRssi, upSnr, upLq(), budgetBps());
        } else if (line[0]) {
            Serial.print("# commands: CFG?  CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=1  CFG defaults  STAT?\n");
        }
    }
}

// ---- OLED: bench / pad check. Is the FC talking? Is the ground heard?
static void draw() {
    uint32_t now = millis();
    char a[8];
    oled.clearBuffer();
    oled.setFont(u8g2_font_6x10_tf);
    oledText(0, 0, "ROCKET RADIO");
    oledRight(0, "net %u", S.net);
    if (!prsradio::ok()) {
        oledText(0, 2, "RADIO FAULT (%d)", prsradio::lastStatus());
        oledText(0, 3, "check antenna/board");
    } else {
        oledText(0, 1, "%.1f SF%u BW%g %ddBm", S.freqMHz, S.sf, S.bwKHz, S.powerDbm);
    }
    bool fcOk = lastFcMs && now - lastFcMs < 1500;
    // FC diagnosis: frames = all good; bytes but no frames = wrong baud (FC
    // not on the LoRa firmware, LINK_MODE / LORA_BAUD); nothing = wiring.
    if (fcOk) oledText(0, 2, "FC  OK  %lu B/s", (unsigned long)fcBytesSec);
    else if (fcBytesSec) oledText(0, 2, "FC  junk: FC fw/baud?");
    else oledText(0, 2, "FC  silent: wires?");
    oledText(0, 3, "TX  %lu pk/s  q%dB", (unsigned long)txRatePk, (int)qBytes);
    if (upLq()) oledText(0, 4, "GND %ddBm LQ%u%%", (int)upRssi, upLq());
    else oledText(0, 4, "GND not heard%s", lastUpMs ? "" : " yet");
    if (view.haveFast && now - view.fastMs < 3000) {
        bool armed = view.f.flags & proto::F_ARMED;
        oledText(0, 5, "%s%s %.0fm", view.stateName(), armed ? " ARM" : "", view.altM());
        if (view.haveStatus) oledRight(5, "%usat", view.s.sats);
    } else if (view.haveFast) {
        oledText(0, 5, "FC data %s old", ageText(now - view.fastMs, a, sizeof a));
    }
    oled.sendBuffer();
}

void setup() {
    Serial.begin(USB_BAUD);
    pinMode(PIN_LED, OUTPUT);
    FC.setRxBufferSize(2048);
    FC.begin(LINK_BAUD, SERIAL_8N1, PIN_FC_RX, PIN_FC_TX);
    oledBegin();
    settingsLoad();
    int st = prsradio::begin();
    Serial.printf("# PRS-LORA rocket %s radio %s\n", PRS_LORA_FW, st == 0 ? "OK" : "FAILED");
    settingsPrint(Serial);
}

void loop() {
    uint32_t now = millis();
    fcPoll();
    if (otaActive()) {           // firmware update in progress: radio quiet, nothing else
        if (rs != RS::IDLE) { radio.standby(); rs = RS::IDLE; }
        usbPoll();
        return;
    }
    radioPoll();
    usbPoll();

    static uint32_t lastStatusMs = 0;
    if (now - lastStatusMs >= 250 && (int32_t)(now - ptQuietUntil) > 0) { lastStatusMs = now; sendRadioStatus(); }

    if (now - fcRateMs >= 1000) {
        fcRateMs = now;
        fcBytesSec = fcBytesAcc; fcBytesAcc = 0;
        txRatePk = txRateAcc; txRateAcc = 0;
    }
    if (buttonPressed()) oledPower(!oledIsOn());
    static uint32_t lastDrawMs = 0;
    // Drawing blocks for ~15 ms of I2C: only between packets, so a TX-done or
    // a listen window is never late.
    if (oledIsOn() && now - lastDrawMs >= 250 && rs == RS::IDLE) { lastDrawMs = now; draw(); }
}
