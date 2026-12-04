// Override of the STM32 core's USB pin map (declared WEAK in the variant).
//
// The generic variants list PA8 (SOF), PA9 (VBUS sense) and PA10 (ID) as USB
// pins, and the USB driver reconfigures every pin in this list whenever it
// initialises. On flight controllers PA9/PA10 are usually UART1 and PA8 a
// motor or LED pad, so USB taking them over silently breaks them. Only the
// data pins are used.
#include "PeripheralPins.h"

#if defined(STM32H7xx)
#define USB_AF GPIO_AF10_OTG1_FS
#else
#define USB_AF GPIO_AF10_OTG_FS
#endif

const PinMap PinMap_USB_OTG_FS[] = {
  {PA_11, USB_OTG_FS, STM_PIN_DATA(STM_MODE_AF_PP, GPIO_PULLUP, USB_AF)}, // USB_OTG_FS_DM
  {PA_12, USB_OTG_FS, STM_PIN_DATA(STM_MODE_AF_PP, GPIO_PULLUP, USB_AF)}, // USB_OTG_FS_DP
  {NC,    NP,         0}
};
