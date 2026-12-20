#!/usr/bin/env python3
"""Admin commands run on the Pi itself:  python3 app/manage.py set-password"""
import argparse
import getpass
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exam_core import Exam, ExamError  # noqa: E402


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["set-password"])
    parser.add_argument("--data", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"))
    args = parser.parse_args()
    exam = Exam(args.data)
    first = getpass.getpass("New host password (at least 10 characters): ")
    if first != getpass.getpass("Type it again: "):
        sys.exit("The two passwords do not match.")
    try:
        exam.set_password(first)
    except ExamError as exc:
        sys.exit(exc.message)
    print("Host password saved. Anyone signed in as host has been signed out.")


if __name__ == "__main__":
    main()
