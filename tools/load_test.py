#!/usr/bin/env python3
"""Rehearse an exam day with simulated students, to see how the Pi copes before the real thing.

Each simulated student behaves like the real page: signs in, reads and answers every question with a pause for
thinking, sometimes goes back, checks in every 5 seconds, and submits. Meanwhile the script can also act as the
host's dashboard and live monitor. It reports how long the server took to answer and whether anything failed.

    1. On the host screen: start a NEW session, upload a bank, open the exam (no allowed-student list, no codes).
    2. On the Pi itself:
         python3 tools/load_test.py --url https://127.0.0.1 --insecure --students 100 --host-password "..."
    3. Afterwards close the exam and start a new session, so the rehearsal results stay out of real ones.

Run it ON the Pi when possible. The server limits how fast one computer may sign in and send requests (a
protection against misuse). On the Pi, the script gives every simulated student their own loopback address
(127.0.1.x), just as real students each have their own computer. From another computer all students share one
address, so use --ramp 120 or more and fewer students; the script warns when it meets those limits.

Uses only the Python standard library. It changes nothing except the attempts it creates (IDs 9900000xx).
"""
import argparse
import http.client
import json
import random
import ssl
import statistics
import sys
import threading
import time
from urllib.parse import urlsplit


class Stats:
    def __init__(self):
        self.lock = threading.Lock()
        self.times = {}          # kind -> [seconds]
        self.errors = {}         # description -> count
        self.done = self.started = self.limited = 0

    def add(self, kind, seconds):
        with self.lock:
            self.times.setdefault(kind, []).append(seconds)

    def error(self, text):
        with self.lock:
            self.errors[text] = self.errors.get(text, 0) + 1


class Client:
    def __init__(self, base, stats, source=None, insecure=False, cafile=None):
        u = urlsplit(base)
        self.https, self.host, self.port = u.scheme == "https", u.hostname, u.port or (443 if u.scheme == "https" else 80)
        self.stats, self.source, self.cookies, self.csrf, self.conn = stats, source, {}, None, None
        self.ctx = None
        if self.https:
            self.ctx = ssl.create_default_context(cafile=cafile)
            if insecure:
                self.ctx.check_hostname, self.ctx.verify_mode = False, ssl.CERT_NONE

    def _connect(self):
        src = (self.source, 0) if self.source else None
        if self.https:
            self.conn = http.client.HTTPSConnection(self.host, self.port, timeout=30, source_address=src, context=self.ctx)
        else:
            self.conn = http.client.HTTPConnection(self.host, self.port, timeout=30, source_address=src)

    def call(self, kind, method, path, body=None):
        """Returns (status, parsed body or None). Network trouble is recorded and returned as status 0."""
        headers = {"X-Requested-With": "exam"}
        if self.cookies:
            headers["Cookie"] = "; ".join("%s=%s" % kv for kv in self.cookies.items())
        if self.csrf:
            headers["X-CSRF-Token"] = self.csrf
        data = None
        if body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        elif method == "POST":
            data = b""
        for attempt in (1, 2):
            started = time.perf_counter()
            try:
                if self.conn is None:
                    self._connect()
                self.conn.request(method, path, body=data, headers=headers)
                res = self.conn.getresponse()
                raw = res.read()
                self.stats.add(kind, time.perf_counter() - started)
                for value in res.headers.get_all("Set-Cookie") or []:
                    name, _, rest = value.partition("=")
                    self.cookies[name] = rest.split(";")[0]
                try:
                    parsed = json.loads(raw) if raw else None
                except ValueError:
                    parsed = None
                if res.status == 429:
                    with self.stats.lock:
                        self.stats.limited += 1
                elif res.status >= 400:
                    self.stats.error("%s -> %d %s" % (kind, res.status, (parsed or {}).get("error", "")[:60] if isinstance(parsed, dict) else ""))
                return res.status, parsed
            except (OSError, http.client.HTTPException) as exc:
                self.conn = None
                if attempt == 2:
                    self.stats.error("%s -> %s" % (kind, type(exc).__name__))
                    return 0, None


def student(i, args, stats, source, stop):
    rng = random.Random(i)
    time.sleep(rng.uniform(0, args.ramp))
    c = Client(args.url, stats, source, args.insecure, args.cacert)
    sid = "99%07d" % (i + 1)
    with stats.lock:
        stats.started += 1
    for _ in range(6):
        status, st = c.call("sign in", "POST", "/api/student/login", {"student_id": sid})
        if status != 429:
            break
        time.sleep(rng.uniform(5, 15))
    if status != 200 or not st or st.get("status") != "active":
        return
    total, last_ping = st["total"], time.time()

    def wait(seconds):
        nonlocal last_ping
        end = time.time() + seconds
        while time.time() < end and not stop.is_set():
            time.sleep(min(0.5, max(0.0, end - time.time())))
            if time.time() - last_ping >= 5:
                last_ping = time.time()
                c.call("check-in", "POST", "/api/student/ping", {"away": False})

    n = st["n"]
    while n <= total and not stop.is_set():
        wait(rng.uniform(args.think_min, args.think_max))
        status, st = c.call("answer", "POST", "/api/student/answer", {"n": n, "choice": rng.randrange(4)})
        if status != 200:
            wait(2)
            continue
        if n > 1 and rng.random() < 0.08:            # now and then a student goes back and changes an answer
            c.call("move", "POST", "/api/student/goto", {"n": n - 1})
            wait(rng.uniform(0.5, 2))
            c.call("answer", "POST", "/api/student/answer", {"n": n - 1, "choice": rng.randrange(4)})
            c.call("move", "POST", "/api/student/goto", {"n": n})
        if n == total:
            break
        status, st = c.call("move", "POST", "/api/student/goto", {"n": n + 1})
        if status == 200:
            n += 1
    if not stop.is_set():
        status, st = c.call("submit", "POST", "/api/student/submit")
        if status == 200 and st and st.get("status") == "submitted":
            with stats.lock:
                stats.done += 1


