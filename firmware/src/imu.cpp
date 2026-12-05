#include "imu.h"
#include "prs_board.h"
#include <SPI.h>
#include "system.h"
#include "boardcfg.h"

// delay() that keeps the hardware watchdog fed during long sensor init
static void waitMs(uint32_t ms) { uint32_t t0 = millis(); while (millis() - t0 < ms) { sys::watchdogKick(); delayMicroseconds(200); } }

// Bus and chip select come from the board config (begin()).
static SPIClass* s_spi = nullptr;
static uint32_t s_cs = NC;
static uint8_t s_align = 0;
static const SPISettings SLOW(1000000, MSBFIRST, SPI_MODE3);    // config: MPU6000 max 1 MHz
static const SPISettings FAST(8000000, MSBFIRST, SPI_MODE3);    // data reads
static ImuType s_type = IMU_NONE;
static uint32_t s_err = 0;
static uint8_t s_lastRaw[14];
static uint16_t s_sameCount = 0;
static Print* s_dbg = nullptr;

static constexpr float G = 9.80665f;
static constexpr float DEG2RAD = 0.0174532925f;
// Counts per g and per deg/s for the configured ranges (set per chip in begin()).
static float s_accLsb = 2048.0f;     // +-16 g
static float s_gyroLsb = 16.4f;      // +-2000 dps
static const char* s_name = "NONE";
static bool s_dummy = false;         // BMI270: SPI reads return one dummy byte first

static void wr(uint8_t reg, uint8_t val) {
    s_spi->beginTransaction(SLOW);
    digitalWrite(s_cs, LOW);
    delayMicroseconds(1);
    s_spi->transfer(reg & 0x7F);
    s_spi->transfer(val);
    digitalWrite(s_cs, HIGH);
    s_spi->endTransaction();
    delayMicroseconds(20);
}

// The MPU6000 needs CS held high for a few microseconds between
// transactions; the H7 is fast enough to violate that (back-to-back reads
// returned 0x00 on real hardware), so every transaction ends with a gap.
static inline void csGap() { delayMicroseconds(5); }

static uint8_t rd(uint8_t reg) {
    s_spi->beginTransaction(SLOW);
    digitalWrite(s_cs, LOW);
    delayMicroseconds(1);
    s_spi->transfer(reg | 0x80);
    if (s_dummy) s_spi->transfer(0);
    uint8_t v = s_spi->transfer(0);
    digitalWrite(s_cs, HIGH);
    s_spi->endTransaction();
    csGap();
    return v;
}

static void rdBurst(uint8_t reg, uint8_t* buf, size_t n) {
    s_spi->beginTransaction(FAST);
    digitalWrite(s_cs, LOW);
    delayMicroseconds(1);
    s_spi->transfer(reg | 0x80);
    if (s_dummy) s_spi->transfer(0);
    memset(buf, 0, n);               // clock out zeros while reading
    s_spi->transfer(buf, n);
    digitalWrite(s_cs, HIGH);
    s_spi->endTransaction();
    csGap();
}

static bool initMpu(bool is6500) {
    wr(0x6B, 0x80);              // PWR_MGMT_1: device reset
    waitMs(100);
    wr(0x68, 0x07);              // SIGNAL_PATH_RESET
    waitMs(100);
    // Write + verify, retrying: right after reset the first readback can be
    // stale on real hardware (seen on the Foxeer H743's MPU6000).
    for (int attempt = 0; attempt < 5; attempt++) {
        wr(0x6B, 0x01);          // clock = PLL gyro X
        waitMs(10);
        wr(0x6A, 0x10);          // USER_CTRL: I2C interface disabled (SPI only)
        wr(0x19, 0x00);          // SMPLRT_DIV: 1 kHz
        wr(0x1A, 0x02);          // CONFIG: DLPF ~94 Hz
        wr(0x1B, 0x18);          // GYRO_CONFIG: +-2000 dps
        wr(0x1C, 0x18);          // ACCEL_CONFIG: +-16 g
        if (is6500) wr(0x1D, 0x02);  // ACCEL_CONFIG2: DLPF ~99 Hz
        waitMs(10);
        uint8_t a = rd(0x1C), g = rd(0x1B), p = rd(0x6B);
        if (s_dbg) s_dbg->printf("  attempt %d: 1C=%02X 1B=%02X 6B=%02X\r\n", attempt, a, g, p);
        if (a == 0x18 && g == 0x18 && p == 0x01) return true;
    }
    return false;
}

