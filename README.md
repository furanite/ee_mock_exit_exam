# EE Mock Exit Exam

A mock exit exam for the Electrical Engineering Department, College of Engineering, Prince Mohammad Bin Fahd University. The finished app will run on a Raspberry Pi and be reachable only on the local network.

## Status

This repository currently holds the **interactive UI demo** in [`docs/`](docs/). It is a static page with sample data and no server. The real application (server, database, security hardening and Raspberry Pi setup) is not built yet.

Live demo: https://furanite.github.io/ee_mock_exit_exam/

## What the demo shows

- Nine switchable themes, chosen from the bar at the top of the page.
- Student view: sign-in by ID, one question at a time with no way back, a countdown timer and an on-screen scientific calculator.
- Host view: password sign-in, a session dashboard with per-section and per-student metrics, read-only attempts, a question bank upload (CSV) and a "View as student" preview.

The black "Demo controls" bar, the sample questions and the sample students exist only in the demo.

## Run it locally

Open `docs/index.html` in a browser, or serve the folder:

```
python3 -m http.server 8000 --directory docs
```

## Automatic checks

`tests/demo.test.js` opens the demo in a real browser and checks the sign-in, a full sitting, formulas, the bank upload and builder, the settings, live monitoring, direct links, the tour, the downloads and the layout in all nine themes. GitHub runs it after every change in Chromium, Firefox and WebKit (see the Actions tab). To run it yourself:

```
npm install --no-save playwright && npx playwright install chromium
node tests/demo.test.js
```

`tests/bank-cases.json` holds bank files with the result every version must give. It is made by the Raspberry Pi version (`tests/make_bank_cases.py` on the `pi-app` branch) and must be the same file on both branches.

## Question bank CSV format

```
section,points,question,option_a,option_b,option_c,option_d,correct
Circuits,2,"Question text",Option A,Option B,Option C,Option D,B
```

`points` must be 1, 2 or 4 and `correct` must be A, B, C or D.

Author: Moinuddeen.
