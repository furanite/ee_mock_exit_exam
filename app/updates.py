"""Offline updates: a signed package uploaded from the host screen.

A package is a ZIP holding the new `app/` folder, `manifest.json` (version and the SHA-256 of every file) and
`manifest.sig` (an Ed25519 signature over the manifest). The Pi holds only the public key, in a file the app
cannot change, so neither the host password nor a break-in to the app is enough to run other code:
only a package signed with the maintainer's private key is accepted.

A verified package is unpacked into the data folder (`updates/<version>/`). The installed copy in /opt is never
touched. `launch.py` checks the unpacked copy against its signature again at every start and runs it; if the
check fails for any reason, the installed version runs instead.
"""
import hashlib
import io
import json
import os
import re
import shutil
import zipfile
import zlib

import ed25519

PRODUCT = "ee-mock-exit-exam"
MANIFEST, SIGNATURE = "manifest.json", "manifest.sig"
MAX_PACKAGE = 40 * 1024 * 1024
MAX_UNPACKED = 120 * 1024 * 1024
MAX_FILES = 3000
_PATH = re.compile(r"app(/[A-Za-z0-9_][A-Za-z0-9._+-]*)+\Z")
_VERSION = re.compile(r"\d{1,4}(\.\d{1,4}){1,3}\Z")
REQUIRED = ("app/server.py", "app/exam_core.py", "app/updates.py", "app/ed25519.py", "app/launch.py", "app/static/index.html")


class UpdateError(Exception):
    pass


def version_tuple(text):
    if not isinstance(text, str) or not _VERSION.match(text):
        raise UpdateError("The version number in the package is not valid.")
    return tuple(int(x) for x in text.split("."))


def read_public_key(path):
    """The 32-byte public key from a file holding 64 hex characters, or None when there is no usable key."""
    try:
        with open(path) as fh:
            key = bytes.fromhex(fh.read().strip())
    except (OSError, ValueError, TypeError):
        return None
    return key if len(key) == 32 else None


def _check_manifest(raw, signature, public, newer_than):
    if not public:
        raise UpdateError("Updates are switched off on this Pi: no update key is installed.")
    if not ed25519.verify(public, raw, signature):
        raise UpdateError("The package is not signed with this Pi's update key. It was not installed.")
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise UpdateError("The package's file list cannot be read.")
    files = manifest.get("files") if isinstance(manifest, dict) else None
    if manifest.get("product") != PRODUCT or not isinstance(files, dict) or not 1 <= len(files) <= MAX_FILES:
        raise UpdateError("This package is not an update for this app.")
    for path, digest in files.items():
        if not isinstance(path, str) or not _PATH.match(path) or ".." in path or len(path) > 200 or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise UpdateError("The package's file list is not valid.")
    if any(name not in files for name in REQUIRED):
        raise UpdateError("The package is incomplete.")
    if version_tuple(manifest.get("version")) <= version_tuple(newer_than):
        raise UpdateError("The package is version %s, which is not newer than version %s on this Pi." % (manifest["version"], newer_than))
    return manifest


def verify_package(data, public, newer_than):
    """Check an uploaded package completely. Returns (manifest, manifest bytes, signature, {path: bytes})."""
    if len(data) > MAX_PACKAGE:
        raise UpdateError("The package is too large.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if len(infos) > MAX_FILES + 2 or sum(i.file_size for i in infos) > MAX_UNPACKED:
            raise UpdateError("The package holds too much.")
        names = [i.filename for i in infos]
        if len(set(names)) != len(names) or MANIFEST not in names or SIGNATURE not in names:
            raise UpdateError("This file is not an update package.")
        raw, signature = zf.read(MANIFEST), zf.read(SIGNATURE)
        manifest = _check_manifest(raw, signature, public, newer_than)       # nothing else is read before the signature holds
        if set(names) != set(manifest["files"]) | {MANIFEST, SIGNATURE}:
            raise UpdateError("The package's files do not match its file list.")
        files = {}
        for path, digest in manifest["files"].items():
            blob = zf.read(path)
            if hashlib.sha256(blob).hexdigest() != digest:
                raise UpdateError("The file %s in the package is damaged." % path)
            files[path] = blob
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError):
        raise UpdateError("The file is damaged or is not an update package.")
    stated = re.search(rb'^VERSION = "([0-9.]+)"', files["app/exam_core.py"], re.M)
    if not stated or stated.group(1).decode() != manifest["version"]:
        raise UpdateError("The package's version number does not match its code.")
    return manifest, raw, signature, files


def _root(data_dir):
    return os.path.join(data_dir, "updates")


