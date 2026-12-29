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
import shutil
import sqlite3
import statistics
import tempfile
import threading
import time
import zipfile
import zlib
from xml.etree import ElementTree

POINT_LEVELS = (1, 2, 4)
THEMES = ("A", "B", "C", "E", "F", "G", "H", "I", "J")
LOGOS = ("", "A", "C", "D", "E", "G", "H", "O", "R")      # the product logo in the header; "" = none (the default)
CSV_HEADER = ["section", "points", "question", "option_a", "option_b", "option_c", "option_d", "correct"]
VERSION = "1.5.0"   # shown on every screen; describe each change in CHANGELOG.md
CSV_OPTIONAL = ["image", "outcome", "explanation", "practice", "image_a", "image_b", "image_c", "image_d", "explanation_image"]
# where a question can carry a picture: CSV column -> database column (the question itself, each option, the explanation)
PICTURES = {"image": "image", "image_a": "image_a", "image_b": "image_b", "image_c": "image_c", "image_d": "image_d", "explanation_image": "image_x"}
PIC_COLS = list(PICTURES.values())
OPTION_PICS = ["image_a", "image_b", "image_c", "image_d"]
PIC_SLOTS = {"q": "image", "a": "image_a", "b": "image_b", "c": "image_c", "d": "image_d", "x": "image_x"}
ANY_PIC = "? IN (q.image, q.image_a, q.image_b, q.image_c, q.image_d, q.image_x)"
RELEASE_LEVELS = ("none", "summary", "review")
EVENT_TYPES = ("left_window", "returned", "fullscreen_exit", "copy", "paste")
NAV_RULES = ("free", "section", "forward")   # move anywhere / free inside a section, sections one-way / never go back
PAUSED_MESSAGE = "The exam is paused by the invigilator. Your answers are saved and the timer is stopped."
STUCK_AFTER = 240           # seconds on one question before live monitoring marks a student as stuck
DISCONNECTED_AFTER = 20     # seconds without a check-in from the exam page before a student shows as disconnected
IMAGE_TYPES = {b"\x89PNG\r\n\x1a\n": "image/png", b"\xff\xd8\xff": "image/jpeg", b"GIF87a": "image/gif", b"GIF89a": "image/gif"}
MAX_IMAGE = 2 * 1024 * 1024
MAX_ZIP_UNPACKED = 60 * 1024 * 1024
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # no 0/O or 1/I, so codes are easy to copy by hand
FORMULA_IMAGE = "__formula__"
DEFAULT_INSTRUCTIONS = """This is a mock of the exit exam. Treat it like the real one.
You will see one question at a time. You can move back and forward and change your answers until you submit.
The timer starts when you press Start and does not pause.
Every question has four options and exactly one correct answer. There is no penalty for a wrong answer, so answer every question.
Use only the on-screen calculator and the formula sheet. Phones, notes and other websites are not allowed.
Stay in this window until you submit. Leaving the exam window is reported to the invigilator."""
OWNER = "admin"                                   # the main host account
HOST_NAME_RE = re.compile(r"[a-z0-9][a-z0-9._-]{2,19}\Z")
SIGNIN_CODE_RE = re.compile(r"[A-Z0-9]{4,12}\Z")
STUDENT_ID_RE = re.compile(r"[0-9]{5,12}\Z")     # \Z, not $: $ would also accept an ID followed by a line break
MAX_QUESTIONS = 2000
_rng = secrets.SystemRandom()

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','open','closed')),
  duration_min INTEGER NOT NULL, pass_mark INTEGER NOT NULL, theme TEXT NOT NULL, blueprint TEXT NOT NULL,
  shuffle INTEGER NOT NULL DEFAULT 1, instructions TEXT NOT NULL DEFAULT '', formula_text TEXT NOT NULL DEFAULT '',
  release TEXT NOT NULL DEFAULT 'none' CHECK (release IN ('none','summary','review')), practice_open INTEGER NOT NULL DEFAULT 0,
  same_set INTEGER NOT NULL DEFAULT 1, shuffle_order INTEGER NOT NULL DEFAULT 1, fixed_draw TEXT NOT NULL DEFAULT '',
  instant_results INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id),
  section TEXT NOT NULL, points INTEGER NOT NULL CHECK (points IN (1,2,4)), text TEXT NOT NULL,
  a TEXT NOT NULL, b TEXT NOT NULL, c TEXT NOT NULL, d TEXT NOT NULL,
  correct INTEGER NOT NULL CHECK (correct BETWEEN 0 AND 3),
  image TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT '', explanation TEXT NOT NULL DEFAULT '', practice INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id), name TEXT NOT NULL,
  mime TEXT NOT NULL, data BLOB NOT NULL, UNIQUE (session_id, name));
CREATE TABLE IF NOT EXISTS roster (
  session_id INTEGER NOT NULL REFERENCES sessions(id), student_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (session_id, student_id));
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id),
  student_id TEXT NOT NULL, started_at REAL NOT NULL, deadline REAL NOT NULL, submitted_at REAL,
  status TEXT NOT NULL CHECK (status IN ('active','submitted')), pos INTEGER NOT NULL DEFAULT 0,
  q_started_at REAL NOT NULL, token_hash TEXT NOT NULL, resume_ok INTEGER NOT NULL DEFAULT 0,
  result_code TEXT NOT NULL DEFAULT '', extra_seconds INTEGER NOT NULL DEFAULT 0, UNIQUE (session_id, student_id));
CREATE TABLE IF NOT EXISTS attempt_questions (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id), pos INTEGER NOT NULL,
  question_id INTEGER NOT NULL REFERENCES questions(id), perm TEXT NOT NULL DEFAULT '0123', seconds REAL NOT NULL DEFAULT 0, PRIMARY KEY (attempt_id, pos));
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, attempt_id INTEGER NOT NULL REFERENCES attempts(id), at REAL NOT NULL, type TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS practice_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, student_id TEXT NOT NULL, at REAL NOT NULL, section TEXT NOT NULL, outcome TEXT NOT NULL,
  points INTEGER NOT NULL, is_correct INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS practice_by_student ON practice_answers (student_id);
CREATE INDEX IF NOT EXISTS events_by_attempt ON events (attempt_id);
CREATE TABLE IF NOT EXISTS answers (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id), pos INTEGER NOT NULL, choice INTEGER NOT NULL CHECK (choice BETWEEN 0 AND 3),
  is_correct INTEGER NOT NULL, points_awarded INTEGER NOT NULL, answered_at REAL NOT NULL, seconds REAL NOT NULL,
  PRIMARY KEY (attempt_id, pos));
CREATE TABLE IF NOT EXISTS host_sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at REAL NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);

-- While a student is still writing they may change their own answers. The moment an attempt is submitted it
-- becomes a permanent record: nothing here can be edited or removed, even by code inside the app.
CREATE TRIGGER IF NOT EXISTS answers_frozen_update BEFORE UPDATE ON answers
  WHEN (SELECT status FROM attempts WHERE id = OLD.attempt_id) <> 'active' OR NEW.attempt_id <> OLD.attempt_id OR NEW.pos <> OLD.pos
  BEGIN SELECT RAISE(ABORT, 'answers are read-only'); END;
CREATE TRIGGER IF NOT EXISTS answers_frozen_delete BEFORE DELETE ON answers
  WHEN (SELECT status FROM attempts WHERE id = OLD.attempt_id) <> 'active'
  BEGIN SELECT RAISE(ABORT, 'answers are read-only'); END;
-- which questions a student got, and in which order, never changes; only the time spent on each is added up while they write
CREATE TRIGGER IF NOT EXISTS aq_frozen_update BEFORE UPDATE ON attempt_questions
  WHEN (SELECT status FROM attempts WHERE id = OLD.attempt_id) <> 'active' OR NEW.attempt_id <> OLD.attempt_id OR NEW.pos <> OLD.pos
       OR NEW.question_id <> OLD.question_id OR NEW.perm <> OLD.perm
  BEGIN SELECT RAISE(ABORT, 'attempt questions are read-only'); END;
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
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are read-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events are read-only'); END;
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


DUMMY_HASH = hash_password("not a real password")


def verify_password(password, stored):
    try:
        _, salt_hex, digest_hex = stored.split("$")
        salt = bytes.fromhex(salt_hex)
    except (ValueError, AttributeError):
        return False
    candidate = hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32).hex()
    return hmac.compare_digest(candidate, digest_hex)


def _decode_csv(data):
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ExamError("Save the file as CSV UTF-8 and upload it again.")


def _yes(value):
    return value.strip().lower() in ("yes", "y", "true", "1", "practice")


def parse_bank_csv(text, image_names=None):
    """Validate an uploaded question bank. Returns (questions, errors).

    The eight required columns come first. Optional columns: image, outcome, explanation, practice,
    image_a to image_d (a picture for an option) and explanation_image.
    `image_names` is the set of picture file names that came with the file (lower case), or None for a plain CSV.
    """
    text = text.lstrip("\ufeff")
    try:
        rows = [r for r in csv.reader(io.StringIO(text, newline="")) if any(c.strip() for c in r)]
    except csv.Error as exc:
        return [], ["The file is not valid CSV: %s" % exc]
    if not rows:
        return [], ["The file is empty."]
    errors, questions = [], []
    header = [h.strip().lower() for h in rows[0]]
    while header and not header[-1]:
        header.pop()
    extra = header[8:]
    if header[:8] != CSV_HEADER or any(c not in CSV_OPTIONAL for c in extra) or len(set(extra)) != len(extra):
        return [], ["Row 1: the header row must start with: " + ",".join(CSV_HEADER) + " and may then have any of: " + ", ".join(CSV_OPTIONAL) + "."]
    for n, row in enumerate(rows[1:], start=2):
        cells = [c.strip() for c in row]
        while len(cells) > 8 and len(cells) > len(header) and not cells[-1]:
            cells.pop()
        if len(cells) < 8 or len(cells) > len(header):
            errors.append("Row %d: expected %d columns, found %d." % (n, len(header), len(cells)))
            continue
        cells += [""] * (len(header) - len(cells))
        section, points, text_, a, b, c, d, correct = cells[:8]
        opt = dict(zip(extra, cells[8:]))
        pics = {col: os.path.basename(opt.get(name, "")).lower() for name, col in PICTURES.items()}
        named = [v for v in pics.values() if v]
        opts_ok = all(text or pics[col] for text, col in zip((a, b, c, d), OPTION_PICS))     # an option may be only a picture
        if not section or len(section) > 60:
            errors.append("Row %d: section is empty or longer than 60 characters." % n)
        elif points not in ("1", "2", "4"):
            errors.append("Row %d: points must be 1, 2 or 4." % n)
        elif not text_ or not opts_ok:
            errors.append("Row %d: the question and all four options are required." % n)
        elif correct.upper() not in ("A", "B", "C", "D"):
            errors.append("Row %d: correct must be A, B, C or D." % n)
        elif len(text_) > 2000 or any(len(x) > 500 for x in (a, b, c, d)) or len(opt.get("explanation", "")) > 2000 or len(opt.get("outcome", "")) > 80:
            errors.append("Row %d: text is too long." % n)
        elif named and image_names is None:
            errors.append("Row %d: this question names a picture (%s). Put the CSV and the pictures in one ZIP file and upload the ZIP." % (n, named[0]))
        elif any(v not in image_names for v in named):
            errors.append("Row %d: the picture %s is not in the ZIP file." % (n, next(v for v in named if v not in image_names)))
        else:
            questions.append({"section": section, "points": int(points), "text": text_, "options": [a, b, c, d], "correct": "ABCD".index(correct.upper()),
                              **pics, "outcome": opt.get("outcome", ""), "explanation": opt.get("explanation", ""),
                              "practice": int(_yes(opt.get("practice", "")))})
    if len(questions) > MAX_QUESTIONS:
        errors.append("A bank can hold at most %d questions." % MAX_QUESTIONS)
    if not questions and not errors:
        errors.append("The file has a header but no questions.")
    return questions, errors


def image_type(data):
    """The MIME type of a picture, judged by its first bytes and never by its file name."""
    for magic, mime in IMAGE_TYPES.items():
        if data.startswith(magic):
            return mime
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


class XlsxError(Exception):
    pass


_X = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_XR = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def _xlsx_xml(zf, name, limit=MAX_ZIP_UNPACKED):
    try:
        info = zf.getinfo(name)
    except KeyError:
        raise XlsxError("The Excel file is damaged or is not an .xlsx workbook.")
    if info.file_size > limit:
        raise XlsxError("The Excel file is too large.")
    blob = zf.read(info)
    if b"<!DOCTYPE" in blob or b"<!ENTITY" in blob:          # a real workbook never has these; they are how XML attacks start
        raise XlsxError("The Excel file is damaged or is not an .xlsx workbook.")
    try:
        return ElementTree.fromstring(blob)
    except ElementTree.ParseError:
        raise XlsxError("The Excel file is damaged or is not an .xlsx workbook.")


