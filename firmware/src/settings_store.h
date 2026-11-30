// Small persistent settings blob in the STM32H743's internal flash (the last
// 128 KB sector of bank 2, 0x081E0000), so the configurator can change a few
// things without reflashing. The firmware image never reaches that sector and
// the web flasher only erases the sectors an image uses, so settings survive
// firmware updates (a "full chip erase" clears them).
//
// Append-only: each save writes a new 256-byte record after the last one;
// the newest record with a good CRC wins. The sector is erased only when it is
// full (every ~500 saves), with the watchdog fed while the erase runs.
#pragma once
#include <stdint.h>
#include <stddef.h>

namespace store {
constexpr size_t MAX_PAYLOAD = 224;
// Copies the newest saved payload of `kind` into `out`. Returns its length, 0 if none.
size_t load(uint32_t kind, void* out, size_t cap);
bool save(uint32_t kind, const void* data, size_t n);
}
