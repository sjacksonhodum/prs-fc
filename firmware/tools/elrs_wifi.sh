#!/usr/bin/env bash
# Talk to an ExpressLRS device's WiFi web UI over a USB WiFi dongle while the
# computer stays on ethernet for internet.
#
#   tools/elrs_wifi.sh scan            # look for ExpressLRS access points
#   tools/elrs_wifi.sh tx|rx           # connect the dongle to "ExpressLRS TX"/"RX"
#   tools/elrs_wifi.sh config          # print the device's config (JSON) from 10.0.0.1
#   tools/elrs_wifi.sh off             # disconnect the dongle
#
# The connection is created with ipv4.never-default=yes, so only 10.0.0.0/24
# goes over WiFi; the default route (internet) stays on ethernet.
set -euo pipefail
IFACE="${ELRS_IFACE:-wlan1}"          # the RTL8188EUS dongle
PASS="expresslrs"                     # ELRS default AP password

case "${1:-}" in
  scan)
    nmcli dev wifi rescan ifname "$IFACE" 2>/dev/null || true
    sleep 3
    nmcli -f SSID,SIGNAL,CHAN dev wifi list ifname "$IFACE" | { grep -i expresslrs || echo "no ExpressLRS AP found (enable WiFi on the device first)"; }
    ;;
  tx|rx)
    SSID="ExpressLRS $(echo "$1" | tr a-z A-Z)"
    NAME="elrs-$1"
    nmcli con delete "$NAME" >/dev/null 2>&1 || true
    nmcli con add type wifi ifname "$IFACE" con-name "$NAME" ssid "$SSID" \
      wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$PASS" \
      ipv4.method auto ipv4.never-default yes ipv6.method disabled \
      connection.autoconnect no >/dev/null
    nmcli con up "$NAME"
    echo "connected $IFACE to '$SSID'. Web UI: http://10.0.0.1   (internet still via: $(ip route show default | awk '{print $5}'))"
    ;;
  config)
    curl -s --max-time 5 --interface "$IFACE" http://10.0.0.1/config | python3 -m json.tool
    ;;
  off)
    for n in elrs-tx elrs-rx; do nmcli con down "$n" >/dev/null 2>&1 || true; done
    echo "dongle disconnected"
    ;;
  *)
    sed -n 2,12p "$0"; exit 1 ;;
esac
