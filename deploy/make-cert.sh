#!/bin/bash
# Makes the HTTPS certificate for the exam server, signed by a small certificate authority (CA) that lives
# only on this Pi. Lab computers that are told once to trust the CA never show a browser warning.
#
#   sudo bash deploy/make-cert.sh                 # normal use on the Pi
#   bash deploy/make-cert.sh CA_DIR OUT_DIR       # other folders (used by the tests)
#
# Run it again whenever the Pi's address or name changes, or when System health says the certificate is
# about to run out. The CA is kept, so computers that already trust it need nothing new.
set -euo pipefail

CA_DIR="${1:-/etc/ee-exam/ca}"
OUT_DIR="${2:-/var/lib/ee-exam/tls}"
OWNER="${EE_EXAM_USER:-exam}"
EXTRA_NAMES="${EE_EXAM_NAMES:-}"          # more names or addresses, separated by spaces

command -v openssl >/dev/null || { echo "openssl is not installed." >&2; exit 1; }
umask 077
mkdir -p "$CA_DIR" "$OUT_DIR"

if [ ! -s "$CA_DIR/ca.key" ] || [ ! -s "$CA_DIR/ca.crt" ]; then
  echo "Creating the local certificate authority in $CA_DIR"
  openssl ecparam -name prime256v1 -genkey -noout -out "$CA_DIR/ca.key"
  openssl req -x509 -new -key "$CA_DIR/ca.key" -sha256 -days 3650 -out "$CA_DIR/ca.crt" \
    -subj "/O=PMU Electrical Engineering/CN=EE Mock Exit Exam local CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign"
fi
chmod 600 "$CA_DIR/ca.key"
chmod 644 "$CA_DIR/ca.crt"

# every name and address a browser might use for this Pi
host="$(hostname 2>/dev/null || echo exam)"
names="exam.local exam.lan localhost $host $host.local $EXTRA_NAMES"
addresses="127.0.0.1 10.42.0.1 $(hostname -I 2>/dev/null || true)"
san=""
seen=" "
for n in $names $addresses; do
  case "$seen" in *" $n "*) continue ;; esac
  seen="$seen$n "
  if [[ "$n" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then san="$san,IP:$n"
  elif [[ "$n" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then san="$san,DNS:$n"
  fi                                       # anything else (IPv6, odd text) is left out
done
san="${san#,}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/key.pem"
openssl req -new -key "$tmp/key.pem" -out "$tmp/req.csr" -subj "/O=PMU Electrical Engineering/CN=exam.local"
printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$san" > "$tmp/ext.cnf"
# 397 days: browsers refuse longer-lived certificates from private authorities on some systems
openssl x509 -req -in "$tmp/req.csr" -CA "$CA_DIR/ca.crt" -CAkey "$CA_DIR/ca.key" -CAcreateserial \
  -out "$tmp/cert.pem" -days 397 -sha256 -extfile "$tmp/ext.cnf" 2>/dev/null
openssl verify -CAfile "$CA_DIR/ca.crt" "$tmp/cert.pem" >/dev/null

install -m 600 "$tmp/key.pem" "$OUT_DIR/key.pem"
install -m 644 "$tmp/cert.pem" "$OUT_DIR/cert.pem"
install -m 644 "$CA_DIR/ca.crt" "$OUT_DIR/ca.crt"
if id "$OWNER" >/dev/null 2>&1 && [ "$(id -u)" = "0" ]; then
  chown -R "$OWNER":"$OWNER" "$OUT_DIR"
fi
echo "Certificate written to $OUT_DIR for: $san"
echo "It is valid for 397 days. The CA certificate to install on lab computers is $OUT_DIR/ca.crt"
