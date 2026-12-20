"""Core logic for the EE Mock Exit Exam: database, random draw, marking, metrics, export.

Standard library only, so the Raspberry Pi needs nothing installed beyond Python 3.9+.
"""
import csv
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sqlite3
import statistics
import threading
import time
import zipfile

POINT_LEVELS = (1, 2, 4)
THEMES = ("A", "B", "C", "E", "F", "G", "H", "I", "J")
CSV_HEADER = ["section", "points", "question", "option_a", "option_b", "option_c", "option_d", "correct"]
STUDENT_ID_RE = re.compile(r"^[0-9]{5,12}$")
MAX_QUESTIONS = 2000
_rng = secrets.SystemRandom()

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','open','closed')),
  duration_min INTEGER NOT NULL, pass_mark INTEGER NOT NULL, theme TEXT NOT NULL, blueprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id),
  section TEXT NOT NULL, points INTEGER NOT NULL CHECK (points IN (1,2,4)), text TEXT NOT NULL,
  a TEXT NOT NULL, b TEXT NOT NULL, c TEXT NOT NULL, d TEXT NOT NULL,
  correct INTEGER NOT NULL CHECK (correct BETWEEN 0 AND 3));
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id),
  student_id TEXT NOT NULL, started_at REAL NOT NULL, deadline REAL NOT NULL, submitted_at REAL,
  status TEXT NOT NULL CHECK (status IN ('active','submitted')), pos INTEGER NOT NULL DEFAULT 0,
  q_started_at REAL NOT NULL, token_hash TEXT NOT NULL, resume_ok INTEGER NOT NULL DEFAULT 0, UNIQUE (session_id, student_id));
CREATE TABLE IF NOT EXISTS attempt_questions (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id), pos INTEGER NOT NULL,
  question_id INTEGER NOT NULL REFERENCES questions(id), PRIMARY KEY (attempt_id, pos));
CREATE TABLE IF NOT EXISTS answers (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id), pos INTEGER NOT NULL, choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 3),
  is_correct INTEGER NOT NULL, points_awarded INTEGER NOT NULL, answered_at REAL NOT NULL, seconds REAL NOT NULL,
  PRIMARY KEY (attempt_id, pos));
CREATE TABLE IF NOT EXISTS host_sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);

-- Attempts are a permanent record: nothing here can be edited or removed once written.
CREATE TRIGGER IF NOT EXISTS answers_no_update BEFORE UPDATE ON answers BEGIN SELECT RAISE(ABORT, 'answers are read-only'); END;
CREATE TRIGGER IF NOT EXISTS answers_no_delete BEFORE DELETE ON answers BEGIN SELECT RAISE(ABORT, 'answers are read-only'); END;
CREATE TRIGGER IF NOT EXISTS aq_no_update BEFORE UPDATE ON attempt_questions BEGIN SELECT RAISE(ABORT, 'attempt questions are read-only'); END;
CREATE TRIGGER IF NOT EXISTS aq_no_delete BEFORE DELETE ON attempt_questions BEGIN SELECT RAISE(ABORT, 'attempt questions are read-only'); END;
CREATE TRIGGER IF NOT EXISTS attempts_no_delete BEFORE DELETE ON attempts BEGIN SELECT RAISE(ABORT, 'attempts are read-only'); END;
CREATE TRIGGER IF NOT EXISTS attempts_frozen BEFORE UPDATE ON attempts WHEN OLD.status = 'submitted'
  BEGIN SELECT RAISE(ABORT, 'submitted attempts are read-only'); END;
CREATE TRIGGER IF NOT EXISTS answers_only_active BEFORE INSERT ON answers
  WHEN (SELECT status FROM attempts WHERE id = NEW.attempt_id) <> 'active'
  BEGIN SELECT RAISE(ABORT, 'attempt is closed'); END;
CREATE TRIGGER IF NOT EXISTS questions_used_no_update BEFORE UPDATE ON questions
  WHEN EXISTS (SELECT 1 FROM attempt_questions WHERE question_id = OLD.id)
  BEGIN SELECT RAISE(ABORT, 'question is in use'); END;