def xlsx_to_csv(data):
    """The first worksheet of an Excel (.xlsx) workbook as CSV text. Only cell values are read: no formulas are
    run, no macros, no links. Raises XlsxError with a message for the host."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise XlsxError("The Excel file is damaged.")
    if sum(i.file_size for i in zf.infolist()) > MAX_ZIP_UNPACKED:
        raise XlsxError("The Excel file is too large.")
    names = set(zf.namelist())
    book = _xlsx_xml(zf, "xl/workbook.xml")
    sheet = book.find("%ssheets/%ssheet" % (_X, _X))
    path = "xl/worksheets/sheet1.xml"
    if sheet is not None and "xl/_rels/workbook.xml.rels" in names:
        for rel in _xlsx_xml(zf, "xl/_rels/workbook.xml.rels"):
            if rel.get("Id") == sheet.get(_XR + "id"):
                target = rel.get("Target", "").lstrip("/")
                path = target if target.startswith("xl/") else "xl/" + target
    path = os.path.normpath(path).replace(os.sep, "/")
    if not path.startswith("xl/"):
        raise XlsxError("The Excel file is damaged or is not an .xlsx workbook.")
    shared = []
    if "xl/sharedStrings.xml" in names:
        for si in _xlsx_xml(zf, "xl/sharedStrings.xml"):
            # the text sits in <t> directly, or in <r><t> runs when part of the cell is bold; <rPh> is a reading aid, not text
            shared.append("".join(t.text or "" for part in si if part.tag in (_X + "t", _X + "r")
                                  for t in ([part] if part.tag == _X + "t" else part.iter(_X + "t"))))
    rows = []
    for row in _xlsx_xml(zf, path).iter(_X + "row"):
        cells = {}
        for n, c in enumerate(row.iter(_X + "c")):
            ref = c.get("r", "")
            col = 0
            for ch in ref:
                if ch.isalpha():
                    col = col * 26 + (ord(ch.upper()) - 64)
            col = col - 1 if col else n
            if col >= 40:
                continue
            kind, v = c.get("t", "n"), c.find(_X + "v")
            if kind == "inlineStr":
                value = "".join(t.text or "" for t in c.iter(_X + "t"))
            elif v is None or v.text is None:
                value = ""
            elif kind == "s":
                try:
                    value = shared[int(v.text)]
                except (ValueError, IndexError):
                    raise XlsxError("The Excel file is damaged.")
            elif kind == "b":
                value = "yes" if v.text == "1" else "no"
            elif kind == "n":
                value = v.text
                try:                                             # Excel stores 2 as "2" but sometimes as "2.0" or "2E0"
                    f = float(value)
                    if f == int(f) and abs(f) < 1e15:
                        value = str(int(f))
                except (ValueError, OverflowError):
                    pass
            else:
                value = v.text
            cells[col] = value.replace("_x000D_", "").strip()
        if any(cells.values()):
            rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
        if len(rows) > MAX_QUESTIONS + 500:
            raise XlsxError("The Excel sheet has too many rows.")
    out = io.StringIO()
    csv.writer(out).writerows(rows)
    return out.getvalue()


def _is_xlsx(zf):
    names = set(zf.namelist())
    return "[Content_Types].xml" in names and "xl/workbook.xml" in names


def read_bank_upload(data):
    """Accepts a CSV file, an Excel (.xlsx) workbook, or a ZIP holding one CSV or Excel file plus pictures.
    Returns (questions, images, errors)."""
    try:
        return _read_bank_upload(data)
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError):      # damaged inside, locked with a password, or packed in an unusual way
        return [], {}, ["The file is damaged or locked with a password. Open it, save it again without a password, and upload it again."]


def _read_bank_upload(data):
    if not data.startswith(b"PK\x03\x04"):
        if data.startswith(b"\xd0\xcf\x11\xe0"):
            return [], {}, ["This is an old Excel file (.xls) or a workbook locked with a password. In Excel remove the password if there is one, then choose Save As and pick Excel Workbook (.xlsx) or CSV."]
        questions, errors = parse_bank_csv(_decode_csv(data))
        return questions, {}, errors
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        infos = [i for i in zf.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX/") and not os.path.basename(i.filename).startswith(".")]
    except zipfile.BadZipFile:
        return [], {}, ["The ZIP file is damaged."]
    if len(infos) > 2500 or sum(i.file_size for i in infos) > MAX_ZIP_UNPACKED:
        return [], {}, ["The ZIP file holds too much. Keep it under 60 MB unpacked."]
    try:
        if _is_xlsx(zf):                                         # an Excel workbook on its own: questions without pictures
            questions, errors = parse_bank_csv(xlsx_to_csv(data))
            return questions, {}, [e.replace("Put the CSV and the pictures in one ZIP file", "Put the Excel file and the pictures in one ZIP file") for e in errors]
        sheets = [i for i in infos if i.filename.lower().endswith((".csv", ".xlsx")) and not os.path.basename(i.filename).startswith("~$")]
        if len(sheets) != 1:
            return [], {}, ["The ZIP file must hold exactly one CSV or Excel file with the questions; this one holds %d." % len(sheets)]
        csvs = sheets
        pictures = {os.path.basename(i.filename).lower(): i for i in infos if i is not csvs[0]}
        table = xlsx_to_csv(zf.read(csvs[0])) if csvs[0].filename.lower().endswith(".xlsx") else _decode_csv(zf.read(csvs[0]))
    except XlsxError as exc:
        return [], {}, [str(exc)]
    questions, errors = parse_bank_csv(table, set(pictures))
    images = {}
    for name in sorted({q[col] for q in questions for col in PIC_COLS if q[col]}):
        info = pictures[name]
        if info.file_size > MAX_IMAGE:
            errors.append("The picture %s is larger than 2 MB." % name)
            continue
        blob = zf.read(info)
        mime = image_type(blob)
        if not mime:
            errors.append("The picture %s is not a PNG, JPEG, GIF or WebP image." % name)
        else:
            images[name] = (mime, blob)
    return questions, images, errors


def parse_roster_csv(text):
    """A roster is a CSV with the columns student_id,name and optionally code. Returns (rows, errors)."""
    try:
        rows = [[c.strip() for c in r] for r in csv.reader(io.StringIO(text.lstrip("\ufeff"), newline="")) if any(c.strip() for c in r)]
    except csv.Error as exc:
        return [], ["The file is not valid CSV: %s" % exc]
    head = [h.lower() for h in rows[0][:3]] if rows else []
    if head[:2] != ["student_id", "name"] or (len(head) > 2 and head[2] not in ("code", "")):
        return [], ["Row 1: the header row must be: student_id,name (and optionally a third column: code)"]
    out, errors, seen = [], [], set()
    for n, row in enumerate(rows[1:], start=2):
        sid, name, code = (row + ["", ""])[:3]
        code = code.upper().replace(" ", "")
        if not STUDENT_ID_RE.match(sid):
            errors.append("Row %d: the student ID must be 5 to 12 digits." % n)
        elif sid in seen:
            errors.append("Row %d: student ID %s appears twice." % (n, sid))
        elif len(name) > 80:
            errors.append("Row %d: the name is too long." % n)
        elif code and not SIGNIN_CODE_RE.match(code):
            errors.append("Row %d: a sign-in code is 4 to 12 letters and digits." % n)
        else:
            seen.add(sid)
            out.append((sid, name, code))
    if len(out) > 5000:
        errors.append("A roster can hold at most 5000 students.")
    return out, errors


def _csv_safe(value):
    """Stop spreadsheet programs from treating a cell as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


