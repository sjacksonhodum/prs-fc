// PRS LoRa — ground station radio (USB to the PC).
//
// USB line protocol (docs/GROUND_STATION.md, ground/README.md):
//   radio -> PC   PRS <rssi> <snr> <hex>     one line per packet: the CRSF
//                                            frames the FC sent
//                 STAT rx=.. lost=.. ...     link statistics, once a second
//                 # text                     comments, CFG replies
//   PC -> radio   TX:<hex>                   CRSF command frame(s) to send up
//                 CFG? / CFG k=v ...         radio settings (radio/settings.h)
// The radio answers the rocket's listen windows: queued commands first,
// otherwise a heartbeat once a second so the rocket knows it is heard.
// A command is repeated in each window until the FC's ACK / REFUSED event
// for it comes back (danger-key commands: only within the first 0.8 s).
#include <Arduino.h>
#include "common/board.h"
#include "common/settings.h"
#include "common/radio.h"
#include "common/view.h"
#include "common/console.h"
#include "crsf.h"
#include "rocket_proto.h"

static RocketView view;
static crsf::Parser parser;
static void showRecovery();

enum class GS { RX, TX };
static GS gs = GS::RX;
static uint8_t rxBuf[256];
static uint8_t txBuf[air::MAX_UPLINK];
static uint8_t upSeq = 0;

// link statistics
static uint32_t rxPackets = 0, lost = 0, crcErrors = 0, lastRxMs = 0, upSent = 0;
static int lastSeq = -1;
static float rssi = 0, snr = 0;
static uint32_t rxRateMs = 0, rxRateAcc = 0, rxRatePk = 0;
static uint32_t lossRx[16], lossLost[16];   // per-second ring, last 16 s
static int lossIdx = 0;
static uint32_t secRx = 0, secLost = 0;
static uint32_t lastHostMs = 0;   // last line from the PC

// pending uplink (one command at a time; a new one replaces it)
static uint8_t pend[64];
static size_t pendLen = 0;
static uint8_t pendTries = 0, pendCmd = 0;
static bool pendDanger = false;
static uint32_t pendFirstMs = 0, lastHeartbeatMs = 0;

static void setPending(const uint8_t* f, size_t n) {
    memcpy(pend, f, n);
    pendLen = n;
    pendTries = 0;
    pendFirstMs = 0;
    // Our command frame (proto::buildCommandFrame): [c8][len][7c][c8][ea][status][size][fa][cmd][key lo][key hi]...
    pendCmd = (n >= 17 && f[2] == crsf::T_MSP_WRITE && f[7] == proto::MSP_ROCKET_CMD) ? f[8] : 0;
    pendDanger = pendCmd && (f[9] | f[10]);
}

static bool pendingDue() {
    if (!pendLen) return false;
    uint32_t now = millis();
    if (pendDanger && pendTries && now - pendFirstMs > 800) { pendLen = 0; return false; }
    uint8_t maxTries = pendCmd == proto::CMD_PING ? 2 : pendDanger ? 3 : 10;
    if (pendTries >= maxTries) {
        Serial.printf("# TX gave up after %u tries (no ACK)\n", pendTries);
        pendLen = 0;
        return false;
    }
    return true;
}

static void answerWindow() {
    uint32_t now = millis();
    bool cmd = pendingDue();
    if (!cmd && now - lastHeartbeatMs < 1000) return;
    size_t n = 0;
    txBuf[n++] = S.net;
    txBuf[n++] = air::flags(air::F_UPLINK);
    txBuf[n++] = upSeq++;
    if (cmd) {
        memcpy(txBuf + n, pend, pendLen);
        n += pendLen;
        if (!pendTries) pendFirstMs = now;
        pendTries++;
    }
    prsradio::irq = false;
    if (radio.startTransmit(txBuf, n) == RADIOLIB_ERR_NONE) {
        gs = GS::TX;
        lastHeartbeatMs = now;
        upSent++;
        digitalWrite(PIN_LED, HIGH);
    } else {
        radio.startReceive();
    }
}

