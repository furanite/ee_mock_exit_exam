"""End-to-end tests: a real server on a temporary folder, driven over HTTP.

Run from the repository root:  python3 -m unittest discover -s tests -v
"""
import csv
import http.client
import io
import json
import os
import shutil
import socket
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


def step(c, body):
    """Answer one question and move on, the way a student does: save the answer, then go to the next question,
    or hand in the exam after the last one. Returns the same tuple as Client.post."""
    res = c.post("/api/student/answer", body)
    if res[0] != 200 or res[1].get("status") != "active":
        return res
    if body["n"] < res[1]["total"]:
        return c.post("/api/student/goto", {"n": body["n"] + 1})
    return c.post("/api/student/submit")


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

    def open_exam(self, counts=(2, 1, 1), per_level=4, duration=None, shuffle=False, same_set=False, shuffle_order=True, **more):
        h = self.host()
        status, data, _, _ = h.post("/api/host/bank", raw=make_bank(per_level).encode())
        self.assertEqual((status, data["ok"]), (200, True))
        # the older tests answer by position, so the options are left in file order unless a test asks otherwise
        settings = {"blueprint": [{"section": s, "counts": list(counts)} for s in SECTIONS], "shuffle": shuffle, "same_set": same_set, "shuffle_order": shuffle_order}
        if duration:
            settings["duration_min"] = duration
        settings.update(more)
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
            _, state, _, _ = step(c, {"n": n, "choice": choice})
        self.assertEqual(state["status"], "submitted")
        self.assertEqual(len(set(seen)), 12)
        _, ov, _, _ = h.get("/api/host/overview")
        st = ov["students"][0]
        self.assertEqual((st["status"], st["correct"], st["incorrect"], st["unanswered"]), ("submitted", 6, 6, 0))
        _, detail, _, _ = h.get("/api/host/attempt/%d" % st["id"])
        expected = sum(i["points"] for i in detail["items"] if i["n"] % 2)
        self.assertEqual(detail["points"], expected)
        self.assertEqual(detail["total_points"], 3 * (2 * 1 + 1 * 2 + 1 * 4))

    def test_students_can_move_back_and_forward_and_change_answers(self):
        h = self.open_exam()
        c, state = self.student("202100417")
        first = state["text"]
        self.assertEqual((state["n"], state["chosen"], state["answered_count"], state["answered"]), (1, None, 0, [False] * 12))
        _, state, _, _ = c.post("/api/student/answer", {"n": 1, "choice": 0})
        self.assertEqual((state["n"], state["chosen"], state["answered_count"]), (1, 0, 1))      # saving does not move on
        _, state, _, _ = c.post("/api/student/goto", {"n": 5})                                   # skip ahead
        self.assertEqual((state["n"], state["chosen"]), (5, None))
        self.assertNotEqual(state["text"], first)
        _, state, _, _ = c.post("/api/student/answer", {"n": 5, "choice": 2})
        _, state, _, _ = c.post("/api/student/goto", {"n": 1})                                   # and back
        self.assertEqual((state["n"], state["text"], state["chosen"]), (1, first, 0))
        _, state, _, _ = c.post("/api/student/answer", {"n": 1, "choice": 1})                    # change the answer
        self.assertEqual((state["chosen"], state["answered_count"]), (1, 2))
        self.assertEqual([i for i, a in enumerate(state["answered"]) if a], [0, 4])
        rows = {r["pos"]: r["choice"] for r in self.exam.db.execute("SELECT pos, choice FROM answers")}
        self.assertEqual(rows, {0: 1, 4: 2})
        _, state, _, _ = c.post("/api/student/answer", {"n": 5, "choice": None})                 # clear an answer
        self.assertEqual(state["answered_count"], 1)
        # the exam is not handed in until the student says so; unanswered questions count as blank
        self.assertEqual(h.get("/api/host/overview")[1]["students"][0]["status"], "active")
        _, state, _, _ = c.post("/api/student/submit")
        self.assertEqual((state["status"], state["answered"]), ("submitted", 1))
        st = h.get("/api/host/overview")[1]["students"][0]
        self.assertEqual((st["status"], st["correct"], st["incorrect"], st["unanswered"]), ("submitted", 1, 0, 11))

    def test_nothing_can_change_after_the_student_submits(self):
        self.open_exam(counts=(1, 0, 0))
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 0})
        self.assertEqual(c.post("/api/student/submit")[1]["status"], "submitted")
        for path, body in (("/api/student/answer", {"n": 1, "choice": 1}), ("/api/student/answer", {"n": 2, "choice": 1}), ("/api/student/answer", {"n": 1, "choice": None}),
                           ("/api/student/goto", {"n": 2}), ("/api/student/submit", {})):
            status, state, _, _ = c.post(path, body)
            self.assertEqual((status, state["status"]), (200, "submitted"), path)
        self.assertEqual([(r["pos"], r["choice"]) for r in self.exam.db.execute("SELECT pos, choice FROM answers")], [(0, 0)])
        # even code inside the app cannot edit a submitted attempt: the database itself refuses
        for sql in ("UPDATE answers SET choice=1", "DELETE FROM answers", "UPDATE attempt_questions SET seconds=0", "UPDATE attempts SET status='active'",
                    "INSERT INTO answers (attempt_id, pos, choice, is_correct, points_awarded, answered_at, seconds) VALUES (1, 1, 1, 1, 1, 0, 0)"):
            with self.assertRaises(sqlite3.DatabaseError, msg=sql):
                self.exam.db.execute(sql)

    def test_a_student_can_never_swap_their_questions_while_writing(self):
        self.open_exam()
        self.student("202100417")
        for sql in ("UPDATE attempt_questions SET question_id=question_id+1 WHERE pos=0", "UPDATE attempt_questions SET perm='3210' WHERE pos=0",
                    "UPDATE attempt_questions SET pos=99 WHERE pos=0", "DELETE FROM attempt_questions", "DELETE FROM attempts"):
            with self.assertRaises(sqlite3.DatabaseError, msg=sql):
                self.exam.db.execute(sql)

    def test_time_on_each_question_adds_up_across_visits(self):
        self.open_exam(counts=(1, 0, 0))
        c, _ = self.student("202100417")
        back = lambda secs: self.exam.db.execute("UPDATE attempts SET q_started_at=q_started_at-?", (secs,))
        back(30); c.post("/api/student/goto", {"n": 2})
        back(10); c.post("/api/student/goto", {"n": 1})
        back(5); c.post("/api/student/answer", {"n": 1, "choice": 1}); c.post("/api/student/submit")
        secs = [round(r["seconds"]) for r in self.exam.db.execute("SELECT seconds FROM attempt_questions ORDER BY pos")]
        self.assertEqual(secs, [35, 10, 0])
        self.assertEqual(round(self.exam.db.execute("SELECT seconds FROM answers").fetchone()["seconds"]), 35)

    def test_results_are_shown_right_after_submitting_without_the_answers(self):
        h = self.open_exam(counts=(1, 0, 0))
        c, state = self.student("202100417")
        for n in (1, 2):
            c.post("/api/student/answer", {"n": n, "choice": 1})
        _, done, _, _ = c.post("/api/student/submit")
        r = done["result"]
        self.assertEqual((r["correct"], r["incorrect"], r["unanswered"], r["points"], r["total_points"], r["percent"], r["passed"]), (2, 0, 1, 2, 3, 66.7, True))
        self.assertEqual(len(r["sections"]), 3)
        text = json.dumps(done)
        for secret in ("right", "wrong", "options", "explanation", "question "):
            self.assertNotIn(secret, text.lower().replace("incorrect", "").replace("correct", ""), secret)
        # the host can turn this off at any time
        self.assertEqual(h.post("/api/host/settings", {"instant_results": False})[0], 200)
        self.assertNotIn("result", c.get("/api/student/state")[1])
        self.assertEqual(h.post("/api/host/settings", {"instant_results": "yes"})[0], 400)

    def test_invalid_choices_are_refused(self):
        self.open_exam()
        c, _ = self.student("202100417")
        for bad in [4, -1, "1", 1.5, True, [1], {"a": 1}]:
            self.assertEqual(c.post("/api/student/answer", {"n": 1, "choice": bad})[0], 400, bad)
        for bad_n in [0, 13, -1, "1", None, 1.5, True]:
            self.assertEqual(c.post("/api/student/answer", {"n": bad_n, "choice": 1})[0], 400, bad_n)
            self.assertEqual(c.post("/api/student/goto", {"n": bad_n})[0], 400, bad_n)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 0)

    def test_one_attempt_per_student_id(self):
        self.open_exam(counts=(1, 0, 0))
        c, state = self.student("202100417")
        for n in range(1, 4):
            step(c, {"n": n, "choice": 1})
        again = Client(self.port)
        self.assertEqual(again.post("/api/student/login", {"student_id": "202100417"})[0], 409)

    def test_nobody_can_take_over_an_exam_by_typing_the_same_id(self):
        self.open_exam()
        c, _ = self.student("202100417")
        step(c, {"n": 1, "choice": 1})
        status, data, _, _ = Client(self.port).post("/api/student/login", {"student_id": "202100417"})
        self.assertEqual(status, 409)
        self.assertEqual(c.get("/api/student/state")[1]["n"], 2)   # the real student is not disturbed

    def test_host_can_let_a_student_sign_in_again_once(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        step(c, {"n": 1, "choice": 1})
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
        step(c, {"n": 1, "choice": 1})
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
        step(c, {"n": 1, "choice": 1})
        self.exam.db.execute("UPDATE attempts SET deadline=?", (time.time() - 1,))
        _, state, _, _ = step(c, {"n": 2, "choice": 1})
        self.assertEqual(state["status"], "submitted")
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 1)

    def test_students_never_receive_answers_and_cannot_reach_host_data(self):
        self.open_exam()
        c, state = self.student("202100417")
        self.assertEqual(sorted(state), sorted(["student_id", "name", "total", "theme", "status", "n", "seconds_left", "duration_seconds", "formulas", "image", "option_images", "sections", "section", "points", "text", "options",
                                                      "chosen", "answered", "section_of", "answered_count", "paused", "nav_rule", "reachable", "marked", "fullscreen"]))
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
            self.assertEqual(h.post("/api/host/bank", raw=b"x" * (exam_server.MAX_BANK + 1))[0], 413)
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
        self.assertEqual(sorted(data["questions"][0]), ["image", "option_images", "options", "points", "section", "text"])
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM attempts").fetchone()["n"], 0)

    def test_closing_the_exam_submits_everyone_and_blocks_new_sign_ins(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        step(c, {"n": 1, "choice": 1})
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
            step(c, {"n": n, "choice": 1})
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
                step(c, {"n": n, "choice": choice})
        status, _, payload, headers = h.post("/api/host/export")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/zip")
        name = headers["X-Export-Name"]
        folder = os.path.join(self.tmp, "exports", name[:-4])
        self.assertTrue(os.path.isdir(folder))
        self.assertTrue(os.path.isfile(os.path.join(self.tmp, "exports", name)))
        zf = zipfile.ZipFile(io.BytesIO(payload))
        names = sorted(n.split("/", 1)[1] for n in zf.namelist())
        self.assertEqual(names, ["attempts/202100417.csv", "attempts/202100418.csv", "outcomes.csv", "questions.csv", "results.xlsx", "sections.csv", "students.csv", "summary.csv", "summary.json"])
        on_disk = sorted(os.path.relpath(os.path.join(r, f), folder).replace(os.sep, "/") for r, _, fs in os.walk(folder) for f in fs)
        self.assertEqual(on_disk, names)
        rows = list(csv.DictReader(io.StringIO(zf.read(name[:-4] + "/students.csv").decode("utf-8-sig"))))
        by_id = {r["student_id"]: r for r in rows}
        self.assertEqual((by_id["202100417"]["percent"], by_id["202100417"]["passed"]), ("100.0", "yes"))
        self.assertEqual((by_id["202100418"]["percent"], by_id["202100418"]["passed"]), ("0.0", "no"))
        attempt = list(csv.DictReader(io.StringIO(zf.read(name[:-4] + "/attempts/202100417.csv").decode("utf-8-sig"))))
        self.assertEqual(len(attempt), 6)
        self.assertTrue(all(r["is_correct"] == "yes" for r in attempt))

    def test_excel_report_has_every_sheet_and_charts(self):
        h = self.open_exam(counts=(1, 1, 0))
        for sid, choice in (("202100417", 1), ("202100418", 0), ("202100419", 1)):
            c, _ = self.student(sid)
            for n in range(1, 7):
                step(c, {"n": n, "choice": choice})
        status, _, payload, headers = h.post("/api/host/excel")
        self.assertEqual(status, 200)
        self.assertIn("spreadsheetml", headers["Content-Type"])
        zf = zipfile.ZipFile(io.BytesIO(payload))
        self.assertIsNone(zf.testzip())
        names = zf.namelist()
        book = zf.read("xl/workbook.xml").decode()
        for sheet in ("Dashboard", "Students", "Sections", "Questions", "Answers", "Invigilation"):
            self.assertIn('name="%s"' % sheet, book)
        self.assertGreaterEqual(len([n for n in names if n.startswith("xl/charts/chart")]), 7)
        self.assertTrue(any(n.startswith("xl/media/") for n in names))
        self.assertIn("202100417", zf.read("xl/sharedStrings.xml").decode())
        # no formulas anywhere: a question or a name can never run as one
        for n in names:
            if n.startswith("xl/worksheets/sheet"):
                self.assertNotIn("<f>", zf.read(n).decode())

    def test_excel_report_needs_the_host(self):
        self.open_exam(counts=(1, 1, 0))
        status, _, _, _ = Client(self.port).post("/api/host/excel")
        self.assertIn(status, (401, 403))

    def test_excel_report_works_with_no_students(self):
        h = self.open_exam(counts=(1, 1, 0))
        status, _, payload, _ = h.post("/api/host/excel")
        self.assertEqual(status, 200)
        self.assertIsNone(zipfile.ZipFile(io.BytesIO(payload)).testzip())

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
        self.assertEqual(c.post("/api/student/login", raw=b"{" * 200000, headers={"Content-Type": "application/json"})[0], 413)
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
        statuses = {c.get("/api/info")[0] for _ in range(3050)}     # the limit is 3000 a minute per address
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
                    _, state, _, _ = step(c, {"n": state["n"], "choice": k % 4})
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=sit, args=(k,)) for k in range(40)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(errors, [])
        rows = self.exam.db.execute("SELECT COUNT(*) n FROM attempts WHERE status='submitted'").fetchone()["n"]
        self.assertEqual(rows, 40)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM answers").fetchone()["n"], 40 * 9)


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def make_zip(rows, files, header=None):
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(header or exam_core.CSV_HEADER + exam_core.CSV_OPTIONAL)
    w.writerows(rows)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("questions.csv", out.getvalue())
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def rich_bank():
    """Six exam questions per section (one with a picture) plus practice questions with explanations."""
    rows = []
    for section in SECTIONS:
        for k in range(6):
            rows.append([section, 1, "%s exam %d: $V = IR$" % (section, k), "wrong", "right", "wrong 2", "wrong 3", "B", "circuit.png" if k == 0 else "", "LO-%s" % section[0], "", ""])
        for k in range(4):
            rows.append([section, 2, "%s practice %d" % (section, k), "right", "w1", "w2", "w3", "A", "practice.png" if k == 0 else "", "LO-%s" % section[0], "Because it is right.", "yes"])
    return make_zip(rows, {"circuit.png": PNG, "pics/practice.png": PNG, "unused.png": PNG})


