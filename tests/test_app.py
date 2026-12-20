"""End-to-end tests: a real server on a temporary folder, driven over HTTP.

Run from the repository root:  python3 -m unittest discover -s tests -v
"""
import csv
import http.client
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
import exam_core  # noqa: E402
import server as exam_server  # noqa: E402

PASSWORD = "correct horse battery"
SECTIONS = ["Circuits", "Electronics", "Signals and Systems"]


def make_bank(per_level=4):
    """A bank with `per_level` questions for every section and point level. Option B is always correct."""
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(exam_core.CSV_HEADER)
    for section in SECTIONS:
        for points in (1, 2, 4):
            for k in range(per_level):
                writer.writerow([section, points, "%s %dpt question %d, with a comma" % (section, points, k), "wrong", "right", "wrong 2", "wrong 3", "B"])
    return out.getvalue()


class Client:
    """A tiny browser: keeps cookies and sends the headers the real page sends."""

    def __init__(self, port):
        self.port, self.cookies, self.csrf = port, {}, None

    def request(self, method, path, body=None, raw=None, headers=None, origin=True):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = {}
        if origin:
            hdrs["Origin"] = "http://127.0.0.1:%d" % self.port
        if self.cookies:
            hdrs["Cookie"] = "; ".join("%s=%s" % kv for kv in self.cookies.items())
        if self.csrf:
            hdrs["X-CSRF-Token"] = self.csrf
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            hdrs["Content-Type"] = "application/json"
        if raw is not None:
            data = raw
            hdrs["Content-Type"] = "text/csv"
        if method == "POST" and data is None:
            data = b""
        hdrs.update(headers or {})
        conn.request(method, path, body=data, headers=hdrs)
        resp = conn.getresponse()
        payload = resp.read()
        for value in resp.headers.get_all("Set-Cookie") or []:
            name, _, rest = value.partition("=")
            self.cookies[name] = rest.split(";")[0]
        conn.close()
        parsed = None
        if resp.headers.get("Content-Type", "").startswith("application/json"):
            parsed = json.loads(payload)
        return resp.status, parsed, payload, resp.headers

    def get(self, path, **kw):
        return self.request("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.request("POST", path, body=body, **kw)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.server = exam_server.make_server("127.0.0.1", 0, self.tmp)
        self.port = self.server.server_address[1]
        self.exam = self.server.app.exam
        self.exam.set_password(PASSWORD)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.exam.db.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def host(self):
        c = Client(self.port)
        status, data, _, _ = c.post("/api/host/login", {"password": PASSWORD})
        self.assertEqual(status, 200)
        c.csrf = data["csrf"]
        return c

    def open_exam(self, counts=(2, 1, 1), per_level=4, duration=None):
        h = self.host()
        status, data, _, _ = h.post("/api/host/bank", raw=make_bank(per_level).encode())
        self.assertEqual((status, data["ok"]), (200, True))
        settings = {"blueprint": [{"section": s, "counts": list(counts)} for s in SECTIONS]}
        if duration:
            settings["duration_min"] = duration
        self.assertEqual(h.post("/api/host/settings", settings)[0], 200)
        self.assertEqual(h.post("/api/host/open")[0], 200)
        return h

    def student(self, sid):
        c = Client(self.port)
        status, data, _, _ = c.post("/api/student/login", {"student_id": sid})
        self.assertEqual(status, 200, data)
        return c, data


class StudentFlow(Base):
    def test_cannot_start_before_the_exam_is_open(self):
        c = Client(self.port)
        self.assertEqual(c.post("/api/student/login", {"student_id": "202100417"})[0], 403)

    def test_student_id_must_be_digits(self):
        self.open_exam()
        c = Client(self.port)
        for bad in ["", "abc", "12", "1234567890123", "2021' OR 1=1--", None, 202100417]:
            self.assertEqual(c.post("/api/student/login", {"student_id": bad})[0], 400, bad)

    def test_full_attempt_is_marked_automatically(self):
        h = self.open_exam()
        c, state = self.student("202100417")
        self.assertEqual(state["total"], 12)
        self.assertNotIn("correct", state)
        seen = []
        for n in range(1, 13):
            self.assertEqual((state["status"], state["n"]), ("active", n))
            seen.append(state["text"])
            choice = 1 if n % 2 else 0          # option B is right, so odd questions are correct
            _, state, _, _ = c.post("/api/student/answer", {"n": n, "choice": choice})
        self.assertEqual(state["status"], "submitted")
        self.assertEqual(len(set(seen)), 12)
        _, ov, _, _ = h.get("/api/host/overview")
        st = ov["students"][0]
        self.assertEqual((st["status"], st["correct"], st["incorrect"], st["unanswered"]), ("submitted", 6, 6, 0))
        _, detail, _, _ = h.get("/api/host/attempt/%d" % st["id"])
        expected = sum(i["points"] for i in detail["items"] if i["n"] % 2)
        self.assertEqual(detail["points"], expected)
        self.assertEqual(detail["total_points"], 3 * (2 * 1 + 1 * 2 + 1 * 4))

    def test_no_going_back_and_no_skipping(self):
        self.open_exam()
        c, state = self.student("202100417")
        first = state["text"]
        _, state, _, _ = c.post("/api/student/answer", {"n": 1, "choice": 0})
        self.assertEqual(state["n"], 2)
        # try to answer question 1 again, and to jump ahead: both are ignored
        for n in (1, 5, 0, -1):
            _, again, _, _ = c.post("/api/student/answer", {"n": n, "choice": 1})
            self.assertEqual(again["n"], 2)
        self.assertNotEqual(again["text"], first)
        row = self.exam.db.execute("SELECT choice FROM answers WHERE pos=0").fetchone()
        self.assertEqual(row["choice"], 0)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 1)

    def test_invalid_choices_are_refused(self):
        self.open_exam()
        c, _ = self.student("202100417")
        for bad in [4, -1, "1", None, 1.5, True]:
            self.assertEqual(c.post("/api/student/answer", {"n": 1, "choice": bad})[0], 400, bad)

    def test_one_attempt_per_student_id(self):
        self.open_exam(counts=(1, 0, 0))
        c, state = self.student("202100417")
        for n in range(1, 4):
            c.post("/api/student/answer", {"n": n, "choice": 1})
        again = Client(self.port)
        self.assertEqual(again.post("/api/student/login", {"student_id": "202100417"})[0], 409)

    def test_nobody_can_take_over_an_exam_by_typing_the_same_id(self):
        self.open_exam()
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        status, data, _, _ = Client(self.port).post("/api/student/login", {"student_id": "202100417"})
        self.assertEqual(status, 409)
        self.assertEqual(c.get("/api/student/state")[1]["n"], 2)   # the real student is not disturbed

    def test_host_can_let_a_student_sign_in_again_once(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        attempt_id = h.get("/api/host/overview")[1]["students"][0]["id"]
        self.assertEqual(c.post("/api/host/resume", {"id": attempt_id})[0], 401)       # students cannot approve themselves
        self.assertEqual(h.post("/api/host/resume", {"id": attempt_id})[0], 200)
        c2, state = self.student("202100417")
        self.assertEqual(state["n"], 2)
        self.assertEqual(c.get("/api/student/state")[0], 401)                           # the old browser is cut off
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "202100417"})[0], 409)  # approval is used up
        for bad in (999, "1", None, True):
            self.assertIn(h.post("/api/host/resume", {"id": bad})[0], (404,), bad)

    def test_progress_survives_a_server_restart(self):
        self.open_exam()
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        self.server.shutdown()
        self.server.server_close()
        self.exam.db.close()
        self.server = exam_server.make_server("127.0.0.1", 0, self.tmp)
        self.port = c.port = self.server.server_address[1]
        self.exam = self.server.app.exam
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        state = c.get("/api/student/state")[1]
        self.assertEqual((state["status"], state["n"]), ("active", 2))

    def test_timer_is_enforced_by_the_server(self):
        self.open_exam()
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        self.exam.db.execute("UPDATE attempts SET deadline=?", (time.time() - 1,))
        _, state, _, _ = c.post("/api/student/answer", {"n": 2, "choice": 1})
        self.assertEqual(state["status"], "submitted")
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 1)

    def test_students_never_receive_answers_and_cannot_reach_host_data(self):
        self.open_exam()
        c, state = self.student("202100417")
        self.assertEqual(sorted(state), sorted(["student_id", "total", "theme", "status", "n", "seconds_left", "sections", "section", "points", "text", "options"]))
        for path in ("/api/host/overview", "/api/host/attempt/1", "/api/host/preview"):
            self.assertEqual(c.get(path)[0], 401, path)
        for path in ("/api/host/open", "/api/host/close", "/api/host/export", "/api/host/settings", "/api/host/bank", "/api/host/session", "/api/host/password"):
            self.assertEqual(c.post(path, {})[0], 401, path)


