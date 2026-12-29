# Changes to the Raspberry Pi exam app

The version number is shown under the author's name on every screen.

## 1.5.0 (25 December 2026)
- The header says "Author" instead of "Made by", and shows the version number.
- Question extractor for the host at `/host/extractor/`: Word and PDF papers to a question bank, without internet.
- Allowed students: the host can type or paste the list of student IDs, not only upload it.
- "Pause for everyone" on the host screen: every timer stops and each student gets the time back when the exam resumes.
- Students can mark a question for review; the question list shows the marks.
- New setting "Moving between questions": free, by section, or forward only.
- New setting to take the exam in full screen, with a cover and a report to the host when a student leaves it.
- Pictures in answer options and in explanations, from a ZIP upload (new optional columns) or added in the question editor. An option can be text, a picture, or both.
- The question bank can be uploaded as an Excel workbook (.xlsx), alone or in a ZIP with pictures. An Excel template with drop-down lists can be downloaded from the bank screen.
- Question library: every question from every session, with how many students answered it and how many got it right. Questions can be filtered and copied into the current bank, pictures included.
- System health screen: date and time, database check, storage, backup, HTTPS, temperature and load. If the Pi's clock is wrong (it has no battery clock), the host corrects it from their own computer in one click; this is refused while an exam is open so no timer can jump.
- Restore from a backup, on the System health screen: lists the backups on the USB stick with what each holds. Main account only, password asked again, never while an exam is open; passwords stay as they are and the replaced database is saved first.
- Logo setting: the host can show one of eight product logos in the header (Exam settings). The default is no logo.
- Offline updates: the main account can upload a signed update file on the System health screen. The Pi accepts only files signed by the maintainer (Ed25519), re-checks the update at every start, and falls back to the installed version if anything is wrong. Off until an update key is installed.
- Accessibility: every screen in all nine themes passes the automatic WCAG 2.1 A and AA checks (axe). Fixed: two texts that were too faint, seven controls whose spoken name did not include the words shown on them, a scrolling alert list that the keyboard could not reach, a solid focus ring on every text box, focus that stays inside an open dialog or drawer, and focus that returns to the button that opened it. A whole exam can be sat with the keyboard alone. Not yet tried with a screen reader.
- Automatic checks on GitHub after every change: the unit tests on Python 3.11, 3.13 and the newest release, and a whole exam day in a real browser (tests/browser_smoke.js) in Chromium, Firefox and WebKit.
- Shared bank cases (tests/bank-cases.json): 26 bank files with the result every version must give; the demo is tested against the same file.
- Rehearsal tool (tools/load_test.py): simulates up to 250 students sitting the exam and reports how quickly the Pi answered. Steps in the setup guide, section 12.
- One-command installer (deploy/install.sh) with HTTPS on by default: the Pi makes its own certificate authority, answers at https://exam.local, redirects plain HTTP, and offers the CA certificate for lab computers. System health shows when the certificate runs out.
- Optional script that turns the Pi into its own Wi-Fi exam network (deploy/setup-wifi.sh).
- Sign-in codes: an exam code for the room, and optional personal codes printed on slips, so one student cannot sign in as another.
- Several host accounts under the main account "admin", and an activity log that names who did what.
- Second test round. Fixed: a file that only looked like a backup could replace the results database and lock the host out (it is now tried on a copy first), and one such file hid the whole backup list; bank and update files that are locked with a password or damaged inside get a clear message; the plain-HTTP port limits connections per computer like the exam port does.
- The installer shows the Pi's date and asks whether it is right before it makes the HTTPS certificate, because a certificate dated by a wrong clock expires early.

## 1.4.0 (24 December 2026)
- Students can move back and forward between questions and change answers until they submit.
- The screen shows how many questions are answered and how many are left.
- Students see their score, pass or not, and section scores right after submitting (the host can turn this off).
- Live monitoring of each student on the host screen.
- One written description of the question bank file, `BANK_FORMAT.md`, shared by every version.

## 1.3.0 (21 December 2026)
- Seventeen department and student features: pictures and formulas in questions, allowed-student list, learning-outcome tags, question quality report, option shuffle, invigilation aids, session comparison, printable reports, USB backup, formula sheet, instructions and time warnings, text size, personal result report, practice mode with explanations, section drills, progress history and pacing feedback.
- Excel workbook with charts in the export.
- Layout checked on PC screens from 1366x768 to 2560x1440.

## 1.0.0 (21 December 2026)
- First version: sections with set numbers of 1, 2 and 4 point questions, random draw, sign-in by student ID, timer, calculator, host dashboard, read-only attempts, export to a folder and a ZIP, nine looks.