CREATE TRIGGER IF NOT EXISTS questions_used_no_delete BEFORE DELETE ON questions
  WHEN EXISTS (SELECT 1 FROM attempt_questions WHERE question_id = OLD.id)
  BEGIN SELECT RAISE(ABORT, 'question is in use'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is read-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is read-only'); END;
"""


class ExamError(Exception):
    """An error that is safe to show to the person using the app."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return "scrypt$%s$%s" % (salt.hex(), digest.hex())


def verify_password(password, stored):
    try:
        _, salt_hex, digest_hex = stored.split("$")
        salt = bytes.fromhex(salt_hex)
    except (ValueError, AttributeError):
        return False
    candidate = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32).hex()
    return hmac.compare_digest(candidate, digest_hex)


def parse_bank_csv(text):
    """Validate an uploaded question bank. Returns (questions, errors)."""
    text = text.lstrip("\ufeff")
    try:
        rows = [r for r in csv.reader(io.StringIO(text, newline="")) if any(c.strip() for c in r)]
    except csv.Error as exc:
        return [], ["The file is not valid CSV: %s" % exc]
    if not rows:
        return [], ["The file is empty."]
    errors, questions = [], []
    if [h.strip().lower() for h in rows[0]] != CSV_HEADER:
        errors.append("Row 1: the header row must be exactly: " + ",".join(CSV_HEADER))
    for n, row in enumerate(rows[1:], start=2):
        cells = [c.strip() for c in row]
        if len(cells) != 8:
            errors.append("Row %d: expected 8 columns, found %d." % (n, len(cells)))
            continue
        section, points, text_, a, b, c, d, correct = cells
        if not section or len(section) > 60:
            errors.append("Row %d: section is empty or longer than 60 characters." % n)
        elif points not in ("1", "2", "4"):
            errors.append("Row %d: points must be 1, 2 or 4." % n)
        elif not text_ or not all((a, b, c, d)):
            errors.append("Row %d: the question and all four options are required." % n)
        elif correct.upper() not in ("A", "B", "C", "D"):
            errors.append("Row %d: correct must be A, B, C or D." % n)
        elif len(text_) > 2000 or any(len(x) > 500 for x in (a, b, c, d)):
            errors.append("Row %d: text is too long." % n)
        else:
            questions.append({"section": section, "points": int(points), "text": text_,
                              "options": [a, b, c, d], "correct": "ABCD".index(correct.upper())})
    if len(questions) > MAX_QUESTIONS:
        errors.append("A bank can hold at most %d questions." % MAX_QUESTIONS)
    if not questions and not errors:
        errors.append("The file has a header but no questions.")
    return questions, errors


