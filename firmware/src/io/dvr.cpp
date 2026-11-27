#include "dvr.h"
#include <Arduino.h>
#include "prs_pins.h"

void DvrTrigger::begin(const DvrCfg& cfg, EdgeFn onEdge, LevelFn readInput) {
  cfg_ = &cfg;
  onEdge_ = onEdge;
  readInput_ = readInput;
  pin_ = cfg.enabled ? prsPin(cfg.pin) : NC;
  floatLine();
}

void DvrTrigger::floatLine() {
  if (pin_ != NC) pinMode(pin_, INPUT);
}

void DvrTrigger::pullLow() {
  if (pin_ == NC) return;
  if (cfg_->openDrain) {        // v1
    pinMode(pin_, OUTPUT_OPEN_DRAIN);
    digitalWrite(pin_, LOW);
  } else {                      // v2: set the latch low before switching to output
    digitalWrite(pin_, LOW);
    pinMode(pin_, OUTPUT);
  }
}

void DvrTrigger::press(bool record, uint32_t nowMs) {
  pullLow();
  pulseEnd_ = nowMs + cfg_->pulseMs;
  if (!pulseEnd_) pulseEnd_ = 1;
  nextAllowed_ = nowMs + cfg_->minGapMs;
  believed_ = record;
  pending_ = -1;
  if (cfg_->statusInput) verifyAt_ = nowMs + cfg_->pulseMs + 1500;
  if (onEdge_) onEdge_(record);
}

void DvrTrigger::request(bool record, uint32_t nowMs) {
  if (!cfg_ || !cfg_->enabled || pin_ == NC) return;
  if (believed_ == record && pending_ < 0) return;
  if (pulseEnd_ || (int32_t)(nowMs - nextAllowed_) < 0) {
    pending_ = record ? 1 : 0;  // honour the minimum gap
    return;
  }
  if (believed_ == record) { pending_ = -1; return; }
  press(record, nowMs);
}

void DvrTrigger::service(uint32_t nowMs, bool recordingWanted) {
  if (!cfg_ || !cfg_->enabled) return;
  if (pulseEnd_ && (int32_t)(nowMs - pulseEnd_) >= 0) {
    pulseEnd_ = 0;
    floatLine();
  }
  if (pending_ >= 0 && !pulseEnd_ && (int32_t)(nowMs - nextAllowed_) >= 0) request(pending_ == 1, nowMs);

  if (verifyAt_ && (int32_t)(nowMs - verifyAt_) >= 0 && readInput_) {
    verifyAt_ = 0;
    int seen = readInput_(cfg_->statusInput);
    if (seen < 0) return;
    mismatch_ = (seen == 1) != believed_;
    if (mismatch_ && cfg_->autoResync) {
      believed_ = seen == 1;   // trust the REC LED
      mismatch_ = false;
      if (recordingWanted != believed_) request(recordingWanted, nowMs);
    }
  }
}
