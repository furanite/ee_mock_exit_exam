"""Signed offline updates: the signature code, the package checks, and the launcher that runs an update."""
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "app"))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tests"))
import ed25519  # noqa: E402
import updates  # noqa: E402
import make_update  # noqa: E402
from exam_core import VERSION  # noqa: E402

SECRET = bytes(range(32))
PUBLIC = ed25519.public_key(SECRET)


class Args:
    def __init__(self, key, out):
        self.key, self.out, self.notes = key, out, "Test release"


class Signatures(unittest.TestCase):
    VECTORS = [  # RFC 8032, section 7.1
        ("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
         "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"),
        ("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
         "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"),
        ("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7", "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025", "af82",
         "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"),
    ]

    def test_rfc_8032_vectors(self):
        for secret, public, message, signature in self.VECTORS:
            secret, public, message, signature = (bytes.fromhex(x) for x in (secret, public, message, signature))
            self.assertEqual(ed25519.public_key(secret), public)
            self.assertEqual(ed25519.sign(secret, message), signature)
            self.assertTrue(ed25519.verify(public, message, signature))

    def test_anything_changed_fails(self):
        message = b"the manifest"
        signature = ed25519.sign(SECRET, message)
        self.assertTrue(ed25519.verify(PUBLIC, message, signature))
        self.assertFalse(ed25519.verify(PUBLIC, message + b" ", signature))
        self.assertFalse(ed25519.verify(ed25519.public_key(bytes(32)), message, signature))
        for i in (0, 31, 32, 63):
            bad = bytearray(signature)
            bad[i] ^= 1
            self.assertFalse(ed25519.verify(PUBLIC, message, bytes(bad)), i)
        for junk in (b"", b"x" * 63, b"\xff" * 64, None, "text"):
            self.assertFalse(ed25519.verify(PUBLIC, message, junk))
        self.assertFalse(ed25519.verify(b"\xff" * 32, message, signature))
        self.assertFalse(ed25519.verify(b"short", message, signature))


