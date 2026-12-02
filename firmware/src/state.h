// Shared rocket state. Each module owns part of it; main.cpp wires them up.
#pragma once
#include <Arduino.h>
#include "flight.h"
#include "rocket_proto.h"

struct GpsState {
    bool present = false;        // receiving valid sentences/messages
    bool fix = false;
    bool ublox = false;
    uint8_t fixType = 0;         // 0/2/3
    uint8_t sats = 0;
    int32_t latE7 = 0, lonE7 = 0;          // last known (kept after fix loss)
    int32_t altMslCm = 0;
    uint16_t speedCms = 0;
    uint16_t headingCdeg = 0;
    uint16_t hdopX10 = 999;
    uint32_t unixTime = 0;
    uint32_t lastMsgMs = 0;
    uint32_t lastFixMs = 0;
    uint32_t baud = 0;
};

struct PowerState {
    float vbat = 0;
    float current = 0;
    float mah = 0;
    uint8_t cells = 0;
    bool low = false;
};

struct LinkState {
    uint32_t lastFrameMs = 0;    // any valid CRSF frame from RX / ground
    uint32_t lastStatsMs = 0;
    uint8_t lq = 0;
    int8_t rssiDbm = 0;
    int8_t snr = 0;
    uint8_t downLq = 0;          // telemetry (receiver -> TX) link quality %
    int8_t downRssiDbm = 0;
    int8_t downSnr = 0;
    uint8_t rfMode = 0;          // ELRS packet-rate index
    uint8_t txPower = 0;         // ELRS uplink power index
    uint16_t rc[16] = {0};
    uint32_t lastRcMs = 0;
    uint32_t lastCmdMs = 0;
    uint32_t lastRadioMs = 0;    // LoRa mode: last status report from the rocket Heltec
    uint32_t txBytes = 0, txFrames = 0;
    uint32_t crcErrors = 0;
};

struct Rocket {
    FlightComputer fc;
    GpsState gps;
    PowerState power;
    LinkState link;

    bool imuOk = false, baroOk = false, flashOk = false;
    bool armed = false;
    bool findMe = false;          // recovery buzzer
    bool forceLog = false;
    bool sim = false;
    bool warmRestart = false;
    bool osdLink = false;
    bool padPosSet = false;
    int32_t padLatE7 = 0, padLonE7 = 0;
    float padDistM = 0, padBearingDeg = 0;
    uint8_t resetReason = 0;
    uint16_t bootCount = 0;
    uint8_t errorCount = 0;
    uint8_t imuType = 0;
    uint32_t loopMaxUs = 0, loopAvgUs = 0;
    uint8_t cpuPct = 0;          // share of each second spent doing work (beyond an empty loop pass)
    uint32_t loopHz = 0;         // loop passes per second (free-running, can be 100k+)
    uint32_t imuHz = 0;          // flight-control rate: IMU samples fused per second (~500)
    uint32_t imuSamples = 0;
    float imuTempC = NAN;        // IMU chip temperature (last read)
    float mcuTempC = NAN;        // STM32 die temperature (read at 2 Hz)

    uint16_t flags() const;
    void noteError() { if (errorCount < 255) errorCount++; }
};

extern Rocket R;

// Event sink: forwards to telemetry, flash log and USB console.
void postEvent(proto::EventCode code, proto::EventSeverity sev, int32_t value, const char* fmt, ...);
