#include "logindex.h"
#include "flashlog.h"
#include "settings_store.h"
#include "state.h"
#include <string.h>

namespace {
constexpr uint32_t KIND = 0x3158494C;   // "LIX1"
constexpr uint8_t LAYOUT = 1, MAX = 18;     // 18 x 12 B + 4 fits one settings record
// Records written since the last start below which a new start merges into it
// (pad logging writes ~12 records/s, so about 5 s).
constexpr uint32_t MERGE_RECORDS = 60;

struct Entry { uint32_t first; uint32_t unixTime; uint16_t maxAltDm; uint8_t reason; uint8_t pad; } __attribute__((packed));
struct Index { uint8_t version, n, pad[2]; Entry e[MAX]; } __attribute__((packed));
static_assert(sizeof(Index) <= store::MAX_PAYLOAD, "log index must fit a settings record");

Index s_ix;

void save() { store::save(KIND, &s_ix, sizeof s_ix); }
}  // namespace

namespace logindex {

void begin() {
  memset(&s_ix, 0, sizeof s_ix);
  Index saved;
  uint32_t used = flashlog::usedRecords();
  if (store::load(KIND, &saved, sizeof saved) == sizeof saved && saved.version == LAYOUT && saved.n <= MAX) {
    // Stale (flash erased or replaced): drop entries past the end of the log.
    uint8_t n = 0;
    while (n < saved.n && saved.e[n].first <= used) n++;
    s_ix = saved;
    s_ix.n = n;
  }
  s_ix.version = LAYOUT;
  // A log written before there was an index: one log from the start.
  if (s_ix.n == 0 && used > 0) {
    s_ix.e[0] = {0, 0, 0, BOOT, 0};
    s_ix.n = 1;
    save();
  }
}

void start(Reason r) {
  if (!flashlog::ok() || flashlog::erasing() || flashlog::full()) return;
  uint32_t at = flashlog::usedRecords();
  if (s_ix.n && at - s_ix.e[s_ix.n - 1].first < MERGE_RECORDS) {
    // Just started one (power-up, then arm, then recording): keep one log,
    // named after the most deliberate reason.
    Entry& last = s_ix.e[s_ix.n - 1];
    if (r > last.reason) { last.reason = r; save(); }
    return;
  }
  if (s_ix.n == MAX) {                 // full: merge the two oldest
    memmove(&s_ix.e[1], &s_ix.e[2], (MAX - 2) * sizeof(Entry));
    s_ix.n--;
  }
  s_ix.e[s_ix.n++] = {at, R.gps.unixTime, 0, r, 0};
  save();
}

void clear() {
  s_ix.n = 0;
  save();
}

void noteMaxAlt(float m) {
  if (!s_ix.n || m <= 0) return;
  Entry& last = s_ix.e[s_ix.n - 1];
  uint16_t dm = (uint16_t)(m * 10 > 65535 ? 65535 : m * 10);
  if (dm > last.maxAltDm) { last.maxAltDm = dm; save(); }
}

int count() { return s_ix.n; }

bool get(int i, uint32_t& first, uint32_t& records, uint8_t& reason, uint32_t& unixTime, float& maxAltM) {
  if (i < 0 || i >= s_ix.n) return false;
  uint32_t end = i + 1 < s_ix.n ? s_ix.e[i + 1].first : flashlog::usedRecords() - flashlog::queued();
  first = s_ix.e[i].first;
  records = end > first ? end - first : 0;
  reason = s_ix.e[i].reason;
  unixTime = s_ix.e[i].unixTime;
  maxAltM = s_ix.e[i].maxAltDm / 10.0f;
  return true;
}

}  // namespace logindex