class SameQuestionsForEveryone(Base):
    def test_everyone_gets_the_same_random_set_and_the_order_can_differ(self):
        h = self.open_exam(counts=(2, 1, 1), per_level=6, same_set=True, shuffle_order=True)
        sets, orders = set(), set()
        for k in range(8):
            self.student("20210%04d" % k)
        for st in h.get("/api/host/overview")[1]["students"]:
            items = h.get("/api/host/attempt/%d" % st["id"])[1]["items"]
            sets.add(frozenset(i["qid"] for i in items))
            orders.add(tuple(i["qid"] for i in items))
            self.assertEqual([i["section"] for i in items], [s for s in SECTIONS for _ in range(4)])
            for section in SECTIONS:
                for points, want in zip((1, 2, 4), (2, 1, 1)):
                    self.assertEqual(sum(1 for i in items if i["section"] == section and i["points"] == points), want)
        self.assertEqual(len(sets), 1)          # the same 12 questions for all eight students
        self.assertGreater(len(orders), 1)      # but not in the same order

    def test_order_toggle_off_gives_everyone_the_same_order(self):
        h = self.open_exam(counts=(2, 1, 1), per_level=6, same_set=True, shuffle_order=False)
        orders = set()
        for k in range(6):
            self.student("20210%04d" % k)
        for st in h.get("/api/host/overview")[1]["students"]:
            orders.add(tuple(i["qid"] for i in h.get("/api/host/attempt/%d" % st["id"])[1]["items"]))
        self.assertEqual(len(orders), 1)

    def test_the_shared_set_is_a_random_pick_from_the_bank(self):
        picks = set()
        for _ in range(4):
            h = self.open_exam(counts=(1, 0, 0), per_level=8, same_set=True)
            self.student("202100417")
            st = h.get("/api/host/overview")[1]["students"][0]
            picks.add(frozenset(i["text"] for i in h.get("/api/host/attempt/%d" % st["id"])[1]["items"]))
            h.post("/api/host/close")
            h.post("/api/host/session", {"name": "again"})
        self.assertGreater(len(picks), 1)

    def test_shuffled_options_are_still_marked_correctly(self):
        h = self.open_exam(counts=(2, 1, 1), per_level=4, shuffle=True)
        c, state = self.student("202100417")
        seen_positions = set()
        while state["status"] == "active":
            seen_positions.add(state["options"].index("right"))
            _, state, _, _ = step(c, {"n": state["n"], "choice": state["options"].index("right")})
        st = h.get("/api/host/overview")[1]["students"][0]
        self.assertEqual((st["percent"], st["correct"]), (100.0, 12))
        self.assertGreater(len(seen_positions), 1)


