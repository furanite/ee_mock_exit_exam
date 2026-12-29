#!/bin/bash
# Turns the Pi's own Wi-Fi into the exam network, with no router and no internet (Raspberry Pi OS Bookworm
# or newer, which uses NetworkManager). Students join the Wi-Fi and open https://exam.local
#
#     sudo bash deploy/setup-wifi.sh "EE-Exam" "a-wifi-password"
#     sudo bash deploy/setup-wifi.sh --remove
#
# IMPORTANT, before relying on this for a class:
#   - The Wi-Fi chip built into a Raspberry Pi serves roughly 10 to 20 devices well. For a larger group use a
#     real access point or the lab's wired network, and keep this for small rooms and rehearsals.
#   - While the Pi is its own access point it cannot also join another Wi-Fi network.
#   - Run deploy/install.sh first. The certificate it makes already covers this network's address (10.42.0.1).
set -euo pipefail

CON="ee-exam-ap"
ADDR="10.42.0.1"
[ "$(id -u)" = "0" ] || { echo "Run this with sudo." >&2; exit 1; }
command -v nmcli >/dev/null || { echo "NetworkManager (nmcli) is not installed. This script needs Raspberry Pi OS Bookworm or newer." >&2; exit 1; }

if [ "${1:-}" = "--remove" ]; then
  nmcli connection delete "$CON" 2>/dev/null || true
  rm -f /etc/NetworkManager/dnsmasq-shared.d/ee-exam.conf /etc/ee-exam/no-forward.nft
  systemctl disable --now ee-exam-no-forward.service 2>/dev/null || true
  rm -f /etc/systemd/system/ee-exam-no-forward.service
  systemctl daemon-reload
  echo "The exam Wi-Fi network was removed."
  exit 0
fi

SSID="${1:-}"; PASS="${2:-}"
if [ -z "$SSID" ] || [ "${#SSID}" -gt 32 ]; then echo "Give the network name (1 to 32 characters) and a password:  sudo bash deploy/setup-wifi.sh \"EE-Exam\" \"password\"" >&2; exit 2; fi
if [ "${#PASS}" -lt 8 ] || [ "${#PASS}" -gt 63 ]; then echo "The Wi-Fi password must be 8 to 63 characters long." >&2; exit 2; fi
IFACE="$(nmcli -t -f DEVICE,TYPE device | awk -F: '$2=="wifi"{print $1; exit}')"
[ -n "$IFACE" ] || { echo "No Wi-Fi device was found on this Pi." >&2; exit 1; }
rfkill unblock wifi 2>/dev/null || true

# Names for this Pi on its own network. "exam.local" also works through mDNS; these lines cover computers
# that only ask the network's name server.
mkdir -p /etc/NetworkManager/dnsmasq-shared.d /etc/ee-exam
cat > /etc/NetworkManager/dnsmasq-shared.d/ee-exam.conf <<CONF
address=/exam.local/$ADDR
address=/exam.lan/$ADDR
address=/exam/$ADDR
CONF

# The Pi must never pass students' traffic on to another network (for example a cable that reaches the internet).
cat > /etc/ee-exam/no-forward.nft <<'NFT'
table inet ee_exam
delete table inet ee_exam
table inet ee_exam {
  chain forward {
    type filter hook forward priority -10; policy drop;
  }
}
NFT
cat > /etc/systemd/system/ee-exam-no-forward.service <<'UNIT'
[Unit]
Description=EE Mock Exit Exam: never route traffic between networks
After=network-pre.target
Before=NetworkManager.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/ee-exam/no-forward.nft

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
if command -v nft >/dev/null; then
  systemctl enable --now ee-exam-no-forward.service
else
  echo "Note: nft is not installed, so traffic forwarding is not blocked. Do not connect the Pi to another network by cable during an exam."
fi

nmcli connection delete "$CON" 2>/dev/null || true
nmcli connection add type wifi ifname "$IFACE" con-name "$CON" autoconnect yes ssid "$SSID" \
  802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 \
  ipv4.method shared ipv4.addresses "$ADDR/24" ipv6.method disabled \
  wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.psk "$PASS" \
  connection.autoconnect-priority 100 >/dev/null
nmcli connection up "$CON"

cat <<DONE

The exam Wi-Fi is on.

  Network name:  $SSID
  Students open: https://exam.local   (or https://$ADDR)
  Host opens:    https://exam.local/host

It starts by itself after every boot. To remove it:  sudo bash deploy/setup-wifi.sh --remove
Remember: about 10 to 20 devices is the practical limit of the Pi's built-in Wi-Fi.
DONE
