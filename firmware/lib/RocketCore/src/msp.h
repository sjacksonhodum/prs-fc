// MSP v1 (MultiWii Serial Protocol) as used by DJI / Caddx / Walksnail /
// HDZero air units.
//
//   request  (air unit -> FC):  '$' 'M' '<' size cmd payload xor
//   response (FC -> air unit):  '$' 'M' '>' size cmd payload xor
//   error                    :  '$' 'M' '!' size cmd payload xor
//   xor = size ^ cmd ^ payload bytes
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace msp {

enum Cmd : uint8_t {
    API_VERSION     = 1,
    FC_VARIANT      = 2,
    FC_VERSION      = 3,
    BOARD_INFO      = 4,
    BUILD_INFO      = 5,
    NAME            = 10,
    OSD_CONFIG      = 84,
    STATUS          = 101,
    RC              = 105,
    RAW_GPS         = 106,
    COMP_GPS        = 107,
    ATTITUDE        = 108,
    ALTITUDE        = 109,
    ANALOG          = 110,
    BATTERY_STATE   = 130,
    STATUS_EX       = 150,
    DISPLAYPORT     = 182,
    SET_OSD_CANVAS  = 188,
    OSD_CANVAS      = 189,
};

enum DisplayPortSub : uint8_t {
    DP_HEARTBEAT = 0,
    DP_RELEASE   = 1,
    DP_CLEAR     = 2,
    DP_WRITE     = 3,
    DP_DRAW      = 4,
    DP_OPTIONS   = 5,
};

constexpr size_t MAX_PAYLOAD = 255;

class Parser {
public:
    // True when a complete valid request ('<') has been received.
    bool feed(uint8_t b);
    uint8_t cmd() const { return cmd_; }
    const uint8_t* payload() const { return buf_; }
    uint8_t size() const { return size_; }
    uint32_t good = 0, bad = 0;
private:
    enum { P_IDLE, P_M, P_DIR, P_SIZE, P_CMD, P_DATA, P_CRC } st_ = P_IDLE;
    uint8_t dir_ = 0, size_ = 0, cmd_ = 0, x_ = 0, idx_ = 0;
    uint8_t buf_[MAX_PAYLOAD];
};

// Encode a frame into out. Returns bytes written (size + 6) or 0 if no room.
size_t encode(char dir, uint8_t cmd, const uint8_t* payload, uint8_t len, uint8_t* out, size_t cap);

// DisplayPort helpers (all return encoded frame length)
size_t dpHeartbeat(uint8_t* out, size_t cap);
size_t dpClear(uint8_t* out, size_t cap);
size_t dpDraw(uint8_t* out, size_t cap);
size_t dpOptions(uint8_t font, uint8_t resolution, uint8_t* out, size_t cap);
size_t dpWrite(uint8_t row, uint8_t col, uint8_t attr, const char* text, size_t len, uint8_t* out, size_t cap);

}  // namespace msp
