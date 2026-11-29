#include "settings.h"
#include <Preferences.h>
#include <math.h>

Settings S;

static bool valid(const Settings& s, const char*& why) {
    if (s.freqMHz < 150 || s.freqMHz > 960) { why = "f must be 150..960 MHz"; return false; }
    if (s.sf < 5 || s.sf > 12) { why = "sf must be 5..12"; return false; }
    const float bws[] = {62.5f, 125.0f, 250.0f, 500.0f};
    bool okBw = false;
    for (float b : bws) if (fabsf(s.bwKHz - b) < 0.01f) okBw = true;
    if (!okBw) { why = "bw must be 62.5, 125, 250 or 500"; return false; }
    if (s.cr < 5 || s.cr > 8) { why = "cr must be 5..8"; return false; }
    if (s.powerDbm < -9 || s.powerDbm > 22) { why = "p must be -9..22 dBm"; return false; }
    return true;
}

void settingsLoad() {
    Preferences p;
    p.begin("prslora", true);
    Settings s;
    s.freqMHz = p.getFloat("f", s.freqMHz);
    s.sf = p.getUChar("sf", s.sf);
    s.bwKHz = p.getFloat("bw", s.bwKHz);
    s.cr = p.getUChar("cr", s.cr);
    s.powerDbm = p.getChar("p", s.powerDbm);
    s.net = p.getUChar("net", s.net);
    p.end();
    const char* why;
    if (valid(s, why)) S = s;
}

void settingsSave() {
    Preferences p;
    p.begin("prslora", false);
    p.putFloat("f", S.freqMHz);
    p.putUChar("sf", S.sf);
    p.putFloat("bw", S.bwKHz);
    p.putUChar("cr", S.cr);
    p.putChar("p", S.powerDbm);
    p.putUChar("net", S.net);
    p.end();
}

void settingsPrint(Print& out) {
    out.printf("# CFG f=%.3f sf=%u bw=%g cr=%u p=%d net=%u role=%s fw=%s\n", S.freqMHz, S.sf, S.bwKHz, S.cr, S.powerDbm,
               S.net, PRS_ROLE, PRS_LORA_FW);
}

bool settingsCommand(const char* line, Print& out, bool& changed) {
    changed = false;
    if (strncmp(line, "CFG", 3) != 0) return false;
    const char* p = line + 3;
    while (*p == ' ') p++;
    if (*p == '?' || *p == 0) { settingsPrint(out); return true; }
    Settings s = S;
    if (!strncmp(p, "defaults", 8)) s = Settings();
    else {
        char buf[128];
        strncpy(buf, p, sizeof buf - 1);
        buf[sizeof buf - 1] = 0;
        for (char* tok = strtok(buf, " "); tok; tok = strtok(nullptr, " ")) {
            char* eq = strchr(tok, '=');
            if (!eq) { out.printf("# CFG ERR bad token '%s'\n", tok); return true; }
            *eq = 0;
            float v = atof(eq + 1);
            if (!strcmp(tok, "f")) s.freqMHz = v;
            else if (!strcmp(tok, "sf")) s.sf = (uint8_t)v;
            else if (!strcmp(tok, "bw")) s.bwKHz = v;
            else if (!strcmp(tok, "cr")) s.cr = (uint8_t)v;
            else if (!strcmp(tok, "p")) s.powerDbm = (int8_t)v;
            else if (!strcmp(tok, "net")) s.net = (uint8_t)constrain((int)v, 0, 255);
            else { out.printf("# CFG ERR unknown setting '%s'\n", tok); return true; }
        }
    }
    const char* why = "";
    if (!valid(s, why)) { out.printf("# CFG ERR %s\n", why); return true; }
    S = s;
    settingsSave();
    changed = true;
    out.print("# CFG OK\n");
    settingsPrint(out);
    return true;
}
