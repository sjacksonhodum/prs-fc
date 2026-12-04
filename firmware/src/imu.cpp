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
static constexpr float ACC_LSB = 2048.0f;          // +-16 g on all three chips
static constexpr float GYRO_LSB = 16.4f;           // +-2000 dps on all three chips
static constexpr float DEG2RAD = 0.0174532925f;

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

static bool initIcm() {
    wr(0x76, 0x00);              // REG_BANK_SEL = 0
    wr(0x11, 0x01);              // DEVICE_CONFIG: soft reset
    waitMs(10);
    wr(0x76, 0x00);
    wr(0x4E, 0x0F);              // PWR_MGMT0: gyro + accel low-noise mode
    waitMs(50);                   // gyro start-up time
    wr(0x4F, 0x06);              // GYRO_CONFIG0: 2000 dps, 1 kHz ODR
    wr(0x50, 0x06);              // ACCEL_CONFIG0: 16 g, 1 kHz ODR
    wr(0x52, 0x11);              // GYRO_ACCEL_CONFIG0: UI filter BW ODR/4
    waitMs(5);
    return rd(0x4F) == 0x06 && rd(0x50) == 0x06;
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
    for (int attempt = 0; attempt < 3 && s_type == IMU_NONE; attempt++) {
        uint8_t who = rd(0x75);
        if (who == 0x68) s_type = initMpu(false) ? IMU_MPU6000 : IMU_NONE;
        else if (who == 0x70 || who == 0x12 || who == 0x98 || who == 0xAF) s_type = initMpu(true) ? IMU_MPU6500 : IMU_NONE;   // MPU6500, ICM20602/20689/20608
        else if (who == 0x47) s_type = initIcm() ? IMU_ICM42688P : IMU_NONE;
        if (s_type == IMU_NONE) waitMs(20);
    }
    s_sameCount = 0;
    return s_type != IMU_NONE;
}

static inline int16_t be16(const uint8_t* p) { return (int16_t)((p[0] << 8) | p[1]); }

bool read(ImuReading& r) {
    if (s_type == IMU_NONE) return false;
    uint8_t b[14];
    int16_t ax, ay, az, gx, gy, gz, t;
    if (s_type == IMU_ICM42688P) {
        rdBurst(0x1D, b, 14);    // TEMP, ACCEL XYZ, GYRO XYZ
        t = be16(b);
        ax = be16(b + 2); ay = be16(b + 4); az = be16(b + 6);
        gx = be16(b + 8); gy = be16(b + 10); gz = be16(b + 12);
        r.tempC = t / 132.48f + 25.0f;
    } else {
        rdBurst(0x3B, b, 14);    // ACCEL XYZ, TEMP, GYRO XYZ
        ax = be16(b); ay = be16(b + 2); az = be16(b + 4);
        t = be16(b + 6);
        gx = be16(b + 8); gy = be16(b + 10); gz = be16(b + 12);
        r.tempC = (s_type == IMU_MPU6000) ? t / 340.0f + 36.53f : t / 333.87f + 21.0f;
    }

    // Sanity: a dead bus reads all 0x00 or 0xFF; a hung chip repeats exactly
    // the same bytes (real sensors always have noise in the LSBs).
    bool allSame = true, allFF = true, all00 = true;
    for (int i = 0; i < 14; i++) {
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
    } else if (s_type == IMU_ICM42688P) {
        fa[0] = -ax; fa[1] = -ay; fa[2] = az;
        fg[0] = -gx; fg[1] = -gy; fg[2] = gz;
    } else {
        fa[0] = ay; fa[1] = -ax; fa[2] = az;
        fg[0] = gy; fg[1] = -gx; fg[2] = gz;
    }
    r.saturated = false;
    for (int i = 0; i < 3; i++) {
        if (fa[i] >= 32700 || fa[i] <= -32700) r.saturated = true;
        r.acc[i] = fa[i] / ACC_LSB * G;
        r.gyro[i] = fg[i] / GYRO_LSB * DEG2RAD;
    }
    return true;
}

ImuType type() { return s_type; }
const char* typeName() {
    switch (s_type) {
    case IMU_MPU6000: return "MPU6000";
    case IMU_MPU6500: return "MPU6500";
    case IMU_ICM42688P: return "ICM42688P";
    default: return "NONE";
    }
}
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
    out.print("expect: 68=MPU6000 70=MPU6500 47=ICM42688P 42=ICM42605  bmi 24=BMI270 D1=BMI160\r\n");
}

}  // namespace imu
