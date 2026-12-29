#!/bin/bash
# One-command install of the EE Mock Exit Exam on a Raspberry Pi (Raspberry Pi OS Bookworm or newer).
# Needs no internet. Run it from the unpacked app folder:
#
#     sudo bash deploy/install.sh
#
# What it does, in order:
#   1. copies the app to /opt/ee_mock_exit_exam (owned by root, read-only for the service)
#   2. creates the service user "exam" and the data folder /var/lib/ee-exam
#   3. makes an HTTPS certificate signed by a certificate authority that lives only on this Pi
#   4. names the Pi "exam" so it answers at https://exam.local, and sets the time zone
#   5. asks for the host password (first install only)
#   6. installs and starts the service; it starts again by itself after every boot
#
# Options:
#   --no-https            plain HTTP on port 8080 (not recommended)
#   --backup-dir DIR      a mounted USB stick for automatic backups, for example /mnt/exam-backup
#   --timezone ZONE       default Asia/Riyadh
#   --keep-hostname       do not rename the Pi to "exam"
#
# Safe to run again: it updates the app and the service and keeps the data, the password and the CA.
set -euo pipefail

HTTPS=1; BACKUP=""; ZONE="Asia/Riyadh"; RENAME=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-https) HTTPS=0 ;;
    --backup-dir) BACKUP="${2:?--backup-dir needs a folder}"; shift ;;
    --timezone) ZONE="${2:?--timezone needs a zone}"; shift ;;
    --keep-hostname) RENAME=0 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

[ "$(id -u)" = "0" ] || { echo "Run this with sudo:  sudo bash deploy/install.sh" >&2; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$SRC/app/server.py" ] || { echo "Run this from the unpacked app folder (app/server.py was not found)." >&2; exit 1; }
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || { echo "Python 3.9 or newer is needed." >&2; exit 1; }
case "$BACKUP" in *[[:space:]]*) echo "The backup folder must not contain spaces." >&2; exit 2 ;; esac
if [ -n "$BACKUP" ] && [ ! -d "$BACKUP" ]; then echo "The backup folder $BACKUP does not exist. Mount the USB stick first." >&2; exit 1; fi

APP=/opt/ee_mock_exit_exam
DATA=/var/lib/ee-exam
ETC=/etc/ee-exam
step() { printf '\n== %s\n' "$1"; }

step "1/6 Copying the app to $APP"
systemctl stop ee-exam 2>/dev/null || true
mkdir -p "$APP"
for part in app deploy tools; do
  rm -rf "$APP/$part.new"
  cp -R "$SRC/$part" "$APP/$part.new"
  find "$APP/$part.new" -name __pycache__ -type d -prune -exec rm -rf {} +
  rm -rf "$APP/$part.old"
  if [ -d "$APP/$part" ]; then mv "$APP/$part" "$APP/$part.old"; fi
  mv "$APP/$part.new" "$APP/$part"
  rm -rf "$APP/$part.old"
done
cp "$SRC/CHANGELOG.md" "$SRC/README.md" "$APP/" 2>/dev/null || true
chown -R root:root "$APP"
chmod -R u=rwX,go=rX "$APP"

step "2/6 Service user and data folder"
id exam >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin exam
mkdir -p "$DATA" "$ETC"
chown exam:exam "$DATA"
chmod 700 "$DATA"
chmod 755 "$ETC"
if [ -n "$BACKUP" ]; then chown exam:exam "$BACKUP" 2>/dev/null || echo "Note: could not change the owner of $BACKUP. The user 'exam' must be able to write there."; fi

step "3/6 Name and time zone"
if [ "$RENAME" = "1" ] && command -v hostnamectl >/dev/null; then
  hostnamectl set-hostname exam
  if grep -q '^127\.0\.1\.1' /etc/hosts; then sed -i 's/^127\.0\.1\.1.*/127.0.1.1\texam/' /etc/hosts; else printf '127.0.1.1\texam\n' >> /etc/hosts; fi
  systemctl restart avahi-daemon 2>/dev/null || echo "Note: avahi-daemon is not running, so the name exam.local may not work. Use the Pi's address instead."
fi
if command -v timedatectl >/dev/null; then timedatectl set-timezone "$ZONE" || echo "Note: the time zone $ZONE could not be set."; fi

