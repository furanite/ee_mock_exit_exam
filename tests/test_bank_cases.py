"""The shared bank cases (tests/bank-cases.json) must match what this version's reader does today.

The same file is tested against the GitHub demo's reader on the `main` branch, which keeps the versions the same."""
import json
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))


class SharedBankCases(unittest.TestCase):
    def test_file_matches_the_reader(self):
        r = subprocess.run([sys.executable, os.path.join(HERE, "make_bank_cases.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr or r.stdout)

    def test_cases_cover_good_and_bad_files(self):
        cases = json.load(open(os.path.join(HERE, "bank-cases.json"), encoding="utf-8"))["cases"]
        self.assertGreaterEqual(len(cases), 20)
        self.assertTrue(any(c["errors"] for c in cases) and any(not c["errors"] and c["questions"] for c in cases))
        self.assertEqual(len({c["name"] for c in cases}), len(cases))


if __name__ == "__main__":
    unittest.main()
