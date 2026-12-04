// Board selection. Each PlatformIO env defines one BOARD_<NAME>; see docs/PORTING.md.
#pragma once

#if defined(BOARD_FOXEER_H743)
#include "boards/foxeer_h743.h"
#elif defined(BOARD_GENERIC)
#include "boards/generic.h"
#else
#error "No board selected: add -DBOARD_<NAME> to the PlatformIO env (docs/PORTING.md)"
#endif
