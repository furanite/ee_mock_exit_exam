# Raspberry Pi setup

The app needs only Python, which Raspberry Pi OS already includes. Use Raspberry Pi OS Bookworm or newer (Python 3.11 or newer): those are the versions the automatic tests run on. Nothing is downloaded at run time, so the Pi does not need internet access once the files are on it.

## Quick install (recommended)

Copy the unpacked repository (branch `pi-app`) to the Pi on a USB stick, open a terminal in that folder, and run:

```
sudo bash deploy/install.sh
```

It asks for the host password and does everything in sections 1 to 4 and 7 below: copies the app to `/opt`,
creates the service user, makes an HTTPS certificate signed by a certificate authority that exists only on this
Pi, names the Pi so it answers at `https://exam.local`, sets the time zone to Asia/Riyadh, and starts the
service. It needs no internet, and it is safe to run again after copying a newer version.

- `sudo bash deploy/install.sh --backup-dir /mnt/exam-backup` also turns on USB backups (section 8).
- `sudo bash deploy/install.sh --no-https` installs with plain HTTP on port 8080.
- To make the Pi its own Wi-Fi network, see section 11.

After installing, sign in at `https://exam.local/host` (username `admin`), open **System health**, and correct
the date and time if it says so. The Pi has no battery clock, so do this at the start of each exam day.

**Browser warning.** Until a lab computer is told to trust this Pi's certificate authority, its browser shows a
warning once; the connection is encrypted either way. To remove the warning, download the CA certificate on
that computer from `http://exam.local/ca.crt` (also linked on System health) and install it as a trusted root
(Windows: open the file, Install Certificate, Local Machine, Trusted Root Certification Authorities).
The CA's private key stays in `/etc/ee-exam/ca` on the Pi, readable by root only.

The sections below describe the same steps done by hand, and the options.

## 1. Copy the app to the Pi

On a computer with internet, download this repository (branch `pi-app`) as a ZIP, copy it to the Pi by USB stick, and unpack it so the files are in `/opt/ee_mock_exit_exam`:

```
sudo mkdir -p /opt/ee_mock_exit_exam
sudo cp -r app deploy /opt/ee_mock_exit_exam/
```

## 2. Create the service user and data folder

```
sudo useradd --system --no-create-home --shell /usr/sbin/nologin exam
sudo mkdir -p /var/lib/ee-exam
sudo chown exam:exam /var/lib/ee-exam
sudo chmod 700 /var/lib/ee-exam
```

## 3. Set the host password

```
sudo -u exam python3 /opt/ee_mock_exit_exam/app/manage.py set-password --data /var/lib/ee-exam
```

Use at least 10 characters. A long phrase is best. The password is stored only as a salted scrypt hash. Run the same command again to reset a forgotten password.

## 4. Start the app and make it start on boot

```
sudo cp /opt/ee_mock_exit_exam/deploy/ee-exam.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ee-exam
sudo systemctl status ee-exam
```

Find the Pi's address with `hostname -I`. Then:

- Students open `http://<pi-address>:8080/`
- The host opens `http://<pi-address>:8080/host`

Give the Pi a fixed address on the lab network (a DHCP reservation on the router is the simplest way).

## 5. Run an exam

1. Sign in at `/host`.
2. **Question bank**: write questions in the built-in editor, or upload a CSV, or a ZIP with one CSV and its pictures. A sample is offered for download in that panel.
3. **Allowed students** (optional): type or paste the student IDs, one per line (a name after a comma is optional), or upload a CSV with `student_id,name`. Only those IDs can then sign in.
   To make the question bank from Word or PDF papers, open **Question bank** and choose **Make a bank from Word or PDF papers**.