static void onEvent(uint8_t code, int32_t value) {
    // ACK / REFUSED for the pending command: stop repeating it.
    if ((code == proto::EV_CMD_ACK || code == proto::EV_CMD_REJECT) && pendLen && pendTries && value == pendCmd) pendLen = 0;
}

static void handlePacket() {
    size_t len = radio.getPacketLength();
    if (len > sizeof rxBuf) len = sizeof rxBuf;
    int st = radio.readData(rxBuf, len);
    if (st == RADIOLIB_ERR_CRC_MISMATCH) { crcErrors++; radio.startReceive(); return; }
    if (st != RADIOLIB_ERR_NONE || len < air::HDR || rxBuf[0] != S.net || !air::versionOk(rxBuf[1]) ||
        (rxBuf[1] & air::F_UPLINK)) {
        radio.startReceive();
        return;
    }
    uint32_t now = millis();
    rssi = radio.getRSSI();
    snr = radio.getSNR();
    // Answer the rocket's window first: it is only listening for a moment.
    if (rxBuf[1] & air::F_WINDOW) answerWindow();
    if (gs == GS::RX) radio.startReceive();

    uint8_t seq = rxBuf[2];
    if (lastSeq >= 0) {
        uint8_t gap = (uint8_t)(seq - lastSeq - 1);
        if (gap < 100) { lost += gap; secLost += gap; }   // a huge gap = rocket radio restarted
    }
    lastSeq = seq;
    rxPackets++;
    secRx++;
    rxRateAcc++;
    lastRxMs = now;

    if (len > air::HDR) {
        Serial.printf("PRS %d %.1f ", (int)rssi, snr);
        hexLine(Serial, rxBuf + air::HDR, len - air::HDR);
        Serial.print('\n');
        parser.reset();
        for (size_t i = air::HDR; i < len; i++) {
            if (!parser.feed(rxBuf[i])) continue;
            const uint8_t* p = parser.payload();
            uint8_t code = view.feed(parser.type(), p, parser.payloadLen());
            if (code) {
                onEvent(code, view.evValue[0]);
                if (code == proto::EV_LANDED) showRecovery();   // jump to the position page on landing
            }
        }
    }
}

static uint8_t lossPct() {
    uint32_t r = 0, l = 0;
    for (int i = 0; i < 16; i++) { r += lossRx[i]; l += lossLost[i]; }
    return r + l ? (uint8_t)(l * 100 / (r + l)) : 0;
}

static void usbPoll() {
    static char line[300];
    static size_t n = 0;
    while (Serial.available()) {
        char c = Serial.read();
        if (c == '\r') continue;
        if (c != '\n') { if (n < sizeof line - 1) line[n++] = c; continue; }
        line[n] = 0;
        n = 0;
        lastHostMs = millis();
        bool changed;
        if (!strncmp(line, "TX:", 3)) {
            uint8_t f[64];
            size_t fn = parseHex(line + 3, f, sizeof f);
            if (fn >= 4) { setPending(f, fn); Serial.printf("# TX queued %u bytes\n", (unsigned)fn); }
            else Serial.print("# TX ERR need hex bytes\n");
        } else if (consoleLine(line, Serial, changed)) {
            if (changed) {
                int st = prsradio::begin();
                if (st) Serial.printf("# radio init failed (%d)\n", st);
                else radio.startReceive();
                gs = GS::RX;
                lastSeq = -1;
            }
        } else if (line[0]) {
            Serial.print("# commands: TX:<hex>  CFG?  CFG f=915.000 sf=8 bw=500 cr=5 p=22 net=1  CFG defaults\n");
        }
    }
}

// ---------------------------------------------------------------- OLED
// PRG button cycles: FLIGHT -> RECOVERY -> LINK -> EVENTS.
enum Page { P_FLIGHT, P_RECOVERY, P_LINK, P_EVENTS, P_COUNT };
static int page = P_FLIGHT;
static void showRecovery() { page = P_RECOVERY; }

