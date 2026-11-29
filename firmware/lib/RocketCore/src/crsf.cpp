#include "crsf.h"
#include <string.h>

namespace crsf {

static uint8_t crcTable[256];
static bool crcInit = false;

static void buildTable() {
    for (int i = 0; i < 256; i++) {
        uint8_t c = (uint8_t)i;
        for (int b = 0; b < 8; b++) c = (c & 0x80) ? (uint8_t)((c << 1) ^ 0xD5) : (uint8_t)(c << 1);
        crcTable[i] = c;
    }
    crcInit = true;
}

uint8_t crc8(const uint8_t* data, size_t len) {
    if (!crcInit) buildTable();
    uint8_t c = 0;
    for (size_t i = 0; i < len; i++) c = crcTable[c ^ data[i]];
    return c;
}

// ---------------------------------------------------------------- builder
FrameBuilder::FrameBuilder() : pos_(0), overflow_(false) { memset(buf_, 0, sizeof(buf_)); }

void FrameBuilder::begin(uint8_t type, uint8_t sync) {
    buf_[0] = sync;
    buf_[1] = 0;
    buf_[2] = type;
    pos_ = 3;
    overflow_ = false;
}

void FrameBuilder::beginExtended(uint8_t type, uint8_t dest, uint8_t origin, uint8_t sync) {
    begin(type, sync);
    u8(dest);
    u8(origin);
}

void FrameBuilder::u8(uint8_t v) {
    // Keep one byte spare for the CRC.
    if (pos_ < MAX_FRAME - 1) buf_[pos_++] = v;
    else overflow_ = true;
}
void FrameBuilder::u16be(uint16_t v) { u8(v >> 8); u8(v & 0xFF); }
void FrameBuilder::u24be(uint32_t v) { u8((v >> 16) & 0xFF); u8((v >> 8) & 0xFF); u8(v & 0xFF); }
void FrameBuilder::u32be(uint32_t v) { u16be(v >> 16); u16be(v & 0xFFFF); }
void FrameBuilder::u16le(uint16_t v) { u8(v & 0xFF); u8(v >> 8); }
void FrameBuilder::u32le(uint32_t v) { u16le(v & 0xFFFF); u16le(v >> 16); }
void FrameBuilder::bytes(const uint8_t* p, size_t n) { for (size_t i = 0; i < n; i++) u8(p[i]); }
void FrameBuilder::cstr(const char* s, size_t maxLen) {
    size_t n = 0;
    while (s && s[n] && n < maxLen) { u8((uint8_t)s[n]); n++; }
    u8(0);
}

size_t FrameBuilder::finish() {
    if (overflow_) return 0;
    buf_[1] = (uint8_t)(pos_ - 2 + 1);           // type+payload+crc
    buf_[pos_] = crc8(&buf_[2], pos_ - 2);       // over type + payload
    return pos_ + 1;
}

// ---------------------------------------------------------------- parser
bool Parser::feed(uint8_t b) {
    switch (state_) {
    case WAIT_SYNC:
        if (isSync(b)) { work_[0] = b; idx_ = 1; state_ = WAIT_LEN; }
        return false;

    case WAIT_LEN:
        // len counts type+payload+crc; minimum 2, maximum 62
        if (b < 2 || b > MAX_FRAME - 2) {
            lenErrors++;
            state_ = WAIT_SYNC;
            if (isSync(b)) { work_[0] = b; idx_ = 1; state_ = WAIT_LEN; }
            return false;
        }
        work_[1] = b;
        idx_ = 2;
        need_ = (size_t)b + 2;
        state_ = WAIT_DATA;
        return false;

    case WAIT_DATA:
        work_[idx_++] = b;
        if (idx_ < need_) return false;
        {
            uint8_t len = work_[1];
            uint8_t c = crc8(&work_[2], len - 1);
            if (c == work_[need_ - 1]) {
                memcpy(frame_, work_, need_);
                goodFrames++;
                state_ = WAIT_SYNC;
                idx_ = 0;
                return true;
            }
            crcErrors++;
            // Re-hunt for a sync byte inside the bytes we already consumed so
            // that a false sync doesn't swallow a real frame that followed.
            rescan(1);
            return false;
        }
    }
    return false;
}

void Parser::rescan(size_t from) {
    size_t n = idx_;
    uint8_t tmp[MAX_FRAME];
    memcpy(tmp, work_, n);
    state_ = WAIT_SYNC;
    idx_ = 0;
    for (size_t i = from; i < n; i++) {
        // Re-feed; a good frame found here would be lost if a second complete
        // frame is also inside — acceptable (cannot happen: n <= one frame).
        if (feed(tmp[i])) {
            // Frame completed from replayed bytes; keep remaining bytes queued
            // by replaying them too (they belong to the next frame).
            for (size_t j = i + 1; j < n; j++) feed(tmp[j]);
            return;
        }
    }
}

// ---------------------------------------------------------------- helpers
bool decodeLinkStats(const uint8_t* p, size_t n, LinkStats& o) {
    if (n < 10) return false;
    o.upRssi1 = p[0];
    o.upRssi2 = p[1];
    o.upLq = p[2];
    o.upSnr = (int8_t)p[3];
    o.antenna = p[4];
    o.rfMode = p[5];
    o.upTxPower = p[6];
    o.downRssi = p[7];
    o.downLq = p[8];
    o.downSnr = (int8_t)p[9];
    return true;
}

bool decodeRcChannels(const uint8_t* p, size_t n, uint16_t out[16]) {
    if (n < 22) return false;
    uint32_t acc = 0;
    int bits = 0, ch = 0;
    for (size_t i = 0; i < 22 && ch < 16; i++) {
        acc |= (uint32_t)p[i] << bits;
        bits += 8;
        while (bits >= 11 && ch < 16) {
            uint16_t v = acc & 0x7FF;
            acc >>= 11;
            bits -= 11;
            // CRSF -> microseconds (same mapping as Betaflight)
            out[ch++] = (uint16_t)(((int32_t)v - 992) * 5 / 8 + 1500);
        }
    }
    return true;
}

}  // namespace crsf