4. **Exam settings**: session name, time allowed, pass mark, look, instructions, formula sheet, and how many 1, 2 and 4 point questions each section has. If the bank has more questions than that, they are picked at random when the exam opens. Every student gets the same picked set unless you turn that off; a separate switch gives each student a different order.
5. **View as student** to check it. Nothing is recorded in this mode.
6. **Open the exam**. From here the bank and settings are locked.
7. Watch the dashboard, or open **Live monitoring** for one tile per student: amber means away from the exam window, violet means more than 4 minutes on one question, red means the student's computer stopped checking in. Rows are also flagged when a student leaves the exam window. **Extra time** adds minutes for one student. If a student's computer fails, use **Allow sign-in again** on their row; without that, a second sign-in with an ID that is already in use is refused.
8. **Close the exam**, then **Download all results (ZIP)** or **Excel report with charts**. The same folder and ZIP are also kept on the Pi in `/var/lib/ee-exam/exports`.
9. Students see their own score right after submitting unless you switch off **Show results right after submitting** in Exam settings. In **Exam settings** also choose what students may see later at `/results` (nothing, their scores, or scores with an answer review) and whether `/practice` is open. Students need their ID and the result code shown at the end of their exam.
10. **New session** keeps the bank and settings and starts with no students. Old sessions stay available under **Past sessions**.

## 6. Lock the Pi down

The app has its own protections (listed in the README), but the Pi and the network matter just as much:

- Keep the Pi on the lab network only, with no internet route. Do not forward any port to it.
- Change the default password of the Pi's own login, and turn off SSH if you do not use it (`sudo systemctl disable --now ssh`).
- Turn on the firewall so that only the exam port is reachable:
  ```
  sudo apt install ufw        # needs internet once, or install from a downloaded package
  sudo ufw default deny incoming
  sudo ufw allow 8080/tcp
  sudo ufw enable
  ```
- Keep the Pi physically out of reach during the exam. Anyone who can take the SD card can read the question bank, because the answers have to be stored on it.
- Use a wired lab network or a Wi-Fi network with its own password that students do not know for other devices. See the next section about encryption.

## 7. Optional: HTTPS

By default the app uses plain HTTP, which is normal for a closed lab network, but it means someone else on the same network with the right tools could read traffic, including the host password as it is typed. To encrypt everything, create a certificate once on the Pi and start the server with it:

```
sudo -u exam openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
  -keyout /var/lib/ee-exam/key.pem -out /var/lib/ee-exam/cert.pem \
  -subj "/CN=ee-exam" -addext "subjectAltName=IP:<pi-address>"
```

Then add `--cert /var/lib/ee-exam/cert.pem --key /var/lib/ee-exam/key.pem` to the `ExecStart` line in `/etc/systemd/system/ee-exam.service`, run `sudo systemctl daemon-reload && sudo systemctl restart ee-exam`, and use `https://` addresses. Browsers show a warning for a self-made certificate the first time; accept it once on each lab computer, or have IT install the certificate on them.

## 8. Back up

Everything is in `/var/lib/ee-exam` (`exam.sqlite3` plus `exports/`). SD cards do fail, so keep a copy elsewhere.

The app can copy the database and the exports to a USB stick by itself. Mount the stick at a fixed place the `exam` user can write to, for example `/mnt/exam-backup`, then in `/etc/systemd/system/ee-exam.service` add ` --backup-dir /mnt/exam-backup` to the `ExecStart` line and add the same folder to `ReadWritePaths` (`ReadWritePaths=/var/lib/ee-exam /mnt/exam-backup`). Run `sudo systemctl daemon-reload && sudo systemctl restart ee-exam`. A backup is then made every time an exam is closed, and the host screen gets a **Back up now** button that shows the time of the last backup.

## 9. Update or test

```
cd /opt/ee_mock_exit_exam && python3 -m unittest discover -s tests   # only if you also copied the tests folder
sudo systemctl restart ee-exam                                        # after replacing the app folder
sudo journalctl -u ee-exam -n 50                                      # recent log lines
```

## 10. Offline updates (optional)

