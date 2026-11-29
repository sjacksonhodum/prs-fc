// CRSF (Crossfire / ExpressLRS serial protocol) framing.
//
// Frame on the wire:  [sync/addr][len][type][payload ...][crc8]
//   len  = number of bytes after the len byte  = payload + 2 (type + crc)
//   crc8 = DVB-S2 (poly 0xD5) over type + payload
//
// Standard frame types < 0x28 are "broadcast" frames. Types >= 0x28 are
// "extended" frames whose payload begins with [dest addr][origin addr].
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace crsf {

constexpr uint8_t ADDR_BROADCAST = 0x00;
constexpr uint8_t ADDR_FC        = 0xC8;  // flight controller (also used as sync byte)
constexpr uint8_t ADDR_RADIO     = 0xEA;  // handset
constexpr uint8_t ADDR_RX        = 0xEC;  // receiver
constexpr uint8_t ADDR_TX_MODULE = 0xEE;  // transmitter module

enum FrameType : uint8_t {
    T_GPS          = 0x02,
    T_VARIO        = 0x07,
    T_BATTERY      = 0x08,
    T_BARO_ALT     = 0x09,
    T_HEARTBEAT    = 0x0B,
    T_LINK_STATS   = 0x14,
    T_RC_CHANNELS  = 0x16,
    T_ATTITUDE     = 0x1E,
    T_FLIGHT_MODE  = 0x21,
    T_DEVICE_PING  = 0x28,
    T_DEVICE_INFO  = 0x29,
    T_MSP_REQ      = 0x7A,
    T_MSP_RESP     = 0x7B,
    T_MSP_WRITE    = 0x7C,
    T_CUSTOM       = 0x80,  // "ArduPilot passthrough" type; ELRS forwards it. We use our own sub-types.
};

constexpr size_t MAX_FRAME   = 64;   // whole frame incl. sync + crc
constexpr size_t MAX_PAYLOAD = 60;   // MAX_FRAME - sync - len - type - crc

uint8_t crc8(const uint8_t* data, size_t len);

// ---- Builder ---------------------------------------------------------------
// Usage: b.begin(T_GPS); b.w.i32be(...); ...; size_t n = b.finish();
// The writer `w` writes into the payload area.
struct ByteSink;  // fwd (not used)

class FrameBuilder {
public:
    FrameBuilder();
    void begin(uint8_t type, uint8_t sync = ADDR_FC);
    // Extended header helper (dest, origin) for types >= 0x28
    void beginExtended(uint8_t type, uint8_t dest, uint8_t origin, uint8_t sync = ADDR_FC);

    // payload writers
    void u8(uint8_t v);
    void i8(int8_t v) { u8((uint8_t)v); }
    void u16be(uint16_t v);
    void i16be(int16_t v) { u16be((uint16_t)v); }
    void u24be(uint32_t v);
    void u32be(uint32_t v);
    void i32be(int32_t v) { u32be((uint32_t)v); }
    void u16le(uint16_t v);
    void i16le(int16_t v) { u16le((uint16_t)v); }
    void u32le(uint32_t v);
    void i32le(int32_t v) { u32le((uint32_t)v); }
    void bytes(const uint8_t* p, size_t n);
    void cstr(const char* s, size_t maxLen);  // writes string + NUL

    // Finalise: fills len + crc. Returns total frame size (0 if overflowed).
    size_t finish();
    const uint8_t* data() const { return buf_; }
    size_t payloadSize() const { return pos_ - 3; }

private:
    uint8_t buf_[MAX_FRAME];
    size_t pos_;
    bool overflow_;
};

// ---- Parser ----------------------------------------------------------------
// Byte-at-a-time, resynchronising parser. Robust against garbage, partial
// frames and line noise: a bad length or CRC drops the frame and re-hunts
// for the next sync byte starting from the byte after the bad one.
class Parser {
public:
    // Returns true when a complete, CRC-valid frame is available.
    bool feed(uint8_t b);
    // Call if the line has been idle mid-frame (e.g. >2 ms at 420k baud).
    void reset() { state_ = WAIT_SYNC; idx_ = 0; }

    uint8_t type() const { return frame_[2]; }
    uint8_t sync() const { return frame_[0]; }
    const uint8_t* payload() const { return &frame_[3]; }
    size_t payloadLen() const { return frame_[1] - 2; }
    const uint8_t* frame() const { return frame_; }
    size_t frameLen() const { return (size_t)frame_[1] + 2; }

    uint32_t goodFrames = 0;
    uint32_t crcErrors  = 0;
    uint32_t lenErrors  = 0;

private:
    static bool isSync(uint8_t b) {
        return b == ADDR_FC || b == ADDR_RADIO || b == ADDR_RX || b == ADDR_TX_MODULE;
    }
    enum { WAIT_SYNC, WAIT_LEN, WAIT_DATA } state_ = WAIT_SYNC;
    uint8_t frame_[MAX_FRAME];
    uint8_t work_[MAX_FRAME];
    size_t idx_ = 0;
    size_t need_ = 0;
    void rescan(size_t from);
};

// ---- Helpers for standard frames -------------------------------------------
struct LinkStats {
    uint8_t upRssi1;      // -dBm
    uint8_t upRssi2;      // -dBm
    uint8_t upLq;         // %
    int8_t  upSnr;        // dB
    uint8_t antenna;
    uint8_t rfMode;
    uint8_t upTxPower;    // enum
    uint8_t downRssi;     // -dBm
    uint8_t downLq;       // %
    int8_t  downSnr;      // dB
};
bool decodeLinkStats(const uint8_t* p, size_t n, LinkStats& out);

// 16 channels, 11 bits each, little-endian bit packed. Values 172..1811
// map to 988..2012 us.
bool decodeRcChannels(const uint8_t* p, size_t n, uint16_t out_us[16]);

}  // namespace crsf