static void drawHeader(const char* title) {
    uint32_t now = millis();
    char a[8];
    oledText(0, 0, "%s", title);
    if (!lastRxMs) oledRight(0, "NO SIGNAL");
    else if (now - lastRxMs > 3000) oledRight(0, "LOST %s", ageText(now - lastRxMs, a, sizeof a));
    else {
        // signal bars from SNR (LoRa decodes down to about -20 dB at SF12, -7.5 dB at SF7)
        int bars = snr > 5 ? 4 : snr > 0 ? 3 : snr > -5 ? 2 : 1;
        for (int i = 0; i < 4; i++) {
            int h = 2 + i * 2;
            if (i < bars) oled.drawBox(104 + i * 5, 9 - h, 4, h);
            else oled.drawFrame(104 + i * 5, 9 - h, 4, h);
        }
        oledText(74, 0, "%d", (int)rssi);
    }
    oled.drawHLine(0, 11, 128);
}

static void drawFlight() {
    const auto& f = view.f;
    char st[24];
    snprintf(st, sizeof st, "%s%s%s", view.stateName(), (f.flags & proto::F_ARMED) ? " ARM" : "",
             (f.flags & proto::F_SIM) ? " SIM" : "");
    drawHeader(st);
    if (!view.haveFast) {
        // The rocket radio beacons once a second even with no FC data, so
        // "heard but no data" points at the FC side, not the radio link.
        if (lastRxMs && millis() - lastRxMs < 3000) {
            oledText(0, 2, "Rocket radio heard,");
            oledText(0, 3, "no FC data: check FC");
            oledText(0, 4, "wiring + LoRa FC fw");
            return;
        }
        oledText(0, 2, "Waiting for the rocket");
        oledText(0, 3, "%.1f MHz SF%u BW%g", S.freqMHz, S.sf, S.bwKHz);
        oledText(0, 4, "net %u", S.net);
        return;
    }
    oledBig(0, 14, "%.0f", view.altM());
    oledText(80, 2, "m");
    oledRight(2, "%+.1f", f.vel_dms / 10.0f);
    oledRight(3, "m/s");
    if (view.haveStatus) {
        const auto& s = view.s;
        oledText(0, 4, "MAX %ldm", (long)(s.max_alt_cm / 100));
        if (s.flight_time_ds) oledRight(4, "T+%.1f", s.flight_time_ds / 10.0f);
        oledText(0, 5, "GPS %u", s.sats);
        oledText(42, 5, "%.2fV", f.vbat_mv / 1000.0f);
        // REC (video: DVR channel / air unit) wins over LOG (the FC's flash log)
        oledRight(5, "%s", (s.io & 1) ? "REC" : (f.flags & proto::F_LOGGING) ? "LOG" : "");
    } else {
        oledText(0, 5, "%.2fV", f.vbat_mv / 1000.0f);
    }
}

static void drawRecovery() {
    uint32_t now = millis();
    char a[8];
    drawHeader("RECOVERY");
    if (!view.fixMs) {
        oledText(0, 2, "No GPS fix received");
        if (view.haveStatus) oledText(0, 3, "rocket sees %u sats", view.s.sats);
        return;
    }
    oledText(0, 2, "fix %s ago  %u sats", ageText(now - view.fixMs, a, sizeof a), view.fixSats);
    oledText(0, 3, "%.6f", view.fixLat * 1e-7);
    oledText(0, 4, "%.6f", view.fixLon * 1e-7);
    if (view.haveStatus && view.s.pad_dist_m)
        oledText(0, 5, "%um from pad @ %u", view.s.pad_dist_m, view.s.pad_bearing_deg);
}