class Packages(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.key = os.path.join(cls.tmp, "private.key")
        with open(cls.key, "w") as fh:
            fh.write(SECRET.hex())
        # a copy of the app with a higher version number stands in for the next release
        cls.next_app = os.path.join(cls.tmp, "next", "app")
        shutil.copytree(os.path.join(ROOT, "app"), cls.next_app, ignore=shutil.ignore_patterns("__pycache__"))
        core = os.path.join(cls.next_app, "exam_core.py")
        with open(core) as fh:
            text = fh.read()
        cls.next_version = "%d.0.0" % (int(VERSION.split(".")[0]) + 1)
        with open(core, "w") as fh:
            fh.write(text.replace('VERSION = "%s"' % VERSION, 'VERSION = "%s"' % cls.next_version, 1))
        with open(make_update.build(Args(cls.key, cls.tmp), cls.next_app), "rb") as fh:
            cls.package = fh.read()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, True)

    def rebuilt(self, change, resign=None):
        """The package with one thing changed; signed again with `resign` when given."""
        src, parts = zipfile.ZipFile(io.BytesIO(self.package)), {}
        for name in src.namelist():
            parts[name] = src.read(name)
        change(parts)
        if resign:
            parts[updates.SIGNATURE] = ed25519.sign(resign, parts[updates.MANIFEST])
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as zf:
            for name, blob in parts.items():
                zf.writestr(name, blob)
        return out.getvalue()

    def manifest(self, edit):
        def change(parts):
            m = json.loads(parts[updates.MANIFEST])
            edit(m, parts)
            parts[updates.MANIFEST] = json.dumps(m).encode()
        return change

    def refused(self, data, words, public=PUBLIC, newer_than=VERSION):
        with self.assertRaises(updates.UpdateError) as ctx:
            updates.verify_package(data, public, newer_than)
        self.assertIn(words, str(ctx.exception))

    def test_good_package_is_accepted(self):
        manifest, raw, signature, files = updates.verify_package(self.package, PUBLIC, VERSION)
        self.assertEqual(manifest["version"], self.next_version)
        self.assertIn("app/server.py", files)
        self.assertNotIn("__pycache__", " ".join(files))

    def test_wrong_key_no_key_and_tampering_are_refused(self):
        self.refused(self.package, "not signed with this Pi's update key", public=ed25519.public_key(bytes(32)))
        self.refused(self.package, "switched off", public=None)
        self.refused(self.rebuilt(lambda p: p.__setitem__("app/server.py", p["app/server.py"] + b"\nimport os\n")), "damaged")
        self.refused(self.rebuilt(lambda p: p.__setitem__("app/evil.py", b"print(1)")), "do not match")
        self.refused(self.rebuilt(self.manifest(lambda m, p: m.__setitem__("version", "99.0"))), "not signed")       # manifest edited, old signature
        self.refused(self.rebuilt(lambda p: p.pop(updates.SIGNATURE)), "not an update package")
        self.refused(b"not a zip at all", "damaged or is not an update package")
        self.refused(b"PK\x03\x04" + b"\x00" * 50, "damaged or is not an update package")

    def test_even_a_correctly_signed_package_must_be_well_formed(self):
        def traversal(m, p):
            m["files"]["app/../../etc/cron.d/x"] = hashlib.sha256(b"x").hexdigest()
            p["app/../../etc/cron.d/x"] = b"x"

        def outside(m, p):
            m["files"]["deploy/ee-exam.service"] = hashlib.sha256(b"x").hexdigest()
            p["deploy/ee-exam.service"] = b"x"

        def absolute(m, p):
            m["files"]["/etc/passwd"] = hashlib.sha256(b"x").hexdigest()
            p["/etc/passwd"] = b"x"
        for change in (traversal, outside, absolute):
            self.refused(self.rebuilt(self.manifest(change), SECRET), "file list is not valid")
        self.refused(self.rebuilt(self.manifest(lambda m, p: m.__setitem__("product", "something-else")), SECRET), "not an update for this app")
        self.refused(self.rebuilt(self.manifest(lambda m, p: (m["files"].pop("app/server.py"), p.pop("app/server.py"))), SECRET), "incomplete")
        self.refused(self.rebuilt(self.manifest(lambda m, p: m.__setitem__("version", "99.0")), SECRET), "does not match its code")
        self.refused(self.rebuilt(self.manifest(lambda m, p: m.__setitem__("version", "1.0; rm -rf")), SECRET), "version number in the package is not valid")

    def test_no_downgrade_and_no_same_version(self):
        self.refused(self.package, "not newer", newer_than=self.next_version)
        self.refused(self.package, "not newer", newer_than="999.0")

    def test_launcher_runs_a_verified_update_and_falls_back_when_it_was_touched(self):
        data = os.path.join(self.tmp, "data")
        pub = os.path.join(self.tmp, "update.pub")
        with open(pub, "w") as fh:
            fh.write(PUBLIC.hex())
        manifest, raw, signature, files = updates.verify_package(self.package, PUBLIC, VERSION)
        folder = updates.stage(data, manifest, raw, signature, files)
        launch = [sys.executable, os.path.join(ROOT, "app", "launch.py"), "--data", data, "--update-key", pub, "--check"]

        def run():
            return subprocess.run(launch, capture_output=True, text=True, timeout=120)
        self.assertEqual(run().stdout.strip(), "ok %s" % VERSION)                    # unpacked but not switched on: installed version
        updates.activate(data, self.next_version)
        self.assertEqual(run().stdout.strip(), "ok %s" % self.next_version)           # the update runs
        self.assertEqual(updates.pending(data)["status"]["state"], "running")
        # someone with access to the data folder changes one file after installation
        target = os.path.join(folder, "app", "server.py")
        with open(target, "a") as fh:
            fh.write("\nprint('changed')\n")
        res = run()
        self.assertEqual(res.stdout.strip(), "ok %s" % VERSION)
        self.assertIn("changed after it was installed", res.stderr)
        self.assertEqual(updates.pending(data)["status"]["state"], "rejected")
        # a planted compiled cache is thrown away, never run
        with open(target, "wb") as fh:
            fh.write(files["app/server.py"])
        cache = os.path.join(folder, "app", "__pycache__")
        os.makedirs(cache, exist_ok=True)
        with open(os.path.join(cache, "exam_core.cpython-%d%d.pyc" % sys.version_info[:2]), "wb") as fh:
            fh.write(b"planted")
        self.assertEqual(run().stdout.strip(), "ok %s" % self.next_version)
        self.assertFalse(os.path.exists(cache))
        # an extra file, a missing key and a wrong key all fall back too
        with open(target, "wb") as fh:
            fh.write(files["app/server.py"])
        self.assertEqual(run().stdout.strip(), "ok %s" % self.next_version)
        with open(os.path.join(folder, "app", "extra.py"), "w") as fh:
            fh.write("x = 1\n")
        self.assertEqual(run().stdout.strip(), "ok %s" % VERSION)
        os.remove(os.path.join(folder, "app", "extra.py"))
        with open(pub, "w") as fh:
            fh.write(ed25519.public_key(bytes(32)).hex())
        self.assertEqual(run().stdout.strip(), "ok %s" % VERSION)
        os.remove(pub)
        self.assertEqual(run().stdout.strip(), "ok %s" % VERSION)
        with open(pub, "w") as fh:
            fh.write(PUBLIC.hex())
        # an update that cannot start is not used
        with open(target, "w") as fh:
            fh.write("raise SystemExit('broken release')\n")
        m = json.loads(raw)
        m["files"]["app/server.py"] = hashlib.sha256(b"raise SystemExit('broken release')\n").hexdigest()
        raw2 = json.dumps(m).encode()
        with open(os.path.join(folder, updates.MANIFEST), "wb") as fh:
            fh.write(raw2)
        with open(os.path.join(folder, updates.SIGNATURE), "wb") as fh:
            fh.write(ed25519.sign(SECRET, raw2))
        res = run()
        self.assertEqual(res.stdout.strip(), "ok %s" % VERSION)
        self.assertIn("does not start", res.stderr)
        updates.deactivate(data)
        self.assertEqual(updates.pending(data), {"current": None, "staged": [], "status": None})