class RandomDraw(Base):
    def test_each_student_gets_the_set_number_per_section_and_point_level(self):
        h = self.open_exam(counts=(2, 1, 1), per_level=6)
        orders = set()
        for k in range(8):
            self.student("20210%04d" % k)
        _, ov, _, _ = h.get("/api/host/overview")
        self.assertEqual(ov["bank"]["questions"], 54)
        self.assertEqual(ov["bank"]["exam_questions"], 12)
        for st in ov["students"]:
            _, detail, _, _ = h.get("/api/host/attempt/%d" % st["id"])
            items = detail["items"]
            orders.add(tuple(i["qid"] for i in items))
            self.assertEqual(len({i["qid"] for i in items}), 12)
            for section in SECTIONS:
                for points, want in zip((1, 2, 4), (2, 1, 1)):
                    got = sum(1 for i in items if i["section"] == section and i["points"] == points)
                    self.assertEqual(got, want, (section, points))
            # questions stay grouped by section, in the bank's section order
            self.assertEqual([i["section"] for i in items], [s for s in SECTIONS for _ in range(4)])
        self.assertGreater(len(orders), 1)

    def test_blueprint_cannot_ask_for_more_than_the_bank_holds(self):
        h = self.host()
        h.post("/api/host/bank", raw=make_bank(2).encode())
        status, data, _, _ = h.post("/api/host/settings", {"blueprint": [{"section": "Circuits", "counts": [3, 0, 0]}]})
        self.assertEqual(status, 400)
        for bad in [[{"section": "Nope", "counts": [1, 0, 0]}], [{"section": "Circuits", "counts": [-1, 0, 0]}], [{"section": "Circuits", "counts": [1, 0]}], "x", [None]]:
            self.assertEqual(h.post("/api/host/settings", {"blueprint": bad})[0], 400, bad)


