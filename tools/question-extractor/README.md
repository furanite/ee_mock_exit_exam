# Question extractor

Turns Word and PDF question papers into a question bank for the EE mock exit exam app.

It is one file: [`dist/question-extractor.html`](dist/question-extractor.html). Download it, double-click it, and it opens in your browser (Chrome or Edge). It needs no installation and no internet, and no file leaves the computer.

There are two copies of the same tool:

- **Offline copy:** `dist/question-extractor.html`, one file with everything inside it.
- **Hosted copy:** `docs/question-extractor/`, served by GitHub Pages with the demo. It is a small page plus separate files, so it opens quickly. Its content-security rule allows the page to talk to its own site only, so it cannot send a question paper anywhere. It also offers the offline copy as a download.

`npm run build` writes both.

## How to use it

1. **Add the files.** Drop Word (`.docx`) or PDF files on the page. You can add several, one per subject.
2. **Set the section** for each file on the left (Circuits, Electronics, and so on), and the points to give a question when the file does not state a difficulty.
3. **Go through what is flagged.** Press "Next to deal with" to jump from one flagged question to the next. The original text or page is shown beside each question.
   - **Needs fixing** (red): the question cannot go into the exam yet. For example it has no marked answer, it does not have exactly four options, or a picture stands where text should be.
   - **Needs checking** (amber): the tool read it, but something is unusual. Compare it with the original and tick the box.
   - **Ready** (green): it passed every check.
   - **Left out** (grey): a copy of another question, or one you chose to leave out.
4. **Download "Exam app file".** It is a ZIP with `questions.csv` and the pictures. Upload it as the question bank on the host screen of the exam app. Only Ready questions are in it.

"Save my work" downloads a file you can drop back on the page later to continue. "Excel workbook" gives every question with its status, plus a sheet of everything that needs attention and a sheet of the text that was not used.

## What it reads

| In the file | How it is read |
|---|---|
| Question numbers | `1.`, `1)`, `Q1.`, `Q1 (E).`, `Question 1:`, `2.10`, and Word's automatic numbering |
| Options | `A.`, `A)`, `(a)`, `a.` on separate lines, on one line, or in two columns; Word's automatic lettering; bullet lists |
| The answer | an `Answer: B` line; an answer list such as `1. B  2. C` or `2.1c, 2.2d` at the end; the one option that is **bold**, highlighted, coloured or underlined; `(correct answer)`; a star or tick |
| Difficulty | `(E)`, `(I)`, `(C)` or a word after the number: 1, 2 and 4 points |
| Explanations | lines starting `Explanation:`, `Note:`, `Hint:`, `Solution:` |
| Formulas | Word equations become `$...$` formulas, which the exam app draws as mathematics; subscripts and superscripts are kept |
| Pictures in Word | taken out at original quality and attached to their question |
| Pictures in PDF | cut from the page; when one picture holds all four options it is cut into one strip per option |
| Scanned pages | read by text recognition, as a first draft only |

Section headings are kept as each question's topic. Page numbers and repeated headers are removed.

## What you still have to do

- **Scanned pages.** Text recognition gets ordinary words mostly right and symbols, fractions and subscripts often wrong, and it cannot find diagrams. Every scanned question is flagged. Correct it against the page shown beside it, and drag a box around a diagram on the page to attach it. If you can get the original Word file, use that.
- **Pictures that stand for text.** When an option, an answer or a symbol such as Ω is a picture in the file, the tool shows the picture and asks you to type it. Symbols are typed once per file ("symbol pictures to type").
- **Questions that do not fit the exam app.** The app needs exactly four options and one answer. True/false and five-option questions are flagged; change them or leave them out.
- **Whether an answer is right.** The tool checks the form of each question. It does not solve it. A wrong answer key in the file stays wrong.
- **"Lines not used".** Open this list once per file. It holds every line that did not end up in a question. If a question appears there, the tool missed it.

Use the Word file when you have both Word and PDF. A PDF loses automatic numbering and some formatting, so more needs checking.

## For developers

```
npm install
npm test          # parser checks on made-up papers
npm run build     # writes dist/question-extractor.html and docs/question-extractor/
```

- `src/docx.js` reads the Word XML directly (runs, automatic numbering, equations, pictures).
- `src/pdf.js` uses pdf.js for characters, fonts and positions, and the rendered page for colour, highlights and picture crops. `src/ocr.js` runs tesseract.js on scanned pages.
- `src/parse.js` turns either one into questions with the same rules, and reports every line it did not use.
- `src/model.js` holds the checks that decide what may be exported. `src/export.js` writes the ZIP in the format of `BANK_FORMAT.md`.

The built page embeds pdf.js and tesseract.js with its English data (Apache-2.0), JSZip, ExcelJS and KaTeX (MIT). `build.mjs` patches two lines of the tesseract.js worker so that it runs from the page itself instead of downloading its engine; the build stops with a message if a new version no longer matches.

Do not commit question papers to this repository: it is public.
