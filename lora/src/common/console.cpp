#include "console.h"
#include "settings.h"
#include <Update.h>
#include "mbedtls/base64.h"

static bool s_ota = false;
static uint32_t s_otaSize = 0, s_otaDone = 0, s_otaMs = 0;

bool otaActive() {
    // an update nobody finishes (cable pulled) times out after 20 s
    if (s_ota && millis() - s_otaMs > 20000) {
        Update.abort();
        s_ota = false;
    }
    return s_ota;
}

uint32_t crc32Update(uint32_t crc, const uint8_t* p, size_t n) {
    crc = ~crc;
    for (size_t i = 0; i < n; i++) {
        crc ^= p[i];
        for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1)));
    }
    return ~crc;
}

bool consoleLine(const char* line, Print& out, bool& radioChanged) {
    radioChanged = false;
    if (!strncmp(line, "@PRS ", 5)) line += 5;
    if (settingsCommand(line, out, radioChanged)) return true;

    if (!strcmp(line, "ID?")) {
        out.printf("# PRS-LORA %s %s\n", PRS_ROLE, PRS_LORA_FW);
        return true;
    }
    if (!strncmp(line, "OTAW ", 5)) {
        unsigned long off = 0, crc = 0;
        char b64[1100];
        if (!s_ota) { out.print("# OTA ERR not started\n"); return true; }
        if (sscanf(line + 5, "%lu %lx %1099s", &off, &crc, b64) != 3) { out.print("# OTA ERR bad chunk line\n"); return true; }
        s_otaMs = millis();
        if (off < s_otaDone) { out.printf("# OTA OK %lu\n", (unsigned long)s_otaDone); return true; }   // a repeat: already written
        if (off != s_otaDone) { out.printf("# OTA ERR expected offset %lu\n", (unsigned long)s_otaDone); return true; }
        uint8_t data[800];
        size_t n = 0;
        if (mbedtls_base64_decode(data, sizeof data, &n, (const uint8_t*)b64, strlen(b64)) != 0 || !n) {
            out.print("# OTA ERR bad base64\n");
            return true;
        }
        if (crc32Update(0, data, n) != crc) { out.printf("# OTA ERR crc at %lu, resend\n", off); return true; }
        if (Update.write(data, n) != n) {
            out.printf("# OTA ERR write: %s\n", Update.errorString());
            Update.abort();
            s_ota = false;
            return true;
        }
        s_otaDone += n;
        out.printf("# OTA OK %lu\n", (unsigned long)s_otaDone);
        return true;
    }
    if (!strncmp(line, "OTA ", 4)) {
        unsigned long size = strtoul(line + 4, nullptr, 10);
        if (s_ota) Update.abort();
        if (size < 1024 || !Update.begin(size, U_FLASH)) {
            out.printf("# OTA ERR begin: %s\n", Update.errorString());
            s_ota = false;
            return true;
        }
        s_ota = true;
        s_otaSize = size;
        s_otaDone = 0;
        s_otaMs = millis();
        out.print("# OTA READY\n");
        return true;
    }
    if (!strcmp(line, "OTAEND")) {
        if (!s_ota) { out.print("# OTA ERR not started\n"); return true; }
        s_ota = false;
        if (s_otaDone != s_otaSize) { Update.abort(); out.print("# OTA ERR incomplete\n"); return true; }
        // end() checks the image (checksum + SHA-256) before making it the boot image
        if (!Update.end(true)) { out.printf("# OTA ERR verify: %s\n", Update.errorString()); return true; }
        out.print("# OTA DONE, restarting\n");
        out.flush();
        delay(300);
        ESP.restart();
        return true;
    }
    if (!strcmp(line, "OTAABORT")) {
        if (s_ota) Update.abort();
        s_ota = false;
        out.print("# OTA aborted\n");
        return true;
    }
    return false;
}
