// ============================================================================
//  ProjectRocketship-3 — USER CONFIGURATION
//  Everything you are likely to want to change lives in this file.
// ============================================================================
#pragma once

// ---------------------------------------------------------------- radio link
// What is wired to the link UART (RX_UART):
//   LINK_MODE_LORA    : a Heltec V3 running the PRS LoRa "rocket" firmware
//                       (lora/ in this repo, flash it from the web flasher).
//                       Main link: full telemetry down, every command up,
//                       several kB/s, tens of km line of sight. Default.
//   LINK_MODE_CRSF    : an ExpressLRS receiver, normal CRSF (benched for now:
//                       ~150 B/s of telemetry, needs the handset switched on).
//   LINK_MODE_AIRPORT : ELRS "Airport" transparent serial.
// All three carry the same frames (lib/RocketCore/src/rocket_proto.h).
#define LINK_MODE_CRSF     0
#define LINK_MODE_AIRPORT  1
#define LINK_MODE_LORA     2
#define LINK_MODE          LINK_MODE_LORA

// Which FC UART the receiver / Heltec is wired to: 1 = T1/R1, 2 = T2/R2,
// 3 = T3/R3, 7 = T7/R7 (the DJI plug's data pins).
// Heltec pin 7 (TX) -> FC R<n>, Heltec pin 6 (RX) -> FC T<n>, 5V, GND.
#define RX_UART            7
// Which UART the DJI/Walksnail/HDZero air unit's MSP wires use (must differ
// from RX_UART). With the receiver on UART7, wire the air unit's TX -> R2, RX -> T2.
#define OSD_UART           2

#define LORA_BAUD          230400   // FC <-> rocket Heltec (lora/src/config.h LINK_BAUD)
#define CRSF_BAUD          420000   // ELRS default for CRSF
#define AIRPORT_BAUD       420000   // receiver <-> FC speed in Airport = the RX's "rcvr-uart-baud"
                                     // (the TX module's airport-uart-baud, 460800, is only its USB side)

// Telemetry byte budget per second - must stay BELOW what the ELRS link
// carries, or ELRS drops frames. Measured with the TX16S bridge
// (ELRS 3.6, EP2 receiver, Ranger):
//   250 Hz, Telem Ratio 1:2   ->  ~150-170 B/s   (100% delivery up to 150)
//   Telem Ratio "Std"         ->  ~20 B/s        (far too slow - always set 1:2!)
// Re-measure after changing ELRS settings: ground/link_test.py, or the FC
// console command "tlmrate N" to try budgets without reflashing.
#define TELEMETRY_BYTES_PER_SEC   140
// LoRa: the rocket Heltec tells the FC how many bytes per second its radio
// settings can carry (it measures time on air). This is only the starting
// value until the first report arrives.
#define LORA_START_BYTES_PER_SEC  400

// Arming = "launch ready": starts recording (the DJI air unit records while
// the FC is recording, see OSD_ARM_REPORT) and the pad beeps. Launch detection
// runs whether armed or not, so a launch is always caught and logged.
// Arm from the web UI (Arm button), the console ("arm"), ELRS, or a switch.
// 0 = no switch. 5..16 = AUX channel (on above 1700 us).
#define RC_ARM_CHANNEL     0
// 1 = arm by itself once calibrated on the pad (every power-up). Off: arming
// is always a deliberate action, so the board never starts recording on its own.
#define AUTO_ARM           0
#define RC_FINDME_CHANNEL  0       // switch to turn on the recovery buzzer

// ------------------------------------------------------------------- OSD/MSP
// Canvas size for MSP DisplayPort:
//   DJI O3 / O4 (Betaflight mode)     : 53 x 20
//   Caddx Vista / DJI V1 + WTFOS      : 60 x 22   (or 50 x 18 in HD mode)
//   Walksnail / HDZero                : sent by the VTX automatically
//   Stock Vista (no WTFOS) ignores DisplayPort; the legacy MSP replies still
//   feed its built-in OSD widgets (voltage, GPS, altitude, craft name).
#define OSD_COLS           53
#define OSD_ROWS           20
#define OSD_BAUD           115200
#define OSD_REFRESH_HZ     10
#define OSD_METRIC         1        // 0 = feet
// 1 = DJI O3 / O4 / WTFOS / Walksnail / HDZero: tell the air unit (like
//     Betaflight does) that this FC drives an HD MSP DisplayPort canvas, and
//     it shows our full rocket OSD. Enable custom OSD / canvas in the goggles.
// 0 = stock Caddx Vista / DJI Air Unit (no WTFOS): the goggles draw their own
//     widgets fed by the legacy MSP replies.
#define OSD_DJI_HD         1
// 1 = send MSP_DP_OPTIONS (font, resolution) before each screen, as ArduPilot
// does for DJI O3 / O4 (its OSD_TYPE 5, TXT_RES 3). The resolution code comes
// from the canvas: 30x16 = 0, 50x18 = 1, 60x22 = 2, 53x20 = 3 (DJI HD).
#define OSD_SEND_OPTIONS   1

// Report "ARMED" to the air unit while the FC is recording, and always in
// flight. DJI O3 / O4 start recording on arm and stop on disarm when
// auto-record is on in the goggles. Recording follows the default programs:
// starts on arm, stops on disarm and 30 s after landing.
#define OSD_ARM_REPORT     1

// ----------------------------------------------------------------------- GPS
#define GPS_BAUD           115200   // target baud; autodetects 9600..230400
#define GPS_RATE_HZ        10       // u-blox navigation rate
#define GPS_CONFIGURE_UBLOX 1       // push airborne dyn model + rate + NAV-PVT

// ------------------------------------------------------------------- battery
#define VBAT_SCALE         11.0f    // board divider (Betaflight vbat_scale 110)
#define CURRENT_SCALE_A_PER_V 35.4f // board current sensor (ArduPilot value)
#define CURRENT_OFFSET_V   0.0f
#define CELL_LOW_V         3.45f    // low-battery warning per cell
#define BATTERY_CELLS      0        // 0 = autodetect from voltage at boot

// ------------------------------------------------------------------- logging
// In flight every IMU sample is logged: the IMU runs at 1 kHz (IMU_RATE_HZ),
// so 1000 records/s x 64 B = 64 KB/s. The 16 MB flash holds ~4.3 minutes of
// in-flight logging (a 4000 ft flight is ~1.5-3 min): download + erase the
// log between flights. Pad/landed records add ~2 MB per hour.
#define IMU_RATE_HZ        1000     // IMU read + sensor fusion rate (sensor ODR is 1 kHz)
#define LOG_RATE_FLIGHT_HZ 1000     // during BOOST/COAST/DESCENT (= every IMU sample)
#define LOG_RATE_PAD_HZ    10       // on the pad / landed
#define LOG_PRETRIGGER_MS  2000     // full-rate samples kept from BEFORE launch (128 KB RAM)

// ---------------------------------------------------------------- watchdog
#define WATCHDOG_TIMEOUT_MS 1500

// ------------------------------------------------------------ flight tuning
// (see FlightConfig in lib/RocketCore/src/flight.h for all detection params)
#define LAUNCH_ACCEL_G     2.5f
#define APOGEE_LOCKOUT_MS  2000

#define CRAFT_NAME         "ROCKET"

// ------------------------------------------------------------- power board
// 1 = rocket power distribution board on the 8-pin ESC connector (src/pdb.h):
// M4/Curr/R8/M1/M2 switch CH1..CH5, M3 is its pyro channel (held low).
// The FC's current sensing is off (the Curr pin is CH2). No servos.
#define PDB_ENABLED        1
