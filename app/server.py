#!/usr/bin/env python3
"""HTTP server for the EE Mock Exit Exam. Standard library only.

Run:  python3 app/server.py --host 0.0.0.0 --port 8080 --data ./data
"""
import argparse
import json
import mimetypes
import os
import ssl
import sys
import threading
import time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exam_core import Exam, ExamError, OWNER, VERSION  # noqa: E402
import updates  # noqa: E402

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
MAX_JSON = 128 * 1024            # the longest formula sheet plus instructions, in any alphabet
MAX_ID = 2 ** 53                 # no real record number is larger
MAX_BANK = 30 * 1024 * 1024      # a ZIP with pictures
MAX_UPLOAD = 3 * 1024 * 1024
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    # no inline or remote scripts are allowed, so injected markup cannot run code
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                               "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
}


def _is_number(text):
    """A plain record number from a web address. str.isdigit alone also accepts characters such as \u00b2."""
    return text.isascii() and text.isdigit() and len(text) <= 9


def _is_id(value):
    """A record number from a JSON body."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value < MAX_ID


class RateLimiter:
    """Counts events per key in a sliding window; used to slow down password guessing."""

    def __init__(self, limit, window):
        self.limit, self.window = limit, window
        self.events, self.lock = {}, threading.Lock()

    def _recent(self, key, now):
        recent = [t for t in self.events.get(key, []) if now - t < self.window]
        self.events[key] = recent
        return recent

    def blocked(self, key):
        with self.lock:
            return len(self._recent(key, time.time())) >= self.limit

    def hit(self, key):
        with self.lock:
            now = time.time()
            self._recent(key, now).append(now)
            if len(self.events) > 5000:
                self.events = {k: v for k, v in self.events.items() if v and now - v[-1] < self.window}

    def clear(self, key):
        with self.lock:
            self.events.pop(key, None)


EXTRACTOR_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "extractor")
# The question extractor (Word and PDF papers to a question bank) runs entirely in the host's browser. It needs
# WebAssembly and a background worker, which the exam pages are not allowed, so it gets its own rule. That rule
# still lets the page talk to this server only, so a question paper cannot be sent anywhere.
EXTRACTOR_CSP = ("default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
                 "img-src blob: data:; font-src data:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; "
                 "frame-ancestors 'none'; form-action 'none'")
EXTRACTOR_TYPES = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".dat": "application/octet-stream"}


def load_extractor():
    """The extractor's files, read once at start-up. They are served to a signed-in host only."""
    files = {}
    for root, _, names in os.walk(EXTRACTOR_DIR):
        for name in names:
            ctype = EXTRACTOR_TYPES.get(os.path.splitext(name)[1])
            if ctype:
                full = os.path.join(root, name)
                with open(full, "rb") as fh:
                    files["/" + os.path.relpath(full, EXTRACTOR_DIR).replace(os.sep, "/")] = (ctype, fh.read())
    return files


def load_static():
    """Read every static file once at start-up. Requests can only reach files in this table."""
    files = {}
    for root, _, names in os.walk(STATIC_DIR):
        for name in names:
            full = os.path.join(root, name)
            rel = "/" + os.path.relpath(full, STATIC_DIR).replace(os.sep, "/")
            ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
            if name.endswith(".woff2"):
                ctype = "font/woff2"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype += "; charset=utf-8"
            with open(full, "rb") as fh:
                files[rel] = (ctype, fh.read())
    return files


class App:
    def __init__(self, data_dir, backup_dir=None):
        self.exam = Exam(data_dir, backup_dir)
        self.ca_cert = None         # bytes of the local CA certificate, offered at /ca.crt
        self.cert_path = None
        self.update_key = None      # the public key that update packages must be signed with; None = updates off
        self.static = load_static()
        self.extractor = load_extractor()
        self.host_fail_ip = RateLimiter(5, 15 * 60)      # 5 wrong passwords per address per 15 minutes
        self.host_fail_all = RateLimiter(30, 15 * 60)    # and 30 in total, whatever the address
        self.student_login_ip = RateLimiter(60, 60)
        self.code_fail_ip = RateLimiter(40, 15 * 60)     # wrong exam or personal codes per address (a lab may share one address)
        self.requests_ip = RateLimiter(3000, 60)         # high enough for a whole lab that shares one address behind a router
        self.results_fail_ip = RateLimiter(10, 15 * 60)   # wrong result codes per address
        self.results_fail_id = RateLimiter(5, 15 * 60)    # and per student ID
        self.slots = threading.BoundedSemaphore(256)
        self.https = False