class UpdateRoutes(unittest.TestCase):
    """The host screen's side: upload, apply, remove. Uses the server through HTTP like a browser."""

    @classmethod
    def setUpClass(cls):
        Packages.setUpClass()
        cls.package, cls.next_version = Packages.package, Packages.next_version

    @classmethod
    def tearDownClass(cls):
        Packages.tearDownClass()

    def setUp(self):
        import test_app
        self.t = test_app
        self.tmp = tempfile.mkdtemp()
        self.server = test_app.exam_server.make_server("127.0.0.1", 0, self.tmp)
        self.port = self.server.server_address[1]
        self.exam = self.server.app.exam
        self.exam.set_password(test_app.PASSWORD)
        import threading
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.exam.db.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def host(self, username=None, password=None):
        c = self.t.Client(self.port)
        body = {"password": password or self.t.PASSWORD}
        if username:
            body["username"] = username
        c.csrf = c.post("/api/host/login", body)[1]["csrf"]
        return c

    def test_updates_are_off_without_a_key(self):
        h = self.host()
        self.assertEqual(h.get("/api/host/health")[1]["update"]["enabled"], False)
        status, data, _, _ = h.post("/api/host/update-upload", raw=self.package)
        self.assertEqual(status, 422)
        self.assertIn("switched off", data["error"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "updates", self.next_version)))

    def test_upload_apply_and_remove(self):
        self.server.app.update_key = PUBLIC
        h = self.host()
        self.assertEqual(h.post("/api/host/update-upload", raw=b"junk")[0], 422)
        src = zipfile.ZipFile(io.BytesIO(self.package))
        forged = io.BytesIO()
        with zipfile.ZipFile(forged, "w") as zf:
            for name in src.namelist():
                zf.writestr(name, src.read(name) + (b"#" if name == "app/server.py" else b""))
        self.assertEqual(h.post("/api/host/update-upload", raw=forged.getvalue())[0], 422)
        status, data, _, _ = h.post("/api/host/update-upload", raw=self.package)
        self.assertEqual((status, data["version"], data["notes"]), (200, self.next_version, "Test release"), data)
        info = h.get("/api/host/health")[1]["update"]
        self.assertEqual((info["enabled"], info["staged"], info["current"]), (True, [self.next_version], None))
        # applying needs the main account, its password again, and no open exam
        self.assertEqual(h.post("/api/host/update-apply", {"version": self.next_version, "password": "wrong"})[0], 403)
        self.assertEqual(h.post("/api/host/update-apply", {"version": "0.1", "password": self.t.PASSWORD})[0], 422)
        self.assertEqual(h.post("/api/host/update-apply", {"version": "99.9", "password": self.t.PASSWORD})[0], 422)
        self.assertEqual(h.post("/api/host/update-apply", {"version": "../x", "password": self.t.PASSWORD})[0], 422)
        h.post("/api/host/account", {"username": "helper", "password": "a much longer password"})
        g = self.host("helper", "a much longer password")
        for path, body in (("/api/host/update-apply", {"version": self.next_version, "password": self.t.PASSWORD}), ("/api/host/update-remove", {"password": self.t.PASSWORD})):
            self.assertEqual(g.post(path, body)[0], 403)
            self.assertEqual(self.t.Client(self.port).post(path, body)[0], 401)
        self.assertEqual(g.post("/api/host/update-upload", raw=self.package[:2000])[0], 403)      # refused before the file is even read
        self.assertEqual(self.t.Client(self.port).post("/api/host/update-upload", raw=self.package[:2000])[0], 401)
        h.post("/api/host/bank", raw=self.t.make_bank(2).encode())
        h.post("/api/host/open")
        self.assertEqual(h.post("/api/host/update-apply", {"version": self.next_version, "password": self.t.PASSWORD})[0], 409)
        h.post("/api/host/close")
        status, data, _, _ = h.post("/api/host/update-apply", {"version": self.next_version, "password": self.t.PASSWORD})
        self.assertEqual((status, data["restarting"]), (200, False))            # not started through launch.py, so no restart here
        self.assertEqual(h.get("/api/host/health")[1]["update"]["current"], self.next_version)
        self.assertEqual(h.post("/api/host/update-remove", {"password": self.t.PASSWORD})[0], 200)
        info = h.get("/api/host/health")[1]["update"]
        self.assertEqual((info["staged"], info["current"]), ([], None))
        actions = [r["action"] for r in self.exam.db.execute("SELECT action FROM audit WHERE action LIKE 'update%' ORDER BY id")]
        self.assertEqual(actions, ["update_refused", "update_refused", "update_uploaded", "update_applied", "update_removed"])


if __name__ == "__main__":
    unittest.main()
