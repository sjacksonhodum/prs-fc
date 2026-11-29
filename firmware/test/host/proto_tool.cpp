// Cross-language protocol check helper (used by ground/tests/test_protocol.py)
//   proto_tool gen            -> prints known frames as hex, one per line
//   proto_tool parsecmd HEX   -> parses a command frame built by Python
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include "crsf.h"
#include "rocket_proto.h"

static void hex(const char* tag, const uint8_t* d, size_t n) {
    printf("%s ", tag);
    for (size_t i = 0; i < n; i++) printf("%02x", d[i]);
    printf("\n");
}

static void wrap(const char* tag, const uint8_t* pl, size_t pn) {
    crsf::FrameBuilder b;
    b.begin(crsf::T_CUSTOM);
    b.bytes(pl, pn);
    size_t n = b.finish();
    hex(tag, b.data(), n);
}

int main(int argc, char** argv) {
    if (argc >= 2 && !strcmp(argv[1], "gen")) {
        uint8_t pl[64];
        proto::FastTelemetry f{};
        f.seq = 200; f.t_ms = 4000000000u; f.state = 5; f.flags = 0x8123; f.alt_cm = 153412; f.vel_dms = -214;
        f.acc_mg[0] = -1500; f.acc_mg[1] = 2; f.acc_mg[2] = 15999; f.gyro_ddps[0] = -12345; f.gyro_ddps[1] = 1;
        f.gyro_ddps[2] = 20000; f.pressure_pa = 84123; f.tilt_cdeg = 9050; f.vbat_mv = 16420; f.vacc_mg = -980;
        f.quat[0] = 7071; f.quat[1] = -7071; f.quat[2] = 1; f.quat[3] = -1;
        wrap("fast", pl, proto::encodeFast(f, pl, sizeof pl));

        proto::StatusTelemetry s{};
        s.seq = 9; s.t_ms = 123456; s.lat_e7 = 375551234; s.lon_e7 = -1221234567; s.gps_alt_dm = 10205;
        s.gspeed_cms = 1234; s.heading_cdeg = 27050; s.sats = 17; s.fix_type = 3; s.hdop_x10 = 8;
        s.max_alt_cm = 153412; s.max_vel_dms = 2010; s.max_acc_mg = 9100; s.baro_temp_cdeg = -512;
        s.current_ca = 150; s.used_mah = 321; s.flash_pct = 42; s.rssi_dbm = -95; s.lq = 87;
        s.reset_reason = 3; s.error_count = 2; s.pad_dist_m = 432; s.pad_bearing_deg = 51;
        s.gps_unix = 1800000000u; s.apogee_time_ds = 142; s.flight_time_ds = 1999;
        wrap("status", pl, proto::encodeStatus(s, pl, sizeof pl));

        proto::EventMsg e{};
        e.seq = 3; e.t_ms = 777; e.severity = 2; e.code = 5; e.value = -42;
        strcpy(e.text, "APOGEE 1534M T+14.2S");
        wrap("event", pl, proto::encodeEvent(e, pl, sizeof pl));
        return 0;
    }
    if (argc >= 3 && !strcmp(argv[1], "parsecmd")) {
        const char* h = argv[2];
        uint8_t buf[64];
        size_t n = strlen(h) / 2;
        for (size_t i = 0; i < n; i++) { char t[3] = {h[2 * i], h[2 * i + 1], 0}; buf[i] = (uint8_t)strtol(t, 0, 16); }
        crsf::Parser p;
        bool ok = false;
        for (size_t i = 0; i < n; i++) ok |= p.feed(buf[i]);
        proto::CommandMsg c{};
        if (!ok || !proto::parseCommandFrame(p.type(), p.payload(), p.payloadLen(), c)) { printf("FAIL\n"); return 1; }
        printf("%u %u %d %u\n", c.cmd, c.key, c.arg, c.seq);
        return 0;
    }
    return 2;
}