def stage(data_dir, manifest, raw, signature, files):
    """Unpack a verified package into the data folder. It does not run until `activate` names it."""
    root = _root(data_dir)
    os.makedirs(root, mode=0o700, exist_ok=True)
    final, tmp = os.path.join(root, manifest["version"]), os.path.join(root, manifest["version"] + ".tmp")
    for old in (tmp, final):
        shutil.rmtree(old, ignore_errors=True)
    for path, blob in files.items():
        full = os.path.join(tmp, *path.split("/"))
        os.makedirs(os.path.dirname(full), mode=0o700, exist_ok=True)
        with open(full, "wb") as fh:
            fh.write(blob)
    for name, blob in ((MANIFEST, raw), (SIGNATURE, signature)):
        with open(os.path.join(tmp, name), "wb") as fh:
            fh.write(blob)
    os.rename(tmp, final)
    return final


def _write_json(path, value):
    with open(path + ".tmp", "w") as fh:
        json.dump(value, fh)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(path + ".tmp", path)


def _read_json(path):
    try:
        with open(path) as fh:
            value = json.load(fh)
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def activate(data_dir, version):
    version_tuple(version)
    if not os.path.isdir(os.path.join(_root(data_dir), version)):
        raise UpdateError("That update is not on this Pi. Upload the package again.")
    _write_json(os.path.join(_root(data_dir), "current.json"), {"version": version})


def deactivate(data_dir):
    """Go back to the installed version. The unpacked updates are removed."""
    root = _root(data_dir)
    for name in ("current.json", "status.json"):
        try:
            os.remove(os.path.join(root, name))
        except OSError:
            pass
    if os.path.isdir(root):
        for name in os.listdir(root):
            if os.path.isdir(os.path.join(root, name)):
                shutil.rmtree(os.path.join(root, name), ignore_errors=True)


def pending(data_dir):
    """Versions unpacked on this Pi, and which one is set to run."""
    root = _root(data_dir)
    current = _read_json(os.path.join(root, "current.json")) or {}
    try:
        versions = sorted((n for n in os.listdir(root) if _VERSION.match(n) and os.path.isdir(os.path.join(root, n))), key=version_tuple)
    except OSError:
        versions = []
    return {"current": current.get("version"), "staged": versions, "status": _read_json(os.path.join(root, "status.json"))}


def set_status(data_dir, state, version, reason=""):
    try:
        os.makedirs(_root(data_dir), mode=0o700, exist_ok=True)
        _write_json(os.path.join(_root(data_dir), "status.json"), {"state": state, "version": version, "reason": reason})
    except OSError:
        pass


def verify_staged(data_dir, public, base_version):
    """The folder of the update that should run, checked file by file against its signature.
    Raises UpdateError with the reason when anything at all is wrong; returns None when no update is set."""
    current = (_read_json(os.path.join(_root(data_dir), "current.json")) or {}).get("version")
    if current is None:
        return None
    version_tuple(current)
    folder = os.path.join(_root(data_dir), current)
    try:
        with open(os.path.join(folder, MANIFEST), "rb") as fh:
            raw = fh.read(4 * 1024 * 1024)
        with open(os.path.join(folder, SIGNATURE), "rb") as fh:
            signature = fh.read(1024)
    except OSError:
        raise UpdateError("the update's files are missing")
    manifest = _check_manifest(raw, signature, public, base_version)
    if manifest["version"] != current:
        raise UpdateError("the update's folder and version do not match")
    found = set()
    for base, dirs, names in os.walk(os.path.join(folder, "app"), followlinks=False):
        # Compiled caches are not covered by the signature, and Python would run a planted one in place of the
        # checked source. So they are deleted here, and launch.py runs the update with caching off (-B).
        for cache in [d for d in dirs if d == "__pycache__"]:
            shutil.rmtree(os.path.join(base, cache), ignore_errors=True)
            if os.path.lexists(os.path.join(base, cache)):
                raise UpdateError("the update's folder holds files that cannot be checked")
            dirs.remove(cache)
        if any(os.path.islink(os.path.join(base, d)) for d in dirs):
            raise UpdateError("the update holds a link")
        for name in names:
            full = os.path.join(base, name)
            if os.path.islink(full):
                raise UpdateError("the update holds a link")
            found.add(os.path.relpath(full, folder).replace(os.sep, "/"))
    if found != set(manifest["files"]):
        raise UpdateError("the update's files were changed after it was installed")
    for path, digest in manifest["files"].items():
        with open(os.path.join(folder, *path.split("/")), "rb") as fh:
            if hashlib.sha256(fh.read()).hexdigest() != digest:
                raise UpdateError("the update's files were changed after it was installed")
    return os.path.join(folder, "app")