def _csv_safe(value):
    """Stop spreadsheet programs from treating a cell as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


class Exam:
    def __init__(self, data_dir):
        self.data_dir = os.path.abspath(data_dir)
        os.makedirs(self.data_dir, mode=0o700, exist_ok=True)
        self.export_dir = os.path.join(self.data_dir, "exports")
        os.makedirs(self.export_dir, mode=0o700, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(os.path.join(self.data_dir, "exam.sqlite3"), check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript(SCHEMA)
        try:
            os.chmod(os.path.join(self.data_dir, "exam.sqlite3"), 0o600)
        except OSError:
            pass
        with self.lock:
            if not self.db.execute("SELECT 1 FROM sessions").fetchone():
                self._new_session_row("Mock Exit Exam", 120, 60, "A", [])

    # ---------- small helpers ----------
    def _tx(self):
        return _Tx(self)

    def audit(self, actor, action, detail=""):
        self.db.execute("INSERT INTO audit (at, actor, action, detail) VALUES (?,?,?,?)", (time.time(), actor, action, str(detail)[:500]))

    def get_meta(self, key):
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def set_meta(self, key, value):
        self.db.execute("INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    def _new_session_row(self, name, duration, pass_mark, theme, blueprint):
        cur = self.db.execute("INSERT INTO sessions (name, created_at, status, duration_min, pass_mark, theme, blueprint) VALUES (?,?,?,?,?,?,?)",
                              (name, time.time(), "draft", duration, pass_mark, theme, json.dumps(blueprint)))
        return cur.lastrowid

    def session(self):
        return self.db.execute("SELECT * FROM sessions ORDER BY id DESC LIMIT 1").fetchone()

    def _availability(self, session_id):
        out = {}
        for row in self.db.execute("SELECT section, points, COUNT(*) n FROM questions WHERE session_id=? GROUP BY section, points ORDER BY MIN(id)", (session_id,)):
            out.setdefault(row["section"], {1: 0, 2: 0, 4: 0})[row["points"]] = row["n"]
        return out

    def _blueprint(self, sess):
        """The stored blueprint, limited to sections that exist in the bank."""
        avail = self._availability(sess["id"])
        stored = {b["section"]: b["counts"] for b in json.loads(sess["blueprint"])}
        return [{"section": s, "counts": [int(c) for c in stored.get(s, [0, 0, 0])], "available": [a[1], a[2], a[4]]} for s, a in avail.items()]

    # ---------- password and host sessions ----------
    def has_password(self):
        return self.get_meta("host_password") is not None

    def set_password(self, password):
        if not isinstance(password, str) or len(password) < 10:
            raise ExamError("The host password must be at least 10 characters long.")
        if len(password) > 200:
            raise ExamError("The host password is too long.")
        with self._tx():
            self.set_meta("host_password", hash_password(password))
            self.db.execute("DELETE FROM host_sessions")
            self.audit("host", "password_changed")

    def host_login(self, password):
        stored = self.get_meta("host_password")
        if not stored or not isinstance(password, str) or len(password) > 200 or not verify_password(password, stored):
            with self._tx():
                self.audit("host", "login_failed")
            return None
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        with self._tx():
            self.db.execute("DELETE FROM host_sessions WHERE expires_at < ?", (time.time(),))
            self.db.execute("INSERT INTO host_sessions (token_hash, csrf, expires_at) VALUES (?,?,?)", (_hash_token(token), csrf, time.time() + 8 * 3600))
            self.audit("host", "login_ok")
        return token, csrf

    def host_check(self, token):
        """Returns the CSRF token for a valid host session, otherwise None."""
        if not token:
            return None
        with self.lock:
            row = self.db.execute("SELECT csrf, expires_at FROM host_sessions WHERE token_hash=?", (_hash_token(token),)).fetchone()
        return row["csrf"] if row and row["expires_at"] > time.time() else None

    def host_logout(self, token):
        with self._tx():
            self.db.execute("DELETE FROM host_sessions WHERE token_hash=?", (_hash_token(token or ""),))

    # ---------- host: bank, settings, lifecycle ----------
    def _require_draft(self, sess, what):
        if sess["status"] != "draft":
            raise ExamError("%s can only be changed before the exam is opened. Start a new session to change it." % what, 409)

    def replace_bank(self, csv_text):
        questions, errors = parse_bank_csv(csv_text)
        if errors:
            return {"ok": False, "errors": errors[:50], "count": len(questions)}
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            self.db.execute("DELETE FROM questions WHERE session_id=?", (sess["id"],))
            self.db.executemany("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct) VALUES (?,?,?,?,?,?,?,?,?)",
                                [(sess["id"], q["section"], q["points"], q["text"], *q["options"], q["correct"]) for q in questions])
            # default blueprint: use every question; the host then lowers the counts to get a random draw
            avail = self._availability(sess["id"])
            self.db.execute("UPDATE sessions SET blueprint=? WHERE id=?", (json.dumps([{"section": s, "counts": [a[1], a[2], a[4]]} for s, a in avail.items()]), sess["id"]))
            self.audit("host", "bank_replaced", "%d questions" % len(questions))
        return {"ok": True, "errors": [], "count": len(questions)}

    def update_settings(self, data):
        if not isinstance(data, dict):
            raise ExamError("Invalid settings.")
        with self._tx():
            sess = self.session()
            if "theme" in data:
                if data["theme"] not in THEMES:
                    raise ExamError("Unknown theme.")
                self.db.execute("UPDATE sessions SET theme=? WHERE id=?", (data["theme"], sess["id"]))
            locked = [k for k in ("name", "duration_min", "pass_mark", "blueprint") if k in data]
            if locked:
                self._require_draft(sess, "Exam settings")
            if "name" in data:
                name = str(data["name"]).strip()
                if not 1 <= len(name) <= 80:
                    raise ExamError("The session name must be 1 to 80 characters.")
                self.db.execute("UPDATE sessions SET name=? WHERE id=?", (name, sess["id"]))
            for key, low, high, label in (("duration_min", 5, 600, "Duration"), ("pass_mark", 0, 100, "Pass mark")):
                if key in data:
                    value = data[key]
                    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
                        raise ExamError("%s must be a whole number from %d to %d." % (label, low, high))
                    self.db.execute("UPDATE sessions SET %s=? WHERE id=?" % key, (value, sess["id"]))
            if "blueprint" in data:
                avail = self._availability(sess["id"])
                clean = []
                if not isinstance(data["blueprint"], list):
                    raise ExamError("Invalid blueprint.")
                for item in data["blueprint"]:
                    section, counts = (item or {}).get("section"), (item or {}).get("counts")
                    if section not in avail or not isinstance(counts, list) or len(counts) != 3:
                        raise ExamError("Invalid blueprint.")
                    for count, level in zip(counts, POINT_LEVELS):
                        if not isinstance(count, int) or isinstance(count, bool) or count < 0:
                            raise ExamError("Question counts must be whole numbers.")
                        if count > avail[section][level]:
                            raise ExamError("%s has only %d %d-point questions in the bank." % (section, avail[section][level], level))
                    clean.append({"section": section, "counts": counts})
                self.db.execute("UPDATE sessions SET blueprint=? WHERE id=?", (json.dumps(clean), sess["id"]))
            self.audit("host", "settings_changed", ",".join(sorted(data.keys())))

    def open_exam(self):
        with self._tx():
            sess = self.session()
            if sess["status"] != "draft":
                raise ExamError("This session has already been opened.", 409)
            if sum(sum(b["counts"]) for b in self._blueprint(sess)) < 1:
                raise ExamError("Upload questions and choose how many to use before opening the exam.")
            self.db.execute("UPDATE sessions SET status='open' WHERE id=?", (sess["id"],))
            self.audit("host", "exam_opened", sess["name"])

    def close_exam(self):
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open.", 409)
            now = time.time()
            self.db.execute("UPDATE attempts SET status='submitted', submitted_at=MIN(?, deadline) WHERE session_id=? AND status='active'", (now, sess["id"]))
            self.db.execute("UPDATE sessions SET status='closed' WHERE id=?", (sess["id"],))
            self.audit("host", "exam_closed", sess["name"])

    def new_session(self, name):
        name = str(name or "").strip()
        if not 1 <= len(name) <= 80:
            raise ExamError("The session name must be 1 to 80 characters.")
        with self._tx():
            old = self.session()
            if old["status"] == "open":
                raise ExamError("Close the current exam before starting a new session.", 409)
            new_id = self._new_session_row(name, old["duration_min"], old["pass_mark"], old["theme"], json.loads(old["blueprint"]))
            self.db.execute("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct) SELECT ?, section, points, text, a, b, c, d, correct FROM questions WHERE session_id=? ORDER BY id", (new_id, old["id"]))
            self.audit("host", "session_created", name)

    # ---------- random draw ----------
    def _draw(self, sess):
        """Pick the questions for one student: a random sample per section and point level."""
        picked = []
        for item in self._blueprint(sess):
            section_ids = []
            for count, level in zip(item["counts"], POINT_LEVELS):
                if count:
                    ids = [r["id"] for r in self.db.execute("SELECT id FROM questions WHERE session_id=? AND section=? AND points=?", (sess["id"], item["section"], level))]
                    if len(ids) < count:
                        raise ExamError("The question bank no longer matches the exam settings.", 500)
                    section_ids += _rng.sample(ids, count)
            _rng.shuffle(section_ids)
            picked += section_ids
        return picked

    def preview(self):
        """A draw for the host's "View as student" mode. Nothing is stored and no answers are included."""
        with self.lock:
            sess = self.session()
            ids = self._draw(sess)
            if not ids:
                raise ExamError("Upload questions and choose how many to use first.")
            rows = {r["id"]: r for r in self.db.execute("SELECT * FROM questions WHERE session_id=?", (sess["id"],))}
            sections = [b["section"] for b in self._blueprint(sess) if sum(b["counts"])]
            return {"duration_seconds": sess["duration_min"] * 60, "sections": sections,
                    "questions": [{"section": rows[i]["section"], "points": rows[i]["points"], "text": rows[i]["text"],
                                   "options": [rows[i]["a"], rows[i]["b"], rows[i]["c"], rows[i]["d"]]} for i in ids]}

    # ---------- student flow ----------
    def public_info(self):
        with self.lock:
            sess = self.session()
            return {"session": sess["name"], "status": sess["status"], "theme": sess["theme"], "duration_min": sess["duration_min"]}

    def student_login(self, student_id):
        if not isinstance(student_id, str) or not STUDENT_ID_RE.match(student_id):
            raise ExamError("Enter your student ID using digits only.")
        token = secrets.token_urlsafe(32)
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open yet. Please wait for the host to start it." if sess["status"] == "draft" else "This exam has ended.", 403)
            row = self.db.execute("SELECT * FROM attempts WHERE session_id=? AND student_id=?", (sess["id"], student_id)).fetchone()
            if row:
                row = self._finalize_if_expired(row)
                if row["status"] == "submitted":
                    raise ExamError("This student ID has already submitted the exam.", 409)
                if not row["resume_ok"]:
                    # otherwise anyone could type a classmate's ID and take over their exam
                    self.audit(student_id, "student_second_login_refused")
                    raise ExamError("This student ID is already taking the exam. If your computer stopped working, ask the invigilator to allow you to sign in again.", 409)
                # resume after a browser crash, approved by the host; the old browser session stops working
                self.db.execute("UPDATE attempts SET token_hash=?, resume_ok=0 WHERE id=?", (_hash_token(token), row["id"]))
                self.audit(student_id, "student_resumed")
            else:
                ids = self._draw(sess)
                now = time.time()
                cur = self.db.execute("INSERT INTO attempts (session_id, student_id, started_at, deadline, status, pos, q_started_at, token_hash) VALUES (?,?,?,?,?,?,?,?)",
                                      (sess["id"], student_id, now, now + sess["duration_min"] * 60, "active", 0, now, _hash_token(token)))
                self.db.executemany("INSERT INTO attempt_questions (attempt_id, pos, question_id) VALUES (?,?,?)", [(cur.lastrowid, i, q) for i, q in enumerate(ids)])
                self.audit(student_id, "student_started", "%d questions" % len(ids))
        return token

    def allow_resume(self, attempt_id):
        """The host lets one student sign in again (for example after a computer failure)."""
        with self._tx():
            sess = self.session()
            row = self.db.execute("SELECT * FROM attempts WHERE id=? AND session_id=?", (attempt_id, sess["id"])).fetchone()
            if not row:
                raise ExamError("Attempt not found.", 404)
            if self._finalize_if_expired(row)["status"] != "active" or sess["status"] != "open":
                raise ExamError("This attempt has already been submitted.", 409)
            self.db.execute("UPDATE attempts SET resume_ok=1 WHERE id=?", (row["id"],))
            self.audit("host", "resume_allowed", row["student_id"])

    def _finalize_if_expired(self, row):
        if row["status"] == "active" and time.time() >= row["deadline"]:
            self.db.execute("UPDATE attempts SET status='submitted', submitted_at=deadline WHERE id=? AND status='active'", (row["id"],))
            row = self.db.execute("SELECT * FROM attempts WHERE id=?", (row["id"],)).fetchone()
        return row

    def _attempt_by_token(self, token):
        if not token:
            raise ExamError("Please sign in.", 401)
        row = self.db.execute("SELECT * FROM attempts WHERE token_hash=?", (_hash_token(token),)).fetchone()
        if not row:
            raise ExamError("Please sign in.", 401)
        return self._finalize_if_expired(row)

    def _student_state(self, row):
        total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
        sess = self.db.execute("SELECT theme FROM sessions WHERE id=?", (row["session_id"],)).fetchone()
        base = {"student_id": row["student_id"], "total": total, "theme": sess["theme"]}
        if row["status"] == "submitted":
            answered = self.db.execute("SELECT COUNT(*) n FROM answers WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
            return dict(base, status="submitted", answered=answered, used_seconds=int(row["submitted_at"] - row["started_at"]))
        q = self.db.execute("SELECT q.* FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? AND aq.pos=?", (row["id"], row["pos"])).fetchone()
        sections = []
        for r in self.db.execute("SELECT q.section FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? ORDER BY aq.pos", (row["id"],)):
            if r["section"] not in sections:
                sections.append(r["section"])
        # the correct answer is never part of what a student's browser receives
        return dict(base, status="active", n=row["pos"] + 1, seconds_left=max(0, int(row["deadline"] - time.time())), sections=sections,
                    section=q["section"], points=q["points"], text=q["text"], options=[q["a"], q["b"], q["c"], q["d"]])

    def student_state(self, token):
        with self._tx():
            return self._student_state(self._attempt_by_token(token))

    def student_answer(self, token, n, choice):
        if not isinstance(choice, int) or isinstance(choice, bool) or not 0 <= choice <= 3 or not isinstance(n, int):
            raise ExamError("Choose one of the four options.")
        with self._tx():
            row = self._attempt_by_token(token)
            if row["status"] != "active":
                return self._student_state(row)
            if n != row["pos"] + 1:
                # a repeated or out-of-order submission: ignore it and send the real current question
                return self._student_state(row)
            q = self.db.execute("SELECT q.points, q.correct FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? AND aq.pos=?", (row["id"], row["pos"])).fetchone()
            now = time.time()
            ok = int(choice == q["correct"])
            self.db.execute("INSERT INTO answers (attempt_id, pos, choice, is_correct, points_awarded, answered_at, seconds) VALUES (?,?,?,?,?,?,?)",
                            (row["id"], row["pos"], choice, ok, q["points"] * ok, now, max(0.0, now - row["q_started_at"])))
            total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
            if row["pos"] + 1 >= total:
                self.db.execute("UPDATE attempts SET pos=?, status='submitted', submitted_at=? WHERE id=?", (row["pos"] + 1, now, row["id"]))
                self.audit(row["student_id"], "student_submitted")
            else:
                self.db.execute("UPDATE attempts SET pos=?, q_started_at=? WHERE id=?", (row["pos"] + 1, now, row["id"]))
            return self._student_state(self.db.execute("SELECT * FROM attempts WHERE id=?", (row["id"],)).fetchone())

    # ---------- metrics ----------
    def _attempt_detail(self, row, pass_mark):
        items = []
        rows = self.db.execute(
            "SELECT aq.pos, q.id qid, q.section, q.points, q.text, q.a, q.b, q.c, q.d, q.correct, a.choice, a.is_correct, a.points_awarded, a.seconds "
            "FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id LEFT JOIN answers a ON a.attempt_id=aq.attempt_id AND a.pos=aq.pos "
            "WHERE aq.attempt_id=? ORDER BY aq.pos", (row["id"],))
        for r in rows:
            items.append({"n": r["pos"] + 1, "qid": r["qid"], "section": r["section"], "points": r["points"], "text": r["text"],
                          "options": [r["a"], r["b"], r["c"], r["d"]], "correct": r["correct"], "choice": r["choice"],
                          "is_correct": bool(r["is_correct"]) if r["choice"] is not None else False,
                          "awarded": r["points_awarded"] or 0, "seconds": round(r["seconds"], 1) if r["seconds"] is not None else None})
        total = sum(i["points"] for i in items)
        got = sum(i["awarded"] for i in items)
        sections, order = {}, []
        for i in items:
            if i["section"] not in sections:
                sections[i["section"]] = [0, 0]
                order.append(i["section"])
            sections[i["section"]][0] += i["awarded"]
            sections[i["section"]][1] += i["points"]
        sec_list = [{"section": s, "got": sections[s][0], "total": sections[s][1], "percent": round(100 * sections[s][0] / sections[s][1])} for s in order]
        levels = []
        for level in POINT_LEVELS:
            subset = [i for i in items if i["points"] == level]
            levels.append({"points": level, "count": len(subset), "correct": sum(i["is_correct"] for i in subset),
                           "percent": round(100 * sum(i["is_correct"] for i in subset) / len(subset)) if subset else None})
        percent = round(100 * got / total, 1) if total else 0.0
        done = row["status"] == "submitted"
        end = row["submitted_at"] if done else time.time()
        ranked = sorted(sec_list, key=lambda s: s["percent"])
        return {"id": row["id"], "student_id": row["student_id"], "status": row["status"], "started_at": row["started_at"], "submitted_at": row["submitted_at"],
                "progress": row["pos"], "resume_ok": bool(row["resume_ok"]), "questions": len(items), "points": got, "total_points": total, "percent": percent,
                "passed": done and percent >= pass_mark, "seconds_used": int(end - row["started_at"]),
                "correct": sum(i["is_correct"] for i in items), "incorrect": sum(1 for i in items if i["choice"] is not None and not i["is_correct"]),
                "unanswered": sum(1 for i in items if i["choice"] is None), "sections": sec_list, "levels": levels,
                "strongest": ranked[-1]["section"] if done and ranked else None, "weakest": ranked[0]["section"] if done and ranked else None, "items": items}

    def _all_details(self, sess):
        for row in self.db.execute("SELECT * FROM attempts WHERE session_id=? AND status='active'", (sess["id"],)).fetchall():
            self._finalize_if_expired(row)
        rows = self.db.execute("SELECT * FROM attempts WHERE session_id=? ORDER BY started_at", (sess["id"],)).fetchall()
        return [self._attempt_detail(r, sess["pass_mark"]) for r in rows]

    def overview(self):
        with self._tx():
            sess = self.session()
            details = self._all_details(sess)
            return self._overview(sess, details)

    def _overview(self, sess, details):
        done = [d for d in details if d["status"] == "submitted"]
        scores = sorted(d["percent"] for d in done)
        hist = [0] * 10
        for s in scores:
            hist[min(9, int(s // 10))] += 1
        sec_names = []
        for d in details:
            for s in d["sections"]:
                if s["section"] not in sec_names:
                    sec_names.append(s["section"])
        sec_avg = []
        for name in sec_names:
            vals = [s["percent"] for d in done for s in d["sections"] if s["section"] == name]
            sec_avg.append({"section": name, "percent": round(statistics.mean(vals)) if vals else None})
        levels = []
        for level in POINT_LEVELS:
            c = sum(l["correct"] for d in done for l in d["levels"] if l["points"] == level)
            n = sum(l["count"] for d in done for l in d["levels"] if l["points"] == level)
            levels.append({"points": level, "percent": round(100 * c / n) if n else None, "answered": n})
        item_stats = {}
        for d in done:
            for i in d["items"]:
                st = item_stats.setdefault(i["qid"], {"qid": i["qid"], "section": i["section"], "points": i["points"], "text": i["text"], "shown": 0, "correct": 0, "picks": [0, 0, 0, 0], "correct_option": i["correct"]})
                st["shown"] += 1
                st["correct"] += int(i["is_correct"])
                if i["choice"] is not None:
                    st["picks"][i["choice"]] += 1
        items = sorted(({**s, "percent": round(100 * s["correct"] / s["shown"])} for s in item_stats.values()), key=lambda s: (s["percent"], -s["shown"]))
        passed = sum(1 for d in done if d["passed"])
        times = [d["seconds_used"] for d in done]
        stats = {"students": len(details), "submitted": len(done), "in_progress": len(details) - len(done),
                 "average": round(statistics.mean(scores), 1) if scores else None, "median": round(statistics.median(scores), 1) if scores else None,
                 "lowest": scores[0] if scores else None, "highest": scores[-1] if scores else None,
                 "std_dev": round(statistics.pstdev(scores), 1) if len(scores) > 1 else None,
                 "passed": passed, "pass_rate": round(100 * passed / len(done)) if done else None,
                 "average_seconds": int(statistics.mean(times)) if times else None, "histogram": hist}
        blueprint = self._blueprint(sess)
        return {"session": {"id": sess["id"], "name": sess["name"], "status": sess["status"], "duration_min": sess["duration_min"], "pass_mark": sess["pass_mark"], "theme": sess["theme"], "created_at": sess["created_at"]},
                "bank": {"questions": sum(sum(b["available"]) for b in blueprint), "blueprint": blueprint,
                         "exam_questions": sum(sum(b["counts"]) for b in blueprint),
                         "exam_points": sum(c * p for b in blueprint for c, p in zip(b["counts"], POINT_LEVELS))},
                "stats": stats, "sections": sec_avg, "levels": levels, "hardest": items[:5], "item_analysis": items,
                "students": [{k: v for k, v in d.items() if k != "items"} for d in details], "server_time": time.time()}

    def attempt(self, attempt_id):
        with self._tx():
            sess = self.session()
            row = self.db.execute("SELECT * FROM attempts WHERE id=? AND session_id=?", (attempt_id, sess["id"])).fetchone()
            if not row:
                raise ExamError("Attempt not found.", 404)
            return self._attempt_detail(self._finalize_if_expired(row), sess["pass_mark"])

    # ---------- export ----------
    def export(self):
        """Write every metric and attempt into a new folder, zip the folder, and return (zip_path, zip_name)."""
        with self._tx():
            sess = self.session()
            details = self._all_details(sess)
            ov = self._overview(sess, details)
            self.audit("host", "exported", sess["name"])
        slug = re.sub(r"[^A-Za-z0-9]+", "-", sess["name"]).strip("-")[:40] or "session"
        name = "%s_%s" % (slug, time.strftime("%Y%m%d-%H%M%S"))
        folder = os.path.join(self.export_dir, name)
        os.makedirs(os.path.join(folder, "attempts"), mode=0o700)

        def write(rel, header, rows):
            with open(os.path.join(folder, rel), "w", newline="", encoding="utf-8-sig") as fh:
                w = csv.writer(fh)
                w.writerow(header)
                w.writerows([[_csv_safe(c) for c in r] for r in rows])

        st = ov["stats"]
        write("summary.csv", ["metric", "value"], [["session", sess["name"]], ["exported_at", time.strftime("%Y-%m-%d %H:%M:%S")], ["duration_min", sess["duration_min"]], ["pass_mark_percent", sess["pass_mark"]],
              ["questions_per_student", ov["bank"]["exam_questions"]], ["points_per_student", ov["bank"]["exam_points"]], ["questions_in_bank", ov["bank"]["questions"]]] +
              [[k, "" if v is None else v] for k, v in st.items() if k != "histogram"] + [["histogram_%d-%d" % (i * 10, i * 10 + 9 if i < 9 else 100), n] for i, n in enumerate(st["histogram"])])
        sec_names = [s["section"] for s in ov["sections"]]
        ts = lambda t: time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t)) if t else ""
        write("students.csv", ["student_id", "status", "points", "total_points", "percent", "passed", "minutes_used", "correct", "incorrect", "unanswered"] +
              ["%s_percent" % s for s in sec_names] + ["accuracy_1pt", "accuracy_2pt", "accuracy_4pt", "strongest", "weakest", "started_at", "submitted_at"],
              [[d["student_id"], d["status"], d["points"], d["total_points"], d["percent"], "yes" if d["passed"] else "no", round(d["seconds_used"] / 60, 1), d["correct"], d["incorrect"], d["unanswered"]] +
               [next((s["percent"] for s in d["sections"] if s["section"] == n), "") for n in sec_names] +
               ["" if l["percent"] is None else l["percent"] for l in d["levels"]] + [d["strongest"] or "", d["weakest"] or "", ts(d["started_at"]), ts(d["submitted_at"])] for d in details])
        write("sections.csv", ["section", "average_percent"], [[s["section"], "" if s["percent"] is None else s["percent"]] for s in ov["sections"]])
        write("questions.csv", ["question_id", "section", "points", "question", "correct_option", "times_shown", "times_correct", "percent_correct", "picked_a", "picked_b", "picked_c", "picked_d"],
              [[i["qid"], i["section"], i["points"], i["text"], "ABCD"[i["correct_option"]], i["shown"], i["correct"], i["percent"], *i["picks"]] for i in ov["item_analysis"]])
        for d in details:
            write(os.path.join("attempts", "%s.csv" % d["student_id"]), ["number", "section", "points", "question", "chosen", "chosen_text", "correct", "correct_text", "is_correct", "points_awarded", "seconds"],
                  [[i["n"], i["section"], i["points"], i["text"], "" if i["choice"] is None else "ABCD"[i["choice"]], "" if i["choice"] is None else i["options"][i["choice"]],
                    "ABCD"[i["correct"]], i["options"][i["correct"]], "yes" if i["is_correct"] else "no", i["awarded"], "" if i["seconds"] is None else i["seconds"]] for i in d["items"]])
        with open(os.path.join(folder, "summary.json"), "w", encoding="utf-8") as fh:
            json.dump({k: ov[k] for k in ("session", "bank", "stats", "sections", "levels")}, fh, indent=2)
        zip_path = folder + ".zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for root, _, files in os.walk(folder):
                for f in sorted(files):
                    full = os.path.join(root, f)
                    zf.write(full, os.path.join(name, os.path.relpath(full, folder)))
        return zip_path, name + ".zip"


class _Tx:
    """Serialise all database work and make each operation all-or-nothing."""

    def __init__(self, exam):
        self.exam = exam

    def __enter__(self):
        self.exam.lock.acquire()
        self.depth = getattr(self.exam, "_depth", 0)
        self.exam._depth = self.depth + 1
        if self.depth == 0:
            self.exam.db.execute("BEGIN IMMEDIATE")
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            self.exam._depth = self.depth
            if self.depth == 0:
                self.exam.db.execute("ROLLBACK" if exc_type else "COMMIT")
        finally:
            self.exam.lock.release()
        return False