class BankFeatures(Base):
    def test_zip_bank_with_pictures_tags_and_practice_questions(self):
        h = self.host()
        _, data, _, _ = h.post("/api/host/bank", raw=rich_bank())
        self.assertEqual((data["ok"], data["count"], data["practice"], data["images"]), (True, 18, 12, 2))
        ov = h.get("/api/host/overview")[1]
        self.assertEqual((ov["bank"]["questions"], ov["bank"]["practice_questions"], ov["bank"]["images"]), (18, 12, 2))
        # practice questions are never part of the exam
        self.assertEqual(ov["bank"]["exam_questions"], 18)

    def test_pictures_are_optional_and_plain_csv_still_works(self):
        h = self.host()
        self.assertTrue(h.post("/api/host/bank", raw=make_bank(2).encode())[1]["ok"])
        self.assertEqual(h.get("/api/host/overview")[1]["bank"]["images"], 0)

    def test_bad_zip_uploads(self):
        h = self.host()
        row = ["Circuits", 1, "Q", "a", "b", "c", "d", "A"]
        cases = {
            "not in the ZIP": make_zip([row + ["missing.png", "", "", ""]], {}),
            "not a PNG": make_zip([row + ["fake.png", "", "", ""]], {"fake.png": b"<script>alert(1)</script>"}),
            "larger than 2 MB": make_zip([row + ["big.png", "", "", ""]], {"big.png": PNG + b"0" * (2 * 1024 * 1024)}),
            "exactly one CSV": make_zip([row + ["", "", "", ""]], {"second.csv": "x"}),
            "header row": make_zip([row + ["x"]], {}, header=exam_core.CSV_HEADER + ["bogus"]),
            "damaged": b"PK\x03\x04 this is not a zip",
        }
        for expect, payload in cases.items():
            _, data, _, _ = h.post("/api/host/bank", raw=payload)
            self.assertFalse(data["ok"], expect)
            self.assertIn(expect, " ".join(data["errors"]), expect)
        # a picture named in a plain CSV explains what to do
        plain = ",".join(exam_core.CSV_HEADER + ["image"]) + "\nCircuits,1,Q,a,b,c,d,A,pic.png\n"
        self.assertIn("ZIP", h.post("/api/host/bank", raw=plain.encode())[1]["errors"][0])
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM questions").fetchone()["n"], 0)

    def test_pictures_are_only_served_to_people_who_may_see_them(self):
        h = self.host()
        h.post("/api/host/bank", raw=rich_bank())
        h.post("/api/host/settings", {"shuffle_order": False, "blueprint": [{"section": s, "counts": [6, 0, 0]} for s in SECTIONS]})
        ids = {r["name"]: r["id"] for r in self.exam.db.execute("SELECT id, name FROM images")}
        anon = Client(self.port)
        for image_id in ids.values():
            self.assertEqual(anon.get("/api/media/%d" % image_id)[0], 404)      # nobody outside sees pictures before the exam
        self.assertEqual(h.get("/api/media/%d" % ids["circuit.png"])[3]["Content-Type"], "image/png")
        h.post("/api/host/open")
        c, state = self.student("202100417")
        with_picture = None
        while state["status"] == "active":
            if state["image"]:
                with_picture = state["image"]
                self.assertEqual(c.get("/api/media/%d" % state["image"])[0], 200)
            elif with_picture:
                self.assertEqual(c.get("/api/media/%d" % with_picture)[0], 404)  # not the question on screen any more
            _, state, _, _ = step(c, {"n": state["n"], "choice": 0})
        self.assertIsNotNone(with_picture)
        self.assertEqual(c.get("/api/media/%d" % ids["practice.png"])[0], 404)
        for bad in ("0", "999999", "abc", "1%20OR%201=1", "../1"):
            self.assertEqual(c.get("/api/media/" + bad)[0], 404, bad)

    def test_question_editor(self):
        h = self.host()
        q = {"section": "Circuits", "points": 2, "text": "What is $V$ across 2 Ω at 3 A?", "options": ["6 V", "5 V", "1.5 V", "0.67 V"], "correct": 0, "outcome": "LO1", "explanation": "V = IR", "practice": False}
        status, data, _, _ = h.post("/api/host/question", {"question": q})
        self.assertEqual(status, 200)
        qid = data["id"]
        h.post("/api/host/question", {"question": dict(q, text="Second")})
        h.post("/api/host/question", {"question": dict(q, text="Practice one", practice=True)})
        ov = h.get("/api/host/overview")[1]
        self.assertEqual((ov["bank"]["questions"], ov["bank"]["exam_questions"], ov["bank"]["practice_questions"]), (2, 2, 1))
        # edit, attach a picture, remove it again
        self.assertEqual(h.post("/api/host/question", {"id": qid, "question": dict(q, points=4, correct=1)})[0], 200)
        self.assertEqual(h.post("/api/host/question-image?id=%d" % qid, raw=PNG)[0], 200)
        listed = {x["id"]: x for x in h.get("/api/host/questions")[1]["questions"]}
        self.assertEqual((listed[qid]["points"], listed[qid]["correct"], bool(listed[qid]["image"])), (4, 1, True))
        self.assertEqual(h.post("/api/host/question-image?id=%d" % qid, raw=b"GIF89a<script>")[0], 200)   # judged by content: a real GIF header
        self.assertEqual(h.post("/api/host/question-image?id=%d" % qid, raw=b"<svg onload=alert(1)>")[0], 400)
        self.assertEqual(h.post("/api/host/question-image?id=%d" % qid, raw=b"")[0], 200)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM images").fetchone()["n"], 0)
        # invalid questions
        for bad in (dict(q, points=3), dict(q, correct=4), dict(q, options=["a", "b", "c"]), dict(q, text=""), dict(q, section="x" * 61), dict(q, options=["a", "b", "c", ""]), "x", None):
            self.assertEqual(h.post("/api/host/question", {"question": bad})[0], 400, bad)
        # the bank downloads as a ZIP that uploads again unchanged
        _, _, payload, headers = h.get("/api/host/bank-download")
        self.assertEqual(headers["Content-Type"], "application/zip")
        self.assertEqual(h.post("/api/host/question", {"id": qid, "delete": True})[0], 200)
        self.assertEqual(h.get("/api/host/overview")[1]["bank"]["questions"], 1)
        _, data, _, _ = h.post("/api/host/bank", raw=payload)
        self.assertEqual((data["ok"], data["count"], data["practice"]), (True, 2, 1))
        # locked after opening; students can never reach the editor
        h.post("/api/host/open")
        self.assertEqual(h.post("/api/host/question", {"question": q})[0], 409)
        self.assertEqual(h.post("/api/host/question", {"id": 1, "delete": True})[0], 409)
        c, _ = self.student("202100417")
        self.assertEqual(c.get("/api/host/questions")[0], 401)
        self.assertEqual(c.get("/api/host/bank-download")[0], 401)
        self.assertEqual(c.post("/api/host/question", {"question": q})[0], 401)


