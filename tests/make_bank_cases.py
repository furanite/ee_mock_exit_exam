#!/usr/bin/env python3
"""Rebuilds tests/bank-cases.json: bank files (good and bad) with the result every version of the exam must give.

The Raspberry Pi version (Python) and the GitHub demo (JavaScript) each have their own code for reading a bank file.
This file is how they are kept the same: both test suites read it, and it is identical on the `pi-app` and `main`
branches. The expected results are produced here by the Pi's reader, which is the reference.

    python3 tests/make_bank_cases.py          # rewrite the file after changing the bank format
    python3 tests/make_bank_cases.py --check  # fail if the file no longer matches the Pi's reader
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "app"))
import exam_core  # noqa: E402

H = "section,points,question,option_a,option_b,option_c,option_d,correct"
Q1 = 'Circuits,1,"What is the unit of resistance?",Volt,Ohm,Farad,Henry,B'
Q2 = "Electronics,2,Forward drop of a silicon diode?,0.3 V,0.7 V,1.4 V,5 V,b"
Q4 = 'Digital Systems,4,"Two\'s complement of -37, in 8 bits?",1101 1011,1010 0101,1101 1010,0010 0101,A'

CASES = [
    ("three good questions", "\n".join([H, Q1, Q2, Q4]) + "\n"),
    ("Windows line endings and a byte order mark", "\ufeff" + "\r\n".join([H, Q1, Q2]) + "\r\n"),
    ("header in capitals with spaces", "Section, Points ,QUESTION,Option_A,option_b,option_c,option_d,Correct\n" + Q1 + "\n"),
    ("quotes, commas and a line break inside a cell", H + '\nCircuits,2,"He said ""V = IR"",\nthen left.","1, 2","3, 4",5,6,C\n'),
    ("symbols and a formula", H + "\nElectromagnetics,2,\"A 10 Ω load with $Z_0 = 50\\,\\Omega$ and 20 µF\",−1,+1,½,∞,D\n"),
    ("spaces around every cell", H + "\n  Circuits , 1 ,  What is 1+1?  , 1 , 2 , 3 , 4 ,  b \n"),
    ("blank lines between rows", H + "\n\n" + Q1 + "\n\n\n" + Q2 + "\n\n"),
    ("empty trailing columns from a spreadsheet", H + ",,,\n" + Q1 + ",,,\n" + Q2 + ",,\n"),
    ("all optional columns", H + ",image,outcome,explanation,practice,image_a,image_b,image_c,image_d,explanation_image\n" + Q1 + ",,SO1,Because R = V/I.,,,,,,\n" + Q2 + ",,,,,,,,,\n"),
    ("optional columns in another order", H + ",practice,outcome\n" + Q1 + ",no,SO2\n" + Q2 + ",,\n"),
    ("practice rows are left out of the exam", H + ",practice\n" + Q1 + ",yes\n" + Q2 + ",\n" + Q4 + ",TRUE\n"),
    ("sections keep the order they first appear in", "\n".join([H, Q4, Q1, Q4.replace("-37", "-38"), Q2]) + "\n"),
    ("empty file", ""),
    ("header only", H + "\n"),
    ("wrong header", "topic,marks,question,a,b,c,d,answer\n" + Q1 + "\n"),
    ("unknown extra column", H + ",difficulty\n" + Q1 + ",hard\n"),
    ("the same optional column twice", H + ",outcome,outcome\n" + Q1 + ",a,b\n"),
    ("points that are not 1, 2 or 4", H + "\nCircuits,3,Q?,a,b,c,d,A\nCircuits,0,Q2?,a,b,c,d,A\nCircuits,two,Q3?,a,b,c,d,A\nCircuits,1.0,Q4?,a,b,c,d,A\n"),
    ("missing question or option", H + "\nCircuits,1,,a,b,c,d,A\nCircuits,1,Q?,a,,c,d,A\n" + Q1 + "\n"),
    ("correct answer that is not A to D", H + "\nCircuits,1,Q?,a,b,c,d,E\nCircuits,1,Q2?,a,b,c,d,AB\nCircuits,1,Q3?,a,b,c,d,\nCircuits,1,Q4?,a,b,c,d,2\n"),
    ("too few and too many columns", H + "\nCircuits,1,Q?,a,b,c,A\nCircuits,1,Q2?,a,b,c,d,A,extra\n"),
    ("empty section and a section name that is too long", H + "\n,1,Q?,a,b,c,d,A\n" + "S" * 61 + ",1,Q2?,a,b,c,d,A\n" + "S" * 60 + ",1,Q3?,a,b,c,d,A\n"),
    ("text that is too long", H + "\nCircuits,1," + "q" * 2001 + ",a,b,c,d,A\nCircuits,1,Q2?," + "o" * 501 + ",b,c,d,A\nCircuits,1," + "q" * 2000 + "," + "o" * 500 + ",b,c,d,A\n"),
    ("a picture named in a plain CSV", H + ",image\n" + Q1 + ",fig1.png\n" + Q2 + ",\n"),
    ("an option picture named in a plain CSV", H + ",image_a\nCircuits,1,Which diagram?,,b,c,d,A,a.png\n"),
    ("good and bad rows mixed", "\n".join([H, Q1, "Circuits,5,Bad points?,a,b,c,d,A", Q2, "Circuits,1,Bad answer?,a,b,c,d,Z", Q4]) + "\n"),
]


def expected(text):
    questions, errors = exam_core.parse_bank_csv(text.lstrip("\ufeff"))
    exam = [q for q in questions if not q.get("practice")]
    sections = []
    for q in exam:
        if q["section"] not in sections:
            sections.append(q["section"])
    return {
        "errors": errors,
        "practice": len(questions) - len(exam),
        "sections": sections,
        "questions": [[q["section"], q["points"], q["text"], list(q["options"]), q["correct"]] for q in exam],
    }


def build():
    return {"about": "Shared bank-reading checks. Made by tests/make_bank_cases.py from the Pi's reader. Do not edit by hand.",
            "cases": [dict(name=name, csv=text, **expected(text)) for name, text in CASES]}


if __name__ == "__main__":
    path = os.path.join(HERE, "bank-cases.json")
    new = json.dumps(build(), ensure_ascii=False, indent=1) + "\n"
    if "--check" in sys.argv:
        sys.exit(0 if open(path, encoding="utf-8").read() == new else "tests/bank-cases.json is out of date. Run: python3 tests/make_bank_cases.py")
    open(path, "w", encoding="utf-8").write(new)
    print(len(CASES), "cases written")
