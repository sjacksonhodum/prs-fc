// Battery voltage / current from the board's ADC dividers.
#pragma once
#include "state.h"
namespace power {
void begin();
void poll(PowerState& p);   // call every loop (internally ~50 Hz)
}