class RosterAndInvigilation(Base):
    def test_roster_limits_who_can_sign_in_and_adds_names(self):
        h = self.host()
        h.post("/api/host/bank", raw=make_bank(2).encode())
        _, data, _, _ = h.post("/api/host/roster", raw="student_id,name\n202100417,Sara Ahmed\n202100418,\"=HYPERLINK(1)\"\n".encode())
        self.assertEqual((data["ok"], data["count"]), (True, 2))
        bad = h.post("/api/host/roster", raw=b"student_id,name\nabc,X\n202100417,A\n202100417,B\n")[1]
        self.assertEqual((bad["ok"], len(bad["errors"])), (False, 2))
        h.post("/api/host/open")
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "202199999"})[0], 403)
        c, state = self.student("202100417")
        self.assertEqual(state["name"], "Sara Ahmed")
        self.assertEqual(h.get("/api/host/overview")[1]["students"][0]["name"], "Sara Ahmed")
        # a student who already started cannot be dropped from the list
        self.assertFalse(h.post("/api/host/roster", raw=b"student_id,name\n202100418,B\n")[1]["ok"])
        self.assertEqual(c.post("/api/host/roster", raw=b"student_id,name\n")[0], 401)

    def test_extra_time_for_one_student(self):
        h = self.open_exam(duration=10)
        c, state = self.student("202100417")
        self.student("202100418")
        ids = {s["student_id"]: s["id"] for s in h.get("/api/host/overview")[1]["students"]}
        self.assertEqual(h.post("/api/host/extra-time", {"id": ids["202100417"], "minutes": 15})[0], 200)
        self.assertGreater(c.get("/api/student/state")[1]["seconds_left"], 24 * 60)
        rows = {r["student_id"]: r for r in self.exam.db.execute("SELECT student_id, deadline - started_at d FROM attempts")}
        self.assertEqual((round(rows["202100417"]["d"]), round(rows["202100418"]["d"])), (1500, 600))
        for bad in (0, -5, 121, "5", None, 2.5, True):
            self.assertEqual(h.post("/api/host/extra-time", {"id": ids["202100417"], "minutes": bad})[0], 400, bad)
        self.assertEqual(c.post("/api/host/extra-time", {"id": ids["202100417"], "minutes": 60})[0], 401)   # students cannot give themselves time
        self.assertEqual(h.post("/api/host/extra-time", {"id": 999, "minutes": 5})[0], 404)

    def test_leaving_the_window_is_recorded_and_cannot_be_erased(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        for kind in ("left_window", "returned", "left_window", "copy", "fullscreen_exit"):
            self.assertEqual(c.post("/api/student/event", {"type": kind})[0], 200)
        self.assertEqual(c.post("/api/student/event", {"type": "<script>"})[0], 400)
        self.assertEqual(Client(self.port).post("/api/student/event", {"type": "left_window"})[0], 401)
        st = h.get("/api/host/overview")[1]["students"][0]
        self.assertEqual(st["flags"], {"left_window": 2, "fullscreen_exit": 1, "copy_paste": 1})
        self.assertEqual(len(h.get("/api/host/attempt/%d" % st["id"])[1]["events"]), 5)
        with self.assertRaises(sqlite3.DatabaseError):
            self.exam.db.execute("DELETE FROM events")
        for _ in range(450):        # a flood cannot fill the disk
            self.exam.student_event(c.cookies["sx"], "left_window")
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM events").fetchone()["n"], 400)


class AllowedListAndExtractor(Base):
    def test_host_can_read_back_the_allowed_list(self):
        h, c = self.host(), Client(self.port)
        self.assertEqual(h.get("/api/host/roster")[1], {"students": []})
        h.post("/api/host/roster", raw=b"student_id,name\n202100418,\n202100417,\"Ahmed, Sara\"\n")
        self.assertEqual(h.get("/api/host/roster")[1]["students"],
                         [{"student_id": "202100417", "name": "Ahmed, Sara", "code": ""}, {"student_id": "202100418", "name": "", "code": ""}])
        self.assertEqual(c.get("/api/host/roster")[0], 401)

    def test_extractor_is_for_the_signed_in_host_only(self):
        c = Client(self.port)
        for path in ("/host/extractor", "/host/extractor/", "/host/extractor/app.js", "/host/extractor/ocr/eng.dat"):
            status, _, body, headers = c.get(path)
            self.assertEqual((status, headers.get("Location"), body), (302, "/host", b""), path)
        h = self.host()
        self.assertEqual(h.get("/host/extractor")[3].get("Location"), "/host/extractor/")
        status, _, body, headers = h.get("/host/extractor/")
        self.assertEqual(status, 200)
        self.assertIn(b"<div id=\"app\">", body)
        csp = headers["Content-Security-Policy"]
        self.assertIn("default-src 'none'", csp)
        self.assertIn("connect-src 'self' blob: data:", csp)   # the page can talk to this server only
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        for path, ctype in (("/host/extractor/app.js", "application/javascript"), ("/host/extractor/katex.css", "text/css"),
                            ("/host/extractor/ocr/worker.js", "application/javascript"), ("/host/extractor/ocr/eng.dat", "application/octet-stream")):
            status, _, body, headers = h.get(path)
            self.assertEqual(status, 200, path)
            self.assertTrue(headers["Content-Type"].startswith(ctype) and len(body) > 1000, path)
        for path in ("/host/extractor/../server.py", "/host/extractor/%2e%2e/exam_core.py", "/host/extractor/nothing.js", "/host/extractorx"):
            self.assertEqual(h.get(path)[0], 404, path)
        # the exam pages keep their stricter rule
        self.assertNotIn("wasm-unsafe-eval", h.get("/host")[3]["Content-Security-Policy"])


class ExamRules(Base):
    def test_pause_stops_every_timer_and_gives_the_time_back(self):
        h = self.open_exam(duration=10)
        c, st = self.student("202100417")
        self.assertFalse(st["paused"])
        self.assertEqual(Client(self.port).post("/api/host/pause")[0], 401)
        self.assertEqual(h.post("/api/host/pause")[0], 200)
        self.assertEqual(h.post("/api/host/pause")[0], 409)
        before = c.get("/api/student/state")[1]
        self.assertTrue(before["paused"])
        # nothing can be changed while paused, and the clock stands still
        for path, body in (("/api/student/answer", {"n": 1, "choice": 1}), ("/api/student/goto", {"n": 2}), ("/api/student/mark", {"n": 1, "marked": True}), ("/api/student/submit", None)):
            status, data, _, _ = c.post(path, body)
            self.assertEqual((status, "paused" in data["error"]), (409, True), path)
        with self.exam.lock:      # pretend the pause has lasted 20 minutes, twice the length of the exam
            self.exam.db.execute("UPDATE sessions SET paused_at=paused_at-1200")
            self.exam.db.execute("UPDATE attempts SET started_at=started_at-1200, deadline=deadline-1200, q_started_at=q_started_at-1200")
            self.exam.db.commit()
        during = c.get("/api/student/state")[1]
        self.assertEqual((during["status"], during["paused"]), ("active", True))
        self.assertLessEqual(abs(during["seconds_left"] - before["seconds_left"]), 1)
        self.assertTrue(c.post("/api/student/ping", {})[1]["paused"])
        live = h.get("/api/host/live")[1]
        self.assertTrue(live["session"]["paused"])
        self.assertLessEqual(abs(live["students"][0]["seconds_left"] - before["seconds_left"]), 1)
        # a student who signs in during the pause still gets the full time afterwards
        late, _ = self.student("202100418")
        status, data, _, _ = h.post("/api/host/unpause")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(data["paused_seconds"], 1200)
        self.assertEqual(h.post("/api/host/unpause")[0], 409)
        after = c.get("/api/student/state")[1]
        self.assertEqual((after["status"], after["paused"]), ("active", False))
        self.assertLessEqual(abs(after["seconds_left"] - before["seconds_left"]), 2)
        self.assertGreaterEqual(late.get("/api/student/state")[1]["seconds_left"], 595)
        self.assertEqual(c.post("/api/student/answer", {"n": 1, "choice": 1})[0], 200)
        # the pause is not counted as time spent on the question
        c.post("/api/student/submit")
        d = h.get("/api/host/attempt/%d" % h.get("/api/host/overview")[1]["students"][0]["id"])[1]
        self.assertLess(d["items"][0]["seconds"] or 0, 60)
        self.assertLess(d["seconds_used"], 60)

    def test_closing_a_paused_exam_works(self):
        h = self.open_exam()
        c, _ = self.student("202100417")
        h.post("/api/host/pause")
        self.assertEqual(h.post("/api/host/close")[0], 200)
        self.assertEqual(c.get("/api/student/state")[1]["status"], "submitted")

    def test_mark_for_review_is_the_students_own_note(self):
        h = self.open_exam()
        c, st = self.student("202100417")
        self.assertEqual(st["marked"], [False] * st["total"])
        st = c.post("/api/student/mark", {"n": 3, "marked": True})[1]
        self.assertEqual([i for i, m in enumerate(st["marked"]) if m], [2])
        self.assertEqual(c.post("/api/student/mark", {"n": 3, "marked": "yes"})[0], 400)
        self.assertEqual(c.post("/api/student/mark", {"n": 99, "marked": True})[0], 400)
        self.assertEqual(c.post("/api/student/mark", {"n": 3, "marked": False})[1]["marked"][2], False)
        c.post("/api/student/mark", {"n": 2, "marked": True})
        c.post("/api/student/submit")
        with self.exam.lock:      # after submitting, the database refuses even this
            with self.assertRaises(Exception):
                self.exam.db.execute("UPDATE attempt_questions SET marked=0")
            self.exam.db.rollback()

    def test_forward_only_rule(self):
        self.open_exam(nav_rule="forward")
        c, st = self.student("202100417")
        self.assertEqual((st["nav_rule"], st["reachable"][:3]), ("forward", [True, True, False]))
        self.assertEqual(c.post("/api/student/goto", {"n": 3})[0], 409)          # no jumping ahead
        self.assertEqual(c.post("/api/student/answer", {"n": 2, "choice": 1})[0], 409)   # only the question on screen
        self.assertEqual(c.post("/api/student/answer", {"n": 1, "choice": 1})[0], 200)
        self.assertEqual(c.post("/api/student/goto", {"n": 2})[1]["n"], 2)
        self.assertEqual(c.post("/api/student/goto", {"n": 1})[0], 409)          # no going back
        self.assertEqual(c.post("/api/student/answer", {"n": 1, "choice": 0})[0], 409)   # and no changing it
        self.assertEqual(c.get("/api/student/state")[1]["answered"][0], True)

    def test_section_rule(self):
        self.open_exam(nav_rule="section", shuffle_order=False)      # 4 questions per section
        c, st = self.student("202100417")
        self.assertEqual(st["reachable"][:6], [True, True, True, True, True, False])
        self.assertEqual(c.post("/api/student/goto", {"n": 3})[1]["n"], 3)
        self.assertEqual(c.post("/api/student/goto", {"n": 1})[1]["n"], 1)       # back inside the section is fine
        self.assertEqual(c.post("/api/student/goto", {"n": 6})[0], 409)          # the next section starts at its first question
        self.assertEqual(c.post("/api/student/answer", {"n": 5, "choice": 1})[0], 409)
        st = c.post("/api/student/goto", {"n": 5})[1]
        self.assertEqual(st["reachable"][:5], [False, False, False, False, True])
        self.assertEqual(c.post("/api/student/goto", {"n": 4})[0], 409)          # the first section is closed for good
        self.assertEqual(c.post("/api/student/answer", {"n": 2, "choice": 1})[0], 409)
        self.assertEqual(c.post("/api/student/answer", {"n": 6, "choice": 1})[0], 200)

    def test_rules_are_settings_locked_once_the_exam_opens(self):
        h = self.host()
        h.post("/api/host/bank", raw=make_bank(2).encode())
        self.assertEqual(h.post("/api/host/settings", {"nav_rule": "sideways"})[0], 400)
        self.assertEqual(h.post("/api/host/settings", {"fullscreen": "yes"})[0], 400)
        self.assertEqual(h.post("/api/host/settings", {"nav_rule": "section", "fullscreen": True})[0], 200)
        ses = h.get("/api/host/overview")[1]["session"]
        self.assertEqual((ses["nav_rule"], ses["fullscreen"], ses["paused"]), ("section", True, False))
        info = Client(self.port).get("/api/info")[1]
        self.assertEqual((info["nav_rule"], info["fullscreen"]), ("section", True))
        h.post("/api/host/open")
        self.assertEqual(h.post("/api/host/settings", {"nav_rule": "free"})[0], 409)
        h.post("/api/host/close")
        h.post("/api/host/session", {"name": "Next"})
        ses = h.get("/api/host/overview")[1]["session"]
        self.assertEqual((ses["nav_rule"], ses["fullscreen"]), ("section", True))     # a new session keeps the rules


class OptionAndExplanationPictures(Base):
    HEAD = exam_core.CSV_HEADER + ["image", "explanation", "practice", "image_a", "image_b", "image_c", "image_d", "explanation_image"]

    def bank(self):
        rows = [["Circuits", 1, "Which circuit is a low-pass filter? %d" % i, "", "Second", "Third", "Fourth", "A", "", "See the drawing.", "", "opt-a.png", "", "", "", "why.png"] for i in range(3)]
        rows.append(["Circuits", 1, "Practice with pictures", "One", "Two", "Three", "Four", "B", "", "Because.", "yes", "", "opt-b.png", "", "", "why.png"])
        return make_zip(rows, {"opt-a.png": PNG, "opt-b.png": PNG + b"b", "why.png": PNG + b"x"}, self.HEAD)

    def test_upload_download_and_the_students_shuffled_options(self):
        h = self.host()
        status, data, _, _ = h.post("/api/host/bank", raw=self.bank())
        self.assertEqual((status, data["ok"]), (200, True), data)
        q = h.get("/api/host/questions")[1]["questions"][0]
        self.assertEqual(q["options"][0], "")                                   # an option may be only a picture
        self.assertTrue(q["option_images"][0] and q["explanation_image"])
        self.assertEqual(q["option_images"][1:], [None, None, None])
        # the downloaded bank uploads again unchanged
        again = h.get("/api/host/bank-download")[2]
        self.assertEqual(h.post("/api/host/bank", raw=again)[1]["ok"], True)
        q = h.get("/api/host/questions")[1]["questions"][0]
        h.post("/api/host/settings", {"shuffle": True})
        h.post("/api/host/open")
        for sid in ("202100417", "202100418", "202100419", "202100420"):
            c, state = self.student(sid)
            # the picture sits on the option that has no text, wherever the shuffle put it
            self.assertEqual([bool(x) for x in state["option_images"]], [o == "" for o in state["options"]])
            self.assertNotIn("explanation_image", state)
            self.assertEqual(c.get("/api/media/%d" % state["option_images"][state["options"].index("")])[0], 200)
            self.assertEqual(c.get("/api/media/%d" % q["explanation_image"])[0], 404)   # never during the exam

    def test_rows_that_name_missing_pictures_or_have_empty_options_are_refused(self):
        h = self.host()
        row = ["Circuits", 1, "Q", "", "B", "C", "D", "A", "", "", "", "", "", "", "", ""]
        data = h.post("/api/host/bank", raw=make_zip([row], {}, self.HEAD))[1]
        self.assertIn("all four options", data["errors"][0])
        row[11] = "missing.png"
        data = h.post("/api/host/bank", raw=make_zip([row], {}, self.HEAD))[1]
        self.assertIn("missing.png is not in the ZIP", data["errors"][0])
        row[11], row[15] = "", "notapicture.png"
        row[3] = "A"
        data = h.post("/api/host/bank", raw=make_zip([row], {"notapicture.png": b"<svg onload=alert(1)>"}, self.HEAD))[1]
        self.assertIn("not a PNG, JPEG, GIF or WebP", data["errors"][0])

    def test_editor_sets_and_removes_option_and_explanation_pictures(self):
        h = self.host()
        q = {"section": "Circuits", "points": 1, "text": "Pick the drawing", "options": ["", "B", "C", "D"], "correct": 0, "outcome": "", "explanation": "", "practice": False}
        self.assertEqual(h.post("/api/host/question", {"question": q})[0], 400)                     # no text and no picture announced
        status, data, _, _ = h.post("/api/host/question", {"question": dict(q, picture_options=[True, False, False, False])})
        self.assertEqual(status, 200)
        qid = data["id"]
        self.assertEqual(h.post("/api/host/open")[0], 400)                                          # the picture never arrived: the exam cannot open
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=a" % qid, raw=PNG)[0], 200)
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=x" % qid, raw=PNG)[0], 200)
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=z" % qid, raw=PNG)[0], 404)
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=b" % qid, raw=b"<script>")[0], 400)
        got = h.get("/api/host/questions")[1]["questions"][0]
        self.assertTrue(got["option_images"][0] and got["explanation_image"])
        self.assertEqual(h.post("/api/host/question", {"id": qid, "question": q})[0], 200)          # still valid: the picture is there
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=a" % qid, raw=b"")[0], 400)    # cannot leave the option empty
        self.assertEqual(h.post("/api/host/question-image?id=%d&slot=x" % qid, raw=b"")[0], 200)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM images").fetchone()["n"], 1)
        h.post("/api/host/question", {"id": qid, "delete": True})
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM images").fetchone()["n"], 0)


def make_xlsx(rows, header=None, strings=True):
    import sys as _sys
    _sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app", "vendor"))
    import xlsxwriter
    buf = io.BytesIO()
    wb = xlsxwriter.Workbook(buf, {"in_memory": True, "strings_to_numbers": False})
    ws = wb.add_worksheet()
    for r, row in enumerate([header or exam_core.CSV_HEADER] + rows):
        for c, value in enumerate(row):
            ws.write(r, c, value)
    wb.close()
    return buf.getvalue()


class ExcelBankUpload(Base):
    ROW = ["Circuits", 2, "What is $V$ across 2 Ω, with a comma?", "6 V", 5, "1.5 V", "0.67 V", "A"]

    def test_workbook_uploads_like_a_csv(self):
        h = self.host()
        data = h.post("/api/host/bank", raw=make_xlsx([self.ROW, ["Digital", 1.0, "Second", "a", "b", "c", "d", "d"]]))[1]
        self.assertEqual((data["ok"], data["count"]), (True, 2), data)
        q = h.get("/api/host/questions")[1]["questions"]
        self.assertEqual((q[0]["points"], q[0]["options"][1], q[0]["text"], q[1]["correct"]), (2, "5", "What is $V$ across 2 Ω, with a comma?", 3))

    def test_template_downloads_and_uploads_as_it_is(self):
        h = self.host()
        status, _, body, headers = h.get("/api/host/bank-template")
        self.assertEqual(status, 200)
        self.assertTrue(body.startswith(b"PK"))
        self.assertEqual(Client(self.port).get("/api/host/bank-template")[0], 401)
        data = h.post("/api/host/bank", raw=body)[1]
        self.assertEqual((data["ok"], data["count"], data["practice"]), (True, 1, 1), data)

    def test_workbook_with_pictures_goes_in_a_zip(self):
        h = self.host()
        head = exam_core.CSV_HEADER + ["image", "image_b"]
        book = make_xlsx([self.ROW + ["fig.png", "b.png"]], head)
        data = h.post("/api/host/bank", raw=book)[1]
        self.assertIn("Put the Excel file and the pictures in one ZIP", data["errors"][0])
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("bank.xlsx", book)
            zf.writestr("fig.png", PNG)
            zf.writestr("b.png", PNG + b"1")
        data = h.post("/api/host/bank", raw=buf.getvalue())[1]
        self.assertEqual((data["ok"], data["images"]), (True, 2), data)

    def test_bad_rows_and_hostile_workbooks_are_refused_with_a_message(self):
        h = self.host()
        data = h.post("/api/host/bank", raw=make_xlsx([["Circuits", 3, "Q", "a", "b", "c", "d", "A"]]))[1]
        self.assertIn("Row 2: points must be 1, 2 or 4", data["errors"][0])
        self.assertIn(".xls", h.post("/api/host/bank", raw=b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 100)[1]["errors"][0])
        good = make_xlsx([self.ROW])

        def rebuilt(change):
            src, out = zipfile.ZipFile(io.BytesIO(good)), io.BytesIO()
            with zipfile.ZipFile(out, "w") as zf:
                for name in src.namelist():
                    blob = change(name, src.read(name))
                    if blob is not None:
                        zf.writestr(name, blob)
            return out.getvalue()
        bomb = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>&b;</t></si></sst>'
        cases = {"entities": rebuilt(lambda n, b: bomb if n == "xl/sharedStrings.xml" else b),
                 "broken xml": rebuilt(lambda n, b: b[:40] if n.startswith("xl/worksheets/") else b),
                 "no sheet": rebuilt(lambda n, b: None if n.startswith("xl/worksheets/") else b),
                 "bad string index": rebuilt(lambda n, b: b"<sst xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'/>" if n == "xl/sharedStrings.xml" else b),
                 "path escape": rebuilt(lambda n, b: b.replace(b"worksheets/sheet1.xml", b"../../etc/passwd") if n.endswith("workbook.xml.rels") else b)}
        for label, blob in cases.items():
            status, data, _, _ = h.post("/api/host/bank", raw=blob)
            self.assertEqual((status, data["ok"]), (200, False), label)
            self.assertIn("Excel file", data["errors"][0], label)
        self.assertEqual(h.get("/api/host/questions")[1]["questions"], [])


class QuestionLibrary(Base):
    def test_library_counts_use_across_sessions_and_copies_questions_back(self):
        h = self.open_exam(counts=(1, 0, 0), per_level=2, same_set=True)
        c, state = self.student("202100417")
        while state["status"] == "active" and state["n"] < state["total"]:
            _, state, _, _ = step(c, {"n": state["n"], "choice": 0})
        c.post("/api/student/answer", {"n": state["n"], "choice": 0})
        c.post("/api/student/submit")
        h.post("/api/host/close")
        self.assertEqual(h.post("/api/host/session", {"name": "Second sitting"})[0], 200)
        lib = h.get("/api/host/library")[1]
        self.assertEqual((lib["sessions"], lib["editable"]), (2, True))
        used = [q for q in lib["questions"] if q["answered_by"]]
        self.assertEqual(len(used), len(SECTIONS))                  # one question per section was sat by one student
        self.assertTrue(all(q["sessions"] == 1 and q["percent"] in (0.0, 100.0) and q["last_used"] for q in used))
        self.assertTrue(all(q["in_bank"] for q in lib["questions"]))  # the new session starts with a copy of the bank
        total = len(lib["questions"])
        # a different bank replaces it; the old questions stay in the library and can be copied back with their picture
        row = ["Circuits", 1, "Only in the new bank", "a", "b", "c", "d", "A"]
        self.assertTrue(h.post("/api/host/bank", raw=make_zip([row], {}, exam_core.CSV_HEADER))[1]["ok"])
        lib = h.get("/api/host/library")[1]
        self.assertEqual(len(lib["questions"]), total + 1)
        self.assertEqual(sum(q["in_bank"] for q in lib["questions"]), 1)
        keys = [q["key"] for q in used]
        self.assertEqual(h.post("/api/host/library-add", {"keys": keys + keys[:1]})[1], {"added": len(keys), "skipped": 0})
        self.assertEqual(h.post("/api/host/library-add", {"keys": keys})[1], {"added": 0, "skipped": len(keys)})
        self.assertEqual(len(h.get("/api/host/questions")[1]["questions"]), 1 + len(keys))
        for bad in (None, [], ["x"], ["0" * 23], [1], "abc"):
            self.assertEqual(h.post("/api/host/library-add", {"keys": bad})[0], 400, bad)
        self.assertEqual(Client(self.port).get("/api/host/library")[0], 401)
        h.post("/api/host/open")
        self.assertEqual(h.post("/api/host/library-add", {"keys": keys})[0], 409)   # locked once the exam is open

    def test_pictures_travel_with_a_library_question(self):
        h = self.host()
        head = exam_core.CSV_HEADER + ["image", "image_b"]
        h.post("/api/host/bank", raw=make_zip([["Circuits", 1, "With pictures", "a", "", "c", "d", "A", "fig.png", "b.png"]], {"fig.png": PNG, "b.png": PNG + b"1"}, head))
        key = h.get("/api/host/library")[1]["questions"][0]["key"]
        h.post("/api/host/settings", {"blueprint": [{"section": "Circuits", "counts": [1, 0, 0]}]})
        h.post("/api/host/open"); h.post("/api/host/close")
        h.post("/api/host/session", {"name": "Next"})
        h.post("/api/host/bank", raw=make_zip([["Circuits", 1, "Other", "a", "b", "c", "d", "A"]], {}, exam_core.CSV_HEADER))
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM images WHERE session_id=(SELECT MAX(id) FROM sessions)").fetchone()["n"], 0)
        self.assertEqual(h.post("/api/host/library-add", {"keys": [key]})[1]["added"], 1)
        q = [x for x in h.get("/api/host/questions")[1]["questions"] if x["text"] == "With pictures"][0]
        self.assertTrue(q["image"] and q["option_images"][1])
        self.assertEqual(h.get("/api/media/%d" % q["option_images"][1])[2], PNG + b"1")


class LogoSetting(Base):
    def test_logo_is_off_by_default_and_the_host_can_choose_one(self):
        h = self.host()
        self.assertEqual(Client(self.port).get("/api/info")[1]["logo"], "")
        for bad in ("Z", "a", 1, None, "<svg>"):
            self.assertEqual(h.post("/api/host/settings", {"logo": bad})[0], 400, bad)
        self.assertEqual(h.post("/api/host/settings", {"logo": "H"})[0], 200)
        self.assertEqual((Client(self.port).get("/api/info")[1]["logo"], h.get("/api/host/overview")[1]["logo"]), ("H", "H"))
        h.post("/api/host/session", {"name": "Next"})                  # the logo belongs to the Pi, so it stays
        self.assertEqual(Client(self.port).get("/api/info")[1]["logo"], "H")
        self.assertEqual(h.post("/api/host/settings", {"logo": ""})[0], 200)
        self.assertEqual(Client(self.port).get("/api/info")[1]["logo"], "")
        self.assertEqual(Client(self.port).get("/logos.js")[0], 200)


class ClockAndHealth(Base):
    def test_health_report(self):
        h = self.host()
        status, d, _, _ = h.get("/api/host/health")
        self.assertEqual(status, 200)
        self.assertTrue(d["database"]["ok"] and d["disk"]["free_bytes"] > 0 and d["version"] == exam_core.VERSION and d["https"] is False)
        self.assertLess(abs(d["now"] - time.time()), 5)
        self.assertEqual(Client(self.port).get("/api/host/health")[0], 401)

    def test_host_corrects_the_clock_but_never_during_an_exam(self):
        h = self.host()
        year = 365 * 86400
        for bad in (None, "now", True, 0, 1e12, -5):
            self.assertEqual(h.post("/api/host/clock", {"now": bad})[0], 400, bad)
        status, d, _, _ = h.post("/api/host/clock", {"now": time.time() + year})
        self.assertEqual(status, 200)
        self.assertLess(abs(d["moved"] - year), 5)
        self.assertEqual(h.get("/api/host/overview")[0], 200)                 # the host stays signed in
        self.assertLess(abs(h.get("/api/host/overview")[1]["server_time"] - (time.time() + year)), 5)
        h.post("/api/host/session", {"name": "Dated"})
        created = self.exam.db.execute("SELECT created_at FROM sessions ORDER BY id DESC").fetchone()["created_at"]
        self.assertLess(abs(created - (time.time() + year)), 5)               # new records carry the corrected date
        # the correction survives a restart
        self.assertLess(abs(exam_core.Exam(self.exam.data_dir).clock() - (time.time() + year)), 5)
        h.post("/api/host/bank", raw=make_bank(2).encode())
        h.post("/api/host/open")
        c, state = self.student("202100417")
        self.assertEqual(h.post("/api/host/clock", {"now": time.time()})[0], 409)
        self.assertEqual(c.get("/api/student/state")[1]["status"], "active")
        self.assertGreater(c.get("/api/student/state")[1]["seconds_left"], 60)
        h.post("/api/host/close")
        self.assertEqual(h.post("/api/host/clock", {"now": time.time()})[0], 200)
        self.assertEqual(Client(self.port).post("/api/host/clock", {"now": time.time()})[0], 401)


class RestoreFromBackup(Base):
    def setUp(self):
        super().setUp()
        self.usb = tempfile.mkdtemp()
        self.exam.backup_dir = self.usb
        self.addCleanup(shutil.rmtree, self.usb, True)

    def test_restore_brings_back_results_and_keeps_todays_passwords(self):
        h = self.open_exam()
        c, state = self.student("202100417")
        while state["status"] == "active" and state["n"] < state["total"]:
            _, state, _, _ = step(c, {"n": state["n"], "choice": 0})
        c.post("/api/student/submit")
        h.post("/api/host/close")
        self.assertTrue(h.post("/api/host/backup")[1]["ok"])
        listing = h.get("/api/host/backups")[1]
        self.assertEqual((listing["configured"], len(listing["backups"])), (True, 1))
        b = listing["backups"][0]
        self.assertEqual((b["ok"], b["sessions"], b["attempts"], b["last_status"]), (True, 1, 1, "closed"))
        # after the backup: a new session, a second host account and a new main password
        h.post("/api/host/session", {"name": "Later work"})
        h.post("/api/host/account", {"username": "dr.ahmed", "password": "a much longer password"})
        self.exam.set_password("a brand new password")
        h = Client(self.port)
        self.assertEqual(h.post("/api/host/login", {"password": "a brand new password"})[0], 200)
        h.csrf = h.post("/api/host/login", {"password": "a brand new password"})[1]["csrf"]
        self.assertEqual(h.post("/api/host/restore", {"name": b["name"], "password": "wrong password"})[0], 403)
        for bad in ("../exam.sqlite3", "exam-20260101-000000.sqlite3", "", None, "exam-20260101-000000.sqlite3/../x"):
            self.assertEqual(h.post("/api/host/restore", {"name": bad, "password": "a brand new password"})[0], 404, bad)
        status, data, _, _ = h.post("/api/host/restore", {"name": b["name"], "password": "a brand new password"})
        self.assertEqual((status, data["session"]), (200, "Mock Exit Exam"), data)
        ov = h.get("/api/host/overview")                                    # still signed in, with the old results back
        self.assertEqual((ov[0], len(ov[1]["students"]), ov[1]["session"]["status"]), (200, 1, "closed"))
        self.assertEqual(Client(self.port).post("/api/host/login", {"password": "a brand new password"})[0], 200)
        self.assertEqual(Client(self.port).post("/api/host/login", {"username": "dr.ahmed", "password": "a much longer password"})[0], 200)
        self.assertTrue(os.path.isfile(os.path.join(self.exam.data_dir, data["safety_copy"])))
        # the frozen-answer protection is still in place after a restore
        with self.assertRaises(sqlite3.DatabaseError):
            self.exam.db.execute("UPDATE answers SET choice=1")

    def test_restore_is_refused_for_other_hosts_open_exams_and_bad_files(self):
        h = self.host()
        h.post("/api/host/backup")
        name = h.get("/api/host/backups")[1]["backups"][0]["name"]
        folder = os.path.join(self.usb, "ee-exam-backup")
        with open(os.path.join(folder, "exam-20200101-000000.sqlite3"), "wb") as fh:
            fh.write(b"this is not a database")
        other = sqlite3.connect(os.path.join(folder, "exam-20200102-000000.sqlite3"))
        other.execute("CREATE TABLE unrelated (x)")
        other.commit(); other.close()
        listing = {b["name"]: b["ok"] for b in h.get("/api/host/backups")[1]["backups"]}
        self.assertEqual(listing, {name: True, "exam-20200101-000000.sqlite3": False, "exam-20200102-000000.sqlite3": False})
        for bad in ("exam-20200101-000000.sqlite3", "exam-20200102-000000.sqlite3"):
            self.assertEqual(h.post("/api/host/restore", {"name": bad, "password": PASSWORD})[0], 422)
        h.post("/api/host/account", {"username": "helper", "password": "a much longer password"})
        g = Client(self.port)
        g.csrf = g.post("/api/host/login", {"username": "helper", "password": "a much longer password"})[1]["csrf"]
        self.assertEqual(g.post("/api/host/restore", {"name": name, "password": PASSWORD})[0], 403)
        self.assertEqual(Client(self.port).post("/api/host/restore", {"name": name, "password": PASSWORD})[0], 401)
        h.post("/api/host/bank", raw=make_bank(2).encode())
        h.post("/api/host/open")
        self.assertEqual(h.post("/api/host/restore", {"name": name, "password": PASSWORD})[0], 409)


class SignInCodesAndAccounts(Base):
    def test_exam_code_shown_by_the_invigilator(self):
        h = self.open_exam()
        self.assertEqual(Client(self.port).get("/api/info")[1]["exam_code"], False)
        code = h.post("/api/host/exam-code", {"mode": "new"})[1]["access_code"]
        self.assertRegex(code, "^[A-Z2-9]{6}$")
        self.assertEqual(h.get("/api/host/overview")[1]["session"]["access_code"], code)
        info = Client(self.port).get("/api/info")[1]
        self.assertEqual(info["exam_code"], True)
        self.assertNotIn(code, json.dumps(info))             # the code itself never goes to a student's browser
        c = Client(self.port)
        for body in ({"student_id": "202100417"}, {"student_id": "202100417", "exam_code": "AAAAAA"}, {"student_id": "202100417", "exam_code": 5}):
            self.assertEqual(c.post("/api/student/login", body)[0], 403)
            self.assertEqual(c.post("/api/student/check", body)[0], 403)
        self.assertEqual(self.exam.db.execute("SELECT COUNT(*) n FROM attempts").fetchone()["n"], 0)
        self.assertEqual(c.post("/api/student/check", {"student_id": "202100417", "exam_code": " %s " % code.lower()})[0], 200)
        self.assertEqual(c.post("/api/student/login", {"student_id": "202100417", "exam_code": code})[0], 200)
        self.assertEqual(Client(self.port).post("/api/host/exam-code", {"mode": "off"})[0], 401)
        self.assertEqual(h.post("/api/host/exam-code", {"mode": "sideways"})[0], 400)
        h.post("/api/host/exam-code", {"mode": "off"})
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "202100418"})[0], 200)

    def test_wrong_codes_are_limited(self):
        h = self.open_exam()
        h.post("/api/host/exam-code", {"mode": "new"})
        c = Client(self.port)
        statuses = [c.post("/api/student/check", {"student_id": "202100417", "exam_code": "WRONG%d" % i})[0] for i in range(45)]
        self.assertEqual(statuses[0], 403)
        self.assertEqual(statuses[-1], 429)

    def test_personal_codes(self):
        h = self.host()
        h.post("/api/host/bank", raw=make_bank(2).encode())
        self.assertEqual(h.post("/api/host/roster-codes", {})[0], 400)       # needs a list first
        bad = h.post("/api/host/roster", raw=b"student_id,name,code\n202100417,Sara,ab\n")[1]
        self.assertFalse(bad["ok"])
        self.assertTrue(h.post("/api/host/roster", raw=b"student_id,name,code\n202100417,Sara,k7m2\n202100418,Omar,\n")[1]["ok"])
        self.assertEqual(h.post("/api/host/roster-codes", {})[1]["made"], 1)       # only the student without one
        codes = {r["student_id"]: r["code"] for r in h.get("/api/host/roster")[1]["students"]}
        self.assertEqual(codes["202100417"], "K7M2")
        self.assertRegex(codes["202100418"], "^[A-Z2-9]{6}$")
        h.post("/api/host/open")
        self.assertEqual(Client(self.port).get("/api/info")[1]["personal_codes"], True)
        c = Client(self.port)
        self.assertEqual(c.post("/api/student/login", {"student_id": "202100417"})[0], 403)
        self.assertEqual(c.post("/api/student/login", {"student_id": "202100417", "personal_code": codes["202100418"]})[0], 403)   # a classmate's code
        self.assertEqual(c.post("/api/student/login", {"student_id": "202100417", "personal_code": "k7m2"})[0], 200)
        self.assertEqual(h.post("/api/host/roster-codes", {"replace_all": True})[1]["made"], 2)

    def test_host_accounts_and_activity_log(self):
        h = self.host()
        me = h.get("/api/host/me")[1]
        self.assertEqual((me["username"], me["owner"]), ("admin", True))
        for name, pw in (("admin", "long enough password"), ("x", "long enough password"), ("Has Space", "long enough password"), ("farah", "short")):
            self.assertEqual(h.post("/api/host/account", {"username": name, "password": pw})[0], 400, name)
        self.assertEqual(h.post("/api/host/account", {"username": "Farah.K", "password": "long enough password"})[1], {"ok": True, "created": True})
        f = Client(self.port)
        self.assertEqual(f.post("/api/host/login", {"username": "farah.k", "password": "wrong password!"})[0], 401)
        self.assertEqual(f.post("/api/host/login", {"username": "nobody", "password": "long enough password"})[0], 401)
        self.assertEqual(f.post("/api/host/login", {"password": "long enough password"})[0], 401)      # not the main account's password
        status, data, _, _ = f.post("/api/host/login", {"username": "FARAH.K", "password": "long enough password"})
        self.assertEqual(status, 200)
        f.csrf = data["csrf"]
        self.assertEqual(f.get("/api/host/me")[1]["owner"], False)
        # an ordinary host runs the exam but cannot manage accounts or read the log
        self.assertEqual(f.post("/api/host/bank", raw=make_bank(2).encode())[0], 200)
        self.assertEqual(f.post("/api/host/account", {"username": "another", "password": "long enough password"})[0], 403)
        self.assertEqual(f.post("/api/host/account-remove", {"username": "farah.k"})[0], 403)
        acc = f.get("/api/host/accounts")[1]
        self.assertEqual((acc["accounts"], acc["activity"]), ([], []))
        # the log names the account that acted
        log = h.get("/api/host/accounts")[1]
        self.assertEqual([a["username"] for a in log["accounts"]], ["admin", "farah.k"])
        self.assertTrue(any(e["actor"] == "farah.k" and e["action"] == "bank_replaced" for e in log["activity"]), log["activity"][:6])
        self.assertTrue(any(e["actor"] == "admin" and e["action"] == "account_added" for e in log["activity"]))
        # farah changes her own password; the owner's is untouched
        self.assertEqual(f.post("/api/host/password", {"current": "long enough password", "new": "another long password"})[0], 200)
        self.assertEqual(Client(self.port).post("/api/host/login", {"username": "farah.k", "password": "another long password"})[0], 200)
        self.assertEqual(Client(self.port).post("/api/host/login", {"password": PASSWORD})[0], 200)
        # removing the account signs it out at once
        g = Client(self.port)
        g.csrf = g.post("/api/host/login", {"username": "farah.k", "password": "another long password"})[1]["csrf"]
        self.assertEqual(h.post("/api/host/account-remove", {"username": "farah.k"})[0], 200)
        self.assertEqual(g.get("/api/host/overview")[0], 401)
        self.assertEqual(h.post("/api/host/account-remove", {"username": "farah.k"})[0], 404)