class HostSide(Base):
    def test_wrong_password_and_lockout(self):
        c = Client(self.port)
        for _ in range(5):
            self.assertEqual(c.post("/api/host/login", {"password": "wrong password"})[0], 401)
        self.assertEqual(c.post("/api/host/login", {"password": "wrong password"})[0], 429)
        # even the right password is refused while locked out
        self.assertEqual(c.post("/api/host/login", {"password": PASSWORD})[0], 429)

    def test_password_is_stored_hashed(self):
        stored = self.exam.get_meta("host_password")
        self.assertTrue(stored.startswith("scrypt$"))
        self.assertNotIn(PASSWORD, stored)
        with open(os.path.join(self.tmp, "exam.sqlite3"), "rb") as fh:
            self.assertNotIn(PASSWORD.encode(), fh.read())

    def test_weak_password_is_refused(self):
        with self.assertRaises(exam_core.ExamError):
            self.exam.set_password("short")

    def test_writes_need_the_csrf_token_and_the_same_origin(self):
        h = self.host()
        token = h.csrf
        h.csrf = None
        self.assertEqual(h.post("/api/host/open")[0], 403)
        h.csrf = "guess"
        self.assertEqual(h.post("/api/host/open")[0], 403)
        h.csrf = token
        self.assertEqual(h.post("/api/host/open", headers={"Origin": "http://evil.example"})[0], 403)
        self.assertEqual(h.post("/api/host/open", origin=False)[0], 403)
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "202100417"}, headers={"Origin": "http://evil.example"})[0], 403)

    def test_forged_or_missing_host_cookie(self):
        c = Client(self.port)
        self.assertEqual(c.get("/api/host/overview")[0], 401)
        c.cookies["hx"] = "A" * 43
        self.assertEqual(c.get("/api/host/overview")[0], 401)
        self.assertEqual(c.get("/api/host/me")[1]["signed_in"], False)

    def test_logout_ends_the_session(self):
        h = self.host()
        old = dict(h.cookies)
        self.assertEqual(h.post("/api/host/logout")[0], 200)
        h.cookies = old
        self.assertEqual(h.get("/api/host/overview")[0], 401)

    def test_cookies_are_httponly_and_strict(self):
        c = Client(self.port)
        _, _, _, headers = c.post("/api/host/login", {"password": PASSWORD})
        cookie = headers["Set-Cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)

    def test_bad_bank_files_are_rejected_with_row_numbers(self):
        h = self.host()
        bad = "section,points,question,option_a,option_b,option_c,option_d,correct\nCircuits,3,Q,a,b,c,d,A\nCircuits,1,Q,a,b,c,d,E\nCircuits,1,Q,a,b\n"
        _, data, _, _ = h.post("/api/host/bank", raw=bad.encode())
        self.assertFalse(data["ok"])
        self.assertEqual(len(data["errors"]), 3)
        self.assertTrue(data["errors"][0].startswith("Row 2"))
        self.assertEqual(h.post("/api/host/bank", raw=b"\xff\xfe\x00bad")[0], 400)
        try:  # the server answers 413 and hangs up without reading the oversized body
            self.assertEqual(h.post("/api/host/bank", raw=b"x" * (3 * 1024 * 1024 + 1))[0], 413)
        except (BrokenPipeError, ConnectionResetError):
            pass
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM questions").fetchone()["n"], 0)

    def test_bank_and_settings_lock_once_the_exam_opens(self):
        h = self.open_exam()
        self.assertEqual(h.post("/api/host/bank", raw=make_bank(2).encode())[0], 409)
        self.assertEqual(h.post("/api/host/settings", {"duration_min": 30})[0], 409)
        self.assertEqual(h.post("/api/host/settings", {"theme": "I"})[0], 200)   # the look can change at any time
        self.assertEqual(Client(self.port).get("/api/info")[1]["theme"], "I")

    def test_preview_shows_questions_without_answers_and_records_nothing(self):
        h = self.open_exam()
        status, data, payload, _ = h.get("/api/host/preview")
        self.assertEqual(status, 200)
        self.assertEqual(len(data["questions"]), 12)
        self.assertNotIn(b"correct", payload)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM attempts").fetchone()["n"], 0)

    def test_closing_the_exam_submits_everyone_and_blocks_new_sign_ins(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        self.assertEqual(h.post("/api/host/close")[0], 200)
        self.assertEqual(c.get("/api/student/state")[1]["status"], "submitted")
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "202100999"})[0], 403)
        # a new session keeps the bank, starts empty, and leaves the old attempts in the database
        self.assertEqual(h.post("/api/host/session", {"name": "Spring mock"})[0], 200)
        _, ov, _, _ = h.get("/api/host/overview")
        self.assertEqual((ov["session"]["status"], ov["bank"]["questions"], ov["stats"]["students"]), ("draft", 36, 0))
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM attempts").fetchone()["n"], 1)

    def test_changing_the_password(self):
        h = self.host()
        self.assertEqual(h.post("/api/host/password", {"current": "nope nope nope", "new": "another long password"})[0], 401)
        self.assertEqual(h.post("/api/host/password", {"current": PASSWORD, "new": "short"})[0], 400)
        self.assertEqual(h.post("/api/host/password", {"current": PASSWORD, "new": "another long password"})[0], 200)
        self.assertEqual(h.get("/api/host/overview")[0], 401)
        c = Client(self.port)
        self.assertEqual(c.post("/api/host/login", {"password": "another long password"})[0], 200)


