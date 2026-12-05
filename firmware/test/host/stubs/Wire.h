// I2C for the sensor test: transfers go to simulated chips by address.
#pragma once
#include "Arduino.h"
#include <vector>

struct FakeI2cDevice {
  virtual ~FakeI2cDevice() {}
  // A write transaction (first byte usually a register or command).
  virtual void onWrite(const std::vector<uint8_t>& b) = 0;
  // A read of n bytes after the last write.
  virtual std::vector<uint8_t> onRead(size_t n) = 0;
};
extern FakeI2cDevice* g_i2c[128];

class TwoWire {
 public:
  TwoWire(uint32_t, uint32_t) {}
  void begin() {}
  void end() {}
  void setClock(uint32_t) {}
  void setTimeout(uint32_t) {}
  void beginTransmission(uint8_t a) { addr_ = a; tx_.clear(); }
  size_t write(uint8_t b) { tx_.push_back(b); return 1; }
  uint8_t endTransmission(bool = true) {
    FakeI2cDevice* d = g_i2c[addr_ & 0x7F];
    if (!d) return 2;                  // NACK on address
    d->onWrite(tx_);
    return 0;
  }
  uint8_t requestFrom(uint8_t a, uint8_t n) {
    FakeI2cDevice* d = g_i2c[a & 0x7F];
    rx_.clear(); pos_ = 0;
    if (!d) return 0;
    rx_ = d->onRead(n);
    return (uint8_t)rx_.size();
  }
  int read() { return pos_ < rx_.size() ? rx_[pos_++] : -1; }

 private:
  uint8_t addr_ = 0;
  std::vector<uint8_t> tx_, rx_;
  size_t pos_ = 0;
};