class ResultsAndPractice(Base):
    def sit(self, sid, right):
        """Take the 18-question exam from rich_bank, answering the first `right` questions correctly."""
        c, state = self.student(sid)
        while state["status"] == "active":
            ok = state["n"] <= right
            choice = state["options"].index("right") if ok else (state["options"].index("right") + 1) % 4
            _, state, _, _ = step(c, {"n": state["n"], "choice": choice})
        return state["result_code"]

    def prepare(self):
        h = self.host()
        h.post("/api/host/bank", raw=rich_bank())
        h.post("/api/host/open")
        codes = {sid: self.sit(sid, right) for sid, right in (("202100417", 18), ("202100418", 9), ("202100419", 3))}
        return h, codes

    def test_results_stay_hidden_until_released_and_need_the_code(self):
        h, codes = self.prepare()
        self.assertEqual(len(codes["202100417"]), 8)
        self.assertEqual(h.post("/api/host/settings", {"release": "summary"})[0], 409)       # not while the exam is open
        h.post("/api/host/close")
        c = Client(self.port)
        status, data, _, _ = c.post("/api/results/login", {"student_id": "202100417", "code": codes["202100417"]})
        self.assertEqual((status, data["report"], data["history"]), (200, None, []))          # signed in, but nothing released
        self.assertEqual(h.post("/api/host/settings", {"release": "summary"})[0], 200)
        report = c.get("/api/results")[1]["report"]
        self.assertEqual((report["percent"], report["passed"], report["review"]), (100.0, True, False))
        self.assertEqual(len(report["items"]), 18)
        self.assertNotIn("text", report["items"][0])                                          # summary: no questions or answers
        self.assertNotIn("correct", report["items"][0])
        self.assertEqual(report["outcomes"][0]["outcome"], "LO-C")
        self.assertEqual(report["cohort"]["students"], 3)
        # wrong code, someone else's code, no cookie
        other = Client(self.port)
        self.assertEqual(other.post("/api/results/login", {"student_id": "202100417", "code": codes["202100418"]})[0], 401)
        self.assertEqual(other.post("/api/results/login", {"student_id": "202100417", "code": ""})[0], 401)
        self.assertEqual(other.get("/api/results")[0], 401)
        other.cookies["rx"] = "202100417.9999999999." + "0" * 64
        self.assertEqual(other.get("/api/results")[0], 401)                                   # a forged token is refused

    def test_review_mode_shows_answers_explanations_and_pictures(self):
        h, codes = self.prepare()
        h.post("/api/host/close")
        h.post("/api/host/settings", {"release": "review"})
        c = Client(self.port)
        c.post("/api/results/login", {"student_id": "202100418", "code": codes["202100418"].lower()})
        report = c.get("/api/results")[1]["report"]
        self.assertTrue(report["review"])
        item = report["items"][0]
        self.assertEqual(item["options"][item["correct"]], "right")
        pictures = [i["image"] for i in report["items"] if i["image"]]
        self.assertEqual(c.get("/api/media/%d" % pictures[0])[0], 200)
        self.assertEqual(Client(self.port).get("/api/media/%d" % pictures[0])[0], 404)
        h.post("/api/host/settings", {"release": "none"})                                     # the host can take results back
        self.assertIsNone(c.get("/api/results")[1]["report"])
        self.assertEqual(c.get("/api/media/%d" % pictures[0])[0], 404)

    def test_result_code_guessing_is_locked_out(self):
        h, codes = self.prepare()
        c = Client(self.port)
        for _ in range(5):
            self.assertEqual(c.post("/api/results/login", {"student_id": "202100417", "code": "AAAAAAAA"})[0], 401)
        self.assertEqual(c.post("/api/results/login", {"student_id": "202100417", "code": codes["202100417"]})[0], 429)

    def test_practice_mode(self):
        h = self.host()
        h.post("/api/host/bank", raw=rich_bank())
        c = Client(self.port)
        self.assertEqual(c.post("/api/practice/info", {"student_id": "202100417"})[0], 403)   # off until the host turns it on
        self.assertEqual(h.post("/api/host/settings", {"practice_open": True})[0], 200)
        self.assertTrue(c.get("/api/info")[1]["practice"])
        info = c.post("/api/practice/info", {"student_id": "202100417"})[1]
        self.assertEqual([(s["section"], s["count"]) for s in info["sections"]], [(s, 4) for s in SECTIONS])
        qs = c.post("/api/practice/start", {"student_id": "202100417", "section": "Electronics", "count": 3})[1]["questions"]
        self.assertEqual((len(qs), {q["section"] for q in qs}), (3, {"Electronics"}))
        self.assertNotIn("correct", qs[0])
        self.assertTrue(all("practice" in q["text"] for q in qs))                             # never an exam question
        res = c.post("/api/practice/check", {"student_id": "202100417", "id": qs[0]["id"], "choice": 0})[1]
        self.assertEqual(res, {"is_correct": True, "correct": 0, "explanation": "Because it is right.", "explanation_image": None})
        c.post("/api/practice/check", {"student_id": "202100417", "id": qs[1]["id"], "choice": 2})
        summary = c.post("/api/practice/info", {"student_id": "202100417"})[1]["summary"]
        self.assertEqual(summary, [{"section": "Electronics", "answered": 2, "correct": 1, "percent": 50}])
        # the practice checker must never reveal the answer to an exam question
        exam_q = self.exam.db.execute("SELECT id FROM questions WHERE practice=0 LIMIT 1").fetchone()["id"]
        self.assertEqual(c.post("/api/practice/check", {"student_id": "202100417", "id": exam_q, "choice": 0})[0], 404)
        for bad in ({"student_id": "abc", "count": 5}, {"student_id": "202100417", "count": 0}, {"student_id": "202100417", "count": 5, "section": "Nope"}, {"student_id": "202100417", "count": 5, "section": 7}):
            self.assertIn(c.post("/api/practice/start", bad)[0], (400, 404), bad)
        pic = [q for q in c.post("/api/practice/start", {"student_id": "202100417", "section": None, "count": 50})[1]["questions"] if q["image"]][0]
        self.assertEqual(c.get("/api/media/%d" % pic["image"])[0], 200)
        # practice shuts while an exam is running
        h.post("/api/host/open")
        self.assertEqual(c.post("/api/practice/start", {"student_id": "202100417", "section": None, "count": 5})[0], 403)
        self.assertEqual(c.post("/api/practice/check", {"student_id": "202100417", "id": qs[0]["id"], "choice": 0})[0], 403)
        self.assertEqual(c.get("/api/media/%d" % pic["image"])[0], 404)

    def test_history_quality_report_and_old_session_export(self):
        h, _ = self.prepare()
        for k in range(6):
            self.sit("20210050%d" % k, 18 if k < 3 else 2)
        ov = h.get("/api/host/overview")[1]
        self.assertEqual(ov["outcomes"][0]["outcome"], "LO-C")
        self.assertTrue(all("discrimination" in i and "flags" in i for i in ov["item_analysis"]))
        self.assertTrue(any(i["discrimination"] is not None for i in ov["item_analysis"]))
        h.post("/api/host/close")
        first = ov["session"]["id"]
        h.post("/api/host/session", {"name": "Second mock"})
        sessions = h.get("/api/host/history")[1]["sessions"]
        self.assertEqual([(s["name"], s["stats"]["students"]) for s in sessions], [("Mock Exit Exam", 9), ("Second mock", 0)])
        self.assertEqual(h.get("/api/host/session-overview?id=%d" % first)[1]["stats"]["students"], 9)
        status, _, payload, headers = h.post("/api/host/export", {"session": first})
        self.assertEqual(status, 200)
        names = zipfile.ZipFile(io.BytesIO(payload)).namelist()
        self.assertEqual(sum(1 for n in names if "/attempts/" in n), 9)
        self.assertEqual(h.post("/api/host/export", {"session": 999})[0], 404)
        self.assertEqual(h.get("/api/host/session-overview?id=abc")[0], 404)