class Records(Base):
    def test_there_is_no_way_to_change_an_attempt(self):
        """No route edits attempts, and the database itself refuses changes."""
        h = self.open_exam(counts=(1, 0, 0))
        c, _ = self.student("202100417")
        for n in range(1, 4):
            c.post("/api/student/answer", {"n": n, "choice": 1})
        attempt_id = h.get("/api/host/overview")[1]["students"][0]["id"]
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            status = h.request(method, "/api/host/attempt/%d" % attempt_id, body={"points": 99})[0]
            self.assertIn(status, (404, 405, 501), method)
        db = self.exam.db
        for sql in ("UPDATE answers SET choice=0, is_correct=1", "DELETE FROM answers", "DELETE FROM attempts", "UPDATE attempts SET student_id='1'", "UPDATE attempts SET resume_ok=1",
                    "DELETE FROM attempt_questions", "UPDATE attempt_questions SET question_id=1", "UPDATE questions SET correct=0", "DELETE FROM questions",
                    "DELETE FROM audit", "UPDATE audit SET action='x'", "INSERT INTO answers VALUES (%d, 9, 1, 1, 4, 0, 0)" % attempt_id):
            with self.assertRaises(sqlite3.DatabaseError, msg=sql):
                db.execute(sql)
        _, detail, _, _ = h.get("/api/host/attempt/%d" % attempt_id)
        self.assertEqual((detail["points"], detail["percent"]), (3, 100.0))

    def test_export_writes_a_folder_and_a_zip_of_it(self):
        h = self.open_exam(counts=(1, 1, 0))
        for sid, choice in (("202100417", 1), ("202100418", 0)):
            c, _ = self.student(sid)
            for n in range(1, 7):
                c.post("/api/student/answer", {"n": n, "choice": choice})
        status, _, payload, headers = h.post("/api/host/export")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/zip")
        name = headers["X-Export-Name"]
        folder = os.path.join(self.tmp, "exports", name[:-4])
        self.assertTrue(os.path.isdir(folder))
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "exports", name)))
        zf = zipfile.ZipFile(io.BytesIO(payload))
        names = sorted(n.split("/", 1)[1] for n in zf.namelist())
        self.assertEqual(names, ["attempts/202100417.csv", "attempts/202100418.csv", "questions.csv", "sections.csv", "students.csv", "summary.csv", "summary.json"])
        on_disk = sorted(os.path.relpath(os.path.join(r, f), folder).replace(os.sep, "/") for r, _, fs in os.walk(folder) for f in fs)
        self.assertEqual(on_disk, names)
        rows = list(csv.DictReader(io.StringIO(zf.read(name[:-4] + "/students.csv").decode("utf-8-sig"))))
        by_id = {r["student_id"]: r for r in rows}
        self.assertEqual((by_id["202100417"]["percent"], by_id["202100417"]["passed"]), ("100.0", "yes"))
        self.assertEqual((by_id["202100418"]["percent"], by_id["202100418"]["passed"]), ("0.0", "no"))
        attempt = list(csv.DictReader(io.StringIO(zf.read(name[:-4] + "/attempts/202100417.csv").decode("utf-8-sig"))))
        self.assertEqual(len(attempt), 6)
        self.assertTrue(all(r["is_correct"] == "yes" for r in attempt))

    def test_export_cells_cannot_become_spreadsheet_formulas(self):
        self.assertEqual(exam_core._csv_safe("=1+1"), "'=1+1")
        self.assertEqual(exam_core._csv_safe("@SUM(A1)"), "'@SUM(A1)")
        self.assertEqual(exam_core._csv_safe("Circuits"), "Circuits")


