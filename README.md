# EE Mock Exit Exam

A mock exit exam for the Electrical Engineering Department, College of Engineering, Prince Mohammad Bin Fahd University. It runs on a Raspberry Pi and is reachable only on the local network.

## What is here

| Folder | What it is |
| --- | --- |
| [`app/`](app/) | The real exam app for the Raspberry Pi: server, database, host and student screens. Python standard library only, nothing to install. |
| [`tests/`](tests/) | Automated tests that drive a real server over HTTP. |
| [`deploy/`](deploy/) | Service file and the [Raspberry Pi setup guide](deploy/RASPBERRY_PI_SETUP.md). |
| [`docs/`](docs/) | The static UI demo with sample data (live at https://furanite.github.io/ee_mock_exit_exam/). |

## Features

For students
- Sign in with a student ID, read the instructions, then one question at a time. Students can move back and forward, jump to any question from a navigator, and change answers until they submit.
- The screen always shows how many questions are answered and how many are left, and asks for confirmation before submitting with unanswered questions.
- Right after submitting, each student sees their own score, pass or not, and section scores (the host can turn this off). The questions and correct answers are not shown at that point.
- Questions can carry a picture and formulas (written as `$...$`, drawn by a copy of KaTeX served from the Pi).
- Students can mark questions for review. The host chooses how students move between questions (free, by section, or forward only) and whether the exam runs in full screen.
- Countdown timer kept by the server with warnings at 30, 10, 5 and 1 minutes, an on-screen scientific calculator, a formula sheet and larger or smaller text.
- After the host releases results: a personal report at `/results` (student ID plus the result code shown at the end of the exam) with section and outcome scores, pacing feedback, an optional answer review and progress across sessions.
- Practice mode at `/practice` with explanations and section drills. Practice questions are never used in the exam.

For the department
- Question bank builder in the host screen, or upload a CSV, or a ZIP with one CSV and its pictures. Pictures are optional.
- For every section the host sets how many 1, 2 and 4 point questions to use. When the bank has more, the questions are picked at random per section and point level. By default every student gets the same picked set; the host can switch on a different order per student, and shuffled A to D options.
- Allowed students (optional): type, paste or upload the list of student IDs. Only those IDs can then sign in to the exam, practice and results, and their names appear in the reports. The list can be changed while the exam is open, for example to add a late student.
- Sign-in codes (optional): an exam code that the invigilator shows to the room, and personal codes for the students on the list, printed as slips. Wrong codes are counted and limited.
- Host accounts: the main account `admin` (its password is set on the Pi) can add an account for each invigilator. The activity log shows who opened, paused, closed or exported a session.
- Question extractor at `/host/extractor/` (also linked from the Question bank screen): turns Word and PDF question papers into a bank file in the browser, with every question shown for checking. It is served to a signed-in host only, works without internet, and no paper leaves the computer. Its source and instructions are in `tools/question-extractor` on the `main` branch.
- "View as student" preview in which nothing is recorded.
- Live dashboard: average, median, spread, pass rate, score distribution, section and learning-outcome averages, accuracy by question weight, hardest questions, and each student's attempt with strongest and weakest areas.
- Live monitoring while the exam is open: a strip on the dashboard and a full screen with one tile per student showing the current question, answers so far, time on the question and score so far, with separate colours for away from the window, stuck on a question and disconnected, and a feed of alerts. It is read-only.
- Pause for everyone: one button stops every timer during a power or network problem; on resume each student has exactly the time they had left.
- Invigilation aids: flags when a student leaves the exam window, copies or pastes; extra time for one student; "Allow sign-in again" after a computer failure.
- Question quality report (how well each question separates strong from weak students), comparison with past sessions, and print layouts that save as PDF from the browser's print dialog.
- One click exports every metric and attempt into a folder and a ZIP of the same folder, including `results.xlsx`, an Excel workbook with a dashboard of charts and sheets for students, sections, outcomes, questions, answers and invigilation.
- Optional automatic copy of the database and exports to a USB stick (`--backup-dir`).
- Every answer is marked automatically the moment it is saved. Once an attempt is submitted it is read-only: no screen or request can change it, and the database refuses edits to it.
- Nine looks to choose from, checked on PC screens from 1366x768 to 2560x1440 and with Windows scaling at 125% and 150%. Fonts, icons and logos are all served by the Pi, so no internet is needed.

The server uses the Python standard library only. The question extractor in `app/extractor` is a built copy of `tools/question-extractor` (pdf.js and tesseract.js with English data, Apache-2.0; JSZip, ExcelJS and KaTeX, MIT); to update it, copy the files from `docs/question-extractor` on `main`. Two libraries are bundled in the repository so nothing has to be installed: KaTeX (formulas, MIT licence) in `app/static/vendor` and XlsxWriter (Excel report, BSD licence) in `app/vendor`.

## Try it on any computer

```
python3 app/manage.py set-password
python3 app/server.py --host 127.0.0.1 --port 8080
```

Students: http://127.0.0.1:8080/  Host: http://127.0.0.1:8080/host

Run the tests with `python3 -m unittest discover -s tests`. A whole exam day in a real browser: `node tests/browser_smoke.js` (needs Playwright; see the top of that file). GitHub runs both after every change, on Python 3.11, 3.13 and the newest release and in Chromium, Firefox and WebKit (Actions tab). Before the first real exam, rehearse on the Pi itself with `tools/load_test.py` (setup guide, section 12).

## Security

No networked system can honestly be called impossible to break into, so the app is built to leave as little open as possible, and the setup guide covers the Pi and the network.

- The host password is stored only as a salted scrypt hash. Five wrong passwords lock host sign-in for 15 minutes.
- Sessions are random 256-bit tokens kept in HttpOnly, SameSite=Strict cookies; only a hash of each token is stored. Host changes also need a per-session CSRF token and a same-origin check.
- Students never receive correct answers or scores. The question set and order, the timer, the lock after submitting and the marking are all enforced on the server, so editing the page in the browser gains nothing.
- One attempt per student ID. A second sign-in with an ID that is in use is refused unless the host allows it for that student. With a student list uploaded, unknown IDs are refused.
- Results need the student ID and an 8-character code shown only to that student, with a limit on wrong guesses. Pictures are served only to the host and to students whose current question uses them.
- Uploaded files are checked: size limits, real image types only, and ZIP entries are read by name without unpacking paths to disk.
- All database queries are parameterised. All text is escaped before display, and a strict Content-Security-Policy blocks inline and outside scripts.
- Only files listed at start-up can be served, so path tricks cannot reach the database or the code.
- Request size limits, per-address rate limits and connection time-outs.
- Database triggers make submitted attempts, their answers and the audit log impossible to edit or delete, even for code inside the app. While a student is still writing, only their own answer choices and time counters can change; the questions they were given cannot.
- Exported spreadsheets are protected against formula injection (CSV cells are prefixed, and the Excel workbook stores text only, never formulas).
- Nothing is downloaded or installed at run time; the two bundled libraries are fixed copies in the repository. The service runs as an unprivileged, sandboxed user.
- Optional HTTPS (see the setup guide).

Known limits: a student ID is the only thing a student types, so a student who knows a classmate's ID could start that classmate's exam before they do; invigilation and the student list reduce that, and the host can see every sign-in. Without HTTPS, traffic on the lab network is not encrypted. Anyone with physical access to the Pi's SD card can read the bank.

## Question bank CSV format

The full rules, shared with the GitHub demo and the home practice version, are in [BANK_FORMAT.md](BANK_FORMAT.md).

```
section,points,question,option_a,option_b,option_c,option_d,correct,image,outcome,explanation,practice
Circuits,2,"What is $V$ when $I = 2$ A and $R = 5\,\Omega$?",5 V,10 V,2.5 V,7 V,B,fig1.png,LO1 Circuits,"$V = IR$",no
```

The first eight columns are required. `points` must be 1, 2 or 4 and `correct` must be A, B, C or D. The last four are optional: `image` is the file name of a picture inside the same ZIP, `outcome` is a learning-outcome tag used in the reports, `explanation` is shown in practice mode and in the answer review, and `practice` set to `yes` keeps the question for practice only. The host screen can also download the current bank as a ZIP in this format.

Author: Moinuddeen.
