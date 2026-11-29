// Great-circle distance / bearing between two GPS points.
#pragma once
#include <math.h>
#include <stdint.h>

static inline void geoDistBearing(int32_t lat1e7, int32_t lon1e7, int32_t lat2e7, int32_t lon2e7,
                                  float& distM, float& bearingDeg) {
    const double D2R = 3.14159265358979 / 180.0;
    double la1 = lat1e7 * 1e-7 * D2R, la2 = lat2e7 * 1e-7 * D2R;
    double dla = la2 - la1;
    double dlo = (lon2e7 - lon1e7) * 1e-7 * D2R;
    double a = sin(dla / 2) * sin(dla / 2) + cos(la1) * cos(la2) * sin(dlo / 2) * sin(dlo / 2);
    double c = 2 * atan2(sqrt(a), sqrt(1 - a));
    distM = (float)(6371000.0 * c);
    double y = sin(dlo) * cos(la2);
    double x = cos(la1) * sin(la2) - sin(la1) * cos(la2) * cos(dlo);
    double b = atan2(y, x) / D2R;
    if (b < 0) b += 360.0;
    bearingDeg = (float)b;
}

static inline const char* compass8(float deg) {
    static const char* n[] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
    int i = (int)((deg + 22.5f) / 45.0f) & 7;
    return n[i];
}
