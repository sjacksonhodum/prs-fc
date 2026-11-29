#include "radio.h"
#include "board.h"
#include <SPI.h>

static SPIClass loraSpi(FSPI);
SX1262 radio = new Module(PIN_LORA_NSS, PIN_LORA_DIO1, PIN_LORA_RST, PIN_LORA_BUSY, loraSpi);

namespace prsradio {
volatile bool irq = false;
static int s_status = -1;
static uint32_t s_windowMs = 60;

static void IRAM_ATTR onDio1() { irq = true; }

int begin() {
    static bool spiUp = false;
    if (!spiUp) {
        loraSpi.begin(PIN_LORA_SCK, PIN_LORA_MISO, PIN_LORA_MOSI, PIN_LORA_NSS);
        spiUp = true;
    }
    s_status = radio.begin(S.freqMHz, S.bwKHz, S.sf, S.cr, RADIOLIB_SX126X_SYNC_WORD_PRIVATE, S.powerDbm, 8, LORA_TCXO_V,
                           false);
    if (s_status == RADIOLIB_ERR_NONE) {
        radio.setDio2AsRfSwitch(true);
        radio.setCurrentLimit(140);
        radio.setCRC(2);
        radio.setDio1Action(onDio1);
        s_windowMs = airtimeUs(air::MAX_UPLINK) / 1000 + 25;
    }
    irq = false;
    return s_status;
}

bool ok() { return s_status == RADIOLIB_ERR_NONE; }
int lastStatus() { return s_status; }
uint32_t airtimeUs(size_t len) { return (uint32_t)radio.getTimeOnAir(len); }
uint32_t windowMs() { return s_windowMs; }
}  // namespace prsradio

void hexLine(Print& out, const uint8_t* p, size_t n) {
    static const char* d = "0123456789abcdef";
    char buf[3 * 256 + 1];
    size_t o = 0;
    for (size_t i = 0; i < n && o + 3 < sizeof buf; i++) {
        if (i) buf[o++] = ' ';
        buf[o++] = d[p[i] >> 4];
        buf[o++] = d[p[i] & 15];
    }
    buf[o] = 0;
    out.write((const uint8_t*)buf, o);
}

size_t parseHex(const char* s, uint8_t* out, size_t cap) {
    size_t n = 0;
    int hi = -1;
    for (; *s; s++) {
        char c = *s;
        int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
        if (v < 0) continue;
        if (hi < 0) hi = v;
        else {
            if (n >= cap) return 0;
            out[n++] = (uint8_t)(hi << 4 | v);
            hi = -1;
        }
    }
    return n;
}
