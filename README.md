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

- Students sign in with their ID and see one question at a time. There is no way back, in the page or on the server.
- The exam is built per student: for every section the host sets how many 1, 2 and 4 point questions to use, and when the bank has more, they are picked at random.
- Countdown timer kept by the server, and an on-screen scientific calculator.
- Every answer is marked automatically the moment it is sent.
- Host screen behind a password: question bank upload (CSV), exam settings, "View as student" preview, live dashboard (average, median, spread, pass rate, score distribution, section averages, accuracy by question weight, hardest questions), and each student's attempt with strongest and weakest areas.
- Attempts are read-only. No screen or request can change one, and the database refuses edits to them.
- One click exports every metric and attempt into a folder and a ZIP of the same folder.
- Nine looks to choose from. Fonts, icons and logos are all served by the Pi, so no internet is needed.

## Try it on any computer

```
python3 app/manage.py set-password
python3 app/server.py --host 127.0.0.1 --port 8080
```

Students: http://127.0.0.1:8080/  Host: http://127.0.0.1:8080/host

Run the tests with `python3 -m unittest discover -s tests`.

## Security

No networked system can honestly be called impossible to break into, so the app is built to leave as little open as possible, and the setup guide covers the Pi and the network.

- The host password is stored only as a salted scrypt hash. Five wrong passwords lock host sign-in for 15 minutes.
- Sessions are random 256-bit tokens kept in HttpOnly, SameSite=Strict cookies; only a hash of each token is stored. Host changes also need a per-session CSRF token and a same-origin check.
- Students never receive correct answers or scores. The question order, the timer, the no-going-back rule and the marking are all enforced on the server, so editing the page in the browser gains nothing.
- One attempt per student ID. A second sign-in with an ID that is in use is refused unless the host allows it for that student.
- All database queries are parameterised. All text is escaped before display, and a strict Content-Security-Policy blocks inline and outside scripts.
- Only files listed at start-up can be served, so path tricks cannot reach the database or the code.
- Request size limits, per-address rate limits and connection time-outs.
- Database triggers make answers, submitted attempts and the audit log impossible to edit or delete, even for code inside the app.
- Exported spreadsheets are protected against formula injection.
- No third-party packages, so there is no supply chain to compromise. The service runs as an unprivileged, sandboxed user.
- Optional HTTPS (see the setup guide).

Known limits: a student ID is the only thing a student types, so a student who knows a classmate's ID could start that classmate's exam before they do; invigilation, or a future roster or PIN feature, covers that. Without HTTPS, traffic on the lab network is not encrypted. Anyone with physical access to the Pi's SD card can read the bank.

## Question bank CSV format

```
section,points,question,option_a,option_b,option_c,option_d,correct
Circuits,2,"Question text",Option A,Option B,Option C,Option D,B
```

`points` must be 1, 2 or 4 and `correct` must be A, B, C or D.

Made by Moinuddeen.
