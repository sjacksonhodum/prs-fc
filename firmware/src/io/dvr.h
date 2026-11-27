#pragma once
// DVR remote trigger (RunCam DVR-S style H/L input).
// Ported from projectrocketship v1 (STM32) and v2 (RP2040):
//   idle    -> pin floats (input), the DVR's pull-up holds it high
//   press   -> drive low for pulseMs, then float again
//   gap     -> presses closer than minGapMs are queued, not dropped
// The DVR input only toggles, so the FC tracks the state it *believes* the
// DVR is in. An optional status input (the DVR REC LED on a GPIO input)
// verifies each press and can resync automatically.
#include "prs_config.h"

class DvrTrigger {
 public:
  using EdgeFn = void (*)(bool started);
  using LevelFn = int (*)(uint8_t input);  // returns 0/1, or -1 if unavailable

  void begin(const DvrCfg& cfg, EdgeFn onEdge, LevelFn readInput);
  void request(bool record, uint32_t nowMs);  // start / stop
  void toggle(uint32_t nowMs) { request(!believed_, nowMs); }
  void assume(bool record) { believed_ = record; mismatch_ = false; }  // fix belief, no press
  void service(uint32_t nowMs, bool recordingWanted);

  bool believed() const { return believed_; }
  bool pulsing() const { return pulseEnd_ != 0; }
  bool mismatch() const { return mismatch_; }
  int8_t pending() const { return pending_; }  // -1 none, 0 stop, 1 start
  uint8_t bits() const { return (believed_ ? 1 : 0) | (pulsing() ? 2 : 0) | (mismatch_ ? 4 : 0); }

 private:
  void floatLine();
  void pullLow();
  void press(bool record, uint32_t nowMs);

  const DvrCfg* cfg_ = nullptr;
  uint32_t pin_ = 0xFFFFFFFF;
  EdgeFn onEdge_ = nullptr;
  LevelFn readInput_ = nullptr;
  bool believed_ = false;
  bool mismatch_ = false;
  int8_t pending_ = -1;
  uint32_t pulseEnd_ = 0;
  uint32_t nextAllowed_ = 0;
  uint32_t verifyAt_ = 0;
};
