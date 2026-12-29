#!/usr/bin/env python3
"""Make a signed update package for Pis that have no internet. Run this on the maintainer's computer, never on the Pi.

One time only, make the key pair:
    python3 tools/make_update.py new-key --key update-private.key
  Keep update-private.key secret and off the Pi (anyone holding it can make updates the Pis will accept).
  The command prints the public key; put that on each Pi (deploy/RASPBERRY_PI_SETUP.md, "Offline updates").

For every release (after raising VERSION in app/exam_core.py and writing CHANGELOG.md):
    python3 tools/make_update.py build --key update-private.key
  This writes ee-exam-update-<version>.zip. Copy it to a USB stick and upload it on the host screen:
  System health, "Software update".
"""
import argparse
import hashlib
import io
import json
import os
import re
import secrets
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "app"))
import ed25519  # noqa: E402
import updates  # noqa: E402


def read_key(path):
    with open(path) as fh:
        key = bytes.fromhex(fh.read().strip())
    if len(key) != 32:
        sys.exit("%s is not an update private key." % path)
    return key


def new_key(args):
    if os.path.exists(args.key):
        sys.exit("%s already exists. Refusing to overwrite a key." % args.key)
    secret = secrets.token_bytes(32)
    fd = os.open(args.key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(secret.hex() + "\n")
    print("Private key written to %s. Keep it secret and keep a copy somewhere safe." % args.key)
    print("Public key (put this on the Pi):")
    print(ed25519.public_key(secret).hex())


def public(args):
    print(ed25519.public_key(read_key(args.key)).hex())


def build(args, app_dir=None, notes=None):
    secret = read_key(args.key)
    app_dir = app_dir or os.path.join(ROOT, "app")
    files = {}
    for base, dirs, names in os.walk(app_dir):
        dirs[:] = sorted(d for d in dirs if d != "__pycache__")
        for name in sorted(names):
            if name.endswith((".pyc", ".tmp")) or name.startswith("."):
                continue
            full = os.path.join(base, name)
            with open(full, "rb") as fh:
                files["app/" + os.path.relpath(full, app_dir).replace(os.sep, "/")] = fh.read()
    stated = re.search(rb'^VERSION = "([0-9.]+)"', files["app/exam_core.py"], re.M)
    if not stated:
        sys.exit("VERSION was not found in app/exam_core.py.")
    version = stated.group(1).decode()
    manifest = {"product": updates.PRODUCT, "version": version, "notes": notes if notes is not None else (args.notes or ""),
                "files": {path: hashlib.sha256(blob).hexdigest() for path, blob in files.items()}}
    raw = json.dumps(manifest, indent=1, sort_keys=True).encode("utf-8")
    signature = ed25519.sign(secret, raw)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(updates.MANIFEST, raw)
        zf.writestr(updates.SIGNATURE, signature)
        for path, blob in files.items():
            zf.writestr(path, blob)
    data = buf.getvalue()
    # check our own work exactly as a Pi would (against a version just below this one)
    updates.verify_package(data, ed25519.public_key(secret), "0.0")
    out = os.path.join(args.out, "ee-exam-update-%s.zip" % version)
    with open(out, "wb") as fh:
        fh.write(data)
    print("Wrote %s (%d files, %.1f MB), version %s." % (out, len(files), len(data) / 1048576, version))
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name, fn in (("new-key", new_key), ("public", public), ("build", build)):
        p = sub.add_parser(name)
        p.add_argument("--key", required=True, help="the private key file")
        p.set_defaults(fn=fn)
        if name == "build":
            p.add_argument("--out", default=".", help="folder for the package")
            p.add_argument("--notes", default="", help="a sentence shown to the host before they apply the update")
    args = parser.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
