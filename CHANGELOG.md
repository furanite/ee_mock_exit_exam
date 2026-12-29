# Changes to the GitHub demo

The version number is shown under the author's name.

## 1.6.0 (29 December 2026)
- Accessibility: every screen in all nine themes passes the automatic WCAG 2.1 A and AA checks (axe). Fixed: two texts that were too faint, seven controls whose spoken name did not include the words shown on them, a scrolling alert list that the keyboard could not reach, a solid focus ring on every text box, focus that stays inside an open dialog or drawer, and focus that returns to the button that opened it. A whole exam can be sat with the keyboard alone. Not yet tried with a screen reader.
- Automatic checks: 15 browser checks of the demo (tests/demo.test.js) run on GitHub after every change, in Chromium, Firefox and WebKit.
- The bank reader now agrees with the Raspberry Pi version on 26 shared cases (tests/bank-cases.json). Two differences were fixed: points written as 1.0 are refused, and a file with only a header row is reported.
- Guided tour: offered on the first visit and from "Take the tour" in the demo controls. Thirteen short steps point at the themes, the two views, the question bank, the settings, question quality, live monitoring and the downloads. It works with the keyboard and can be skipped.
- Sample downloads on the host dashboard: the Excel report and the full export ZIP, made by the Raspberry Pi version from a made-up session of 32 pretend students. A 40-question sample CSV with formulas is on the Question bank screen.
- Live monitoring is now inside the host dashboard and is the same screen as on the Raspberry Pi, driven by pretend students. The separate mockup page now leads there, and a link with #view=host&show=live opens it directly.
- Question bank builder on the host screen: write questions on screen with a live preview (formulas and an optional picture), edit or delete them, use them in the demo, or download them as a CSV (or a ZIP when there are pictures) that the Raspberry Pi version also reads.
- An uploaded question bank, with its pictures and the exam settings, is kept in the browser, so reloading the page no longer loses it. The Question bank screen says so and has a button to remove it.
- Direct links: the address now carries the theme, logo and view (for example #theme=H&logo=C&view=host), and "Copy link to this view" in the demo controls copies it.
- Formulas: text between $...$ in a question or an option is drawn as mathematics, as in the Pi version (KaTeX, bundled).
- Fonts are now part of the demo itself, so it looks the same with no internet and nothing is requested from Google.

## 1.5.0 (25 December 2026)
- The header says "Author" instead of "Made by", and shows the version number.
- Allowed students: the host can limit sign-in to a list of student IDs.
- Pictures in answer options: the bank columns image_a to image_d are read and shown. The explanation_image column is accepted.
- The question extractor (Word and PDF papers to a question bank) is linked from the Question bank screen.

## 1.4.0 (24 December 2026)
- Students can move back and forward between questions, see answered and unanswered counts, and see their result right after submitting.
- Pictures in questions, uploaded as a ZIP with the CSV file.
- Question by question metrics on the host dashboard.
- Password screen in front of the demo.

## 1.0.0 (21 December 2026)
- First demo: nine looks, student exam, host dashboard, question bank upload, "View as student".