class Exam:
    def __init__(self, data_dir, backup_dir=None):
        self.backup_dir = backup_dir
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
        self.started = time.time()
        self._offset = 0.0
        saved = self.db.execute("SELECT value FROM meta WHERE key='clock_offset'").fetchone()
        try:
            self._offset = float(saved["value"]) if saved else 0.0
        except ValueError:
            pass
        self._migrate()
        self.cohorts = {}       # session id -> class averages of a closed session, which can no longer change
        self.presence = {}
        self.acting = threading.local()      # attempt id -> {"seen": time, "away": bool}; live monitoring only, never stored
        try:
            os.chmod(os.path.join(self.data_dir, "exam.sqlite3"), 0o600)
        except OSError:
            pass
        with self.lock:
            if not self.db.execute("SELECT 1 FROM sessions").fetchone():
                self._new_session_row("Mock Exit Exam", 120, 60, "A", [])
            if not self.get_meta("secret"):
                self.set_meta("secret", secrets.token_hex(32))

    # ---------- small helpers ----------
    def _tx(self):
        return _Tx(self)

    def audit(self, actor, action, detail=""):
        if actor == "host":      # which host account did it; set for each request by the server
            actor = getattr(self.acting, "name", None) or "host"
        self.db.execute("INSERT INTO audit (at, actor, action, detail) VALUES (?,?,?,?)", (self.clock(), actor, action, str(detail)[:500]))

    # ---------- the clock ----------
    # A Raspberry Pi has no battery clock. Without the internet it wakes up with the time of its last shutdown,
    # so the host can correct it from their own computer. The correction is kept as an offset: the system clock is
    # never touched, and it cannot be changed while an exam is open, so no timer can jump.
    def clock(self):
        return time.time() + self._offset

    def set_clock(self, now):
        if isinstance(now, bool) or not isinstance(now, (int, float)) or not 1577836800 <= now <= 4102444800:      # 2020 to 2100
            raise ExamError("That date and time is not valid.")
        with self._tx():
            if self.session()["status"] == "open":
                raise ExamError("The date and time cannot be changed while the exam is open. Close the exam first, or change it before you open the next one.", 409)
            delta = float(now) - self.clock()
            self._offset += delta
            self.set_meta("clock_offset", repr(self._offset))
            self.db.execute("UPDATE host_sessions SET expires_at = expires_at + ?", (delta,))      # nobody is signed out by the change
            self.audit("host", "clock_set", "moved by %+d seconds" % round(delta))
            return {"ok": True, "now": self.clock(), "moved": round(delta)}

    def health(self):
        """What the host needs to know about the machine before an exam day."""
        with self.lock:
            sess = self.session()
            count = lambda sql: self.db.execute(sql).fetchone()[0]
            try:
                integrity = self.db.execute("PRAGMA quick_check").fetchone()[0]
            except sqlite3.Error as exc:
                integrity = str(exc)
            db_bytes = sum(os.path.getsize(os.path.join(self.data_dir, f)) for f in os.listdir(self.data_dir) if f.startswith("exam.sqlite3"))
            out = {"version": VERSION, "now": self.clock(), "clock_offset": round(self._offset), "timezone": time.strftime("%Z"), "utc_offset_min": -(time.altzone if time.localtime().tm_isdst > 0 else time.timezone) // 60,
                   "uptime_seconds": int(time.time() - self.started), "session_status": sess["status"],
                   "database": {"ok": integrity == "ok", "message": integrity, "bytes": db_bytes},
                   "counts": {"sessions": count("SELECT COUNT(*) FROM sessions"), "attempts": count("SELECT COUNT(*) FROM attempts"), "questions": count("SELECT COUNT(*) FROM questions"),
                              "picture_bytes": count("SELECT COALESCE(SUM(LENGTH(data)),0) FROM images")},
                   "backup": self.backup_status()}
        usage = shutil.disk_usage(self.data_dir)
        out["disk"] = {"free_bytes": usage.free, "total_bytes": usage.total}
        try:
            out["load"] = round(os.getloadavg()[0], 2)
            out["cpus"] = os.cpu_count() or 1
        except (OSError, AttributeError):
            out["load"] = None
        out["temperature_c"] = out["memory_free_bytes"] = None
        try:
            with open("/sys/class/thermal/thermal_zone0/temp") as fh:
                out["temperature_c"] = round(int(fh.read().strip()) / 1000.0, 1)
        except (OSError, ValueError):
            pass
        try:
            with open("/proc/meminfo") as fh:
                for line in fh:
                    if line.startswith("MemAvailable:"):
                        out["memory_free_bytes"] = int(line.split()[1]) * 1024
        except (OSError, ValueError, IndexError):
            pass
        return out

    def get_meta(self, key):
        with self.lock:      # one connection serves every thread, so every read takes the lock too
            row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def set_meta(self, key, value):
        self.db.execute("INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))

    def _new_session_row(self, name, duration, pass_mark, theme, blueprint, shuffle=1, instructions=DEFAULT_INSTRUCTIONS, formula_text="", practice_open=0, same_set=1, shuffle_order=1):
        cur = self.db.execute("INSERT INTO sessions (name, created_at, status, duration_min, pass_mark, theme, blueprint, shuffle, instructions, formula_text, practice_open, same_set, shuffle_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                              (name, self.clock(), "draft", duration, pass_mark, theme, json.dumps(blueprint), shuffle, instructions, formula_text, practice_open, same_set, shuffle_order))
        return cur.lastrowid

    def _session_by_id(self, session_id):
        row = self.db.execute("SELECT * FROM sessions WHERE id=?", (session_id,)).fetchone() if session_id is not None else self.session()
        if not row:
            raise ExamError("Session not found.", 404)
        return row

    def session(self):
        return self.db.execute("SELECT * FROM sessions ORDER BY id DESC LIMIT 1").fetchone()

    def _availability(self, session_id):
        out = {}
        for row in self.db.execute("SELECT section, points, COUNT(*) n FROM questions WHERE session_id=? AND practice=0 GROUP BY section, points ORDER BY MIN(id)", (session_id,)):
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

    def host_login(self, password, username=None):
        """The main account is "admin" (its password is set on the Pi itself). The owner can add more host accounts."""
        username = (username or OWNER).strip().lower() if isinstance(username, str) or username is None else None
        stored = None
        if username == OWNER:
            stored = self.get_meta("host_password")
        elif username and HOST_NAME_RE.match(username):
            with self.lock:
                row = self.db.execute("SELECT pw_hash FROM hosts WHERE username=?", (username,)).fetchone()
            stored = row["pw_hash"] if row else None
        ok = bool(stored) and isinstance(password, str) and len(password) <= 200 and verify_password(password, stored)
        if not stored and isinstance(password, str) and len(password) <= 200:
            verify_password(password, DUMMY_HASH)      # same work for an unknown name, so timing does not reveal which names exist
        if not ok:
            with self._tx():
                self.audit(str(username)[:40] if username else "host", "login_failed")
            return None
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        with self._tx():
            self.db.execute("DELETE FROM host_sessions WHERE expires_at < ?", (self.clock(),))
            self.db.execute("INSERT INTO host_sessions (token_hash, csrf, expires_at, who) VALUES (?,?,?,?)", (_hash_token(token), csrf, self.clock() + 8 * 3600, username))
            self.audit(username, "login_ok")
        return token, csrf

    def host_check(self, token):
        """Returns the CSRF token for a valid host session, otherwise None."""
        who = self.host_who(token)
        return who[1] if who else None

    def host_who(self, token):
        """(username, csrf) for a valid host session, otherwise None."""
        if not token:
            return None
        with self.lock:
            row = self.db.execute("SELECT csrf, expires_at, who FROM host_sessions WHERE token_hash=?", (_hash_token(token),)).fetchone()
        return (row["who"], row["csrf"]) if row and row["expires_at"] > self.clock() else None

    def host_accounts(self):
        with self.lock:
            rows = self.db.execute("SELECT username, created_at FROM hosts ORDER BY username").fetchall()
            last = {r["actor"]: r["at"] for r in self.db.execute("SELECT actor, MAX(at) at FROM audit WHERE action='login_ok' GROUP BY actor")}
        return [{"username": OWNER, "owner": True, "created_at": None, "last_login": last.get(OWNER)}] + \
               [{"username": r["username"], "owner": False, "created_at": r["created_at"], "last_login": last.get(r["username"])} for r in rows]

    def host_account_save(self, username, password):
        """Add a host account, or give an existing one a new password. Only the owner may call this."""
        username = username.strip().lower() if isinstance(username, str) else ""
        if not HOST_NAME_RE.match(username) or username == OWNER:
            raise ExamError("A username is 3 to 20 letters, digits, dots, dashes or underscores, and cannot be \"admin\".")
        if not isinstance(password, str) or not 10 <= len(password) <= 200:
            raise ExamError("The password must be at least 10 characters long.")
        with self._tx():
            exists = self.db.execute("SELECT 1 FROM hosts WHERE username=?", (username,)).fetchone()
            if not exists and self.db.execute("SELECT COUNT(*) n FROM hosts").fetchone()["n"] >= 30:
                raise ExamError("There can be at most 30 host accounts.")
            self.db.execute("INSERT INTO hosts (username, pw_hash, created_at) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET pw_hash=excluded.pw_hash", (username, hash_password(password), self.clock()))
            self.db.execute("DELETE FROM host_sessions WHERE who=?", (username,))
            self.audit("host", "account_password_set" if exists else "account_added", username)
        return {"ok": True, "created": not exists}

    def host_account_remove(self, username):
        with self._tx():
            if not self.db.execute("SELECT 1 FROM hosts WHERE username=?", (username if isinstance(username, str) else "",)).fetchone():
                raise ExamError("Account not found.", 404)
            self.db.execute("DELETE FROM hosts WHERE username=?", (username,))
            self.db.execute("DELETE FROM host_sessions WHERE who=?", (username,))
            self.audit("host", "account_removed", username)

    def host_own_password(self, username, new):
        """A host changes their own password. The owner's goes through set_password."""
        if username == OWNER:
            return self.set_password(new)
        if not isinstance(new, str) or not 10 <= len(new) <= 200:
            raise ExamError("The password must be at least 10 characters long.")
        with self._tx():
            self.db.execute("UPDATE hosts SET pw_hash=? WHERE username=?", (hash_password(new), username))
            self.db.execute("DELETE FROM host_sessions WHERE who=?", (username,))
            self.audit(username, "password_changed")

    def activity(self, limit=300):
        """What was done and by whom, newest first: host actions and student sign-in events."""
        with self.lock:
            return [{"at": r["at"], "actor": r["actor"], "action": r["action"], "detail": r["detail"]} for r in
                    self.db.execute("SELECT at, actor, action, detail FROM audit ORDER BY id DESC LIMIT ?", (max(1, min(int(limit), 1000)),))]

    def host_logout(self, token):
        with self._tx():
            self.db.execute("DELETE FROM host_sessions WHERE token_hash=?", (_hash_token(token or ""),))

    # ---------- host: bank, settings, lifecycle ----------
    def _require_draft(self, sess, what):
        if sess["status"] != "draft":
            raise ExamError("%s can only be changed before the exam is opened. Start a new session to change it." % what, 409)

    def replace_bank(self, data):
        """`data` is the uploaded file: a CSV, or a ZIP with one CSV and the pictures it names."""
        if isinstance(data, str):
            data = data.encode("utf-8")
        questions, images, errors = read_bank_upload(data)
        if errors:
            return {"ok": False, "errors": errors[:50], "count": len(questions)}
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            self.db.execute("DELETE FROM questions WHERE session_id=?", (sess["id"],))
            self.db.execute("DELETE FROM images WHERE session_id=? AND name<>?", (sess["id"], FORMULA_IMAGE))
            self.db.executemany("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct, outcome, explanation, practice, %s) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % ", ".join(PIC_COLS),
                                [(sess["id"], q["section"], q["points"], q["text"], *q["options"], q["correct"], q["outcome"], q["explanation"], q["practice"], *[q[c] for c in PIC_COLS]) for q in questions])
            self.db.executemany("INSERT INTO images (session_id, name, mime, data) VALUES (?,?,?,?)", [(sess["id"], n, m, d) for n, (m, d) in images.items()])
            # default blueprint: use every exam question; the host then lowers the counts to get a random draw
            avail = self._availability(sess["id"])
            self.db.execute("UPDATE sessions SET blueprint=? WHERE id=?", (json.dumps([{"section": s, "counts": [a[1], a[2], a[4]]} for s, a in avail.items()]), sess["id"]))
            practice = sum(q["practice"] for q in questions)
            self.audit("host", "bank_replaced", "%d questions" % len(questions))
        return {"ok": True, "errors": [], "count": len(questions) - practice, "practice": practice, "images": len(images)}

    @staticmethod
    def _need_options(q, has_picture):
        if not all(text or pic for text, pic in zip(q["options"], has_picture)):
            raise ExamError("Give all four options. An option needs text, a picture, or both.")

    def _clean_question(self, q):
        if not isinstance(q, dict):
            raise ExamError("Invalid question.")
        out = {}
        for key, limit, label in (("section", 60, "Section"), ("text", 2000, "Question"), ("outcome", 80, "Outcome"), ("explanation", 2000, "Explanation")):
            value = q.get(key, "")
            if not isinstance(value, str) or len(value.strip()) > limit:
                raise ExamError("%s is too long." % label)
            out[key] = value.strip()
        options = q.get("options")
        if not isinstance(options, list) or len(options) != 4 or not all(isinstance(o, str) and len(o.strip()) <= 500 for o in options):
            raise ExamError("Give all four options (up to 500 characters each).")
        out["options"] = [o.strip() for o in options]
        # an option may be left without text only when it is a picture; the editor says which ones it is about to send
        pictured = q.get("picture_options", [])
        if not isinstance(pictured, list) or len(pictured) > 4 or not all(isinstance(x, bool) for x in pictured):
            raise ExamError("Invalid question.")
        out["picture_options"] = (pictured + [False] * 4)[:4]
        if not out["section"] or not out["text"]:
            raise ExamError("The section and the question text are required.")
        if q.get("points") not in (1, 2, 4) or isinstance(q.get("points"), bool):
            raise ExamError("Points must be 1, 2 or 4.")
        if q.get("correct") not in (0, 1, 2, 3) or isinstance(q.get("correct"), bool):
            raise ExamError("Choose which option is correct.")
        if not isinstance(q.get("practice", False), bool):
            raise ExamError("Invalid question.")
        out.update(points=q["points"], correct=q["correct"], practice=int(q.get("practice", False)))
        return out

    def _fit_blueprint(self, sess):
        """After the bank changes, keep the chosen counts where possible and never ask for more than the bank holds."""
        sess = self._session_by_id(sess["id"])       # read it again: the caller may just have changed it
        fitted = [{"section": b["section"], "counts": [min(c, a) for c, a in zip(b["counts"], b["available"])]} for b in self._blueprint(sess)]
        self.db.execute("UPDATE sessions SET blueprint=? WHERE id=?", (json.dumps(fitted), sess["id"]))

    def bank_list(self):
        """Every question in the current bank, with answers, for the host's editor."""
        with self.lock:
            sess = self.session()
            return {"editable": sess["status"] == "draft", "questions": [
                {"id": r["id"], "section": r["section"], "points": r["points"], "text": r["text"], "options": [r["a"], r["b"], r["c"], r["d"]], "correct": r["correct"],
                 "outcome": r["outcome"], "explanation": r["explanation"], "practice": bool(r["practice"]), **self._pics(sess["id"], r)}
                for r in self.db.execute("SELECT * FROM questions WHERE session_id=? ORDER BY id", (sess["id"],))]}

    def save_question(self, question, question_id=None):
        """Add a question, or change one, from the host's editor. New questions are used fully by default."""
        q = self._clean_question(question)
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            values = (q["section"], q["points"], q["text"], *q["options"], q["correct"], q["outcome"], q["explanation"], q["practice"])
            if question_id is None:
                if self.db.execute("SELECT COUNT(*) n FROM questions WHERE session_id=?", (sess["id"],)).fetchone()["n"] >= MAX_QUESTIONS:
                    raise ExamError("A bank can hold at most %d questions." % MAX_QUESTIONS)
                self._need_options(q, q["picture_options"])
                before = {b["section"]: b for b in self._blueprint(sess)}
                question_id = self.db.execute("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct, outcome, explanation, practice) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", (sess["id"],) + values).lastrowid
                if not q["practice"]:
                    # a new exam question joins the exam only if that level was already using every question it had
                    old = before.get(q["section"])
                    k = POINT_LEVELS.index(q["points"])
                    bp = [{"section": b["section"], "counts": list(b["counts"])} for b in self._blueprint(sess)]
                    for b in bp:
                        if b["section"] == q["section"] and (old is None or old["counts"][k] == old["available"][k]):
                            b["counts"][k] += 1
                    self.db.execute("UPDATE sessions SET blueprint=? WHERE id=?", (json.dumps(bp), sess["id"]))
            else:
                row = self.db.execute("SELECT * FROM questions WHERE id=? AND session_id=?", (question_id, sess["id"])).fetchone()
                if not row:
                    raise ExamError("Question not found.", 404)
                self._need_options(q, [bool(row[c]) or new for c, new in zip(OPTION_PICS, q["picture_options"])])
                self.db.execute("UPDATE questions SET section=?, points=?, text=?, a=?, b=?, c=?, d=?, correct=?, outcome=?, explanation=?, practice=? WHERE id=?", values + (question_id,))
            self._fit_blueprint(sess)
            self.audit("host", "question_saved", str(question_id))
        return question_id

    def delete_question(self, question_id):
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            row = self.db.execute("SELECT * FROM questions WHERE id=? AND session_id=?", (question_id, sess["id"])).fetchone()
            if not row:
                raise ExamError("Question not found.", 404)
            self.db.execute("DELETE FROM questions WHERE id=?", (question_id,))
            for col in PIC_COLS:
                self._drop_unused_image(sess, row[col])
            self._fit_blueprint(sess)
            self.audit("host", "question_deleted", str(question_id))

    def _drop_unused_image(self, sess, name):
        if name and not self.db.execute("SELECT 1 FROM questions q WHERE session_id=? AND " + ANY_PIC, (sess["id"], name)).fetchone():
            self.db.execute("DELETE FROM images WHERE session_id=? AND name=?", (sess["id"], name))

    def set_question_image(self, question_id, data, slot="q"):
        """Attach a picture to one question: to the question itself (slot q), to an option (a to d) or to the
        explanation (x). Empty data removes the picture. Pictures are optional."""
        col = PIC_SLOTS.get(slot)
        if not col:
            raise ExamError("Not found.", 404)
        mime = image_type(data) if data else None
        if data and not mime:
            raise ExamError("The picture must be a PNG, JPEG, GIF or WebP image.")
        if len(data) > MAX_IMAGE:
            raise ExamError("The picture is larger than 2 MB.", 413)
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            row = self.db.execute("SELECT * FROM questions WHERE id=? AND session_id=?", (question_id, sess["id"])).fetchone()
            if not row:
                raise ExamError("Question not found.", 404)
            if not data and col in OPTION_PICS and not row["abcd"[OPTION_PICS.index(col)]]:
                raise ExamError("This option has no text, so it needs its picture. Type the option's text first.")
            self.db.execute("UPDATE questions SET %s='' WHERE id=?" % col, (question_id,))
            self._drop_unused_image(sess, row[col])
            if data:
                name = "q%d%s-%s.%s" % (question_id, "" if slot == "q" else slot, secrets.token_hex(4), mime.split("/")[1])
                self.db.execute("INSERT INTO images (session_id, name, mime, data) VALUES (?,?,?,?)", (sess["id"], name, mime, data))
                self.db.execute("UPDATE questions SET %s=? WHERE id=?" % col, (name, question_id))

    def bank_download(self):
        """The whole bank as a ZIP (questions.csv plus pictures) that can be uploaded again later."""
        with self.lock:
            sess = self.session()
            out = io.StringIO()
            w = csv.writer(out)
            w.writerow(CSV_HEADER + CSV_OPTIONAL)
            for r in self.db.execute("SELECT * FROM questions WHERE session_id=? ORDER BY id", (sess["id"],)):
                w.writerow([r["section"], r["points"], r["text"], r["a"], r["b"], r["c"], r["d"], "ABCD"[r["correct"]], r["image"], r["outcome"], r["explanation"], "yes" if r["practice"] else "",
                            r["image_a"], r["image_b"], r["image_c"], r["image_d"], r["image_x"]])
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("questions.csv", "\ufeff" + out.getvalue())
                for img in self.db.execute("SELECT name, data FROM images WHERE session_id=? AND name<>?", (sess["id"], FORMULA_IMAGE)):
                    zf.writestr(img["name"], bytes(img["data"]))
            return buf.getvalue()

    # ---------- question library: every question this Pi has ever held, with how it performed ----------
    @staticmethod
    def _qkey(r):
        """Two rows are the same question when the section, points, text, options and answer all match."""
        return hashlib.sha256(json.dumps([r["section"], r["points"], r["text"], r["a"], r["b"], r["c"], r["d"], r["correct"]]).encode()).hexdigest()[:24]

    def _library(self):
        stats = {r["question_id"]: r for r in self.db.execute(
            "SELECT aq.question_id, COUNT(*) seen, SUM(CASE WHEN a.is_correct=1 THEN 1 ELSE 0 END) ok "
            "FROM attempt_questions aq JOIN attempts t ON t.id=aq.attempt_id LEFT JOIN answers a ON a.attempt_id=aq.attempt_id AND a.pos=aq.pos "
            "WHERE t.status='submitted' GROUP BY aq.question_id")}
        sessions = {r["id"]: r for r in self.db.execute("SELECT id, name, created_at FROM sessions")}
        items = {}
        for r in self.db.execute("SELECT * FROM questions ORDER BY id"):
            item = items.setdefault(self._qkey(r), {"seen": 0, "ok": 0, "sessions": set(), "last_used": None})
            item["row"] = r                                       # the newest copy wins: it has the latest explanation and pictures
            st = stats.get(r["id"])
            if st:
                item["seen"] += st["seen"]
                item["ok"] += st["ok"] or 0
                item["sessions"].add(r["session_id"])
                item["last_used"] = max(item["last_used"] or 0, sessions[r["session_id"]]["created_at"])
        return items

    def library(self):
        with self.lock:
            sess = self.session()
            items = self._library()
            current = {self._qkey(r) for r in self.db.execute("SELECT * FROM questions WHERE session_id=?", (sess["id"],))}
            out = []
            for key, it in items.items():
                r = it["row"]
                out.append({"key": key, "section": r["section"], "points": r["points"], "text": r["text"], "options": [r["a"], r["b"], r["c"], r["d"]], "correct": r["correct"],
                            "outcome": r["outcome"], "practice": bool(r["practice"]), "pictures": sum(1 for c in PIC_COLS if r[c]),
                            "sessions": len(it["sessions"]), "answered_by": it["seen"], "percent": round(100.0 * it["ok"] / it["seen"], 1) if it["seen"] else None,
                            "last_used": it["last_used"], "in_bank": key in current})
            out.sort(key=lambda q: (q["section"].lower(), q["points"], q["text"].lower()))
            return {"editable": sess["status"] == "draft", "sessions": self.db.execute("SELECT COUNT(*) n FROM sessions").fetchone()["n"], "questions": out}

    def library_add(self, keys):
        """Copy questions from the library into the current bank. Questions already in the bank are skipped."""
        if not isinstance(keys, list) or not 1 <= len(keys) <= MAX_QUESTIONS or not all(isinstance(k, str) and re.fullmatch(r"[0-9a-f]{24}", k) for k in keys):
            raise ExamError("Choose the questions to add.")
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The question bank")
            items = self._library()
            current = {self._qkey(r) for r in self.db.execute("SELECT * FROM questions WHERE session_id=?", (sess["id"],))}
            have = self.db.execute("SELECT COUNT(*) n FROM questions WHERE session_id=?", (sess["id"],)).fetchone()["n"]
            added = 0
            for key in dict.fromkeys(keys):
                it = items.get(key)
                if not it or key in current:
                    continue
                if have + added >= MAX_QUESTIONS:
                    raise ExamError("A bank can hold at most %d questions." % MAX_QUESTIONS)
                r = it["row"]
                names = {}
                for col in PIC_COLS:                              # bring the pictures along, under a name that cannot clash
                    if r[col] and r[col] not in names:
                        img = self.db.execute("SELECT mime, data FROM images WHERE session_id=? AND name=?", (r["session_id"], r[col])).fetchone()
                        if img:
                            names[r[col]] = "lib%s-%s.%s" % (key[:8], secrets.token_hex(4), img["mime"].split("/")[1])
                            self.db.execute("INSERT INTO images (session_id, name, mime, data) VALUES (?,?,?,?)", (sess["id"], names[r[col]], img["mime"], img["data"]))
                self.db.execute("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct, outcome, explanation, practice, %s) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)" % ", ".join(PIC_COLS),
                                (sess["id"], r["section"], r["points"], r["text"], r["a"], r["b"], r["c"], r["d"], r["correct"], r["outcome"], r["explanation"], r["practice"],
                                 *[names.get(r[c], "") for c in PIC_COLS]))
                added += 1
            self._fit_blueprint(sess)
            if added:
                self.audit("host", "library_added", "%d questions" % added)
            return {"added": added, "skipped": len(set(keys)) - added}

    def replace_roster(self, data):
        """Upload the list of students allowed to sit the exam. A file with only the header row removes the list."""
        rows, errors = parse_roster_csv(_decode_csv(data))
        if errors:
            return {"ok": False, "errors": errors[:50], "count": len(rows)}
        with self._tx():
            sess = self.session()
            if sess["status"] == "closed":
                raise ExamError("This session is closed. Start a new session first.", 409)
            started = {r["student_id"] for r in self.db.execute("SELECT student_id FROM attempts WHERE session_id=?", (sess["id"],))}
            missing = sorted(started - {r[0] for r in rows})
            if rows and missing:
                return {"ok": False, "errors": ["These students have already started and must stay on the list: " + ", ".join(missing[:10])], "count": len(rows)}
            self.db.execute("DELETE FROM roster WHERE session_id=?", (sess["id"],))
            self.db.executemany("INSERT INTO roster (session_id, student_id, name, code) VALUES (?,?,?,?)", [(sess["id"], sid, name, code) for sid, name, code in rows])
            self.audit("host", "roster_replaced", "%d students" % len(rows))
        return {"ok": True, "errors": [], "count": len(rows)}

    def set_formula_image(self, data):
        """A picture of the formula sheet. Empty data removes it."""
        mime = image_type(data) if data else None
        if data and not mime:
            raise ExamError("The formula sheet picture must be a PNG, JPEG, GIF or WebP image.")
        with self._tx():
            sess = self.session()
            self._require_draft(sess, "The formula sheet")
            self.db.execute("DELETE FROM images WHERE session_id=? AND name=?", (sess["id"], FORMULA_IMAGE))
            if data:
                self.db.execute("INSERT INTO images (session_id, name, mime, data) VALUES (?,?,?,?)", (sess["id"], FORMULA_IMAGE, mime, data))
            self.audit("host", "formula_image", "set" if data else "removed")

    def roster_list(self):
        """The allowed students of the current session, for the host screen."""
        sess = self.session()
        return {"students": [{"student_id": r["student_id"], "name": r["name"], "code": r["code"]} for r in
                             self.db.execute("SELECT student_id, name, code FROM roster WHERE session_id=? ORDER BY student_id", (sess["id"],))]}

    def roster_codes(self, replace_all):
        """Give every listed student a personal sign-in code (only those without one, unless replace_all)."""
        with self._tx():
            sess = self.session()
            if sess["status"] == "closed":
                raise ExamError("This session is closed. Start a new session first.", 409)
            rows = self.db.execute("SELECT student_id, code FROM roster WHERE session_id=?", (sess["id"],)).fetchall()
            if not rows:
                raise ExamError("Add the allowed students first; codes are made for the students on the list.")
            n = 0
            for r in rows:
                if replace_all or not r["code"]:
                    self.db.execute("UPDATE roster SET code=? WHERE session_id=? AND student_id=?", ("".join(_rng.choice(CODE_ALPHABET) for _ in range(6)), sess["id"], r["student_id"]))
                    n += 1
            self.audit("host", "signin_codes_made", "%d students" % n)
        return {"ok": True, "made": n}

    def set_access_code(self, mode):
        """mode: 'new' makes a fresh exam code, 'off' removes it. It can be changed while the exam is open."""
        if mode not in ("new", "off"):
            raise ExamError("Invalid request.")
        with self._tx():
            sess = self.session()
            if sess["status"] == "closed":
                raise ExamError("This session is closed. Start a new session first.", 409)
            code = "" if mode == "off" else "".join(_rng.choice(CODE_ALPHABET) for _ in range(6))
            self.db.execute("UPDATE sessions SET access_code=? WHERE id=?", (code, sess["id"]))
            self.audit("host", "exam_code_removed" if mode == "off" else "exam_code_made")
        return {"ok": True, "access_code": code}

    def _check_codes(self, sess, student_id, exam_code, personal_code):
        """Raises when this session asks for a code the student did not give correctly. Both checks take constant time."""
        norm = lambda v: v.strip().upper().replace(" ", "")[:20] if isinstance(v, str) else ""
        if sess["access_code"] and not hmac.compare_digest(norm(exam_code).encode(), sess["access_code"].encode()):
            self.audit(student_id, "student_wrong_exam_code")
            raise ExamError("That exam code is not right. Use the code the invigilator shows.", 403)
        row = self.db.execute("SELECT code FROM roster WHERE session_id=? AND student_id=?", (sess["id"], student_id)).fetchone()
        if row and row["code"] and not hmac.compare_digest(norm(personal_code).encode(), row["code"].encode()):
            self.audit(student_id, "student_wrong_personal_code")
            raise ExamError("That personal sign-in code is not right. It is on the slip you were given.", 403)

    def student_check(self, student_id, exam_code=None, personal_code=None):
        """Checks an ID and its codes before the instructions are shown, without starting anything."""
        if not isinstance(student_id, str) or not STUDENT_ID_RE.match(student_id):
            raise ExamError("Enter your student ID using digits only.")
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open yet. Please wait for the host to start it." if sess["status"] == "draft" else "This exam has ended.", 403)
            roster = self._roster(sess["id"])
            if roster and student_id not in roster:
                self.audit(student_id, "student_not_on_roster")
                raise ExamError("This student ID is not on the list for this exam. Check the number, or ask the invigilator.", 403)
            self._check_codes(sess, student_id, exam_code, personal_code)
        return {"ok": True}

    def _roster(self, session_id):
        return {r["student_id"]: r["name"] for r in self.db.execute("SELECT student_id, name FROM roster WHERE session_id=?", (session_id,))}

    def _pics(self, session_id, r, explanation=True):
        """The picture ids of one question row, in the shape every screen uses."""
        out = {"image": self._image_id(session_id, r["image"]), "option_images": [self._image_id(session_id, r[c]) for c in OPTION_PICS]}
        if explanation:
            out["explanation_image"] = self._image_id(session_id, r["image_x"])
        return out

    def _image_id(self, session_id, name):
        if not name:
            return None
        row = self.db.execute("SELECT id FROM images WHERE session_id=? AND name=?", (session_id, name)).fetchone()
        return row["id"] if row else None

    def update_settings(self, data):
        if not isinstance(data, dict):
            raise ExamError("Invalid settings.")
        with self._tx():
            sess = self.session()
            if "theme" in data:
                if data["theme"] not in THEMES:
                    raise ExamError("Unknown theme.")
                self.db.execute("UPDATE sessions SET theme=? WHERE id=?", (data["theme"], sess["id"]))
            if "logo" in data:               # belongs to this Pi, not to one session
                if data["logo"] not in LOGOS:
                    raise ExamError("Unknown logo.")
                self.set_meta("logo", data["logo"])
            if "release" in data:
                if data["release"] not in RELEASE_LEVELS:
                    raise ExamError("Unknown results setting.")
                if data["release"] != "none" and sess["status"] != "closed":
                    raise ExamError("Results can be released once the exam is closed.", 409)
                self.db.execute("UPDATE sessions SET release=? WHERE id=?", (data["release"], sess["id"]))
            if "practice_open" in data:
                if not isinstance(data["practice_open"], bool):
                    raise ExamError("Invalid settings.")
                self.db.execute("UPDATE sessions SET practice_open=? WHERE id=?", (int(data["practice_open"]), sess["id"]))
            if "instant_results" in data:
                if not isinstance(data["instant_results"], bool):
                    raise ExamError("Invalid settings.")
                self.db.execute("UPDATE sessions SET instant_results=? WHERE id=?", (int(data["instant_results"]), sess["id"]))
            locked = [k for k in ("name", "duration_min", "pass_mark", "blueprint", "shuffle", "same_set", "shuffle_order", "instructions", "formula_text", "nav_rule", "fullscreen") if k in data]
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
            if "nav_rule" in data:
                if data["nav_rule"] not in NAV_RULES:
                    raise ExamError("Unknown navigation rule.")
                self.db.execute("UPDATE sessions SET nav_rule=? WHERE id=?", (data["nav_rule"], sess["id"]))
            for key in ("shuffle", "same_set", "shuffle_order", "fullscreen"):
                if key in data:
                    if not isinstance(data[key], bool):
                        raise ExamError("Invalid settings.")
                    self.db.execute("UPDATE sessions SET %s=? WHERE id=?" % key, (int(data[key]), sess["id"]))
            for key, limit, label in (("instructions", 4000, "The instructions"), ("formula_text", 20000, "The formula sheet")):
                if key in data:
                    if not isinstance(data[key], str) or len(data[key]) > limit:
                        raise ExamError("%s can be at most %d characters." % (label, limit))
                    self.db.execute("UPDATE sessions SET %s=? WHERE id=?" % key, (data[key].strip(), sess["id"]))
            if "blueprint" in data:
                avail = self._availability(sess["id"])
                clean = []
                if not isinstance(data["blueprint"], list):
                    raise ExamError("Invalid blueprint.")
                for item in data["blueprint"]:
                    if not isinstance(item, dict):
                        raise ExamError("Invalid blueprint.")
                    section, counts = item.get("section"), item.get("counts")
                    if not isinstance(section, str) or section not in avail or not isinstance(counts, list) or len(counts) != 3:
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
            empty = self.db.execute("SELECT text FROM questions WHERE session_id=? AND ((a='' AND image_a='') OR (b='' AND image_b='') OR (c='' AND image_c='') OR (d='' AND image_d=''))", (sess["id"],)).fetchone()
            if empty:
                raise ExamError("A question has an option with no text and no picture: \"%s\". Fix it in the question bank first." % empty["text"][:80])
            # one random pick per section and point level, made now and shared by every student
            self.db.execute("UPDATE sessions SET status='open', fixed_draw=? WHERE id=?", (json.dumps(self._draw(sess)), sess["id"]))
            self.audit("host", "exam_opened", sess["name"])

    def close_exam(self):
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open.", 409)
            if sess["paused_at"]:
                self._resume(sess)
            now = self.clock()
            for row in self.db.execute("SELECT * FROM attempts WHERE session_id=? AND status='active'", (sess["id"],)).fetchall():
                self._submit(row, min(now, row["deadline"]))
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
            new_id = self._new_session_row(name, old["duration_min"], old["pass_mark"], old["theme"], json.loads(old["blueprint"]),
                                           old["shuffle"], old["instructions"], old["formula_text"], old["practice_open"], old["same_set"], old["shuffle_order"])
            self.db.execute("UPDATE sessions SET instant_results=?, nav_rule=?, fullscreen=? WHERE id=?", (old["instant_results"], old["nav_rule"], old["fullscreen"], new_id))
            self.db.execute("INSERT INTO questions (session_id, section, points, text, a, b, c, d, correct, outcome, explanation, practice, %s) "
                            "SELECT ?, section, points, text, a, b, c, d, correct, outcome, explanation, practice, %s FROM questions WHERE session_id=? ORDER BY id" % ((", ".join(PIC_COLS),) * 2), (new_id, old["id"]))
            self.db.execute("INSERT INTO images (session_id, name, mime, data) SELECT ?, name, mime, data FROM images WHERE session_id=?", (new_id, old["id"]))
            self.db.execute("INSERT INTO roster (session_id, student_id, name, code) SELECT ?, student_id, name, code FROM roster WHERE session_id=?", (new_id, old["id"]))
            self.audit("host", "session_created", name)

    # ---------- random draw ----------
    def _draw(self, sess):
        """A random sample per section and point level. Returns one list of question ids per section."""
        picked = []
        for item in self._blueprint(sess):
            section_ids = []
            for count, level in zip(item["counts"], POINT_LEVELS):
                if count:
                    ids = [r["id"] for r in self.db.execute("SELECT id FROM questions WHERE session_id=? AND section=? AND points=? AND practice=0", (sess["id"], item["section"], level))]
                    if len(ids) < count:
                        raise ExamError("The question bank no longer matches the exam settings.", 500)
                    section_ids += _rng.sample(ids, count)
            _rng.shuffle(section_ids)
            if section_ids:
                picked.append(section_ids)
        return picked

    def _questions_for_student(self, sess):
        """The ordered question ids for one student, following the session's settings."""
        if sess["same_set"] and sess["fixed_draw"]:
            groups = json.loads(sess["fixed_draw"])       # the same questions for everyone
        else:
            groups = self._draw(sess)                      # a fresh pick (also used for previews before the exam opens)
        out = []
        for group in groups:
            group = list(group)
            if sess["shuffle_order"]:
                _rng.shuffle(group)                        # same questions, but each student meets them in a different order
            elif not sess["same_set"]:
                group.sort()
            out += group
        return out

    def preview(self):
        """A draw for the host's "View as student" mode. Nothing is stored and no answers are included."""
        with self.lock:
            sess = self.session()
            ids = self._questions_for_student(sess)
            if not ids:
                raise ExamError("Upload questions and choose how many to use first.")
            rows = {r["id"]: r for r in self.db.execute("SELECT * FROM questions WHERE session_id=?", (sess["id"],))}
            sections = [b["section"] for b in self._blueprint(sess) if sum(b["counts"])]
            return {"duration_seconds": sess["duration_min"] * 60, "sections": sections, "nav_rule": sess["nav_rule"],
                    "instructions": sess["instructions"], "formulas": self._formulas(sess),
                    "questions": [{"section": rows[i]["section"], "points": rows[i]["points"], "text": rows[i]["text"], **self._pics(sess["id"], rows[i], False),
                                   "options": [rows[i]["a"], rows[i]["b"], rows[i]["c"], rows[i]["d"]]} for i in ids]}

    def _formulas(self, sess):
        image = self._image_id(sess["id"], FORMULA_IMAGE)
        return {"text": sess["formula_text"], "image": image} if sess["formula_text"] or image else None

    def _migrate(self):
        """Bring a database made by an older version up to date."""
        def add(table, column, ddl):
            if column not in [r["name"] for r in self.db.execute("PRAGMA table_info(%s)" % table)]:
                self.db.execute("ALTER TABLE %s ADD COLUMN %s %s" % (table, column, ddl))
        add("sessions", "instant_results", "INTEGER NOT NULL DEFAULT 1")
        add("attempt_questions", "seconds", "REAL NOT NULL DEFAULT 0")
        for column in PIC_COLS[1:]:                                            # pictures for options and explanations
            add("questions", column, "TEXT NOT NULL DEFAULT ''")
        add("attempt_questions", "marked", "INTEGER NOT NULL DEFAULT 0")       # the student's own "come back to this" mark
        add("sessions", "paused_at", "REAL NOT NULL DEFAULT 0")                # when the host paused the exam for everyone; 0 = running
        add("sessions", "nav_rule", "TEXT NOT NULL DEFAULT 'free'")
        add("sessions", "fullscreen", "INTEGER NOT NULL DEFAULT 0")
        add("sessions", "access_code", "TEXT NOT NULL DEFAULT ''")              # the exam code the invigilator shows; '' = not used
        add("roster", "code", "TEXT NOT NULL DEFAULT ''")                       # a personal sign-in code for one student; '' = none
        add("host_sessions", "who", "TEXT NOT NULL DEFAULT 'admin'")
        self.db.execute("CREATE TABLE IF NOT EXISTS hosts (username TEXT PRIMARY KEY, pw_hash TEXT NOT NULL, created_at REAL NOT NULL)")
        for old in ("answers_no_update", "answers_no_delete", "aq_no_update"):     # replaced by the *_frozen_* triggers
            self.db.execute("DROP TRIGGER IF EXISTS %s" % old)

    # ---------- student flow ----------
    def public_info(self):
        with self.lock:
            sess = self.session()
            released = self.db.execute("SELECT 1 FROM sessions WHERE release<>'none' LIMIT 1").fetchone()
            return {"session": sess["name"], "status": sess["status"], "theme": sess["theme"], "logo": self.get_meta("logo") or "", "duration_min": sess["duration_min"],
                    "questions": sum(sum(b["counts"]) for b in self._blueprint(sess)), "instructions": sess["instructions"],
                    "practice": self._practice_available(sess), "results": bool(released), "version": VERSION,
                    "nav_rule": sess["nav_rule"], "fullscreen": bool(sess["fullscreen"]), "exam_code": bool(sess["access_code"]),
                    "personal_codes": bool(self.db.execute("SELECT 1 FROM roster WHERE session_id=? AND code<>'' LIMIT 1", (sess["id"],)).fetchone())}

    def student_login(self, student_id, exam_code=None, personal_code=None):
        if not isinstance(student_id, str) or not STUDENT_ID_RE.match(student_id):
            raise ExamError("Enter your student ID using digits only.")
        token = secrets.token_urlsafe(32)
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open yet. Please wait for the host to start it." if sess["status"] == "draft" else "This exam has ended.", 403)
            roster = self._roster(sess["id"])
            if roster and student_id not in roster:
                self.audit(student_id, "student_not_on_roster")
                raise ExamError("This student ID is not on the list for this exam. Check the number, or ask the invigilator.", 403)
            self._check_codes(sess, student_id, exam_code, personal_code)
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
                ids = self._questions_for_student(sess)
                now = self.clock()
                code = "".join(_rng.choice(CODE_ALPHABET) for _ in range(8))
                cur = self.db.execute("INSERT INTO attempts (session_id, student_id, started_at, deadline, status, pos, q_started_at, token_hash, result_code) VALUES (?,?,?,?,?,?,?,?,?)",
                                      (sess["id"], student_id, now, now + sess["duration_min"] * 60, "active", 0, now, _hash_token(token), code))
                order = list("0123")

                def perm():
                    if sess["shuffle"]:
                        _rng.shuffle(order)
                    return "".join(order)
                self.db.executemany("INSERT INTO attempt_questions (attempt_id, pos, question_id, perm) VALUES (?,?,?,?)", [(cur.lastrowid, i, q, perm()) for i, q in enumerate(ids)])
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

    def extra_time(self, attempt_id, minutes):
        """The host gives one student more time, for example after a computer failure."""
        if not isinstance(minutes, int) or isinstance(minutes, bool) or not 1 <= minutes <= 120:
            raise ExamError("Extra time must be 1 to 120 minutes.")
        with self._tx():
            sess = self.session()
            row = self.db.execute("SELECT * FROM attempts WHERE id=? AND session_id=?", (attempt_id, sess["id"])).fetchone()
            if not row:
                raise ExamError("Attempt not found.", 404)
            if self._finalize_if_expired(row)["status"] != "active" or sess["status"] != "open":
                raise ExamError("This attempt has already been submitted.", 409)
            if row["extra_seconds"] + minutes * 60 > 240 * 60:
                raise ExamError("One student can get at most 240 extra minutes in total.")
            self.db.execute("UPDATE attempts SET deadline=deadline+?, extra_seconds=extra_seconds+? WHERE id=?", (minutes * 60, minutes * 60, row["id"]))
            self.audit("host", "extra_time", "%s +%d min" % (row["student_id"], minutes))

    def student_event(self, token, kind):
        """The exam page reports things like the student leaving the exam window."""
        if kind not in EVENT_TYPES:
            raise ExamError("Unknown event.")
        with self._tx():
            row = self._attempt_by_token(token)
            if row["status"] != "active":
                return
            self._seen(row, {"left_window": True, "returned": False}.get(kind))
            if self.db.execute("SELECT COUNT(*) n FROM events WHERE attempt_id=?", (row["id"],)).fetchone()["n"] < 400:
                self.db.execute("INSERT INTO events (attempt_id, at, type) VALUES (?,?,?)", (row["id"], self.clock(), kind))

    def _now(self, session_id):
        """The exam clock: the real time, or the moment of the pause while the host has paused the exam."""
        paused = self.db.execute("SELECT paused_at FROM sessions WHERE id=?", (session_id,)).fetchone()["paused_at"]
        return paused or self.clock()

    def pause_exam(self):
        """Stop every student's timer, for example during a power or network fault. Answers stay saved."""
        with self._tx():
            sess = self.session()
            if sess["status"] != "open":
                raise ExamError("The exam is not open.", 409)
            if sess["paused_at"]:
                raise ExamError("The exam is already paused.", 409)
            now = self.clock()
            for row in self.db.execute("SELECT * FROM attempts WHERE session_id=? AND status='active'", (sess["id"],)).fetchall():
                self._finalize_if_expired(row)          # anyone whose time ran out before the pause is finished first
            self.db.execute("UPDATE sessions SET paused_at=? WHERE id=?", (now, sess["id"]))
            self.audit("host", "exam_paused", sess["name"])

    def _resume(self, sess):
        gap = max(0.0, self.clock() - sess["paused_at"])
        # everyone still writing gets back exactly the time the pause took, and the pause does not count as time on a question
        # (the start time moves too, so "time used" and the exam's length leave the pause out)
        self.db.execute("UPDATE attempts SET deadline=deadline+?, q_started_at=q_started_at+?, started_at=started_at+? WHERE session_id=? AND status='active'", (gap, gap, gap, sess["id"]))
        self.db.execute("UPDATE sessions SET paused_at=0 WHERE id=?", (sess["id"],))
        return gap

    def resume_exam(self):
        with self._tx():
            sess = self.session()
            if sess["status"] != "open" or not sess["paused_at"]:
                raise ExamError("The exam is not paused.", 409)
            gap = self._resume(sess)
            self.audit("host", "exam_resumed", "%s, paused for %d seconds" % (sess["name"], gap))
            return {"ok": True, "paused_seconds": int(gap)}

    def _finalize_if_expired(self, row):
        if row["status"] == "active" and self._now(row["session_id"]) >= row["deadline"]:
            row = self._submit(row, row["deadline"])
        return row

    def _leave_question(self, row, now):
        """Add the time since the student arrived on their current question to that question's total."""
        spent = max(0.0, min(now, row["deadline"]) - row["q_started_at"])
        if spent:
            self.db.execute("UPDATE attempt_questions SET seconds=seconds+? WHERE attempt_id=? AND pos=?", (spent, row["id"], row["pos"]))

    def _submit(self, row, at):
        """Close one attempt for good. After this the database refuses every change to it."""
        self._leave_question(row, at)
        self.db.execute("UPDATE answers SET seconds=(SELECT aq.seconds FROM attempt_questions aq WHERE aq.attempt_id=answers.attempt_id AND aq.pos=answers.pos) WHERE attempt_id=?", (row["id"],))
        self.db.execute("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=? AND status='active'", (at, row["id"]))
        self.presence.pop(row["id"], None)
        return self.db.execute("SELECT * FROM attempts WHERE id=?", (row["id"],)).fetchone()

    def _attempt_by_token(self, token):
        if not token:
            raise ExamError("Please sign in.", 401)
        row = self.db.execute("SELECT * FROM attempts WHERE token_hash=?", (_hash_token(token),)).fetchone()
        if not row:
            raise ExamError("Please sign in.", 401)
        return self._finalize_if_expired(row)

    def _student_state(self, row):
        total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
        sess = self.db.execute("SELECT * FROM sessions WHERE id=?", (row["session_id"],)).fetchone()
        base = {"student_id": row["student_id"], "name": self._roster(row["session_id"]).get(row["student_id"], ""), "total": total, "theme": sess["theme"]}
        if row["status"] == "submitted":
            answered = self.db.execute("SELECT COUNT(*) n FROM answers WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
            out = dict(base, status="submitted", answered=answered, used_seconds=int(row["submitted_at"] - row["started_at"]), result_code=row["result_code"])
            if sess["instant_results"]:
                # the score and where it came from, straight away; never the questions or the correct answers,
                # because classmates may still be writing the same exam
                d = self._attempt_detail(row, sess["pass_mark"])
                out["result"] = {"percent": d["percent"], "points": d["points"], "total_points": d["total_points"], "passed": d["passed"], "pass_mark": sess["pass_mark"],
                                 "correct": d["correct"], "incorrect": d["incorrect"], "unanswered": d["unanswered"],
                                 "sections": [{"section": x["section"], "percent": x["percent"], "got": x["got"], "total": x["total"]} for x in d["sections"]],
                                 "levels": d["levels"]}
            return out
        q = self.db.execute("SELECT q.*, aq.perm FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? AND aq.pos=?", (row["id"], row["pos"])).fetchone()
        sections, sec_of = self._sections_of(row["id"])
        marked = [bool(r["marked"]) for r in self.db.execute("SELECT marked FROM attempt_questions WHERE attempt_id=? ORDER BY pos", (row["id"],))]
        chosen = {r["pos"]: r["choice"] for r in self.db.execute("SELECT pos, choice FROM answers WHERE attempt_id=?", (row["id"],))}
        mine = chosen.get(row["pos"])
        # the correct answer is never part of what a student's browser receives
        return dict(base, status="active", n=row["pos"] + 1, seconds_left=max(0, int(row["deadline"] - self._now(row["session_id"]))), sections=sections,
                    paused=bool(sess["paused_at"]), nav_rule=sess["nav_rule"], reachable=self._reachable(sess["nav_rule"], row["pos"], sec_of),
                    marked=marked, fullscreen=bool(sess["fullscreen"]),
                    duration_seconds=int(row["deadline"] - row["started_at"]), formulas=self._formulas(sess), image=self._image_id(row["session_id"], q["image"]),
                    option_images=[self._image_id(row["session_id"], q[OPTION_PICS[int(k)]]) for k in q["perm"]],      # in the same order as this student's options
                    section=q["section"], points=q["points"], text=q["text"], options=[[q["a"], q["b"], q["c"], q["d"]][int(k)] for k in q["perm"]],
                    chosen=None if mine is None else q["perm"].index(str(mine)),      # which option on this student's screen is theirs
                    answered=[i in chosen for i in range(total)], section_of=sec_of, answered_count=len(chosen))

    def student_state(self, token):
        with self._tx():
            row = self._attempt_by_token(token)
            self._seen(row)
            return self._student_state(row)

    def _active(self, token):
        """The signed-in student's attempt, for a request that changes it. Nothing can be changed while the exam is paused."""
        row = self._attempt_by_token(token)
        self._seen(row)
        if row["status"] == "active" and self.db.execute("SELECT paused_at FROM sessions WHERE id=?", (row["session_id"],)).fetchone()["paused_at"]:
            raise ExamError(PAUSED_MESSAGE, 409)
        return row

    def _reachable(self, nav_rule, pos, sec_of):
        """Which questions the student may open from question `pos` under the session's navigation rule."""
        total = len(sec_of)
        if nav_rule == "forward":
            return [i == pos or i == pos + 1 for i in range(total)]
        if nav_rule == "section":
            nxt = next((i for i in range(pos + 1, total) if sec_of[i] != sec_of[pos]), None)   # first question of the next section
            return [sec_of[i] == sec_of[pos] or i == nxt for i in range(total)]
        return [True] * total

    def _sections_of(self, attempt_id):
        sections, sec_of = [], []
        for r in self.db.execute("SELECT q.section FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? ORDER BY aq.pos", (attempt_id,)):
            if r["section"] not in sections:
                sections.append(r["section"])
            sec_of.append(sections.index(r["section"]))
        return sections, sec_of

    def _nav_rule(self, session_id):
        return self.db.execute("SELECT nav_rule FROM sessions WHERE id=?", (session_id,)).fetchone()["nav_rule"]

    def _seen(self, row, away=None):
        if row["status"] == "active":
            p = self.presence.setdefault(row["id"], {"seen": 0.0, "away": False})
            p["seen"] = self.clock()
            if away is not None:
                p["away"] = bool(away)

    def student_ping(self, token, away):
        """The exam page checks in every few seconds so the host can see who is connected."""
        with self.lock:
            row = self._attempt_by_token(token)
            self._seen(row, bool(away))
            paused = bool(self.db.execute("SELECT paused_at FROM sessions WHERE id=?", (row["session_id"],)).fetchone()["paused_at"])
            return {"ok": True, "status": row["status"], "seconds_left": max(0, int(row["deadline"] - self._now(row["session_id"]))), "paused": paused}

    @staticmethod
    def _question_number(n, total):
        if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= total:
            raise ExamError("That question does not exist.")
        return n - 1

    def student_answer(self, token, n, choice):
        """Save, change or clear (choice None) the answer to one question. Nothing is final until the student submits."""
        if choice is not None and (not isinstance(choice, int) or isinstance(choice, bool) or not 0 <= choice <= 3):
            raise ExamError("Choose one of the four options.")
        with self._tx():
            row = self._active(token)
            if row["status"] != "active":
                return self._student_state(row)
            total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
            pos = self._question_number(n, total)
            rule = self._nav_rule(row["session_id"])
            if rule != "free":
                sec_of = self._sections_of(row["id"])[1]
                if (rule == "forward" and pos != row["pos"]) or (rule == "section" and sec_of[pos] != sec_of[row["pos"]]):
                    raise ExamError("You can no longer change the answer to that question.", 409)
            if choice is None:
                self.db.execute("DELETE FROM answers WHERE attempt_id=? AND pos=?", (row["id"], pos))
                return self._student_state(row)
            q = self.db.execute("SELECT q.points, q.correct, aq.perm, aq.seconds FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? AND aq.pos=?", (row["id"], pos)).fetchone()
            now = self.clock()
            choice = int(q["perm"][choice])     # the student's screen may show the options in a different order
            ok = int(choice == q["correct"])
            self.db.execute("INSERT INTO answers (attempt_id, pos, choice, is_correct, points_awarded, answered_at, seconds) VALUES (?,?,?,?,?,?,?) "
                            "ON CONFLICT (attempt_id, pos) DO UPDATE SET choice=excluded.choice, is_correct=excluded.is_correct, points_awarded=excluded.points_awarded, answered_at=excluded.answered_at",
                            (row["id"], pos, choice, ok, q["points"] * ok, now, q["seconds"]))
            return self._student_state(row)

    def student_goto(self, token, n):
        """Move to any question of the student's own exam, forward or back."""
        with self._tx():
            row = self._active(token)
            if row["status"] != "active":
                return self._student_state(row)
            total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
            pos = self._question_number(n, total)
            if pos != row["pos"] and not self._reachable(self._nav_rule(row["session_id"]), row["pos"], self._sections_of(row["id"])[1])[pos]:
                raise ExamError("You cannot go back to that question in this exam.", 409)
            if pos != row["pos"]:
                now = self.clock()
                self._leave_question(row, now)
                self.db.execute("UPDATE attempts SET pos=?, q_started_at=? WHERE id=?", (pos, now, row["id"]))
                row = self.db.execute("SELECT * FROM attempts WHERE id=?", (row["id"],)).fetchone()
            return self._student_state(row)

    def student_mark(self, token, n, marked):
        """The student's own reminder to come back to a question. It has no effect on marking."""
        if not isinstance(marked, bool):
            raise ExamError("Invalid request.")
        with self._tx():
            row = self._active(token)
            if row["status"] == "active":
                total = self.db.execute("SELECT COUNT(*) n FROM attempt_questions WHERE attempt_id=?", (row["id"],)).fetchone()["n"]
                self.db.execute("UPDATE attempt_questions SET marked=? WHERE attempt_id=? AND pos=?", (int(marked), row["id"], self._question_number(n, total)))
            return self._student_state(row)

    def student_submit(self, token):
        """The student hands in the exam. From here the attempt can never change."""
        with self._tx():
            row = self._active(token)
            if row["status"] == "active":
                row = self._submit(row, min(self.clock(), row["deadline"]))
                self.audit(row["student_id"], "student_submitted")
            return self._student_state(row)

    # ---------- live monitoring ----------
    def live(self):
        """What every student is doing right now, for the host's live monitoring screen. Read-only."""
        with self._tx():
            sess = self.session()
            now = self.clock()
            clock = sess["paused_at"] or now        # question and remaining times stand still while the exam is paused
            roster = self._roster(sess["id"])
            rows = [self._finalize_if_expired(r) for r in self.db.execute("SELECT * FROM attempts WHERE session_id=? ORDER BY student_id", (sess["id"],)).fetchall()]
            marks = {r["attempt_id"]: r for r in self.db.execute(
                "SELECT a.attempt_id, COUNT(*) answered, SUM(a.points_awarded) got, SUM(q.points) tried FROM answers a "
                "JOIN attempt_questions aq ON aq.attempt_id=a.attempt_id AND aq.pos=a.pos JOIN questions q ON q.id=aq.question_id "
                "JOIN attempts t ON t.id=a.attempt_id WHERE t.session_id=? GROUP BY a.attempt_id", (sess["id"],))}
            totals = {r["attempt_id"]: r["n"] for r in self.db.execute(
                "SELECT aq.attempt_id, COUNT(*) n FROM attempt_questions aq JOIN attempts t ON t.id=aq.attempt_id WHERE t.session_id=? GROUP BY aq.attempt_id", (sess["id"],))}
            current = {r["attempt_id"]: r["section"] for r in self.db.execute(
                "SELECT aq.attempt_id, q.section FROM attempts t JOIN attempt_questions aq ON aq.attempt_id=t.id AND aq.pos=t.pos JOIN questions q ON q.id=aq.question_id WHERE t.session_id=?", (sess["id"],))}
            left = {r["attempt_id"]: r["n"] for r in self.db.execute(
                "SELECT e.attempt_id, COUNT(*) n FROM events e JOIN attempts t ON t.id=e.attempt_id WHERE t.session_id=? AND e.type='left_window' GROUP BY e.attempt_id", (sess["id"],))}
            students, counts = [], {"writing": 0, "away": 0, "stuck": 0, "disconnected": 0, "submitted": 0}
            current_alerts = []      # things that are true right now but are not stored events
            for r in rows:
                m, p = marks.get(r["id"]), self.presence.get(r["id"])
                on_question = max(0, int(min(clock, r["deadline"]) - r["q_started_at"]))
                if r["status"] == "submitted":
                    state = "submitted"
                elif sess["status"] != "open" or not p or now - p["seen"] > DISCONNECTED_AFTER:
                    state = "disconnected"
                elif p["away"]:
                    state = "away"
                elif on_question >= STUCK_AFTER:
                    state = "stuck"
                else:
                    state = "writing"
                counts[state] += 1
                done = r["status"] == "submitted"
                if state == "disconnected" and sess["status"] == "open":
                    current_alerts.append({"at": p["seen"] if p else r["q_started_at"], "type": "disconnected", "student_id": r["student_id"], "id": r["id"]})
                elif state == "stuck":
                    current_alerts.append({"at": r["q_started_at"] + STUCK_AFTER, "type": "stuck", "student_id": r["student_id"], "id": r["id"]})
                students.append({"id": r["id"], "student_id": r["student_id"], "name": roster.get(r["student_id"], ""), "state": state,
                                 "question": None if done else r["pos"] + 1, "section": None if done else current.get(r["id"]), "total": totals.get(r["id"], 0),
                                 "answered": m["answered"] if m else 0, "on_question_seconds": None if done else on_question,
                                 "score_so_far": round(100 * m["got"] / m["tried"]) if m and m["tried"] else None,
                                 "seconds_left": 0 if done else max(0, int(r["deadline"] - clock)), "left_window": left.get(r["id"], 0),
                                 "used_seconds": int((r["submitted_at"] if done else now) - r["started_at"]), "extra_minutes": r["extra_seconds"] // 60})
            alerts = [{"at": e["at"], "type": e["type"], "student_id": e["student_id"], "id": e["attempt_id"]} for e in self.db.execute(
                "SELECT e.at, e.type, e.attempt_id, t.student_id FROM events e JOIN attempts t ON t.id=e.attempt_id WHERE t.session_id=? ORDER BY e.id DESC LIMIT 40", (sess["id"],))]
            alerts += [{"at": r["submitted_at"], "type": "submitted", "student_id": r["student_id"], "id": r["id"]} for r in rows if r["status"] == "submitted"]
            alerts += current_alerts
            alerts.sort(key=lambda a: -a["at"])
            return {"session": {"name": sess["name"], "status": sess["status"], "paused": bool(sess["paused_at"])}, "now": now, "stuck_after": STUCK_AFTER, "counts": counts,
                    "students": students, "alerts": alerts[:40]}

    # ---------- metrics ----------
    def _attempt_detail(self, row, pass_mark, roster=None):
        items = []
        rows = self.db.execute(
            "SELECT aq.pos, q.id qid, q.section, q.points, q.text, q.a, q.b, q.c, q.d, q.correct, q.image, q.image_a, q.image_b, q.image_c, q.image_d, q.image_x, q.outcome, q.explanation, a.choice, a.is_correct, a.points_awarded, aq.seconds "
            "FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id LEFT JOIN answers a ON a.attempt_id=aq.attempt_id AND a.pos=aq.pos "
            "WHERE aq.attempt_id=? ORDER BY aq.pos", (row["id"],))
        for r in rows:
            items.append({"n": r["pos"] + 1, "qid": r["qid"], "section": r["section"], "points": r["points"], "text": r["text"],
                          "outcome": r["outcome"], "explanation": r["explanation"], **self._pics(row["session_id"], r),
                          "options": [r["a"], r["b"], r["c"], r["d"]], "correct": r["correct"], "choice": r["choice"],
                          "is_correct": bool(r["is_correct"]) if r["choice"] is not None else False,
                          "awarded": r["points_awarded"] or 0, "seconds": round(r["seconds"], 1) if r["seconds"] else None})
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
        out_tot, out_order = {}, []
        for i in items:
            if i["outcome"]:
                if i["outcome"] not in out_tot:
                    out_tot[i["outcome"]] = [0, 0]
                    out_order.append(i["outcome"])
                out_tot[i["outcome"]][0] += i["awarded"]
                out_tot[i["outcome"]][1] += i["points"]
        outcomes = [{"outcome": o, "got": out_tot[o][0], "total": out_tot[o][1], "percent": round(100 * out_tot[o][0] / out_tot[o][1])} for o in out_order]
        events = [{"at": e["at"], "type": e["type"]} for e in self.db.execute("SELECT at, type FROM events WHERE attempt_id=? ORDER BY id", (row["id"],))]
        flags = {"left_window": sum(1 for e in events if e["type"] == "left_window"), "fullscreen_exit": sum(1 for e in events if e["type"] == "fullscreen_exit"),
                 "copy_paste": sum(1 for e in events if e["type"] in ("copy", "paste"))}
        if roster is None:
            roster = self._roster(row["session_id"])
        levels = []
        for level in POINT_LEVELS:
            subset = [i for i in items if i["points"] == level]
            levels.append({"points": level, "count": len(subset), "correct": sum(i["is_correct"] for i in subset),
                           "percent": round(100 * sum(i["is_correct"] for i in subset) / len(subset)) if subset else None})
        percent = round(100 * got / total, 1) if total else 0.0
        done = row["status"] == "submitted"
        end = row["submitted_at"] if done else self.clock()
        ranked = sorted(sec_list, key=lambda s: s["percent"])
        return {"id": row["id"], "student_id": row["student_id"], "name": roster.get(row["student_id"], ""), "result_code": row["result_code"],
                "extra_minutes": row["extra_seconds"] // 60, "outcomes": outcomes, "flags": flags, "events": events, "status": row["status"], "started_at": row["started_at"], "submitted_at": row["submitted_at"],
                "progress": sum(1 for i in items if i["choice"] is not None), "position": row["pos"] + 1, "resume_ok": bool(row["resume_ok"]), "questions": len(items), "points": got, "total_points": total, "percent": percent,
                "passed": done and percent >= pass_mark, "seconds_used": int(end - row["started_at"]),
                "correct": sum(i["is_correct"] for i in items), "incorrect": sum(1 for i in items if i["choice"] is not None and not i["is_correct"]),
                "unanswered": sum(1 for i in items if i["choice"] is None), "sections": sec_list, "levels": levels,
                "strongest": ranked[-1]["section"] if done and ranked else None, "weakest": ranked[0]["section"] if done and ranked else None, "items": items}

    def _all_details(self, sess):
        for row in self.db.execute("SELECT * FROM attempts WHERE session_id=? AND status='active'", (sess["id"],)).fetchall():
            self._finalize_if_expired(row)
        rows = self.db.execute("SELECT * FROM attempts WHERE session_id=? ORDER BY started_at", (sess["id"],)).fetchall()
        roster = self._roster(sess["id"])
        return [self._attempt_detail(r, sess["pass_mark"], roster) for r in rows]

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
        out_names = []
        for d in details:
            for o in d["outcomes"]:
                if o["outcome"] not in out_names:
                    out_names.append(o["outcome"])
        out_avg = []
        for name in out_names:
            vals = [o["percent"] for d in done for o in d["outcomes"] if o["outcome"] == name]
            out_avg.append({"outcome": name, "percent": round(statistics.mean(vals)) if vals else None})
        # question quality: compare the strongest and weakest 27% of students on each question
        ranked = sorted(done, key=lambda d: d["percent"], reverse=True)
        k = max(1, round(0.27 * len(ranked))) if len(ranked) >= 6 else 0
        upper, lower = {d["id"] for d in ranked[:k]}, {d["id"] for d in ranked[-k:]} if k else set()
        item_stats = {}
        for d in done:
            for i in d["items"]:
                st = item_stats.setdefault(i["qid"], {"qid": i["qid"], "section": i["section"], "points": i["points"], "text": i["text"], "outcome": i["outcome"], "shown": 0, "correct": 0,
                                                      "picks": [0, 0, 0, 0], "correct_option": i["correct"], "seconds": [], "_u": [0, 0], "_l": [0, 0]})
                st["shown"] += 1
                st["correct"] += int(i["is_correct"])
                if i["choice"] is not None:
                    st["picks"][i["choice"]] += 1
                if i["seconds"] is not None:
                    st["seconds"].append(i["seconds"])
                for group, key in ((upper, "_u"), (lower, "_l")):
                    if d["id"] in group:
                        st[key][0] += int(i["is_correct"])
                        st[key][1] += 1
        items = []
        for st in item_stats.values():
            u, l = st.pop("_u"), st.pop("_l")
            secs = st.pop("seconds")
            st["percent"] = round(100 * st["correct"] / st["shown"])
            st["avg_seconds"] = round(statistics.mean(secs)) if secs else None
            st["discrimination"] = round(u[0] / u[1] - l[0] / l[1], 2) if u[1] and l[1] else None
            flags = []
            if st["shown"] >= 5:
                top_wrong = max((n for idx, n in enumerate(st["picks"]) if idx != st["correct_option"]), default=0)
                if top_wrong > st["picks"][st["correct_option"]] and (st["discrimination"] is None or st["discrimination"] <= 0):
                    flags.append("Check the answer key: a wrong option is picked more often than the marked answer.")
                elif st["discrimination"] is not None and st["discrimination"] < 0:
                    flags.append("Stronger students miss this more than weaker students. Check the wording and the key.")
                if st["percent"] < 20:
                    flags.append("Very hard: under 20% answered correctly.")
                elif st["percent"] > 95:
                    flags.append("Very easy: over 95% answered correctly.")
                if st["discrimination"] is not None and 0 <= st["discrimination"] < 0.1 and 20 <= st["percent"] <= 95:
                    flags.append("Does not separate strong and weak students.")
            st["flags"] = flags
            items.append(st)
        items.sort(key=lambda s: (s["percent"], -s["shown"]))
        passed = sum(1 for d in done if d["passed"])
        times = [d["seconds_used"] for d in done]
        stats = {"students": len(details), "submitted": len(done), "in_progress": len(details) - len(done),
                 "average": round(statistics.mean(scores), 1) if scores else None, "median": round(statistics.median(scores), 1) if scores else None,
                 "lowest": scores[0] if scores else None, "highest": scores[-1] if scores else None,
                 "std_dev": round(statistics.pstdev(scores), 1) if len(scores) > 1 else None,
                 "passed": passed, "pass_rate": round(100 * passed / len(done)) if done else None,
                 "average_seconds": int(statistics.mean(times)) if times else None, "histogram": hist}
        blueprint = self._blueprint(sess)
        practice = [{"section": r["section"], "count": r["n"]} for r in self.db.execute("SELECT section, COUNT(*) n FROM questions WHERE session_id=? AND practice=1 GROUP BY section ORDER BY MIN(id)", (sess["id"],))]
        return {"logo": self.get_meta("logo") or "", "session": {"id": sess["id"], "name": sess["name"], "status": sess["status"], "duration_min": sess["duration_min"], "pass_mark": sess["pass_mark"], "theme": sess["theme"], "created_at": sess["created_at"],
                            "shuffle": bool(sess["shuffle"]), "same_set": bool(sess["same_set"]), "instant_results": bool(sess["instant_results"]), "shuffle_order": bool(sess["shuffle_order"]), "instructions": sess["instructions"], "formula_text": sess["formula_text"], "formula_image": self._image_id(sess["id"], FORMULA_IMAGE),
                            "release": sess["release"], "practice_open": bool(sess["practice_open"]), "paused": bool(sess["paused_at"]),
                            "nav_rule": sess["nav_rule"], "fullscreen": bool(sess["fullscreen"]), "access_code": sess["access_code"]},
                "roster": self.db.execute("SELECT COUNT(*) n FROM roster WHERE session_id=?", (sess["id"],)).fetchone()["n"],
                "backup": self.backup_status(), "outcomes": out_avg, "flagged": sum(1 for i in items if i["flags"]),
                "bank": {"questions": sum(sum(b["available"]) for b in blueprint), "blueprint": blueprint, "practice": practice,
                         "practice_questions": sum(x["count"] for x in practice),
                         "images": self.db.execute("SELECT COUNT(*) n FROM images WHERE session_id=? AND name<>?", (sess["id"], FORMULA_IMAGE)).fetchone()["n"],
                         "exam_questions": sum(sum(b["counts"]) for b in blueprint),
                         "exam_points": sum(c * p for b in blueprint for c, p in zip(b["counts"], POINT_LEVELS))},
                "stats": stats, "sections": sec_avg, "levels": levels, "hardest": items[:5], "item_analysis": items,
                "students": [{k: v for k, v in d.items() if k not in ("items", "events")} for d in details], "server_time": self.clock()}

    def attempt(self, attempt_id):
        with self._tx():
            row = self.db.execute("SELECT * FROM attempts WHERE id=?", (attempt_id,)).fetchone()
            if not row:
                raise ExamError("Attempt not found.", 404)
            sess = self._session_by_id(row["session_id"])
            return dict(self._attempt_detail(self._finalize_if_expired(row), sess["pass_mark"]), session=sess["name"], pass_mark=sess["pass_mark"])

    def history(self):
        """One line of key numbers per session, oldest first, to compare cohorts over time."""
        with self._tx():
            out = []
            for sess in self.db.execute("SELECT * FROM sessions ORDER BY id").fetchall():
                ov = self._overview(sess, self._all_details(sess))
                if ov["stats"]["students"] or sess["id"] == self.session()["id"]:
                    out.append({"id": sess["id"], "name": sess["name"], "created_at": sess["created_at"], "status": sess["status"], "release": sess["release"],
                                "stats": {k: v for k, v in ov["stats"].items() if k != "histogram"}, "sections": ov["sections"], "outcomes": ov["outcomes"]})
            return out

    def session_overview(self, session_id):
        with self._tx():
            sess = self._session_by_id(session_id)
            return self._overview(sess, self._all_details(sess))

    def excel(self, session_id=None):
        """The results workbook on its own. Returns (bytes, file name)."""
        import report_xlsx
        with self._tx():
            sess = self._session_by_id(session_id)
            details = self._all_details(sess)
            ov = self._overview(sess, details)
            self.audit("host", "excel_exported", sess["name"])
        slug = re.sub(r"[^A-Za-z0-9]+", "-", sess["name"]).strip("-")[:40] or "session"
        return report_xlsx.build(ov, details), "%s_%s.xlsx" % (slug, time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock())))

    # ---------- export ----------
    def export(self, session_id=None):
        """Write every metric and attempt into a new folder, zip the folder, and return (zip_path, zip_name)."""
        with self._tx():
            sess = self._session_by_id(session_id)
            details = self._all_details(sess)
            ov = self._overview(sess, details)
            self.audit("host", "exported", sess["name"])
        slug = re.sub(r"[^A-Za-z0-9]+", "-", sess["name"]).strip("-")[:40] or "session"
        name = "%s_%s" % (slug, time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock())))
        folder = os.path.join(self.export_dir, name)
        n = 1
        while os.path.exists(folder) or os.path.exists(folder + ".zip"):     # two exports in the same second
            n += 1
            folder = os.path.join(self.export_dir, "%s-%d" % (name, n))
        name = os.path.basename(folder)
        os.makedirs(os.path.join(folder, "attempts"), mode=0o700)

        def write(rel, header, rows):
            with open(os.path.join(folder, rel), "w", newline="", encoding="utf-8-sig") as fh:
                w = csv.writer(fh)
                w.writerow(header)
                w.writerows([[_csv_safe(c) for c in r] for r in rows])

        st = ov["stats"]
        write("summary.csv", ["metric", "value"], [["session", sess["name"]], ["exported_at", time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(self.clock()))], ["duration_min", sess["duration_min"]], ["pass_mark_percent", sess["pass_mark"]],
              ["questions_per_student", ov["bank"]["exam_questions"]], ["points_per_student", ov["bank"]["exam_points"]], ["questions_in_bank", ov["bank"]["questions"]]] +
              [[k, "" if v is None else v] for k, v in st.items() if k != "histogram"] + [["histogram_%d-%d" % (i * 10, i * 10 + 9 if i < 9 else 100), n] for i, n in enumerate(st["histogram"])])
        sec_names = [s["section"] for s in ov["sections"]]
        ts = lambda t: time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(t)) if t else ""
        write("students.csv", ["student_id", "name", "status", "points", "total_points", "percent", "passed", "minutes_used", "correct", "incorrect", "unanswered"] +
              ["%s_percent" % s for s in sec_names] + ["accuracy_1pt", "accuracy_2pt", "accuracy_4pt", "strongest", "weakest", "started_at", "submitted_at", "extra_minutes", "left_window", "left_fullscreen", "copy_paste", "result_code"],
              [[d["student_id"], d["name"], d["status"], d["points"], d["total_points"], d["percent"], "yes" if d["passed"] else "no", round(d["seconds_used"] / 60, 1), d["correct"], d["incorrect"], d["unanswered"]] +
               [next((s["percent"] for s in d["sections"] if s["section"] == n), "") for n in sec_names] +
               ["" if l["percent"] is None else l["percent"] for l in d["levels"]] + [d["strongest"] or "", d["weakest"] or "", ts(d["started_at"]), ts(d["submitted_at"]), d["extra_minutes"], d["flags"]["left_window"], d["flags"]["fullscreen_exit"], d["flags"]["copy_paste"], d["result_code"]] for d in details])
        write("sections.csv", ["section", "average_percent"], [[s["section"], "" if s["percent"] is None else s["percent"]] for s in ov["sections"]])
        write("outcomes.csv", ["outcome", "average_percent"], [[o["outcome"], "" if o["percent"] is None else o["percent"]] for o in ov["outcomes"]])
        write("questions.csv", ["question_id", "section", "points", "outcome", "question", "correct_option", "times_shown", "times_correct", "percent_correct", "picked_a", "picked_b", "picked_c", "picked_d", "average_seconds", "discrimination", "flags"],
              [[i["qid"], i["section"], i["points"], i["outcome"], i["text"], "ABCD"[i["correct_option"]], i["shown"], i["correct"], i["percent"], *i["picks"],
                "" if i["avg_seconds"] is None else i["avg_seconds"], "" if i["discrimination"] is None else i["discrimination"], " ".join(i["flags"])] for i in ov["item_analysis"]])
        for d in details:
            write(os.path.join("attempts", "%s.csv" % d["student_id"]), ["number", "section", "points", "outcome", "question", "chosen", "chosen_text", "correct", "correct_text", "is_correct", "points_awarded", "seconds"],
                  [[i["n"], i["section"], i["points"], i["outcome"], i["text"], "" if i["choice"] is None else "ABCD"[i["choice"]], "" if i["choice"] is None else i["options"][i["choice"]],
                    "ABCD"[i["correct"]], i["options"][i["correct"]], "yes" if i["is_correct"] else "no", i["awarded"], "" if i["seconds"] is None else i["seconds"]] for i in d["items"]])
        with open(os.path.join(folder, "summary.json"), "w", encoding="utf-8") as fh:
            json.dump({k: ov[k] for k in ("session", "bank", "stats", "sections", "levels", "outcomes")}, fh, indent=2)
        try:    # the Excel workbook with charts; the plain files above are still exported if this ever fails
            import report_xlsx
            with open(os.path.join(folder, "results.xlsx"), "wb") as fh:
                fh.write(report_xlsx.build(ov, details))
        except Exception as exc:
            with self._tx():
                self.audit("host", "excel_failed", repr(exc))
        zip_path = folder + ".zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for root, _, files in os.walk(folder):
                for f in sorted(files):
                    full = os.path.join(root, f)
                    zf.write(full, os.path.join(name, os.path.relpath(full, folder)))
        return zip_path, name + ".zip"


    # ---------- results for students ----------
    def _sign(self, text):
        return hmac.new(self.get_meta("secret").encode(), text.encode(), hashlib.sha256).hexdigest()

    def results_login(self, student_id, code):
        """A student opens their results with their ID and the result code shown when they submitted. Returns a signed token."""
        if not isinstance(student_id, str) or not STUDENT_ID_RE.match(student_id) or not isinstance(code, str) or len(code) > 20 or not code.isascii():
            return None
        code = code.strip().upper().replace(" ", "")
        with self.lock:
            rows = self.db.execute("SELECT result_code FROM attempts WHERE student_id=?", (student_id,)).fetchall()
        if not code or not any(hmac.compare_digest(code, r["result_code"]) for r in rows):
            return None
        body = "%s.%d" % (student_id, int(self.clock()) + 2 * 3600)
        return body + "." + self._sign(body)

    def results_student(self, token):
        try:
            student_id, expires, sig = (token or "").split(".")
            ok = hmac.compare_digest(sig, self._sign("%s.%s" % (student_id, expires))) and int(expires) > self.clock()
        except ValueError:
            ok = False
        if not ok:
            raise ExamError("Please sign in to see your results.", 401)
        return student_id

    def _cohort(self, sess):
        """Class averages for one closed session. Worked out once: a whole class opens its results at the same moment."""
        if sess["id"] not in self.cohorts:
            ov = self._overview(sess, self._all_details(sess))
            self.cohorts[sess["id"]] = {"average": ov["stats"]["average"], "sections": ov["sections"], "students": ov["stats"]["submitted"],
                                        "seconds": {i["qid"]: i["avg_seconds"] for i in ov["item_analysis"]}}
        return self.cohorts[sess["id"]]

    def results(self, token):
        student_id = self.results_student(token)
        with self._tx():
            history, reports = [], []
            rows = self.db.execute("SELECT a.*, s.name sname, s.release, s.pass_mark, s.duration_min, s.created_at screated FROM attempts a JOIN sessions s ON s.id=a.session_id "
                                   "WHERE a.student_id=? AND a.status='submitted' AND s.status='closed' AND s.release<>'none' ORDER BY a.started_at", (student_id,)).fetchall()
            for row in rows:
                d = self._attempt_detail(row, row["pass_mark"])
                sess = self._session_by_id(row["session_id"])
                cohort = self._cohort(sess)
                review = row["release"] == "review"
                items = []
                for i in d["items"]:
                    item = {"n": i["n"], "section": i["section"], "points": i["points"], "outcome": i["outcome"], "is_correct": i["is_correct"], "answered": i["choice"] is not None,
                            "seconds": i["seconds"], "cohort_seconds": cohort["seconds"].get(i["qid"])}
                    if review:
                        item.update(text=i["text"], options=i["options"], choice=i["choice"], correct=i["correct"], explanation=i["explanation"], image=i["image"], option_images=i["option_images"], explanation_image=i["explanation_image"])
                    items.append(item)
                history.append({"session": row["sname"], "date": row["started_at"], "percent": d["percent"], "passed": d["passed"]})
                reports.append({"session": row["sname"], "date": row["started_at"], "review": review, "pass_mark": row["pass_mark"], "duration_seconds": int(row["deadline"] - row["started_at"]),
                                "cohort": {k: cohort[k] for k in ("average", "sections", "students")},
                                **{k: d[k] for k in ("points", "total_points", "percent", "passed", "seconds_used", "correct", "incorrect", "unanswered", "questions", "sections", "levels", "outcomes", "strongest", "weakest")},
                                "items": items})
            name = next((r["name"] for r in self.db.execute("SELECT name FROM roster WHERE student_id=? ORDER BY session_id DESC LIMIT 1", (student_id,))), "")
            return {"student_id": student_id, "name": name, "history": history, "report": reports[-1] if reports else None, "practice": self._practice_summary(student_id)}

    # ---------- practice ----------
    def _practice_available(self, sess):
        # practice is switched off while an exam is running, so it cannot be used during the exam
        return bool(sess["practice_open"]) and sess["status"] != "open" and bool(
            self.db.execute("SELECT 1 FROM questions WHERE session_id=? AND practice=1 LIMIT 1", (sess["id"],)).fetchone())

    def _practice_student(self, sess, student_id):
        if not isinstance(student_id, str) or not STUDENT_ID_RE.match(student_id):
            raise ExamError("Enter your student ID using digits only.")
        if not self._practice_available(sess):
            raise ExamError("Practice is not available right now.", 403)
        roster = self._roster(sess["id"])
        if roster and student_id not in roster:
            raise ExamError("This student ID is not on the list. Check the number, or ask the department.", 403)

    def _practice_summary(self, student_id):
        return [{"section": r["section"], "answered": r["n"], "correct": r["c"], "percent": round(100 * r["c"] / r["n"])}
                for r in self.db.execute("SELECT section, COUNT(*) n, SUM(is_correct) c FROM practice_answers WHERE student_id=? GROUP BY section ORDER BY section", (student_id,))]

    def practice_info(self, student_id):
        with self.lock:
            sess = self.session()
            self._practice_student(sess, student_id)
            sections = [{"section": r["section"], "count": r["n"]} for r in self.db.execute(
                "SELECT section, COUNT(*) n FROM questions WHERE session_id=? AND practice=1 GROUP BY section ORDER BY MIN(id)", (sess["id"],))]
            return {"student_id": student_id, "sections": sections, "summary": self._practice_summary(student_id)}

    def practice_start(self, student_id, section, count):
        if not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= 50:
            raise ExamError("Choose 1 to 50 questions.")
        with self.lock:
            sess = self.session()
            self._practice_student(sess, student_id)
            sql, args = "SELECT * FROM questions WHERE session_id=? AND practice=1", [sess["id"]]
            if section is not None:
                if not isinstance(section, str):
                    raise ExamError("Unknown section.")
                sql, args = sql + " AND section=?", args + [section]
            rows = self.db.execute(sql, args).fetchall()
            if not rows:
                raise ExamError("There are no practice questions for that section.", 404)
            picked = _rng.sample(rows, min(count, len(rows)))
            return {"questions": [{"id": r["id"], "section": r["section"], "points": r["points"], "text": r["text"], "options": [r["a"], r["b"], r["c"], r["d"]],
                                   **self._pics(sess["id"], r, False)} for r in picked]}

    def practice_check(self, student_id, question_id, choice):
        if not isinstance(choice, int) or isinstance(choice, bool) or not 0 <= choice <= 3 or not isinstance(question_id, int) or isinstance(question_id, bool):
            raise ExamError("Choose one of the four options.")
        with self._tx():
            sess = self.session()
            self._practice_student(sess, student_id)
            q = self.db.execute("SELECT * FROM questions WHERE id=? AND session_id=? AND practice=1", (question_id, sess["id"])).fetchone()
            if not q:     # exam questions can never be checked this way
                raise ExamError("Question not found.", 404)
            ok = int(choice == q["correct"])
            self.db.execute("INSERT INTO practice_answers (student_id, at, section, outcome, points, is_correct) VALUES (?,?,?,?,?,?)", (student_id, self.clock(), q["section"], q["outcome"], q["points"], ok))
            return {"is_correct": bool(ok), "correct": q["correct"], "explanation": q["explanation"], "explanation_image": self._image_id(sess["id"], q["image_x"])}

    # ---------- pictures ----------
    def media(self, image_id, is_host=False, student_token=None, results_token=None):
        """Returns (mime, bytes) only to someone who is allowed to see that picture right now."""
        with self._tx():
            img = self.db.execute("SELECT * FROM images WHERE id=?", (image_id,)).fetchone()
            if not img:
                raise ExamError("Not found.", 404)
            used = "SELECT 1 FROM attempt_questions aq JOIN questions q ON q.id=aq.question_id WHERE aq.attempt_id=? AND ? IN (q.image, q.image_a, q.image_b, q.image_c, q.image_d)"      # never the explanation's picture during the exam
            allowed = is_host
            if not allowed and student_token:
                row = self.db.execute("SELECT * FROM attempts WHERE token_hash=?", (_hash_token(student_token),)).fetchone()
                if row and row["session_id"] == img["session_id"] and self._finalize_if_expired(row)["status"] == "active":
                    # only the formula sheet and the picture of the question on screen right now
                    allowed = img["name"] == FORMULA_IMAGE or bool(self.db.execute(used + " AND aq.pos=?", (row["id"], img["name"], row["pos"])).fetchone())
            if not allowed and results_token:
                try:
                    student_id = self.results_student(results_token)
                except ExamError:
                    student_id = None
                if student_id:
                    allowed = bool(self.db.execute("SELECT 1 FROM attempts a JOIN sessions s ON s.id=a.session_id JOIN attempt_questions aq ON aq.attempt_id=a.id JOIN questions q ON q.id=aq.question_id "
                                                   "WHERE a.student_id=? AND a.session_id=? AND s.status='closed' AND s.release='review' AND " + ANY_PIC, (student_id, img["session_id"], img["name"])).fetchone())
            if not allowed:
                sess = self.session()
                allowed = img["session_id"] == sess["id"] and self._practice_available(sess) and bool(
                    self.db.execute("SELECT 1 FROM questions q WHERE session_id=? AND practice=1 AND " + ANY_PIC, (sess["id"], img["name"])).fetchone())
            if not allowed:
                raise ExamError("Not found.", 404)
            return img["mime"], bytes(img["data"])

    # ---------- backup ----------
    def backup_status(self):
        last = self.get_meta("last_backup")
        return {"configured": bool(self.backup_dir), "last": json.loads(last) if last else None}

    def backup(self):
        """Copy the database and every export to the backup folder (for example a USB stick)."""
        if not self.backup_dir:
            raise ExamError("No backup folder is set. Start the server with --backup-dir (see the setup guide).", 409)
        result = {"at": self.clock(), "ok": False, "message": ""}
        try:
            if not os.path.isdir(self.backup_dir):
                raise OSError("the backup folder %s is not there. Is the USB stick plugged in?" % self.backup_dir)
            dest = os.path.join(self.backup_dir, "ee-exam-backup")
            os.makedirs(dest, exist_ok=True)
            target = os.path.join(dest, "exam-%s.sqlite3" % time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock())))
            with self.lock:
                copy = sqlite3.connect(target)
                try:
                    self.db.backup(copy)
                finally:
                    copy.close()
            old = sorted(f for f in os.listdir(dest) if f.startswith("exam-") and f.endswith(".sqlite3"))
            for name in old[:-10]:      # keep the ten newest database copies
                os.remove(os.path.join(dest, name))
            shutil.copytree(self.export_dir, os.path.join(dest, "exports"), dirs_exist_ok=True)
            result.update(ok=True, message="Saved to %s" % dest)
        except (OSError, sqlite3.Error) as exc:
            result["message"] = "Backup failed: %s" % exc
        with self._tx():
            self.set_meta("last_backup", json.dumps(result))
            self.audit("host", "backup", result["message"])
        return result


    # ---------- restore ----------
    BACKUP_NAME = re.compile(r"exam-\d{8}-\d{6}\.sqlite3\Z")
    KEEP_META = ("host_password", "secret", "clock_offset", "last_backup")      # never taken from a backup

    def _backup_file(self, name):
        if not self.backup_dir:
            raise ExamError("No backup folder is set. Start the server with --backup-dir (see the setup guide).", 409)
        if not isinstance(name, str) or not self.BACKUP_NAME.match(name):
            raise ExamError("Backup not found.", 404)
        path = os.path.join(self.backup_dir, "ee-exam-backup", name)
        if not os.path.isfile(path) or os.path.islink(path):
            raise ExamError("Backup not found. Is the USB stick plugged in?", 404)
        return path

    @staticmethod
    def _open_backup(path):
        """Open a backup read-only and make sure it is a healthy database of this app."""
        try:
            src = sqlite3.connect("file:%s?mode=ro" % path.replace("?", "%3f").replace("#", "%23"), uri=True)
            src.row_factory = sqlite3.Row
            if src.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise sqlite3.DatabaseError("damaged")
            tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"sessions", "questions", "attempts", "answers", "meta"} <= tables:
                raise sqlite3.DatabaseError("not an exam database")
            return src
        except sqlite3.Error:
            raise ExamError("That backup file is damaged or is not a backup of this app. Choose another one.", 422)

    def _try_backup(self, src):
        """Bring a copy up to date and read it, before the live database is touched: a file that only looks like a
        backup must be refused while everything is still in place."""
        with tempfile.TemporaryDirectory(prefix="trial-", dir=self.data_dir) as folder:
            copy = sqlite3.connect(os.path.join(folder, "exam.sqlite3"))
            trial = None
            try:
                src.backup(copy)
                copy.close()
                trial = Exam(folder)
                trial.overview()
                trial.library()
            except (sqlite3.Error, ExamError, LookupError, TypeError, ValueError, AttributeError):
                raise ExamError("That backup file is damaged or is not a backup of this app. Choose another one.", 422)
            finally:
                copy.close()
                if trial:
                    trial.db.close()

    def backups(self):
        """The database copies in the backup folder, newest first, with what each one holds."""
        if not self.backup_dir:
            return {"configured": False, "backups": []}
        dest, out = os.path.join(self.backup_dir, "ee-exam-backup"), []
        try:
            names = sorted((f for f in os.listdir(dest) if self.BACKUP_NAME.match(f)), reverse=True)[:30]
        except OSError:
            return {"configured": True, "backups": [], "message": "The backup folder cannot be read. Is the USB stick plugged in?"}
        for name in names:
            path = os.path.join(dest, name)
            item = {"name": name, "bytes": os.path.getsize(path), "at": time.mktime(time.strptime(name[5:20], "%Y%m%d-%H%M%S")), "ok": False}
            try:
                src = self._open_backup(path)
                try:
                    last = src.execute("SELECT name, status FROM sessions ORDER BY id DESC LIMIT 1").fetchone()
                    item.update(ok=True, sessions=src.execute("SELECT COUNT(*) FROM sessions").fetchone()[0],
                                attempts=src.execute("SELECT COUNT(*) FROM attempts").fetchone()[0],
                                questions=src.execute("SELECT COUNT(*) FROM questions").fetchone()[0],
                                last_session=last["name"] if last else "", last_status=last["status"] if last else "")
                finally:
                    src.close()
            except (ExamError, sqlite3.Error):      # one file that cannot be read must not hide the others
                item["ok"] = False
            out.append(item)
        return {"configured": True, "backups": out}

    def owner_password_ok(self, password):
        with self.lock:
            return isinstance(password, str) and verify_password(password, self.get_meta("host_password") or DUMMY_HASH)

    def note(self, who, action, detail=""):
        """Write a line to the activity log from outside the core (updates)."""
        with self._tx():
            self.audit(who, action, detail)

    def is_open(self):
        with self.lock:
            return self.session()["status"] == "open"

    def restore(self, name, password, who=OWNER):
        """Replace everything in the database with a backup. Host accounts and passwords stay as they are now,
        and the database being replaced is first saved next to it, so a wrong restore can be undone."""
        path = self._backup_file(name)
        with self.lock:
            if not isinstance(password, str) or not verify_password(password, self.get_meta("host_password") or DUMMY_HASH):
                raise ExamError("That is not the main account's password.", 403)
            if self.session()["status"] == "open":
                raise ExamError("Close the exam before restoring a backup.", 409)
            src = self._open_backup(path)
            try:
                self._try_backup(src)
                stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(self.clock()))
                safety = os.path.join(self.data_dir, "before-restore-%s.sqlite3" % stamp)
                copy = sqlite3.connect(safety)
                try:
                    self.db.backup(copy)
                finally:
                    copy.close()
                os.chmod(safety, 0o600)
                for old in sorted(f for f in os.listdir(self.data_dir) if f.startswith("before-restore-") and f.endswith(".sqlite3"))[:-3]:
                    os.remove(os.path.join(self.data_dir, old))
                hosts = [tuple(r) for r in self.db.execute("SELECT username, pw_hash, created_at FROM hosts")]
                sessions = [tuple(r) for r in self.db.execute("SELECT token_hash, csrf, expires_at, who FROM host_sessions")]
                meta = [(k, self.get_meta(k)) for k in self.KEEP_META]
                src.backup(self.db)
            finally:
                src.close()
            self.db.executescript(SCHEMA)         # the backup may come from an older version
            self._migrate()
            with self._tx():
                self.db.execute("DELETE FROM hosts")
                self.db.executemany("INSERT INTO hosts (username, pw_hash, created_at) VALUES (?,?,?)", hosts)
                self.db.execute("DELETE FROM host_sessions")
                self.db.executemany("INSERT INTO host_sessions (token_hash, csrf, expires_at, who) VALUES (?,?,?,?)", sessions)
                for key, value in meta:
                    if value is None:
                        self.db.execute("DELETE FROM meta WHERE key=?", (key,))
                    else:
                        self.set_meta(key, value)
                self.cohorts, self.presence = {}, {}
                self.audit(who, "restored", "%s (the replaced database was saved as %s)" % (name, os.path.basename(safety)))
            return {"ok": True, "safety_copy": os.path.basename(safety), "session": self.session()["name"]}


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