class Hardening(Base):
    def test_only_listed_static_files_are_served(self):
        c = Client(self.port)
        for path in ("/../app/exam_core.py", "/..%2f..%2fdata/exam.sqlite3", "/%2e%2e/%2e%2e/etc/passwd", "/exam.sqlite3", "/data/exam.sqlite3", "/static/../server.py", "//etc/passwd"):
            status, _, payload, _ = c.get(path)
            self.assertEqual(status, 404, path)
            self.assertNotIn(b"sqlite", payload.lower())
        self.assertEqual(c.get("/")[0], 200)
        self.assertEqual(c.get("/host")[0], 200)

    def test_security_headers_on_every_response(self):
        c = Client(self.port)
        for path in ("/", "/api/info", "/nope"):
            headers = c.get(path)[3]
            self.assertEqual(headers["X-Frame-Options"], "DENY")
            self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
            self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
            self.assertNotIn("Python", headers.get("Server", ""))

    def test_oversized_and_malformed_requests(self):
        c = Client(self.port)
        self.assertEqual(c.post("/api/student/login", raw=b"{" * 20000, headers={"Content-Type": "application/json"})[0], 413)
        self.assertEqual(c.post("/api/student/login", raw=b"not json", headers={"Content-Type": "application/json"})[0], 400)
        self.assertEqual(c.post("/api/student/login", raw=b"[1]", headers={"Content-Type": "application/json"})[0], 400)
        self.assertEqual(c.post("/api/student/login", raw=b"student_id=1", headers={"Content-Type": "application/x-www-form-urlencoded"})[0], 415)
        self.assertEqual(c.post("/api/nope", {})[0], 404)
        self.assertEqual(c.get("/api/host/attempt/1%20OR%201=1")[0], 401)

    def test_sql_injection_strings_are_stored_as_plain_text(self):
        h = self.host()
        nasty = "Robert'); DROP TABLE attempts;--"
        out = io.StringIO()
        w = csv.writer(out)
        w.writerow(exam_core.CSV_HEADER)
        w.writerow([nasty, 1, "<script>alert(1)</script>", "a", "b", "c", "d", "A"])
        self.assertTrue(h.post("/api/host/bank", raw=out.getvalue().encode())[1]["ok"])
        self.assertEqual(h.post("/api/host/open")[0], 200)
        _, state = self.student("202100417")
        self.assertEqual((state["section"], state["text"]), (nasty, "<script>alert(1)</script>"))
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM attempts").fetchone()["n"], 1)

    def test_request_flood_is_slowed_down(self):
        c = Client(self.port)
        statuses = {c.get("/api/info")[0] for _ in range(620)}
        self.assertIn(429, statuses)

    def test_many_students_at_once(self):
        self.open_exam(counts=(1, 1, 1), per_level=3)
        self.server.app.requests_ip.limit = 10 ** 6      # every test student shares one address here
        self.server.app.student_login_ip.limit = 10 ** 6
        errors = []

        def sit(k):
            try:
                c, state = self.student("2021%05d" % k)
                while state["status"] == "active":
                    _, state, _, _ = c.post("/api/student/answer", {"n": state["n"], "choice": k % 4})
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=sit, args=(k,)) for k in range(40)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(errors, [])
        rows = self.exam.db.execute("SELECT COUNT(*) n FROM attempts WHERE status='submitted'").fetchone()["n"]
        self.assertEqual(rows, 40)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 40 * 9)


if __name__ == "__main__":
    unittest.main()