With this turned on, the main account can update the app from the host screen by uploading one file
(**System health**, "Software update"). No internet and no terminal are needed on exam sites.

How it is kept safe: every update file carries a digital signature. The Pi holds only the *public* half of the
key, in a file the app itself cannot change. The private half stays with the maintainer and never goes on a Pi.
A file that is changed, incomplete, older than what is running, or signed by anyone else is refused. The
installed app in `/opt` is never modified; an update is unpacked in the data folder, checked against its
signature again at every start, tried once, and only then run. If any check fails, the installed version runs.

One time, on the maintainer's computer (not the Pi):

```
python3 tools/make_update.py new-key --key update-private.key
```

Keep `update-private.key` secret, with a copy somewhere safe. The command prints the public key (64 characters).

One time, on each Pi:

```
sudo mkdir -p /etc/ee-exam
echo "PASTE-THE-PUBLIC-KEY-HERE" | sudo tee /etc/ee-exam/update.pub
sudo chmod 644 /etc/ee-exam/update.pub
```

The service file in `deploy/` already starts the app through `app/launch.py` with
`--update-key /etc/ee-exam/update.pub`. Without that file, updates by upload simply stay off.

For each release, on the maintainer's computer:

```
python3 tools/make_update.py build --key update-private.key --notes "What changed"
```

This writes `ee-exam-update-<version>.zip`. Take it to the Pi's network on a USB stick, sign in as `admin`, open
**System health**, choose the file, then **Apply and restart**. The exam must be closed. To go back, use
**Remove updates** on the same screen: the Pi returns to the version installed in `/opt`.

## 11. The Pi as its own Wi-Fi network (optional)

For a small room with no network at all, the Pi can be the Wi-Fi access point. Students join the Wi-Fi and open
`https://exam.local`. The network has no internet, and the Pi is told never to pass traffic on to any other network.

```
sudo bash deploy/setup-wifi.sh "EE-Exam" "a-wifi-password"
sudo bash deploy/setup-wifi.sh --remove          # to undo it
```

Limits to know before using it for a class:

- The Wi-Fi chip built into a Raspberry Pi serves roughly 10 to 20 devices well. For more students, use the lab's
  wired network or a separate access point with the Pi plugged into it.
- It needs Raspberry Pi OS Bookworm or newer (NetworkManager).
- While it is an access point, the Pi cannot join another Wi-Fi network.
- These two scripts could not be tried on a real Pi when they were written. Rehearse them before an exam day.

## 12. Rehearsal with simulated students (do this once before the first real exam)

This shows whether your Pi, on your network, copes with a full class. It takes about 15 minutes.

1. On the host screen start a **new session**, upload a question bank, set the counts and **open the exam**.
   Leave the allowed-student list empty and sign-in codes off for this rehearsal.
2. On the Pi, in a terminal:

   ```
   cd /opt/ee_mock_exit_exam
   python3 tools/load_test.py --url https://127.0.0.1 --insecure --students 100 --host-password "your host password"
   ```

   One hundred simulated students sign in over a minute, answer every question with a few seconds of thinking,
   and submit. Watch the host dashboard and the live monitor on another computer while it runs.
3. The last line says **PASS**, **PASS, BUT SLOW** or **FAIL**, above a table of how long the Pi took to answer.
   Under one second for 95% of requests is comfortable. Send the whole output to the maintainer if it is not a PASS.
4. While it runs, also sign in from two or three real lab computers as students (any IDs) and answer a few
   questions, to check the network between the lab and the Pi, which the simulated students do not use.
5. Download the results once (to check the export), then **close the exam and start a new session**, so the
   rehearsal attempts (IDs starting 99) stay out of real results.

On the development machine (4 processor cores, not a Pi) 100 simulated students answering a 120-question exam
much faster than real students finished with no errors, 95% of requests answered within 5 ms. A Raspberry Pi is
slower, which is why this rehearsal on the real device matters.
