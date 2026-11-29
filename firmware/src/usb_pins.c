// Override of the STM32 core's USB pin map (declared WEAK in the variant).
//
// The generic H743 variant lists PA8 (SOF), PA9 (VBUS sense) and PA10 (ID) as
// USB pins, and the USB driver reconfigures every pin in this list whenever
// it initialises. On the Foxeer H743, PA9/PA10 are the T1/R1 pads (ELRS
// receiver UART) and PA8 is the LED-strip pad - USB taking them over silently
// breaks the radio link. This board only uses the USB data pins.
#include "PeripheralPins.h"

const PinMap PinMap_USB_OTG_FS[] = {
  {PA_11, USB_OTG_FS, STM_PIN_DATA(STM_MODE_AF_PP, GPIO_PULLUP, GPIO_AF10_OTG1_FS)}, // USB_OTG_FS_DM
  {PA_12, USB_OTG_FS, STM_PIN_DATA(STM_MODE_AF_PP, GPIO_PULLUP, GPIO_AF10_OTG1_FS)}, // USB_OTG_FS_DP
  {NC,    NP,         0}
};