class Handler(BaseHTTPRequestHandler):
    server_version = "ExamServer"
    sys_version = ""
    timeout = 20  # seconds a connection may stay idle before it is dropped
    app = None

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), self.client_address[0], fmt % args))

    # ---------- plumbing ----------
    def _send(self, status, body=b"", ctype="application/json; charset=utf-8", extra=None, cache="no-store", csp=None):
        self.send_response(status)
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, csp if csp and k == "Content-Security-Policy" else v)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        for k, v in (extra or []):
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, obj, extra=None):
        self._send(status, json.dumps(obj).encode(), extra=extra)

    def _error(self, status, message):
        self._json(status, {"error": message})

    def _cookie(self, name):
        try:
            jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        except cookies.CookieError:
            return None
        return jar[name].value if name in jar else None

    def _set_cookie(self, name, value, max_age):
        secure = "; Secure" if self.app.https else ""
        return ("Set-Cookie", "%s=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=%d%s" % (name, value, max_age, secure))

    def _body(self, limit):
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            raise ExamError("Missing request body.", 411)
        if length < 0 or length > limit:
            self.close_connection = True  # the oversized body is never read
            raise ExamError("The request is too large.", 413)
        return self.rfile.read(length)

    def _json_body(self):
        if "application/json" not in self.headers.get("Content-Type", ""):
            raise ExamError("Unsupported request.", 415)
        try:
            data = json.loads(self._body(MAX_JSON).decode("utf-8"))
            json.dumps(data, ensure_ascii=False).encode("utf-8")      # refuses broken characters that cannot be stored
        except (ValueError, RecursionError):      # UnicodeError is a ValueError
            raise ExamError("Invalid request.", 400)
        if not isinstance(data, dict):
            raise ExamError("Invalid request.", 400)
        return data

    def _same_origin(self):
        """Reject requests that another website tries to send through someone's browser."""
        host = self.headers.get("Host", "")
        for header in ("Origin", "Referer"):
            value = self.headers.get(header)
            if value:
                return urlsplit(value).netloc == host
        return self.headers.get("X-Requested-With") == "exam"

    def _host_csrf(self):
        """Returns the CSRF token when the request carries a valid host session, and notes which account is acting."""
        who = self.app.exam.host_who(self._cookie("hx"))
        self.app.exam.acting.name = who[0] if who else None
        return who[1] if who else None

    def _require_host(self, write):
        csrf = self._host_csrf()
        if not csrf:
            raise ExamError("Please sign in as host.", 401)
        if write and self.headers.get("X-CSRF-Token") != csrf:
            raise ExamError("Your session has expired. Please sign in again.", 403)

    # ---------- dispatch ----------
    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def _dispatch(self, method):
        app, ip = self.app, self.client_address[0]
        app.exam.acting.name = None      # set again by _host_csrf when this request carries a host session
        if not app.slots.acquire(blocking=False):
            return self._error(503, "The server is busy. Please try again.")
        try:
            path = urlsplit(self.path).path
            if app.requests_ip.blocked(ip):
                return self._error(429, "Too many requests. Please wait a moment.")
            app.requests_ip.hit(ip)
            if method == "GET" and not path.startswith("/api/"):
                return self._static(path)
            if method == "POST" and not self._same_origin():
                return self._error(403, "Request refused.")
            route = getattr(self, "_%s_%s" % (method.lower(), path[5:].replace("/", "_").replace("-", "_")), None) if path.startswith("/api/") else None
            if path.startswith("/api/host/attempt/") and method == "GET":
                return self._get_host_attempt(path.rsplit("/", 1)[1])
            if path.startswith("/api/media/") and method == "GET":
                return self._get_media(path.rsplit("/", 1)[1])
            if route is None or route.__name__ in ("_get_host_attempt", "_get_media"):
                return self._error(404, "Not found.")
            route()
        except ExamError as exc:
            self._error(exc.status, exc.message)
        except (BrokenPipeError, ConnectionResetError, TimeoutError, ssl.SSLError):
            pass
        except Exception as exc:  # never leak internals to the browser
            self.log_message("ERROR %s: %r", self.path, exc)
            try:
                self._error(500, "Something went wrong on the server.")
            except Exception:
                pass
        finally:
            app.slots.release()

    def _extractor(self, path):
        """The question extractor, for a signed-in host only. Nothing here reads or changes exam data."""
        if not self._host_csrf():
            return self._send(302, b"", "text/plain; charset=utf-8", extra=[("Location", "/host")])
        if path == "/host/extractor":
            return self._send(302, b"", "text/plain; charset=utf-8", extra=[("Location", "/host/extractor/")])
        rel = path[len("/host/extractor"):]
        entry = self.app.extractor.get("/index.html" if rel == "/" else rel)
        if not entry:
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        self._send(200, entry[1], entry[0], cache="no-cache" if entry[0].startswith("text/html") else "private, max-age=86400", csp=EXTRACTOR_CSP)

    def _static(self, path):
        if path == "/host/extractor" or path.startswith("/host/extractor/"):
            return self._extractor(path)
        if path == "/ca.crt" and self.app.ca_cert:       # the local certificate authority, so lab computers can be told to trust this Pi
            return self._send(200, self.app.ca_cert, "application/x-x509-ca-cert", extra=[("Content-Disposition", 'attachment; filename="ee-exam-ca.crt"')])
        if path in ("/", "/host", "/results", "/practice"):
            path = "/index.html"
        entry = self.app.static.get(path)
        if not entry:
            return self._send(404, b"Not found", "text/plain; charset=utf-8")
        cache = "no-cache" if path.endswith((".html", ".js", ".css")) else "public, max-age=86400"
        self._send(200, entry[1], entry[0], cache=cache)

    # ---------- public and student ----------
    def _get_info(self):
        self._json(200, self.app.exam.public_info())

    def _post_student_login(self):
        ip = self.client_address[0]
        if self.app.student_login_ip.blocked(ip):
            raise ExamError("Too many sign-in attempts. Please wait a minute.", 429)
        self.app.student_login_ip.hit(ip)
        data = self._json_body()
        token = self._guarded_codes(lambda: self.app.exam.student_login(data.get("student_id"), data.get("exam_code"), data.get("personal_code")))
        self._json(200, self.app.exam.student_state(token), extra=[self._set_cookie("sx", token, 12 * 3600)])

    def _guarded_codes(self, call):
        """Wrong sign-in codes are counted per address, so a code cannot be found by trying them all."""
        ip = self.client_address[0]
        if self.app.code_fail_ip.blocked(ip):
            raise ExamError("Too many wrong codes from this computer. Wait 15 minutes or ask the invigilator.", 429)
        try:
            return call()
        except ExamError as exc:
            if "code is not right" in exc.message:
                self.app.code_fail_ip.hit(ip)
            raise

    def _post_student_check(self):
        ip = self.client_address[0]
        if self.app.student_login_ip.blocked(ip):
            raise ExamError("Too many sign-in attempts. Please wait a minute.", 429)
        self.app.student_login_ip.hit(ip)
        data = self._json_body()
        self._json(200, self._guarded_codes(lambda: self.app.exam.student_check(data.get("student_id"), data.get("exam_code"), data.get("personal_code"))))

    def _get_student_state(self):
        self._json(200, self.app.exam.student_state(self._cookie("sx")))

    def _post_student_answer(self):
        data = self._json_body()
        self._json(200, self.app.exam.student_answer(self._cookie("sx"), data.get("n"), data.get("choice")))

    def _post_student_goto(self):
        self._json(200, self.app.exam.student_goto(self._cookie("sx"), self._json_body().get("n")))

    def _post_student_mark(self):
        data = self._json_body()
        self._json(200, self.app.exam.student_mark(self._cookie("sx"), data.get("n"), data.get("marked")))

    def _post_student_submit(self):
        self._json(200, self.app.exam.student_submit(self._cookie("sx")))

    def _post_student_ping(self):
        self._json(200, self.app.exam.student_ping(self._cookie("sx"), self._json_body().get("away") is True))

    def _post_student_event(self):
        self.app.exam.student_event(self._cookie("sx"), self._json_body().get("type"))
        self._json(200, {"ok": True})

    def _get_media(self, raw_id):
        if not _is_number(raw_id):
            raise ExamError("Not found.", 404)
        mime, data = self.app.exam.media(int(raw_id), is_host=bool(self._host_csrf()), student_token=self._cookie("sx"), results_token=self._cookie("rx"))
        self._send(200, data, mime, cache="private, max-age=600")

    # ---------- results and practice ----------
    def _post_results_login(self):
        app, ip, data = self.app, self.client_address[0], self._json_body()
        sid = str(data.get("student_id"))[:20]
        if app.results_fail_ip.blocked(ip) or app.results_fail_id.blocked(sid):
            raise ExamError("Too many wrong codes. Try again in 15 minutes.", 429)
        token = app.exam.results_login(data.get("student_id"), data.get("code"))
        if not token:
            app.results_fail_ip.hit(ip)
            app.results_fail_id.hit(sid)
            raise ExamError("That student ID and result code do not match.", 401)
        self._json(200, app.exam.results(token), extra=[self._set_cookie("rx", token, 2 * 3600)])

    def _get_results(self):
        self._json(200, self.app.exam.results(self._cookie("rx")))

    def _post_results_leave(self):
        self._json(200, {"ok": True}, extra=[self._set_cookie("rx", "", 0)])

    def _post_practice_info(self):
        self._json(200, self.app.exam.practice_info(self._json_body().get("student_id")))

    def _post_practice_start(self):
        data = self._json_body()
        self._json(200, self.app.exam.practice_start(data.get("student_id"), data.get("section"), data.get("count")))

    def _post_practice_check(self):
        data = self._json_body()
        self._json(200, self.app.exam.practice_check(data.get("student_id"), data.get("id"), data.get("choice")))

    def _post_student_leave(self):
        self._json(200, {"ok": True}, extra=[self._set_cookie("sx", "", 0)])

    # ---------- host ----------
    def _post_host_login(self):
        app, ip = self.app, self.client_address[0]
        if app.host_fail_ip.blocked(ip) or app.host_fail_all.blocked("all"):
            raise ExamError("Too many wrong passwords. Host sign-in is locked for 15 minutes.", 429)
        data = self._json_body()
        result = app.exam.host_login(data.get("password"), data.get("username"))
        if not result:
            app.host_fail_ip.hit(ip)
            app.host_fail_all.hit("all")
            time.sleep(0.5)
            raise ExamError("Wrong username or password.", 401)
        app.host_fail_ip.clear(ip)
        self._json(200, {"csrf": result[1]}, extra=[self._set_cookie("hx", result[0], 8 * 3600)])

    def _get_host_me(self):
        who = self.app.exam.host_who(self._cookie("hx"))
        self._json(200, {"signed_in": bool(who), "csrf": who[1] if who else None, "username": who[0] if who else None, "owner": bool(who) and who[0] == OWNER})

    def _require_owner(self):
        self._require_host(True)
        if self.app.exam.host_who(self._cookie("hx"))[0] != OWNER:
            raise ExamError("Only the main account (admin) can do this.", 403)

    def _get_host_accounts(self):
        self._require_host(False)
        who = self.app.exam.host_who(self._cookie("hx"))[0]
        self._json(200, {"username": who, "owner": who == OWNER, "accounts": self.app.exam.host_accounts() if who == OWNER else [],
                         "activity": self.app.exam.activity() if who == OWNER else []})

    def _post_host_account(self):
        self._require_owner()
        data = self._json_body()
        self._json(200, self.app.exam.host_account_save(data.get("username"), data.get("password")))

    def _post_host_account_remove(self):
        self._require_owner()
        self.app.exam.host_account_remove(self._json_body().get("username"))
        self._json(200, {"ok": True})

    def _post_host_exam_code(self):
        self._require_host(True)
        self._json(200, self.app.exam.set_access_code(self._json_body().get("mode")))

    def _post_host_roster_codes(self):
        self._require_host(True)
        self._json(200, self.app.exam.roster_codes(self._json_body().get("replace_all") is True))

    def _post_host_logout(self):
        self._require_host(True)
        self.app.exam.host_logout(self._cookie("hx"))
        self._json(200, {"ok": True}, extra=[self._set_cookie("hx", "", 0)])

    def _get_host_overview(self):
        self._require_host(False)
        self._json(200, self.app.exam.overview())

    def _get_host_live(self):
        self._require_host(False)
        self._json(200, self.app.exam.live())

    def _get_host_attempt(self, raw_id):
        self._require_host(False)
        if not _is_number(raw_id):
            raise ExamError("Attempt not found.", 404)
        self._json(200, self.app.exam.attempt(int(raw_id)))

    def _get_host_preview(self):
        self._require_host(False)
        self._json(200, self.app.exam.preview())

    def _post_host_bank(self):
        self._require_host(True)
        self._json(200, self.app.exam.replace_bank(self._body(MAX_BANK)))

    def _int_param(self, name):
        value = parse_qs(urlsplit(self.path).query).get(name, [""])[0]
        if not _is_number(value):
            raise ExamError("Not found.", 404)
        return int(value)

    def _get_host_questions(self):
        self._require_host(False)
        self._json(200, self.app.exam.bank_list())

    def _post_host_question(self):
        self._require_host(True)
        data = self._json_body()
        qid = data.get("id")
        if qid is not None and not _is_id(qid):
            raise ExamError("Question not found.", 404)
        if data.get("delete") is True:
            self.app.exam.delete_question(qid)
            return self._json(200, {"ok": True})
        self._json(200, {"ok": True, "id": self.app.exam.save_question(data.get("question"), qid)})

    def _post_host_question_image(self):
        self._require_host(True)
        slot = parse_qs(urlsplit(self.path).query).get("slot", ["q"])[0]
        self.app.exam.set_question_image(self._int_param("id"), self._body(MAX_UPLOAD), slot)
        self._json(200, {"ok": True})

    def _get_host_bank_download(self):
        self._require_host(False)
        self._send(200, self.app.exam.bank_download(), "application/zip", extra=[("Content-Disposition", 'attachment; filename="question-bank.zip"')])

    # ---------- signed offline updates (main account only) ----------
    def _update_info(self):
        app = self.app
        return {"enabled": bool(app.update_key), "running": VERSION, "installed": os.environ.get("EE_EXAM_BASE_VERSION", VERSION),
                "launcher": bool(os.environ.get("EE_EXAM_LAUNCHER")), **updates.pending(app.exam.data_dir)}

    def _owner_password(self, data):
        ip = self.client_address[0]
        if self.app.host_fail_ip.blocked(ip):
            raise ExamError("Too many wrong passwords. Wait 15 minutes.", 429)
        if not self.app.exam.owner_password_ok(data.get("password")):
            self.app.host_fail_ip.hit(ip)
            raise ExamError("That is not the main account's password.", 403)
        if self.app.exam.is_open():
            raise ExamError("Close the exam first. The app restarts when an update is applied.", 409)

    def _restart_soon(self):
        if not os.environ.get("EE_EXAM_LAUNCHER"):
            return False
        threading.Timer(0.8, os._exit, (0,)).start()      # the service manager starts the app again, through launch.py
        return True

    def _post_host_update_upload(self):
        self._require_owner()
        data = self._body(updates.MAX_PACKAGE)
        try:
            manifest, raw, signature, files = updates.verify_package(data, self.app.update_key, VERSION)
            updates.stage(self.app.exam.data_dir, manifest, raw, signature, files)
        except updates.UpdateError as exc:
            self.app.exam.note(OWNER, "update_refused", str(exc))
            raise ExamError(str(exc), 422)
        self.app.exam.note(OWNER, "update_uploaded", "version %s, %d files" % (manifest["version"], len(files)))
        self._json(200, {"ok": True, "version": manifest["version"], "files": len(files), "notes": str(manifest.get("notes", ""))[:2000]})

    def _post_host_update_apply(self):
        self._require_owner()
        data = self._json_body()
        self._owner_password(data)
        try:
            if updates.version_tuple(data.get("version")) <= updates.version_tuple(VERSION):
                raise updates.UpdateError("That version is not newer than the one running.")
            updates.activate(self.app.exam.data_dir, data["version"])
            updates.verify_staged(self.app.exam.data_dir, self.app.update_key, os.environ.get("EE_EXAM_BASE_VERSION", VERSION))
        except updates.UpdateError as exc:
            raise ExamError(str(exc), 422)
        self.app.exam.note(OWNER, "update_applied", "version %s" % data["version"])
        self._json(200, {"ok": True, "restarting": self._restart_soon()})

    def _post_host_update_remove(self):
        self._require_owner()
        self._owner_password(self._json_body())
        updates.deactivate(self.app.exam.data_dir)
        self.app.exam.note(OWNER, "update_removed", "back to the installed version")
        self._json(200, {"ok": True, "restarting": self._restart_soon()})

    def _get_host_backups(self):
        self._require_host(False)
        self._json(200, self.app.exam.backups())

    def _post_host_restore(self):
        self._require_owner()
        ip = self.client_address[0]
        if self.app.host_fail_ip.blocked(ip):
            raise ExamError("Too many wrong passwords. Wait 15 minutes.", 429)
        data = self._json_body()
        try:
            self._json(200, self.app.exam.restore(data.get("name"), data.get("password")))
        except ExamError as exc:
            if exc.status == 403:
                self.app.host_fail_ip.hit(ip)
            raise

    def _get_host_health(self):
        self._require_host(False)
        data = self.app.exam.health()
        data["https"] = bool(getattr(self.app, "https", False))
        data["certificate_days_left"] = cert_days_left(self.app.cert_path, self.app.exam.clock())
        data["ca_download"] = bool(self.app.ca_cert)
        data["update"] = self._update_info()
        self._json(200, data)

    def _post_host_clock(self):
        self._require_host(True)
        self._json(200, self.app.exam.set_clock(self._json_body().get("now")))

    def _get_host_library(self):
        self._require_host(False)
        self._json(200, self.app.exam.library())

    def _post_host_library_add(self):
        self._require_host(True)
        self._json(200, self.app.exam.library_add(self._json_body().get("keys")))

    def _get_host_bank_template(self):
        self._require_host(False)
        import report_xlsx
        self._send(200, report_xlsx.bank_template(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                   extra=[("Content-Disposition", 'attachment; filename="question-bank-template.xlsx"')])

    def _get_host_roster(self):
        self._require_host(False)
        self._json(200, self.app.exam.roster_list())

    def _post_host_roster(self):
        self._require_host(True)
        self._json(200, self.app.exam.replace_roster(self._body(MAX_UPLOAD)))

    def _post_host_formula_image(self):
        self._require_host(True)
        self.app.exam.set_formula_image(self._body(MAX_UPLOAD))
        self._json(200, {"ok": True})

    def _post_host_extra_time(self):
        self._require_host(True)
        data = self._json_body()
        if not _is_id(data.get("id")):
            raise ExamError("Attempt not found.", 404)
        self.app.exam.extra_time(data["id"], data.get("minutes"))
        self._json(200, {"ok": True})

    def _get_host_history(self):
        self._require_host(False)
        self._json(200, {"sessions": self.app.exam.history()})

    def _get_host_session_overview(self):
        self._require_host(False)
        self._json(200, self.app.exam.session_overview(self._int_param("id")))

    def _post_host_backup(self):
        self._require_host(True)
        self._json(200, self.app.exam.backup())

    def _post_host_settings(self):
        self._require_host(True)
        self.app.exam.update_settings(self._json_body())
        self._json(200, {"ok": True})

    def _post_host_open(self):
        self._require_host(True)
        self.app.exam.open_exam()
        self._json(200, {"ok": True})

    def _post_host_pause(self):
        self._require_host(True)
        self.app.exam.pause_exam()
        self._json(200, {"ok": True})

    def _post_host_unpause(self):
        self._require_host(True)
        self._json(200, self.app.exam.resume_exam())

    def _post_host_close(self):
        self._require_host(True)
        self.app.exam.close_exam()
        backup = None
        if self.app.exam.backup_dir:      # keep a copy off the SD card as soon as the session ends
            self.app.exam.export()
            backup = self.app.exam.backup()
        self._json(200, {"ok": True, "backup": backup})

    def _post_host_resume(self):
        self._require_host(True)
        attempt_id = self._json_body().get("id")
        if not _is_id(attempt_id):
            raise ExamError("Attempt not found.", 404)
        self.app.exam.allow_resume(attempt_id)
        self._json(200, {"ok": True})

    def _post_host_session(self):
        self._require_host(True)
        self.app.exam.new_session(self._json_body().get("name"))
        self._json(200, {"ok": True})

    def _post_host_password(self):
        self._require_host(True)
        data = self._json_body()
        who = self.app.exam.host_who(self._cookie("hx"))[0]
        if not self.app.exam.host_login(data.get("current"), who):
            raise ExamError("The current password is wrong.", 401)
        self.app.exam.host_own_password(who, data.get("new"))
        self._json(200, {"ok": True}, extra=[self._set_cookie("hx", "", 0)])

    def _session_choice(self):
        """Which session to export; None means the current one."""
        session_id = self._json_body().get("session") if self.headers.get("Content-Length", "0") != "0" else None
        if session_id is not None and not _is_id(session_id):
            raise ExamError("Session not found.", 404)
        return session_id

    def _post_host_excel(self):
        self._require_host(True)
        session_id = self._session_choice()
        data, name = self.app.exam.excel(session_id)
        self._send(200, data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                   extra=[("Content-Disposition", 'attachment; filename="%s"' % name), ("X-Export-Name", name)])

    def _post_host_export(self):
        self._require_host(True)
        session_id = self._session_choice()
        zip_path, name = self.app.exam.export(session_id)
        with open(zip_path, "rb") as fh:
            data = fh.read()
        self._send(200, data, "application/zip", extra=[("Content-Disposition", 'attachment; filename="%s"' % name), ("X-Export-Name", name)])


class ExamHTTPServer(ThreadingHTTPServer):
    request_queue_size = 128      # a whole lab signing in at once
    daemon_threads = True
    max_per_ip = 96               # open connections from one address; a browser uses about six

    def __init__(self, *args):
        self.open_by_ip, self.open_lock = {}, threading.Lock()
        super().__init__(*args)

    def process_request(self, request, client_address):
        """One computer that opens many slow connections must not use up the room meant for everyone."""
        ip = client_address[0]
        with self.open_lock:
            full = self.open_by_ip.get(ip, 0) >= self.max_per_ip
            if not full:
                self.open_by_ip[ip] = self.open_by_ip.get(ip, 0) + 1
        if full:
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:         # no thread could be started, so nothing else will give the place back
            self._release(ip)
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._release(client_address[0])

    def _release(self, ip):
        with self.open_lock:
            self.open_by_ip[ip] -= 1
            if not self.open_by_ip[ip]:
                del self.open_by_ip[ip]


def cert_days_left(path, now):
    """Whole days until the HTTPS certificate runs out, or None when there is none or it cannot be read."""
    if not path:
        return None
    try:
        return int((ssl.cert_time_to_seconds(ssl._ssl._test_decode_cert(path)["notAfter"]) - now) // 86400)
    except Exception:
        return None


class RedirectHandler(BaseHTTPRequestHandler):
    """Plain HTTP on its own port: sends every visitor to the HTTPS address, and hands out the CA certificate."""
    server_version, sys_version, protocol_version = "exam", "", "HTTP/1.1"
    timeout = 10

    def do_GET(self):
        app, https_port = self.server.app, self.server.https_port
        if urlsplit(self.path).path == "/ca.crt" and app.ca_cert:
            body, headers = app.ca_cert, [("Content-Type", "application/x-x509-ca-cert"), ("Content-Disposition", 'attachment; filename="ee-exam-ca.crt"')]
            status = 200
        else:
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0] if not (self.headers.get("Host") or "").startswith("[") else ""
            if not host or len(host) > 253 or not all(c.isalnum() or c in ".-" for c in host):
                body, headers, status = b"Bad request", [("Content-Type", "text/plain")], 400
            else:
                path = self.path if self.path.startswith("/") and not self.path.startswith("//") and len(self.path) < 2000 and all(32 < ord(c) < 127 for c in self.path) else "/"
                body, status = b"", 308
                headers = [("Location", "https://%s%s%s" % (host, "" if https_port == 443 else ":%d" % https_port, path))]
        self.send_response(status)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    do_HEAD = do_GET

    def log_message(self, *args):
        pass


class RedirectServer(ExamHTTPServer):
    max_per_ip = 16      # shares the process with the exam, so it must not be a way around the limit there


def start_redirect(host, port, app, https_port):
    server = RedirectServer((host, port), RedirectHandler)
    server.app, server.https_port = app, https_port
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def make_server(host, port, data_dir, cert=None, key=None, backup_dir=None):
    app = App(data_dir, backup_dir)
    handler = type("BoundHandler", (Handler,), {"app": app})
    server = ExamHTTPServer((host, port), handler)
    if cert:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(cert, key)
        # the handshake happens in each connection's own thread, so one slow client cannot hold up the rest
        server.socket = ctx.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
        app.https = True
        app.cert_path = cert
    server.app = app
    return server


def main():
    parser = argparse.ArgumentParser(description="EE Mock Exit Exam server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--data", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"))
    parser.add_argument("--backup-dir", help="folder for automatic backups, for example a mounted USB stick")
    parser.add_argument("--cert", help="certificate file; turns on HTTPS (use together with --key)")
    parser.add_argument("--key", help="private key file for --cert")
    parser.add_argument("--redirect-port", type=int, help="with --cert: also listen for plain HTTP on this port and send visitors to HTTPS")
    parser.add_argument("--ca-cert", help="certificate of the local authority that signed --cert; offered for download at /ca.crt")
    parser.add_argument("--update-key", help="file with the public key for signed offline updates (start through launch.py)")
    parser.add_argument("--check", action="store_true", help="load everything, then exit: used to try an update before it runs")
    args = parser.parse_args()
    if args.check:
        load_static()
        load_extractor()
        print("ok %s" % VERSION)
        return
    if bool(args.cert) != bool(args.key):
        sys.exit("Give both --cert and --key, or neither.")
    server = make_server(args.host, args.port, args.data, args.cert, args.key, args.backup_dir)
    if args.update_key:
        server.app.update_key = updates.read_public_key(args.update_key)
        if not server.app.update_key:
            print("The update key file %s is missing or not valid; offline updates stay off." % args.update_key, file=sys.stderr, flush=True)
    if args.ca_cert:
        try:
            with open(args.ca_cert, "rb") as fh:
                server.app.ca_cert = fh.read(65536)
        except OSError:
            print("The CA certificate %s cannot be read." % args.ca_cert, file=sys.stderr, flush=True)
    if args.redirect_port and args.cert:
        start_redirect(args.host, args.redirect_port, server.app, args.port)
    if not server.app.exam.has_password():
        sys.exit("No host password is set. Run:  python3 app/manage.py set-password")
    print("EE Mock Exit Exam running on %s://%s:%d  (host screen: /host)" % ("https" if args.cert else "http", args.host, args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
