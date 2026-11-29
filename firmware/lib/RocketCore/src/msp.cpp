#include "msp.h"
#include <string.h>

namespace msp {

bool Parser::feed(uint8_t b) {
    switch (st_) {
    case P_IDLE: if (b == '$') st_ = P_M; break;
    case P_M:    st_ = (b == 'M') ? P_DIR : P_IDLE; break;
    case P_DIR:
        if (b == '<' || b == '>' || b == '!') { dir_ = b; st_ = P_SIZE; }
        else st_ = P_IDLE;
        break;
    case P_SIZE: size_ = b; x_ = b; st_ = P_CMD; break;
    case P_CMD:
        cmd_ = b; x_ ^= b; idx_ = 0;
        st_ = size_ ? P_DATA : P_CRC;
        break;
    case P_DATA:
        buf_[idx_++] = b; x_ ^= b;
        if (idx_ >= size_) st_ = P_CRC;
        break;
    case P_CRC:
        st_ = P_IDLE;
        if (b == x_) {
            good++;
            return dir_ == '<';
        }
        bad++;
        break;
    }
    return false;
}

size_t encode(char dir, uint8_t cmd, const uint8_t* p, uint8_t len, uint8_t* out, size_t cap) {
    if (cap < (size_t)len + 6) return 0;
    out[0] = '$'; out[1] = 'M'; out[2] = (uint8_t)dir;
    out[3] = len; out[4] = cmd;
    uint8_t x = len ^ cmd;
    for (uint8_t i = 0; i < len; i++) { out[5 + i] = p[i]; x ^= p[i]; }
    out[5 + len] = x;
    return (size_t)len + 6;
}

size_t dpHeartbeat(uint8_t* out, size_t cap) { uint8_t p = DP_HEARTBEAT; return encode('>', DISPLAYPORT, &p, 1, out, cap); }
size_t dpClear(uint8_t* out, size_t cap)     { uint8_t p = DP_CLEAR;     return encode('>', DISPLAYPORT, &p, 1, out, cap); }
size_t dpDraw(uint8_t* out, size_t cap)      { uint8_t p = DP_DRAW;      return encode('>', DISPLAYPORT, &p, 1, out, cap); }
size_t dpOptions(uint8_t font, uint8_t res, uint8_t* out, size_t cap) {
    uint8_t p[3] = {DP_OPTIONS, font, res};
    return encode('>', DISPLAYPORT, p, 3, out, cap);
}
size_t dpWrite(uint8_t row, uint8_t col, uint8_t attr, const char* text, size_t len, uint8_t* out, size_t cap) {
    uint8_t p[64];
    if (len > sizeof(p) - 4) len = sizeof(p) - 4;
    p[0] = DP_WRITE; p[1] = row; p[2] = col; p[3] = attr;
    memcpy(p + 4, text, len);
    return encode('>', DISPLAYPORT, p, (uint8_t)(len + 4), out, cap);
}

}  // namespace msp