class LiveMonitoring(Base):
    def live(self, h):
        status, data, _, _ = h.get("/api/host/live")
        self.assertEqual(status, 200)
        return data, {x["student_id"]: x for x in data["students"]}

    def test_only_the_host_can_watch(self):
        self.open_exam()
        c, _ = self.student("202100417")
        self.assertEqual(Client(self.port).get("/api/host/live")[0], 401)
        self.assertEqual(c.get("/api/host/live")[0], 401)
        self.assertEqual(Client(self.port).post("/api/student/ping", {"away": False})[0], 401)

    def test_every_state_a_student_can_be_in(self):
        h = self.open_exam(counts=(1, 0, 0))
        a, _ = self.student("202100417")
        b, _ = self.student("202100418")
        c, _ = self.student("202100419")
        d, _ = self.student("202100420")
        e, _ = self.student("202100421")
        data, by = self.live(h)
        self.assertEqual(data["counts"], {"writing": 5, "away": 0, "stuck": 0, "disconnected": 0, "submitted": 0})
        self.assertEqual((by["202100417"]["question"], by["202100417"]["total"], by["202100417"]["answered"], by["202100417"]["score_so_far"]), (1, 3, 0, None))
        # a: answers one right, moves on. b: leaves the window. c: sits on one question. d: loses the connection. e: submits
        a.post("/api/student/answer", {"n": 1, "choice": 1}); a.post("/api/student/goto", {"n": 2})
        self.assertEqual(b.post("/api/student/ping", {"away": True})[0], 200)
        b.post("/api/student/event", {"type": "left_window"})
        self.exam.db.execute("UPDATE attempts SET q_started_at=q_started_at-? WHERE student_id='202100419'", (exam_core.STUCK_AFTER + 5,))
        d_id = by["202100420"]["id"]
        self.exam.presence[d_id]["seen"] -= exam_core.DISCONNECTED_AFTER + 5
        e.post("/api/student/submit")
        data, by = self.live(h)
        self.assertEqual({k: v["state"] for k, v in by.items()}, {"202100417": "writing", "202100418": "away", "202100419": "stuck", "202100420": "disconnected", "202100421": "submitted"})
        self.assertEqual(data["counts"], {"writing": 1, "away": 1, "stuck": 1, "disconnected": 1, "submitted": 1})
        self.assertEqual((by["202100417"]["question"], by["202100417"]["answered"], by["202100417"]["score_so_far"]), (2, 1, 100))
        self.assertEqual(by["202100418"]["left_window"], 1)
        self.assertGreaterEqual(by["202100419"]["on_question_seconds"], exam_core.STUCK_AFTER)
        self.assertEqual({(x["type"], x["student_id"]) for x in data["alerts"]}, {("left_window", "202100418"), ("submitted", "202100421"), ("stuck", "202100419"), ("disconnected", "202100420")})
        # coming back clears the flag, and a check-in brings a lost student back
        b.post("/api/student/event", {"type": "returned"})
        d.post("/api/student/ping", {"away": False})
        _, by = self.live(h)
        self.assertEqual((by["202100418"]["state"], by["202100420"]["state"]), ("writing", "writing"))
        # monitoring shows progress, never the questions or the answers
        text = json.dumps(data).lower()
        for secret in ("right", "wrong", "question 0", "options"):
            self.assertNotIn(secret, text)

    def test_watching_never_changes_an_attempt(self):
        h = self.open_exam(counts=(1, 0, 0))
        c, _ = self.student("202100417")
        c.post("/api/student/answer", {"n": 1, "choice": 1})
        before = [tuple(r) for r in self.exam.db.execute("SELECT * FROM answers")] + [tuple(r) for r in self.exam.db.execute("SELECT * FROM attempts")]
        for _ in range(5):
            self.live(h)
            c.post("/api/student/ping", {"away": False})
        after = [tuple(r) for r in self.exam.db.execute("SELECT * FROM answers")] + [tuple(r) for r in self.exam.db.execute("SELECT * FROM attempts")]
        self.assertEqual(before, after)


