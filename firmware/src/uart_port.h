// HardwareSerial for UARTs created at run time (new), with every option in a
// known state.
//
// The STM32 core's HardwareSerial never initialises _rx_invert, _tx_invert,
// _data_invert or _written in its constructors. A global Serial object starts
// zeroed, but one made with `new` gets whatever the heap held, and begin()
// then switches on RX / TX / data inversion at random. That made the radio
// UART unreadable in both directions (2026-12-24: the FC read the radio's
// c8 09 80 4c ... as 5c 10 31 90 ..., exactly RXINV + DATAINV).
#pragma once
#include <Arduino.h>

class UartPort : public HardwareSerial {
 public:
  UartPort(PinName rx, PinName tx) : HardwareSerial(rx, tx) { clearOptions(); }
  explicit UartPort(PinName rxtx) : HardwareSerial(rxtx) { clearOptions(); }   // half duplex

 private:
  void clearOptions() {
    _written = false;
    _rx_invert = false;
    _tx_invert = false;
    _data_invert = false;
  }
};
