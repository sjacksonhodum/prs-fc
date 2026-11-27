# Enable the second USB serial port ("data") that the configurator talks to.
# The first port stays the CircuitPython console for log lines.
import usb_cdc
usb_cdc.enable(console=True, data=True)