// ICM-426xx. The ICM-42686-P's range codes are shifted (000 = 32 g / 4000 dps),
// so it gets 001 to stay at 16 g / 2000 dps like the others.
static bool initIcm(bool is42686) {
    const uint8_t cfg = is42686 ? 0x26 : 0x06;   // range | 1 kHz ODR
    wr(0x76, 0x00);              // REG_BANK_SEL = 0
    wr(0x11, 0x01);              // DEVICE_CONFIG: soft reset
    waitMs(10);
    wr(0x76, 0x00);
    wr(0x4E, 0x0F);              // PWR_MGMT0: gyro + accel low-noise mode
    waitMs(50);                   // gyro start-up time
    wr(0x4F, cfg);               // GYRO_CONFIG0: 2000 dps, 1 kHz ODR
    wr(0x50, cfg);               // ACCEL_CONFIG0: 16 g, 1 kHz ODR
    wr(0x52, 0x11);              // GYRO_ACCEL_CONFIG0: UI filter BW ODR/4
    waitMs(5);
    return rd(0x4F) == cfg && rd(0x50) == cfg;
}

// BMI270: needs Bosch's 8 KB config file uploaded after every reset.
extern "C" const uint8_t bmi270_config_file[8192];
static bool initBmi270() {
    s_dummy = true;
    wr(0x7E, 0xB6);              // CMD: soft reset
    waitMs(5);
    rd(0x00);                    // a CS edge puts it back in SPI mode
    wr(0x7C, 0x00);              // PWR_CONF: advanced power save off
    waitMs(1);
    wr(0x59, 0x00);              // INIT_CTRL: start loading
    s_spi->beginTransaction(FAST);
    digitalWrite(s_cs, LOW);
    s_spi->transfer(0x5E);       // INIT_DATA, auto-incrementing burst
    for (size_t i = 0; i < sizeof(bmi270_config_file); i++) s_spi->transfer(bmi270_config_file[i]);
    digitalWrite(s_cs, HIGH);
    s_spi->endTransaction();
    sys::watchdogKick();
    wr(0x59, 0x01);              // INIT_CTRL: done
    uint8_t st = 0;
    for (int i = 0; i < 30 && (st & 0x0F) != 0x01; i++) { waitMs(5); st = rd(0x21); }   // INTERNAL_STATUS: init ok
    if ((st & 0x0F) != 0x01) return false;
    wr(0x40, 0xAC);              // ACC_CONF: 1600 Hz, normal filter, performance mode
    wr(0x41, 0x03);              // ACC_RANGE: 16 g
    wr(0x42, 0xEC);              // GYR_CONF: 1600 Hz, normal filter, noise + filter performance
    wr(0x43, 0x08);              // GYR_RANGE: 2000 dps
    wr(0x7D, 0x0E);              // PWR_CTRL: accel, gyro, temperature on
    waitMs(50);
    return rd(0x41) == 0x03 && rd(0x7D) == 0x0E;
}

static bool initBmi160() {
    wr(0x7E, 0xB6);              // CMD: soft reset
    waitMs(100);
    rd(0x7F);                    // back to SPI mode
    wr(0x7E, 0x11);              // accel normal mode
    waitMs(5);
    wr(0x7E, 0x15);              // gyro normal mode
    waitMs(90);
    wr(0x40, 0x2C);              // ACC_CONF: 1600 Hz, normal filter
    wr(0x41, 0x0C);              // ACC_RANGE: 16 g
    wr(0x42, 0x2C);              // GYR_CONF: 1600 Hz, normal filter
    wr(0x43, 0x00);              // GYR_RANGE: 2000 dps
    waitMs(5);
    return rd(0x03) == 0x14 && rd(0x41) == 0x0C;   // PMU_STATUS: both normal
}

static bool initLsm6() {
    wr(0x12, 0x01);              // CTRL3_C: software reset
    waitMs(20);
    wr(0x12, 0x44);              // CTRL3_C: block data update, address auto-increment
    wr(0x13, 0x04);              // CTRL4_C: I2C off
    wr(0x10, 0x84);              // CTRL1_XL: 1.66 kHz, 16 g
    wr(0x11, 0x8C);              // CTRL2_G: 1.66 kHz, 2000 dps
    waitMs(20);
    return rd(0x10) == 0x84 && rd(0x11) == 0x8C;
}

