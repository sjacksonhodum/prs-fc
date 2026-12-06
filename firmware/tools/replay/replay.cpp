// Replays an Altimeter Cloud (Nano) CSV through PRS-FC's FlightComputer.
//   replay <csv> <baro|imu> > out.csv   (normally run by replay.py)
#include "flight.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <string>
#include <vector>
#include <sstream>
#include <fstream>

struct Row { double t, alt, raw, ax, ay, az, gx, gy, gz, temp; };

int main(int argc, char** argv) {
  std::ifstream f(argv[1]);
  bool imu = argc > 2 && !strcmp(argv[2], "imu");
  std::string line;
  std::vector<std::string> head;
  std::vector<Row> rows;
  while (std::getline(f, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.rfind("Time(ms)", 0) == 0) {
      std::stringstream ss(line); std::string c;
      while (std::getline(ss, c, ',')) head.push_back(c);
      continue;
    }
    if (head.empty() || line.empty()) continue;
    std::vector<double> v; std::stringstream ss(line); std::string c;
    while (std::getline(ss, c, ',')) v.push_back(c.empty() ? NAN : atof(c.c_str()));
    auto col = [&](const char* n) { for (size_t i = 0; i < head.size(); i++) if (head[i] == n && i < v.size()) return v[i]; return (double)NAN; };
    rows.push_back({col("Time(ms)"), col("Altitude(m)"), col("Raw altitude(m)"), col("acceleration_x(mG)"), col("acceleration_y(mG)"), col("acceleration_z(mG)"),
                    col("gyro_x"), col("gyro_y"), col("gyro_z"), col("Board temp(C)")});
  }
  if (rows.empty()) { fprintf(stderr, "no rows\n"); return 1; }
  const double P0 = 101325.0;
  auto pres = [&](double h) { return P0 * pow(1.0 - h / 44330.77, 1.0 / 0.190263); };
  FlightComputer fc;
  FlightConfig cfg;
  fc.begin(cfg);
  fc.setBaroHealthy(true);
  fc.setImuHealthy(imu);
  // 4 s on the pad before the log starts (the log's first sample, held), so it calibrates.
  size_t k = 0;
  while (k < rows.size() && rows[k].ax == 0 && rows[k].ay == 0 && rows[k].az == 0) k++;
  const Row& r0 = rows[k < rows.size() ? k : 0];
  uint32_t t = 1000;
  double T0 = rows[0].t;
  auto feed = [&](const Row& r, uint32_t now, float dt) {
    if (imu && (r.ax != 0 || r.ay != 0 || r.az != 0)) {
      float a[3] = {(float)(r.ax * 9.80665e-3), (float)(r.ay * 9.80665e-3), (float)(r.az * 9.80665e-3)};
      float g[3] = {(float)(r.gx * M_PI / 180), (float)(r.gy * M_PI / 180), (float)(r.gz * M_PI / 180)};
      for (int i = 0; i < 3; i++) if (std::isnan(a[i])) a[i] = 0;
      for (int i = 0; i < 3; i++) if (std::isnan(g[i])) g[i] = 0;
      bool sat = fabsf(a[0]) > 15.9f * 9.8f || fabsf(a[1]) > 15.9f * 9.8f || fabsf(a[2]) > 15.9f * 9.8f;
      fc.onImu(now, a, g, dt, sat);
    }
    fc.onBaro(now, (float)pres(r.raw), std::isnan(r.temp) ? 20.0f : (float)r.temp);
    fc.tick(now);
  };
  fc.tick(t);
  Row pad = r0; pad.gx = pad.gy = pad.gz = 0;      // a quiet pad, long enough to calibrate
  for (int i = 0; i < 4000 / 7; i++) { t += 7; feed(pad, t, 0.007f); }
  uint32_t base = t;
  printf("t,raw,nano,prs,vel,state\n");
  double last = T0, tLaunch = NAN, tApo = NAN;
  int prevState = (int)fc.state();
  for (auto& r : rows) {
    uint32_t now = base + (uint32_t)(r.t - T0);
    float dt = (float)((r.t - last) / 1000.0); last = r.t;
    if (dt <= 0) dt = 0.007f;
    feed(r, now, dt);
    int st = (int)fc.state();
    if (st != prevState) { if (std::isnan(tLaunch) && fc.launchMs()) tLaunch = r.t; if (st == 5 && std::isnan(tApo)) tApo = r.t; prevState = st; }
    printf("%.1f,%.3f,%.3f,%.3f,%.3f,%d\n", r.t - T0, r.raw, r.alt, fc.altM(), fc.velMs(), (int)fc.state());
  }
  fprintf(stderr, "%.1f launch@%.0f apogee@%.0f", fc.maxAltM(), tLaunch, tApo);
  return 0;
}