def host(args, stats, stop):
    c = Client(args.url, stats, "127.0.2.1" if args.spread else None, args.insecure, args.cacert)
    status, data = c.call("host sign in", "POST", "/api/host/login", {"password": args.host_password})
    if status != 200:
        print("The host password was not accepted, so the dashboard is not simulated.", file=sys.stderr)
        return
    c.csrf = data["csrf"]
    k = 0
    while not stop.is_set():
        c.call("live monitor", "GET", "/api/host/live")
        if k % 2 == 0:
            c.call("dashboard", "GET", "/api/host/overview")
        k += 1
        stop.wait(3)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", required=True, help="address of the exam, for example https://127.0.0.1 or http://192.168.1.50:8080")
    p.add_argument("--students", type=int, default=100)
    p.add_argument("--ramp", type=float, default=60, help="seconds over which the students sign in (default 60)")
    p.add_argument("--think-min", type=float, default=2, help="shortest thinking time per question, seconds")
    p.add_argument("--think-max", type=float, default=8, help="longest thinking time per question, seconds")
    p.add_argument("--host-password", help="also simulate the host's dashboard and live monitor")
    p.add_argument("--insecure", action="store_true", help="do not check the HTTPS certificate (for a test on the Pi itself)")
    p.add_argument("--cacert", help="the Pi's CA certificate, to check HTTPS properly")
    p.add_argument("--no-spread", action="store_true", help="do not give each student a loopback address of their own")
    args = p.parse_args()
    if not 1 <= args.students <= 250:
        sys.exit("Choose 1 to 250 students.")
    target = urlsplit(args.url)
    if target.scheme not in ("http", "https") or not target.hostname:
        sys.exit("--url must look like http://address:port or https://address")
    args.url = args.url.rstrip("/")
    args.spread = target.hostname.startswith("127.") and not args.no_spread and sys.platform.startswith("linux")

    stats, stop = Stats(), threading.Event()
    probe = Client(args.url, stats, None, args.insecure, args.cacert)
    status, info = probe.call("info", "GET", "/api/info")
    if status != 200:
        sys.exit("The exam server did not answer at %s. %s" % (args.url, "; ".join(stats.errors) or ""))
    if info.get("status") != "open":
        sys.exit("The exam is not open. Open a rehearsal session on the host screen first.")
    if info.get("exam_code") or info.get("personal_codes"):
        sys.exit("This session asks for sign-in codes. Turn them off for the rehearsal session.")
    print("Exam \"%s\", version %s, %d questions. Simulating %d students%s, signing in over %.0f seconds." % (
        info.get("session"), info.get("version"), info.get("questions", 0), args.students, " (each with an address of their own)" if args.spread else " from ONE address", args.ramp))
    if not args.spread and args.students > 40:
        print("Note: from one address the server's limits (60 sign-ins and 3000 requests a minute) will slow this test. Run it on the Pi for a true picture.")

    threads = [threading.Thread(target=student, args=(i, args, stats, "127.0.1.%d" % (i % 250 + 1) if args.spread else None, stop), daemon=True) for i in range(args.students)]
    began = time.time()
    for t in threads:
        t.start()
    if args.host_password:
        threading.Thread(target=host, args=(args, stats, stop), daemon=True).start()
    try:
        while any(t.is_alive() for t in threads):
            time.sleep(10)
            with stats.lock:
                answers = len(stats.times.get("answer", []))
                print("  %4.0f s: %d signed in, %d finished, %d answers saved, %d errors" % (time.time() - began, stats.started, stats.done, answers, sum(stats.errors.values())), flush=True)
    except KeyboardInterrupt:
        print("Stopped early.")
    stop.set()
    took = time.time() - began

    print("\nResult after %.0f seconds" % took)
    print("  %-14s %7s %9s %9s %9s %9s" % ("request", "count", "median", "95%", "99%", "slowest"))
    worst95 = 0.0
    for kind in ("sign in", "answer", "move", "check-in", "submit", "dashboard", "live monitor"):
        v = sorted(stats.times.get(kind, []))
        if not v:
            continue
        q = lambda f: v[min(len(v) - 1, int(len(v) * f))]
        if kind in ("answer", "move", "sign in", "submit"):
            worst95 = max(worst95, q(0.95))
        print("  %-14s %7d %7.0f ms %7.0f ms %7.0f ms %7.0f ms" % (kind, len(v), statistics.median(v) * 1000, q(0.95) * 1000, q(0.99) * 1000, v[-1] * 1000))
    total = sum(len(v) for v in stats.times.values())
    print("  %d requests in all, %.0f a second on average." % (total, total / max(1.0, took)))
    print("  Students who finished and submitted: %d of %d." % (stats.done, args.students))
    if stats.limited:
        print("  %d requests were held back by the server's per-computer limits (expected only when all students share one address)." % stats.limited)
    if stats.errors:
        print("  Errors:")
        for text, count in sorted(stats.errors.items(), key=lambda kv: -kv[1])[:12]:
            print("    %5d x %s" % (count, text))
    ok = stats.done == args.students and not stats.errors
    verdict = "PASS" if ok and worst95 < 1.0 else "PASS, BUT SLOW" if ok else "FAIL"
    print("\n%s: %s" % (verdict, "every student finished, no errors, and 95%% of student requests were answered within %.0f ms." % (worst95 * 1000) if ok else "see the errors above."))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