static void drawLink() {
    uint32_t now = millis();
    char a[8];
    drawHeader("LINK");
    oledText(0, 2, "%.1f SF%u BW%g n%u", S.freqMHz, S.sf, S.bwKHz, S.net);
    oledText(0, 3, "RX %lu/s  loss %u%%", (unsigned long)rxRatePk, lossPct());
    if (lastRxMs) oledText(0, 4, "%ddBm SNR %.1f %s", (int)rssi, snr, ageText(now - lastRxMs, a, sizeof a));
    else oledText(0, 4, "nothing heard yet");
    if (view.haveStatus && view.s.lq) oledText(0, 5, "UP %ddBm LQ%u%%", view.s.rssi_dbm, view.s.lq);
    else oledText(0, 5, "UP rocket hears: --");
    oledRight(5, lastHostMs && now - lastHostMs < 10000 ? "PC" : "");
}

static void drawEvents() {
    uint32_t now = millis();
    char a[8];
    drawHeader("EVENTS");
    if (!view.events) { oledText(0, 2, "none yet"); return; }
    for (int i = 0; i < RocketView::NEV && view.evMs[i]; i++) {
        oledText(0, 2 + i, "%-4s%.17s", ageText(now - view.evMs[i], a, sizeof a), view.ev[i]);
    }
}

static void draw() {
    oled.clearBuffer();
    if (!prsradio::ok()) {
        oledText(0, 0, "GROUND RADIO");
        oledText(0, 2, "RADIO FAULT (%d)", prsradio::lastStatus());
        oledText(0, 3, "check antenna/board");
    } else {
        switch (page) {
        case P_FLIGHT: drawFlight(); break;
        case P_RECOVERY: drawRecovery(); break;
        case P_LINK: drawLink(); break;
        default: drawEvents(); break;
        }
        // page dots
        for (int i = 0; i < P_COUNT; i++) {
            if (i == page) oled.drawBox(122, 14 + i * 5, 3, 3);
            else oled.drawPixel(123, 15 + i * 5);
        }
    }
    oled.sendBuffer();
}

void setup() {
    Serial.begin(USB_BAUD);
    pinMode(PIN_LED, OUTPUT);
    oledBegin();
    settingsLoad();
    int st = prsradio::begin();
    if (st == 0) radio.startReceive();
    Serial.printf("# PRS-LORA ground %s radio %s\n", PRS_LORA_FW, st == 0 ? "OK" : "FAILED");
    settingsPrint(Serial);
}

void loop() {
    uint32_t now = millis();
    bool drewAllowed = false;
    if (prsradio::ok() && prsradio::irq) {
        prsradio::irq = false;
        if (gs == GS::TX) {
            radio.finishTransmit();
            digitalWrite(PIN_LED, LOW);
            gs = GS::RX;
            radio.startReceive();
        } else {
            handlePacket();
            drewAllowed = true;   // the next packet is at least one air time away
        }
    }
    usbPoll();
    if (otaActive()) return;

    if (now - rxRateMs >= 1000) {
        rxRateMs = now;
        rxRatePk = rxRateAcc;
        rxRateAcc = 0;
        lossIdx = (lossIdx + 1) % 16;
        lossRx[lossIdx] = secRx;
        lossLost[lossIdx] = secLost;
        secRx = secLost = 0;
        Serial.printf("STAT rx=%lu lost=%lu crc=%lu rssi=%d snr=%.1f age=%ld up=%lu loss=%u\n", (unsigned long)rxPackets,
                      (unsigned long)lost, (unsigned long)crcErrors, (int)rssi, snr,
                      lastRxMs ? (long)(now - lastRxMs) : -1L, (unsigned long)upSent, lossPct());
    }

    if (buttonPressed()) page = (page + 1) % P_COUNT;
    static uint32_t lastDrawMs = 0;
    // Draw right after a packet, or when the air has been quiet for a while.
    bool quiet = !lastRxMs || now - lastRxMs > 600;
    if (gs == GS::RX && now - lastDrawMs >= 250 && (drewAllowed || quiet)) {
        lastDrawMs = now;
        draw();
    }
}
