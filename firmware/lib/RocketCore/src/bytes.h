// Little helpers for serialising values into byte buffers without relying on
// struct packing or host endianness. Every wire format in this project is
// built with these so the C++ firmware and the Python ground station agree.
#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

class ByteWriter {
public:
    ByteWriter(uint8_t* buf, size_t cap) : buf_(buf), cap_(cap) {}

    // Little-endian (used for all of OUR custom payloads)
    void u8(uint8_t v)   { put(v); }
    void i8(int8_t v)    { put((uint8_t)v); }
    void u16(uint16_t v) { put(v & 0xFF); put(v >> 8); }
    void i16(int16_t v)  { u16((uint16_t)v); }
    void u32(uint32_t v) { u16(v & 0xFFFF); u16(v >> 16); }
    void i32(int32_t v)  { u32((uint32_t)v); }

    // Big-endian (CRSF standard frames and MSP-over-nothing use BE)
    void u16be(uint16_t v) { put(v >> 8); put(v & 0xFF); }
    void i16be(int16_t v)  { u16be((uint16_t)v); }
    void u24be(uint32_t v) { put((v >> 16) & 0xFF); put((v >> 8) & 0xFF); put(v & 0xFF); }
    void u32be(uint32_t v) { u16be(v >> 16); u16be(v & 0xFFFF); }
    void i32be(int32_t v)  { u32be((uint32_t)v); }

    void bytes(const void* p, size_t n) {
        const uint8_t* s = (const uint8_t*)p;
        for (size_t i = 0; i < n; i++) put(s[i]);
    }
    // Fixed-width, zero padded string field.
    void str(const char* s, size_t width) {
        size_t n = s ? strlen(s) : 0;
        for (size_t i = 0; i < width; i++) put(i < n ? (uint8_t)s[i] : 0);
    }

    size_t size() const { return pos_; }
    bool overflow() const { return overflow_; }
    uint8_t* data() { return buf_; }

private:
    void put(uint8_t v) {
        if (pos_ < cap_) buf_[pos_++] = v;
        else overflow_ = true;
    }
    uint8_t* buf_;
    size_t cap_;
    size_t pos_ = 0;
    bool overflow_ = false;
};

class ByteReader {
public:
    ByteReader(const uint8_t* buf, size_t len) : buf_(buf), len_(len) {}

    uint8_t  u8()  { return get(); }
    int8_t   i8()  { return (int8_t)get(); }
    uint16_t u16() { uint16_t lo = get(); return lo | ((uint16_t)get() << 8); }
    int16_t  i16() { return (int16_t)u16(); }
    uint32_t u32() { uint32_t lo = u16(); return lo | ((uint32_t)u16() << 16); }
    int32_t  i32() { return (int32_t)u32(); }

    uint16_t u16be() { uint16_t hi = get(); return (hi << 8) | get(); }
    int16_t  i16be() { return (int16_t)u16be(); }
    uint32_t u32be() { uint32_t hi = u16be(); return (hi << 16) | u16be(); }
    int32_t  i32be() { return (int32_t)u32be(); }

    void skip(size_t n) { while (n--) get(); }
    size_t remaining() const { return pos_ < len_ ? len_ - pos_ : 0; }
    bool underflow() const { return underflow_; }

private:
    uint8_t get() {
        if (pos_ < len_) return buf_[pos_++];
        underflow_ = true;
        return 0;
    }
    const uint8_t* buf_;
    size_t len_;
    size_t pos_ = 0;
    bool underflow_ = false;
};

// Saturating conversions — telemetry must never wrap a big number into a
// small/negative one (e.g. 40 000 m showing as -25 536 m).
static inline int16_t sat_i16(float v) {
    if (v != v) return 0;              // NaN
    if (v > 32767.0f) return 32767;
    if (v < -32768.0f) return -32768;
    return (int16_t)(v >= 0 ? v + 0.5f : v - 0.5f);
}
static inline uint16_t sat_u16(float v) {
    if (v != v || v < 0) return 0;
    if (v > 65535.0f) return 65535;
    return (uint16_t)(v + 0.5f);
}
static inline int32_t sat_i32(float v) {
    if (v != v) return 0;
    if (v > 2147483000.0f) return 2147483000;
    if (v < -2147483000.0f) return -2147483000;
    return (int32_t)(v >= 0 ? v + 0.5f : v - 0.5f);
}
static inline uint8_t sat_u8(float v) {
    if (v != v || v < 0) return 0;
    if (v > 255.0f) return 255;
    return (uint8_t)(v + 0.5f);
}
static inline int8_t sat_i8(float v) {
    if (v != v) return 0;
    if (v > 127.0f) return 127;
    if (v < -128.0f) return -128;
    return (int8_t)(v >= 0 ? v + 0.5f : v - 0.5f);
}
