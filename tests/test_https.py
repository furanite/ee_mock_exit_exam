"""HTTPS with the Pi's own certificate authority, and the plain-HTTP port that sends visitors to HTTPS."""
import http.client
import json
import os
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "app"))
import server as exam_server  # noqa: E402

PASSWORD = "correct horse battery"


@unittest.skipUnless(shutil.which("openssl") and shutil.which("bash"), "needs openssl and bash")
class Https(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.tls = os.path.join(cls.tmp, "tls")
        subprocess.run(["bash", os.path.join(ROOT, "deploy", "make-cert.sh"), os.path.join(cls.tmp, "ca"), cls.tls], check=True, capture_output=True)
        cls.server = exam_server.make_server("127.0.0.1", 0, os.path.join(cls.tmp, "data"), os.path.join(cls.tls, "cert.pem"), os.path.join(cls.tls, "key.pem"))
        cls.port = cls.server.server_address[1]
        cls.server.app.exam.set_password(PASSWORD)
        with open(os.path.join(cls.tls, "ca.crt"), "rb") as fh:
            cls.server.app.ca_cert = fh.read()
        cls.redirect = exam_server.start_redirect("127.0.0.1", 0, cls.server.app, cls.port)
        cls.http_port = cls.redirect.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for s in (cls.server, cls.redirect):
            s.shutdown()
            s.server_close()
        cls.server.app.exam.db.close()
        shutil.rmtree(cls.tmp, True)

    def https(self, host="localhost", trust=True):
        ctx = ssl.create_default_context(cafile=os.path.join(self.tls, "ca.crt")) if trust else ssl.create_default_context()
        conn = http.client.HTTPSConnection("127.0.0.1", self.port, context=ctx, timeout=10)
        conn._create_connection = lambda *a, **k: __import__("socket").create_connection(("127.0.0.1", self.port), 10)
        conn.host = host                       # the name the certificate is checked against
        return conn

    def test_a_computer_that_trusts_the_ca_gets_a_clean_connection(self):
        for name in ("localhost", "exam.local", "exam.lan"):
            conn = self.https(name)
            conn.request("GET", "/api/info")
            res = conn.getresponse()
            self.assertEqual(res.status, 200, name)
            self.assertIn("version", json.loads(res.read()))
            conn.close()

    def test_wrong_name_or_untrusted_ca_is_refused_by_the_client(self):
        for conn in (self.https("other.example"), self.https("localhost", trust=False)):
            with self.assertRaises(ssl.SSLError):
                conn.request("GET", "/api/info")
            conn.close()

    def test_certificate_is_a_server_certificate_only(self):
        text = subprocess.run(["openssl", "x509", "-in", os.path.join(self.tls, "cert.pem"), "-noout", "-text"], capture_output=True, text=True).stdout
        self.assertIn("CA:FALSE", text)
        self.assertIn("TLS Web Server Authentication", text)
        self.assertEqual(oct(os.stat(os.path.join(self.tls, "key.pem")).st_mode & 0o777), "0o600")
        self.assertEqual(oct(os.stat(os.path.join(self.tmp, "ca", "ca.key")).st_mode & 0o777), "0o600")

    def test_plain_http_port_redirects_and_offers_the_ca(self):
        def get(path, host="exam.local"):
            conn = http.client.HTTPConnection("127.0.0.1", self.http_port, timeout=10)
            conn.request("GET", path, headers={"Host": host})
            res = conn.getresponse()
            out = (res.status, res.getheader("Location"), res.read())
            conn.close()
            return out
        self.assertEqual(get("/host")[:2], (308, "https://exam.local:%d/host" % self.port))
        self.assertEqual(get("/", "10.42.0.1:80")[:2], (308, "https://10.42.0.1:%d/" % self.port))
        for tricky in ("//evil.example/x", "/\\evil.example", "/%2f%2fevil.example"):                # never an open redirect
            self.assertTrue(get(tricky)[1].startswith("https://exam.local:%d/" % self.port), tricky)
        self.assertEqual(get("/", "evil.example/@x")[0], 400)
        self.assertEqual(get("/", "a\tb")[0], 400)
        status, _, body = get("/ca.crt")
        self.assertEqual(status, 200)
        self.assertTrue(body.startswith(b"-----BEGIN CERTIFICATE-----"))
        self.assertNotIn(b"PRIVATE", body)
        conn = http.client.HTTPConnection("127.0.0.1", self.http_port, timeout=10)
        conn.request("POST", "/api/host/login", body=b"{}")
        self.assertIn(conn.getresponse().status, (400, 405, 501))                                 # nothing but GET is answered in plain HTTP
        conn.close()

    def test_one_computer_cannot_use_up_the_plain_http_port(self):
        import socket
        import time
        held = [socket.create_connection(("127.0.0.1", self.http_port), 5) for _ in range(60)]
        try:
            time.sleep(0.5)
            self.assertLessEqual(self.redirect.open_by_ip.get("127.0.0.1", 0), self.redirect.max_per_ip)
            self.assertEqual(self.server.open_by_ip.get("127.0.0.1", 0), 0)      # and the exam itself is not affected
        finally:
            for s in held:
                s.close()

    def test_health_reports_the_certificate_and_cookies_are_secure(self):
        conn = self.https()
        conn.request("POST", "/api/host/login", body=json.dumps({"password": PASSWORD}), headers={"Content-Type": "application/json", "Origin": "https://localhost:%d" % self.port, "Host": "localhost:%d" % self.port})
        res = conn.getresponse()
        cookie = res.getheader("Set-Cookie")
        self.assertEqual(res.status, 200, res.read())
        res.read()
        self.assertIn("Secure", cookie)
        conn.request("GET", "/api/host/health", headers={"Cookie": cookie.split(";")[0]})
        health = json.loads(conn.getresponse().read())
        self.assertTrue(health["https"] and health["ca_download"])
        self.assertTrue(390 <= health["certificate_days_left"] <= 397, health["certificate_days_left"])
        conn.close()


if __name__ == "__main__":
    unittest.main()
