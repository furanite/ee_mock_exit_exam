# Question bank file format

The same file works in every version: the Raspberry Pi exam app, the GitHub demo and the home practice version.

## The file

Upload either of these:

- **A CSV file**, when no question has a picture.
- **An Excel workbook (.xlsx)**, Pi app only for now: the first sheet, with the same header row and columns as the CSV. Only cell values are read. Old .xls files are refused.
- **A ZIP file** holding exactly one CSV file (on the Pi app, or one Excel workbook) plus the pictures it names, when any question has a picture. The files may sit in folders inside the ZIP; pictures are matched by file name only, ignoring upper and lower case.

## Columns

```
section,points,question,option_a,option_b,option_c,option_d,correct,image,outcome,explanation,practice
Circuits,2,"In the circuit shown, what is the voltage across R2?",4 V,6 V,8 V,12 V,C,divider.png,LO1 Circuits,"Voltage divider: 12 × 8/(4+8)",no
```

The first row is the header. The first eight columns are required and must be in this order. The others are optional; use any of them, in any order, after `correct`: `image`, `outcome`, `explanation`, `practice`, `image_a`, `image_b`, `image_c`, `image_d`, `explanation_image`.

| Column | Required | Rule |
|---|---|---|
| `section` | yes | Section name, up to 60 characters. |
| `points` | yes | 1, 2 or 4. |
| `question` | yes | Up to 2000 characters. |
| `option_a` to `option_d` | yes | All four are needed, up to 500 characters each. An option's text may be left empty only when that option has a picture (`image_a` to `image_d`). |
| `correct` | yes | A, B, C or D. |
| `image` | no | File name of this question's picture inside the same ZIP, for example `fig1.png`. Leave empty for no picture. One picture per question; several questions may share one picture. |
| `outcome` | no | Learning-outcome tag used in reports, up to 80 characters. |
| `explanation` | no | Shown in practice mode and in the answer review, up to 2000 characters. |
| `image_a` to `image_d` | no | File name of a picture for option A, B, C or D, shown under the option's text. Added in version 1.6. |
| `explanation_image` | no | File name of a picture shown with the explanation. Students never receive it during the exam. Added in version 1.6. |
| `practice` | no | `yes` keeps the question for practice only; it is never drawn for the exam. |

## Pictures

- Types: PNG, JPEG, GIF or WebP. The file's real content is checked, not just its name. SVG is not accepted.
- Size: up to 2 MB per picture. The ZIP may be up to 30 MB, and up to 60 MB unpacked.
- A row that names a picture in a plain CSV upload is refused with a message asking for a ZIP.
- A row that names a picture missing from the ZIP is refused.
- Files in the ZIP that no row names are ignored.
- A question can have one picture of its own, one for each option and one for its explanation. All of them are optional.
- A reader that does not know the columns `image_a` to `image_d` and `explanation_image` must refuse the file rather than drop the pictures, because an option may be only a picture.

## Other rules

- Text is UTF-8. Put a cell in double quotes when it contains a comma; write a double quote inside a cell as two double quotes.
- Up to 2000 questions per bank.
- Formulas written as `$...$` are drawn as mathematics in the Pi version and in the GitHub demo (question text and options). Write `\$` for a plain dollar sign.

A ready-made example is `docs/samples/sample-bank.zip` on the `main` branch.
