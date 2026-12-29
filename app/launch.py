#!/usr/bin/env python3
"""Starts the exam server. Use this instead of server.py when offline updates are wanted:

    python3 app/launch.py --data /var/lib/ee-exam --update-key /etc/ee-exam/update.pub  [other server options]

If a signed update has been installed from the host screen, it is checked against its signature again, file by
file, tried once, and then run. If anything is wrong the installed version runs instead and the reason is shown
on the System health screen. The installed version (this folder) is never changed by an update.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import updates  # noqa: E402
from exam_core import VERSION  # noqa: E402


def option(name, default=None):
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == name and i + 1 < len(args):
            return args[i + 1]
        if a.startswith(name + "="):
            return a.split("=", 1)[1]
    return default


def main():
    data_dir = os.path.abspath(option("--data", os.path.join(os.path.dirname(HERE), "data")))
    key_path = option("--update-key")
    target = HERE
    if key_path:
        try:
            staged = updates.verify_staged(data_dir, updates.read_public_key(key_path), VERSION)
            if staged:
                # try it before trusting it with exam day: it must at least load completely
                check = subprocess.run([sys.executable, "-B", os.path.join(staged, "server.py"), "--check"], capture_output=True, timeout=60)
                if check.returncode != 0:
                    raise updates.UpdateError("the update does not start: " + check.stderr.decode("utf-8", "replace").strip()[-300:])
                target = staged
                updates.set_status(data_dir, "running", os.path.basename(os.path.dirname(staged)))
        except (updates.UpdateError, OSError, subprocess.SubprocessError) as exc:
            pend = updates.pending(data_dir)
            updates.set_status(data_dir, "rejected", pend.get("current") or "", str(exc))
            print("Update not used: %s. Running the installed version %s." % (exc, VERSION), file=sys.stderr, flush=True)
    os.environ["EE_EXAM_LAUNCHER"] = "1"
    os.environ["EE_EXAM_BASE_VERSION"] = VERSION
    # -B: an update never reads or writes compiled caches, which its signature cannot cover
    os.execv(sys.executable, [sys.executable] + (["-B"] if target != HERE else []) + [os.path.join(target, "server.py")] + sys.argv[1:])


if __name__ == "__main__":
    main()