class Backup(Base):
    def test_backup_copies_the_database_and_exports(self):
        usb = tempfile.mkdtemp()
        try:
            self.exam.backup_dir = usb
            h = self.open_exam(counts=(1, 0, 0))
            self.student("202100417")
            _, data, _, _ = h.post("/api/host/close")
            self.assertTrue(data["backup"]["ok"], data)
            folder = os.path.join(usb, "ee-exam-backup")
            copies = [f for f in os.listdir(folder) if f.endswith(".sqlite3")]
            self.assertEqual(len(copies), 1)
            copy = sqlite3.connect(os.path.join(folder, copies[0]))
            self.assertEqual(copy.execute("SELECT COUNT(*) FROM attempts").fetchone()[0], 1)
            copy.close()
            self.assertTrue(any(f.endswith(".zip") for f in os.listdir(os.path.join(folder, "exports"))))
            self.assertTrue(h.get("/api/host/overview")[1]["backup"]["last"]["ok"])
            # a missing USB stick is reported, not ignored
            self.exam.backup_dir = os.path.join(usb, "not-there")
            result = h.post("/api/host/backup")[1]
            self.assertFalse(result["ok"])
            self.assertIn("USB", result["message"])
        finally:
            shutil.rmtree(usb, ignore_errors=True)

    def test_backup_without_a_folder_explains_what_to_do(self):
        h = self.host()
        self.assertEqual(h.post("/api/host/backup")[0], 409)