if [ "$HTTPS" = "1" ]; then
  step "4/6 HTTPS certificate"
  command -v openssl >/dev/null || { echo "openssl is missing. Install it, or run again with --no-https." >&2; exit 1; }
  # The certificate is dated from the Pi's clock, and a Pi without internet can be months behind.
  if [ ! -f "$DATA/tls/cert.pem" ]; then
    echo "The Pi's date and time now: $(date '+%A %d %B %Y, %H:%M')"
    if [ -t 0 ]; then
      printf 'Is that right (within a day)? [Y/n] '; read -r REPLY
      case "$REPLY" in
        n|N|no|No|NO) echo "Set the clock, for example:  sudo date -s \"2027-01-15 09:30\"   then run this installer again." >&2; exit 1 ;;
      esac
    else
      echo "If that is wrong, set the clock (sudo date -s \"YYYY-MM-DD HH:MM\"), delete $DATA/tls and run this installer again."
    fi
  fi
  bash "$APP/deploy/make-cert.sh" "$ETC/ca" "$DATA/tls"
  LISTEN="--port 443 --cert $DATA/tls/cert.pem --key $DATA/tls/key.pem --ca-cert $DATA/tls/ca.crt --redirect-port 80"
  CAPS="CAP_NET_BIND_SERVICE"
  URL="https://exam.local"
else
  step "4/6 HTTPS skipped (--no-https)"
  LISTEN="--port 8080"
  CAPS=""
  URL="http://exam.local:8080"
fi

step "5/6 Host password"
if sudo -u exam python3 -c "import sys; sys.path.insert(0, '$APP/app'); from exam_core import Exam; sys.exit(0 if Exam('$DATA').has_password() else 1)"; then
  echo "A host password is already set. To change it:  sudo -u exam python3 $APP/app/manage.py set-password --data $DATA"
else
  sudo -u exam python3 "$APP/app/manage.py" set-password --data "$DATA"
fi

step "6/6 Service"
BACKUP_ARG=""; RW="$DATA"
if [ -n "$BACKUP" ]; then BACKUP_ARG=" --backup-dir $BACKUP"; RW="$DATA $BACKUP"; fi
cat > /etc/systemd/system/ee-exam.service <<UNIT
# Written by deploy/install.sh. Run the installer again instead of editing this file.
[Unit]
Description=EE Mock Exit Exam
After=network.target

[Service]
User=exam
Group=exam
WorkingDirectory=$APP
# launch.py runs a signed update if one was installed from the host screen, otherwise the copy in $APP.
ExecStart=/usr/bin/python3 $APP/app/launch.py --host 0.0.0.0 $LISTEN --data $DATA --update-key $ETC/update.pub$BACKUP_ARG
Restart=always
RestartSec=2

# The service runs as an unprivileged user and can write only to its data folder.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_INET AF_INET6
RestrictNamespaces=true
LockPersonality=true
MemoryDenyWriteExecute=true
# The only privilege it keeps is opening ports 80 and 443 (none at all without HTTPS).
CapabilityBoundingSet=$CAPS
AmbientCapabilities=$CAPS
ReadWritePaths=$RW
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable ee-exam >/dev/null
systemctl restart ee-exam
sleep 3
if ! systemctl is-active --quiet ee-exam; then
  echo "The service did not start. Recent log lines:" >&2
  journalctl -u ee-exam -n 20 --no-pager >&2 || true
  exit 1
fi

ADDR="$(hostname -I 2>/dev/null | awk '{print $1}')"
SHOWN="${ADDR:-ADDRESS-OF-THE-PI}"
SUFFIX=""; if [ "$HTTPS" != "1" ]; then SUFFIX=":8080"; fi
cat <<DONE

Installed and running.

  Students open:   $URL/
  Host opens:      $URL/host        (username admin, the password you just set)
  By address:      ${URL%%://*}://$SHOWN$SUFFIX/

DONE
if [ "$HTTPS" = "1" ]; then cat <<DONE
To stop the browser warning on lab computers, install this Pi's CA certificate on them once.
It can be downloaded on each computer from  http://$SHOWN/ca.crt
(Windows: open the file, Install Certificate, Local Machine, "Trusted Root Certification Authorities".)
Until then, students can click through the warning; the connection is encrypted either way.

DONE
fi
echo "Next: sign in as host, open System health, and correct the date and time if it says so."