// WHO_AM_I (reg 0x75) of the MPU / ICM-206xx family.
static const char* mpuName(uint8_t who) {
    switch (who) {
    case 0x70: return "MPU6500";
    case 0x71: return "MPU9250";
    case 0x73: return "MPU9255";
    case 0x11: return "ICM20600";
    case 0xAC: return "ICM20601";
    case 0x12: return "ICM20602";
    case 0xAF: return "ICM20608";
    case 0x98: return "ICM20689";
    case 0x20: return "ICM20690";
    default: return nullptr;
    }
}
static const char* icmName(uint8_t who) {
    switch (who) {
    case 0x47: return "ICM42688P";
    case 0x42: return "ICM42605";
    case 0x46: return "ICM42622";
    case 0x44: return "ICM42686P";
    case 0x6F: return "IIM42652";
    default: return nullptr;
    }
}

namespace imu {

static bool setupBus() {
    if (s_spi) return true;
    const auto& b = boardcfg::get();
    if (b.imuCs == boardcfg::NONE) return false;
    s_spi = new SPIClass(boardcfg::pin(b.imuMosi), boardcfg::pin(b.imuMiso), boardcfg::pin(b.imuSck));
    s_cs = boardcfg::pin(b.imuCs);
    s_align = b.imuAlign;
    return true;
}

bool begin() {
    if (!setupBus()) return false;
    pinMode(s_cs, OUTPUT);
    digitalWrite(s_cs, HIGH);
    s_spi->begin();
    waitMs(5);
    s_type = IMU_NONE;
    s_name = "NONE";
    s_accLsb = 2048.0f;
    s_gyroLsb = 16.4f;
    for (int attempt = 0; attempt < 3 && s_type == IMU_NONE; attempt++) {
        s_dummy = false;
        uint8_t who = rd(0x75);
        const char* n;
        if (who == 0x68) {
            if (initMpu(false)) { s_type = IMU_MPU6000; s_name = "MPU6000"; }
        } else if ((n = mpuName(who))) {
            if (initMpu(true)) {
                s_type = IMU_MPU6500; s_name = n;
                if (who == 0xAC) { s_accLsb = 1024.0f; s_gyroLsb = 8.2f; }   // ICM-20601: the same codes mean 32 g / 4000 dps
            }
        } else if ((n = icmName(who))) {
            if (initIcm(who == 0x44)) { s_type = IMU_ICM42688P; s_name = n; }
        } else {
            // Bosch (CHIP_ID at 0x00; the BMI270 returns a dummy byte first), then ST (WHO_AM_I at 0x0F)
            s_dummy = true;
            uint8_t bmi = rd(0x00);
            s_dummy = false;
            uint8_t st = rd(0x0F);
            if (bmi == 0x24) {
                if (initBmi270()) { s_type = IMU_BMI270; s_name = "BMI270"; }
            } else if (rd(0x00) == 0xD1) {
                if (initBmi160()) { s_type = IMU_BMI160; s_name = "BMI160"; }
            } else if (st == 0x6A || st == 0x6B || st == 0x6C) {
                if (initLsm6()) {
                    s_type = IMU_LSM6DS;
                    s_name = st == 0x6A ? "LSM6DSL" : st == 0x6B ? "LSM6DSR" : "LSM6DSO";
                    s_accLsb = 1.0f / 0.000488f;   // 0.488 mg per count
                    s_gyroLsb = 1.0f / 0.070f;     // 70 mdps per count
                }
            }
        }
        if (s_type != IMU_BMI270) s_dummy = false;
        if (s_type == IMU_NONE) waitMs(20);
    }
    s_sameCount = 0;
    return s_type != IMU_NONE;
}

static inline int16_t be16(const uint8_t* p) { return (int16_t)((p[0] << 8) | p[1]); }

static inline int16_t le16(const uint8_t* p) { return (int16_t)(p[0] | (p[1] << 8)); }

bool read(ImuReading& r) {
    if (s_type == IMU_NONE) return false;
    uint8_t buf[24];
    uint8_t* b = buf;            // the 12-14 sample bytes checked for a dead bus
    int n = 14;
    int16_t ax, ay, az, gx, gy, gz, t;
    switch (s_type) {
    case IMU_ICM42688P:
        rdBurst(0x1D, b, 14);    // TEMP, ACCEL XYZ, GYRO XYZ (big endian)
        t = be16(b);
        ax = be16(b + 2); ay = be16(b + 4); az = be16(b + 6);
        gx = be16(b + 8); gy = be16(b + 10); gz = be16(b + 12);
        r.tempC = t / 132.48f + 25.0f;
        break;
    case IMU_BMI270:
        rdBurst(0x0C, b, 24);    // ACC XYZ, GYR XYZ (little endian) ... TEMPERATURE at 0x22
        ax = le16(b); ay = le16(b + 2); az = le16(b + 4);
        gx = le16(b + 6); gy = le16(b + 8); gz = le16(b + 10);
        t = le16(b + 22);
        r.tempC = t == (int16_t)0x8000 ? 23.0f : t / 512.0f + 23.0f;
        n = 12;
        break;
    case IMU_BMI160:
        rdBurst(0x0C, b, 22);    // GYR XYZ, ACC XYZ (little endian) ... TEMPERATURE at 0x20
        gx = le16(b); gy = le16(b + 2); gz = le16(b + 4);
        ax = le16(b + 6); ay = le16(b + 8); az = le16(b + 10);
        t = le16(b + 20);
        r.tempC = t == (int16_t)0x8000 ? 23.0f : t / 512.0f + 23.0f;
        n = 12;
        break;
    case IMU_LSM6DS:
        rdBurst(0x20, b, 14);    // TEMP, GYRO XYZ, ACCEL XYZ (little endian)
        t = le16(b);
        gx = le16(b + 2); gy = le16(b + 4); gz = le16(b + 6);
        ax = le16(b + 8); ay = le16(b + 10); az = le16(b + 12);
        r.tempC = t / 256.0f + 25.0f;
        break;
    default:
        rdBurst(0x3B, b, 14);    // ACCEL XYZ, TEMP, GYRO XYZ (big endian)
        ax = be16(b); ay = be16(b + 2); az = be16(b + 4);
        t = be16(b + 6);
        gx = be16(b + 8); gy = be16(b + 10); gz = be16(b + 12);
        r.tempC = (s_type == IMU_MPU6000) ? t / 340.0f + 36.53f : t / 333.87f + 21.0f;
        break;
    }

    // Sanity: a dead bus reads all 0x00 or 0xFF; a hung chip repeats exactly
    // the same bytes (real sensors always have noise in the LSBs).
    bool allSame = true, allFF = true, all00 = true;
    for (int i = 0; i < n; i++) {
        if (b[i] != s_lastRaw[i]) allSame = false;
        if (b[i] != 0xFF) allFF = false;
        if (b[i] != 0x00) all00 = false;
        s_lastRaw[i] = b[i];
    }
    if (allFF || all00) { s_err++; return false; }
    if (allSame) { if (++s_sameCount > 50) { s_err++; return false; } }
    else s_sameCount = 0;

    // Chip -> board frame alignment (from ArduPilot hwdef for this board):
    //   MPU6000/6500: ROTATION_YAW_270 : x' =  y, y' = -x
    //   ICM42688P   : ROTATION_YAW_180 : x' = -x, y' = -y
    // The rocket's long axis is learned automatically on the pad, so this
    // only affects which way roll/pitch are labelled.
    float fa[3], fg[3];
    if (s_align) {
        // Betaflight sensor_align: 1 CW0 ... 4 CW270, 5-8 the same flipped.
        auto rot = [](uint8_t a, float x, float y, float z, float* o) {
            switch (a) {
                case 2: o[0] = y; o[1] = -x; o[2] = z; break;
                case 3: o[0] = -x; o[1] = -y; o[2] = z; break;
                case 4: o[0] = -y; o[1] = x; o[2] = z; break;
                case 5: o[0] = -x; o[1] = y; o[2] = -z; break;
                case 6: o[0] = y; o[1] = x; o[2] = -z; break;
                case 7: o[0] = x; o[1] = -y; o[2] = -z; break;
                case 8: o[0] = -y; o[1] = -x; o[2] = -z; break;
                default: o[0] = x; o[1] = y; o[2] = z; break;
            }
        };
        rot(s_align, ax, ay, az, fa);
        rot(s_align, gx, gy, gz, fg);
    }
#ifdef BOARD_FOXEER_H743
    else if (s_type == IMU_ICM42688P) {
        fa[0] = -ax; fa[1] = -ay; fa[2] = az;
        fg[0] = -gx; fg[1] = -gy; fg[2] = gz;
    } else {
        fa[0] = ay; fa[1] = -ax; fa[2] = az;
        fg[0] = gy; fg[1] = -gx; fg[2] = gz;
    }
#else
    else {                       // other boards: chip axes = board axes unless an alignment is set
        fa[0] = ax; fa[1] = ay; fa[2] = az;
        fg[0] = gx; fg[1] = gy; fg[2] = gz;
    }
#endif
    r.saturated = false;
    for (int i = 0; i < 3; i++) {
        if (fa[i] >= 32700 || fa[i] <= -32700) r.saturated = true;
        r.acc[i] = fa[i] / s_accLsb * G;
        r.gyro[i] = fg[i] / s_gyroLsb * DEG2RAD;
    }
    return true;
}

ImuType type() { return s_type; }
const char* typeName() { return s_name; }
uint32_t errors() { return s_err; }

void probe(Print& out) {
    // Diagnostic: read ID registers of every gyro family with several SPI modes/speeds.
    if (!setupBus()) { out.print("no IMU pins in the board config\r\n"); return; }
    pinMode(s_cs, OUTPUT);
    digitalWrite(s_cs, HIGH);
    s_spi->begin();
    const uint8_t modes[] = {SPI_MODE0, SPI_MODE3};
    const uint32_t speeds[] = {500000, 1000000, 4000000};
    for (uint8_t m : modes) for (uint32_t hz : speeds) {
        SPISettings st(hz, MSBFIRST, (SPIMode)m);
        uint8_t r[4];
        // reg 0x75 (MPU/ICM WHO_AM_I), reg 0x00 with dummy byte (BMI270/BMI160 CHIP_ID), reg 0x00 plain (LSM)
        s_spi->beginTransaction(st); digitalWrite(s_cs, LOW); s_spi->transfer(0x75 | 0x80); r[0] = s_spi->transfer(0); digitalWrite(s_cs, HIGH); s_spi->endTransaction();
        delayMicroseconds(50);
        s_spi->beginTransaction(st); digitalWrite(s_cs, LOW); s_spi->transfer(0x00 | 0x80); s_spi->transfer(0); r[1] = s_spi->transfer(0); digitalWrite(s_cs, HIGH); s_spi->endTransaction();
        delayMicroseconds(50);
        s_spi->beginTransaction(st); digitalWrite(s_cs, LOW); s_spi->transfer(0x0F | 0x80); r[2] = s_spi->transfer(0); digitalWrite(s_cs, HIGH); s_spi->endTransaction();
        out.printf("mode%d %7luHz  reg75=%02X  bmi_chipid=%02X  reg0F=%02X\r\n", m == SPI_MODE0 ? 0 : 3, (unsigned long)hz, r[0], r[1], r[2]);
    }
    s_dbg = &out;
    out.printf("begin() -> %d type=%s\r\n", begin(), typeName());
    if (rd(0x75) == 0x68 || rd(0x75) == 0x70) {
        bool ok = initMpu(rd(0x75) == 0x70);
        s_dbg = nullptr;
        const uint8_t regs[] = {0x6B, 0x6C, 0x6A, 0x19, 0x1A, 0x1B, 0x1C};
        out.printf("initMpu -> %d  readback:", ok);
        for (uint8_t r : regs) out.printf(" %02X=%02X", r, rd(r));
        out.print("\r\n");
        uint8_t b[14]; rdBurst(0x3B, b, 14);
        out.print("data:");
        for (int i = 0; i < 14; i++) out.printf(" %02X", b[i]);
        out.print("\r\n");
    }
    out.print("expect: reg75 68=MPU6000 70=MPU6500 71/73=MPU925x 11/AC/12/AF/98/20=ICM206xx 47/42/46/44/6F=ICM426xx  bmi 24=BMI270 D1=BMI160  reg0F 6A/6B/6C=LSM6DS\r\n");
}

}  // namespace imu