class HardeningTestRound(Base):
    """Faults found by attacking and overloading the app; each one must stay fixed."""

    def test_an_id_followed_by_a_line_break_is_not_a_second_identity(self):
        self.open_exam()
        self.student("20210001")
        self.assertEqual(Client(self.port).post("/api/student/login", {"student_id": "20210001\n"})[0], 400)

    def test_the_longest_formula_sheet_and_instructions_can_be_saved(self):
        h = self.host()
        body = {"formula_text": "\u03a9" * 20000, "instructions": "\u0627" * 4000}
        self.assertEqual(h.post("/api/host/settings", raw=json.dumps(body, ensure_ascii=False).encode(), headers={"Content-Type": "application/json"})[0], 200)
        self.assertEqual(len(h.get("/api/host/overview")[1]["session"]["formula_text"]), 20000)

    def test_malformed_values_get_a_clear_refusal_not_a_server_error(self):
        h = self.host()
        self.assertTrue(h.post("/api/host/bank", raw=make_bank().encode())[1]["ok"])
        for path, body in (("/api/host/settings", {"blueprint": [5]}), ("/api/host/settings", {"blueprint": [{"section": [], "counts": [0, 0, 0]}]}),
                           ("/api/host/settings", {"name": "\ud800"}), ("/api/host/resume", {"id": 10 ** 30}), ("/api/host/excel", {"session": 10 ** 30}),
                           ("/api/results/login", {"student_id": "20210001", "code": "\u0627\u0628"})):
            status = h.post(path, body)[0]
            self.assertTrue(400 <= status < 500, (path, body, status))
        self.assertEqual(h.get("/api/host/session-overview?id=%C2%B2")[0], 404)

    def test_a_whole_class_can_open_released_results_at_the_same_moment(self):
        h = self.open_exam()
        codes = {}
        for i in range(30):
            c, _ = self.student(str(20210000 + i))
            codes[str(20210000 + i)] = c.post("/api/student/submit")[1]["result_code"]
            self.server.app.student_login_ip.clear("127.0.0.1")
        h.post("/api/host/close")
        self.assertEqual(h.post("/api/host/settings", {"release": "summary"})[0], 200)
        out = []
        threads = [threading.Thread(target=lambda s=s, k=k: out.append(Client(self.port).post("/api/results/login", {"student_id": s, "code": k})[0])) for s, k in codes.items() for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(out, [200] * 90)

    def test_one_computer_cannot_use_up_every_connection(self):
        held, self.server.app.student_login_ip.limit = [], 10 ** 6
        try:
            for _ in range(self.server.max_per_ip + 20):
                s = socket.create_connection(("127.0.0.1", self.port))
                s.sendall(b"POST /api/student/login HTTP/1.0\r\nX-Requested-With: exam\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{")
                held.append(s)
            time.sleep(0.3)
            self.assertEqual(self.server.open_by_ip["127.0.0.1"], self.server.max_per_ip)
            other = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5, source_address=("127.0.0.2", 0))
            other.request("GET", "/api/info")
            self.assertEqual(other.getresponse().status, 200)
        finally:
            for s in held:
                s.close()
        time.sleep(0.5)
        self.assertNotIn("127.0.0.1", self.server.open_by_ip)      # every place is given back

    def test_a_bank_that_is_locked_or_damaged_inside_is_refused_with_a_message(self):
        h = self.host()
        good = io.BytesIO()
        with zipfile.ZipFile(good, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("questions.csv", make_bank())
        for flag_local, flag_central, value in ((6, 8, 1), (8, 10, 99)):        # password flag; unknown compression method
            data = bytearray(good.getvalue())
            data[flag_local] = value
            data[bytes(data).index(b"PK\x01\x02") + flag_central] = value
            status, body = h.post("/api/host/bank", raw=bytes(data))[:2]
            self.assertEqual((status, body["ok"]), (200, False))
            self.assertIn("password", body["errors"][0])

    def test_a_file_that_only_looks_like_a_backup_changes_nothing(self):
        usb = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, usb, True)
        self.exam.backup_dir = usb
        h = self.host()
        self.assertTrue(h.post("/api/host/backup")[1]["ok"])
        fake = sqlite3.connect(os.path.join(usb, "ee-exam-backup", "exam-20200101-000000.sqlite3"))
        for table in ("sessions", "questions", "attempts", "answers", "meta"):
            fake.execute("CREATE TABLE %s (x)" % table)
        fake.commit()
        fake.close()
        listing = h.get("/api/host/backups")[1]["backups"]
        self.assertEqual([b["ok"] for b in listing], [True, False])
        self.assertEqual(h.post("/api/host/restore", {"name": "exam-20200101-000000.sqlite3", "password": PASSWORD})[0], 422)
        self.assertEqual(h.get("/api/host/overview")[0], 200)
        self.assertEqual([f for f in os.listdir(self.exam.data_dir) if f.startswith("trial-")], [])



if __name__ == "__main__":
    unittest.main()
