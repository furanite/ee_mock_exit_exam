"""Builds the Excel workbook of results: a dashboard with charts plus detailed, filterable sheets.

Uses the bundled XlsxWriter library (app/vendor/xlsxwriter, BSD licence, pure Python), so nothing needs installing.
"""
import io
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor"))
import xlsxwriter  # noqa: E402

NAVY, ORANGE, GREEN, RED, AMBER, GREY, LIGHT = "#0C2A4D", "#F26B1F", "#1E7B45", "#B42318", "#D98A00", "#5B6779", "#EEF2F7"
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
POINT_LEVELS = (1, 2, 4)


def _mins(seconds):
    return None if seconds is None else round(seconds / 60, 1)


def _frac(percent):
    return None if percent is None else percent / 100


def build(ov, details):
    """Returns the workbook as bytes. `ov` is the session overview, `details` the full attempt records."""
    buf = io.BytesIO()
    # strings are never turned into formulas or links, so text typed by students or in the bank cannot run anything
    wb = xlsxwriter.Workbook(buf, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False})
    wb.set_properties({"title": "%s results" % ov["session"]["name"], "subject": "EE Mock Exit Exam", "author": "EE Mock Exit Exam",
                       "company": "Prince Mohammad Bin Fahd University"})
    f = _formats(wb)
    ses, st = ov["session"], ov["stats"]
    done = [d for d in details if d["status"] == "submitted"]
    sections = [s["section"] for s in ov["sections"]]
    outcomes = [o["outcome"] for o in ov["outcomes"]]

    dash = wb.add_worksheet("Dashboard")
    students = wb.add_worksheet("Students")
    sec_ws = wb.add_worksheet("Sections")
    out_ws = wb.add_worksheet("Outcomes") if outcomes else None
    q_ws = wb.add_worksheet("Questions")
    ans_ws = wb.add_worksheet("Answers")
    inv_ws = wb.add_worksheet("Invigilation")
    data = wb.add_worksheet("Chart data")

    _students_sheet(students, f, done + [d for d in details if d["status"] != "submitted"], sections, ses)
    _sections_sheet(wb, sec_ws, f, ov, done, sections)
    if out_ws:
        _outcomes_sheet(wb, out_ws, f, ov, done, outcomes)
    _questions_sheet(q_ws, f, ov)
    _answers_sheet(ans_ws, f, details)
    _invigilation_sheet(inv_ws, f, details)
    _dashboard(wb, dash, data, f, ov, done, sections, outcomes)
    for ws in (students, sec_ws, q_ws, ans_ws, inv_ws) + ((out_ws,) if out_ws else ()):
        ws.set_landscape()
        ws.fit_to_pages(1, 0)
        ws.set_footer("&L%s&RPage &P of &N" % ses["name"].replace("&", "&&"))
    dash.activate()
    wb.close()
    return buf.getvalue()


def _formats(wb):
    base = {"font_name": "Calibri", "font_size": 11, "valign": "vcenter"}

    def fmt(**kw):
        return wb.add_format(dict(base, **kw))
    return {
        "title": fmt(bold=True, font_size=20, font_color="#FFFFFF", bg_color=NAVY),
        "subtitle": fmt(font_size=11, font_color="#DCE6F2", bg_color=NAVY),
        "band": fmt(bg_color=NAVY),
        "accent": fmt(bg_color=ORANGE),
        "kpi_label": fmt(font_size=10, font_color=GREY, bg_color=LIGHT, align="center", top=1, left=1, right=1, border_color="#D5DCE6"),
        "kpi_value": fmt(bold=True, font_size=22, font_color=NAVY, bg_color=LIGHT, align="center", left=1, right=1, border_color="#D5DCE6"),
        "kpi_pct": fmt(bold=True, font_size=22, font_color=NAVY, bg_color=LIGHT, align="center", num_format='0.0"%"', left=1, right=1, border_color="#D5DCE6"),
        "kpi_note": fmt(font_size=9, font_color=GREY, bg_color=LIGHT, align="center", bottom=1, left=1, right=1, border_color="#D5DCE6"),
        "h2": fmt(bold=True, font_size=13, font_color=NAVY, bottom=2, bottom_color=ORANGE),
        "head": fmt(bold=True, font_color="#FFFFFF", bg_color=NAVY, border=1, border_color="#FFFFFF", text_wrap=True, align="center"),
        "text": fmt(), "wrap": fmt(text_wrap=True, valign="top"), "mono": fmt(font_name="Consolas"),
        "int": fmt(num_format="0", align="center"), "num1": fmt(num_format="0.0", align="center"), "num2": fmt(num_format="0.00", align="center"),
        "pct": fmt(num_format="0%", align="center"), "pct1": fmt(num_format="0.0%", align="center"),
        "center": fmt(align="center"), "note": fmt(italic=True, font_color=GREY, text_wrap=True, valign="top"),
        "pass": fmt(bold=True, font_color=GREEN, bg_color="#DDF0E4", align="center"), "fail": fmt(bold=True, font_color=RED, bg_color="#FBE1E1", align="center"),
        "flag": fmt(font_color="#7A4B00", bg_color="#FDEFC8", text_wrap=True, valign="top"),
        "good": fmt(font_color=GREEN, bg_color="#DDF0E4", align="center"), "bad": fmt(font_color=RED, bg_color="#FBE1E1", align="center"),
        "datetime": fmt(num_format="yyyy-mm-dd hh:mm", align="center"),
    }


def _header(ws, f, headers, widths, row=0):
    ws.set_row(row, 32)
    for col, (name, width) in enumerate(zip(headers, widths)):
        ws.write_string(row, col, name, f["head"])
        ws.set_column(col, col, width)
    ws.freeze_panes(row + 1, 1)


def _put(ws, row, col, value, fmt):
    if value is None or value == "":
        ws.write_blank(row, col, None, fmt)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        ws.write_number(row, col, value, fmt)
    else:
        ws.write_string(row, col, str(value), fmt)


def _excel_time(ts):
    """Local time as an Excel serial date."""
    if not ts:
        return None
    t = time.localtime(ts)
    days = (time.mktime((t.tm_year, t.tm_mon, t.tm_mday, 12, 0, 0, 0, 0, -1)) - time.mktime((1899, 12, 30, 12, 0, 0, 0, 0, -1))) / 86400
    return round(days) + (t.tm_hour * 3600 + t.tm_min * 60 + t.tm_sec) / 86400


def _students_sheet(ws, f, rows, sections, ses):
    headers = ["Student ID", "Name", "Status", "Score", "Points", "Out of", "Result", "Minutes used", "Correct", "Incorrect", "Blank"] + sections + \
              ["1-point accuracy", "2-point accuracy", "4-point accuracy", "Strongest", "Weakest", "Left window", "Copy or paste", "Extra minutes", "Started", "Submitted", "Result code"]
    widths = [14, 24, 12, 10, 8, 8, 12, 10, 9, 9, 8] + [14] * len(sections) + [10, 10, 10, 22, 22, 9, 9, 9, 17, 17, 13]
    _header(ws, f, headers, widths)
    for r, d in enumerate(rows, start=1):
        done = d["status"] == "submitted"
        sec = {s["section"]: s["percent"] for s in d["sections"]}
        lev = {l["points"]: l["percent"] for l in d["levels"]}
        _put(ws, r, 0, d["student_id"], f["mono"])
        _put(ws, r, 1, d["name"], f["text"])
        _put(ws, r, 2, "Submitted" if done else "In progress", f["center"])
        _put(ws, r, 3, _frac(d["percent"]) if done else None, f["pct1"])
        _put(ws, r, 4, d["points"], f["int"])
        _put(ws, r, 5, d["total_points"], f["int"])
        _put(ws, r, 6, ("Passed" if d["passed"] else "Not passed") if done else "", f["pass"] if d["passed"] else f["fail"] if done else f["center"])
        _put(ws, r, 7, _mins(d["seconds_used"]) if done else None, f["num1"])
        for k, key in enumerate(("correct", "incorrect", "unanswered")):
            _put(ws, r, 8 + k, d[key], f["int"])
        c = 11
        for s in sections:
            _put(ws, r, c, _frac(sec.get(s)) if done else None, f["pct"])
            c += 1
        for level in POINT_LEVELS:
            _put(ws, r, c, _frac(lev.get(level)) if done else None, f["pct"])
            c += 1
        for value, fmt in ((d["strongest"], f["text"]), (d["weakest"], f["text"]), (d["flags"]["left_window"], f["int"]), (d["flags"]["copy_paste"], f["int"]), (d["extra_minutes"], f["int"])):
            _put(ws, r, c, value, fmt)
            c += 1
        _put(ws, r, c, _excel_time(d["started_at"]), f["datetime"])
        _put(ws, r, c + 1, _excel_time(d["submitted_at"]), f["datetime"])
        _put(ws, r, c + 2, d["result_code"], f["mono"])
    last = max(1, len(rows))
    ws.autofilter(0, 0, last, len(headers) - 1)
    ws.conditional_format(1, 3, last, 3, {"type": "data_bar", "bar_color": "#F9B48A", "bar_solid": True, "min_type": "num", "min_value": 0, "max_type": "num", "max_value": 1})
    if sections:
        ws.conditional_format(1, 11, last, 10 + len(sections) + 3, {"type": "3_color_scale", "min_color": "#F8B4AE", "mid_color": "#FFF2C2", "max_color": "#B7E1C5",
                                                                     "min_type": "num", "min_value": 0, "mid_type": "num", "mid_value": ses["pass_mark"] / 100, "max_type": "num", "max_value": 1})
    flag_col = 11 + len(sections) + 3 + 2
    ws.conditional_format(1, flag_col, last, flag_col + 1, {"type": "cell", "criteria": ">", "value": 0, "format": f["flag"]})


def _sections_sheet(wb, ws, f, ov, done, sections):
    _header(ws, f, ["Section", "Average", "Lowest", "Highest", "Students at or above the pass mark", "Students"], [28, 11, 11, 11, 20, 10])
    pm = ov["session"]["pass_mark"]
    for r, name in enumerate(sections, start=1):
        vals = [s["percent"] for d in done for s in d["sections"] if s["section"] == name]
        _put(ws, r, 0, name, f["text"])
        _put(ws, r, 1, _frac(sum(vals) / len(vals)) if vals else None, f["pct"])
        _put(ws, r, 2, _frac(min(vals)) if vals else None, f["pct"])
        _put(ws, r, 3, _frac(max(vals)) if vals else None, f["pct"])
        _put(ws, r, 4, sum(1 for v in vals if v >= pm) if vals else None, f["int"])
        _put(ws, r, 5, len(vals), f["int"])
    if sections:
        n = len(sections)
        ws.conditional_format(1, 1, n, 1, {"type": "data_bar", "bar_color": "#A9BDD6", "bar_solid": True, "min_type": "num", "min_value": 0, "max_type": "num", "max_value": 1})
        chart = wb.add_chart({"type": "column"})
        for col, name, colour in ((2, "Lowest", "#B9C7DA"), (1, "Average", NAVY), (3, "Highest", ORANGE)):
            chart.add_series({"name": name, "categories": ["Sections", 1, 0, n, 0], "values": ["Sections", 1, col, n, col], "fill": {"color": colour}, "gap": 80})
        _style(chart, "Lowest, average and highest score by section", pct_axis=True, legend=True)
        ws.insert_chart(n + 3, 0, chart, {"x_scale": 1.5, "y_scale": 1.3})


def _outcomes_sheet(wb, ws, f, ov, done, outcomes):
    _header(ws, f, ["Learning outcome", "Average", "Lowest", "Highest", "Students"], [40, 11, 11, 11, 10])
    for r, name in enumerate(outcomes, start=1):
        vals = [o["percent"] for d in done for o in d["outcomes"] if o["outcome"] == name]
        _put(ws, r, 0, name, f["text"])
        _put(ws, r, 1, _frac(sum(vals) / len(vals)) if vals else None, f["pct"])
        _put(ws, r, 2, _frac(min(vals)) if vals else None, f["pct"])
        _put(ws, r, 3, _frac(max(vals)) if vals else None, f["pct"])
        _put(ws, r, 4, len(vals), f["int"])
    n = len(outcomes)
    ws.conditional_format(1, 1, n, 1, {"type": "data_bar", "bar_color": "#A9BDD6", "bar_solid": True, "min_type": "num", "min_value": 0, "max_type": "num", "max_value": 1})
    chart = wb.add_chart({"type": "bar"})
    chart.add_series({"name": "Average", "categories": ["Outcomes", 1, 0, n, 0], "values": ["Outcomes", 1, 1, n, 1], "fill": {"color": NAVY}, "gap": 60,
                      "data_labels": {"value": True, "num_format": "0%"}})
    _style(chart, "Average score by learning outcome", pct_axis=True, horizontal=True)
    ws.insert_chart(n + 3, 0, chart, {"x_scale": 1.5, "y_scale": max(1.0, 0.25 * n)})


def _questions_sheet(ws, f, ov):
    headers = ["Question ID", "Section", "Points", "Outcome", "Question", "Correct option", "Times shown", "Answered correctly", "Picked A", "Picked B", "Picked C", "Picked D",
               "Average seconds", "Separates strong from weak", "Notes"]
    _header(ws, f, headers, [10, 22, 8, 22, 70, 9, 9, 11, 8, 8, 8, 8, 10, 16, 60])
    items = ov["item_analysis"]
    for r, i in enumerate(items, start=1):
        _put(ws, r, 0, i["qid"], f["int"])
        _put(ws, r, 1, i["section"], f["wrap"])
        _put(ws, r, 2, i["points"], f["int"])
        _put(ws, r, 3, i["outcome"], f["wrap"])
        _put(ws, r, 4, i["text"], f["wrap"])
        _put(ws, r, 5, "ABCD"[i["correct_option"]], f["center"])
        _put(ws, r, 6, i["shown"], f["int"])
        _put(ws, r, 7, _frac(i["percent"]), f["pct"])
        for k in range(4):
            _put(ws, r, 8 + k, i["picks"][k], f["good"] if k == i["correct_option"] else f["int"])
        _put(ws, r, 12, i["avg_seconds"], f["int"])
        _put(ws, r, 13, i["discrimination"], f["num2"])
        _put(ws, r, 14, " ".join(i["flags"]), f["flag"] if i["flags"] else f["wrap"])
    last = max(1, len(items))
    ws.autofilter(0, 0, last, len(headers) - 1)
    ws.conditional_format(1, 7, last, 7, {"type": "data_bar", "bar_color": "#F9B48A", "bar_solid": True, "min_type": "num", "min_value": 0, "max_type": "num", "max_value": 1})
    ws.conditional_format(1, 13, last, 13, {"type": "cell", "criteria": "<", "value": 0, "format": f["bad"]})
    ws.merge_range(last + 2, 0, last + 2, 14, "Green cells mark the correct option. \"Separates strong from weak\" is the share of the strongest 27% of students who answered correctly minus the share of the "
                                              "weakest 27%; above 0.2 is healthy, below 0 means stronger students did worse and the question should be checked.", f["note"])
    ws.set_row(last + 2, 34)


def _answers_sheet(ws, f, details):
    headers = ["Student ID", "Name", "Question number", "Section", "Points", "Outcome", "Question", "Chosen", "Chosen answer", "Correct", "Correct answer", "Result", "Points awarded", "Seconds"]
    _header(ws, f, headers, [14, 22, 9, 22, 8, 20, 60, 8, 28, 8, 28, 10, 9, 9])
    r = 1
    for d in details:
        for i in d["items"]:
            answered = i["choice"] is not None
            _put(ws, r, 0, d["student_id"], f["mono"])
            _put(ws, r, 1, d["name"], f["text"])
            _put(ws, r, 2, i["n"], f["int"])
            _put(ws, r, 3, i["section"], f["text"])
            _put(ws, r, 4, i["points"], f["int"])
            _put(ws, r, 5, i["outcome"], f["text"])
            _put(ws, r, 6, i["text"], f["wrap"])
            _put(ws, r, 7, "ABCD"[i["choice"]] if answered else "", f["center"])
            _put(ws, r, 8, i["options"][i["choice"]] if answered else "", f["wrap"])
            _put(ws, r, 9, "ABCD"[i["correct"]], f["center"])
            _put(ws, r, 10, i["options"][i["correct"]], f["wrap"])
            _put(ws, r, 11, "Right" if i["is_correct"] else "Wrong" if answered else "Blank", f["good"] if i["is_correct"] else f["bad"] if answered else f["center"])
            _put(ws, r, 12, i["awarded"], f["int"])
            _put(ws, r, 13, i["seconds"], f["num1"])
            r += 1
    ws.autofilter(0, 0, max(1, r - 1), len(headers) - 1)


def _invigilation_sheet(ws, f, details):
    names = {"left_window": "Left the exam window", "returned": "Came back to the exam window", "fullscreen_exit": "Left full screen", "copy": "Tried to copy", "paste": "Tried to paste"}
    _header(ws, f, ["Student ID", "Name", "Time", "Event"], [14, 24, 18, 34])
    r = 1
    for d in details:
        for e in d["events"]:
            _put(ws, r, 0, d["student_id"], f["mono"])
            _put(ws, r, 1, d["name"], f["text"])
            _put(ws, r, 2, _excel_time(e["at"]), f["datetime"])
            _put(ws, r, 3, names.get(e["type"], e["type"]), f["text"])
            r += 1
    if r == 1:
        ws.write_string(1, 0, "No events were recorded in this session.", f["note"])
    else:
        ws.autofilter(0, 0, r - 1, 3)


def _style(chart, title, pct_axis=False, legend=False, horizontal=False):
    chart.set_title({"name": title, "name_font": {"name": "Calibri", "size": 12, "bold": True, "color": NAVY}})
    chart.set_chartarea({"border": {"color": "#D5DCE6"}, "fill": {"color": "#FFFFFF"}})
    chart.set_plotarea({"fill": {"color": "#FFFFFF"}})
    value_axis = {"major_gridlines": {"visible": True, "line": {"color": "#E3E9F2", "width": 0.75}}, "line": {"none": True}, "num_font": {"color": GREY, "size": 9}}
    if pct_axis:
        value_axis.update(min=0, max=1, major_unit=0.2, num_format="0%")
    cat_axis = {"line": {"color": "#B9C7DA"}, "num_font": {"color": NAVY, "size": 9}, "major_gridlines": {"visible": False}}
    if horizontal:
        cat_axis["reverse"] = True
    chart.set_x_axis(value_axis if horizontal else cat_axis)
    chart.set_y_axis(cat_axis if horizontal else value_axis)
    chart.set_legend({"position": "bottom", "font": {"size": 9, "color": GREY}} if legend else {"none": True})


def _dashboard(wb, ws, data, f, ov, done, sections, outcomes):
    ses, st = ov["session"], ov["stats"]
    ws.hide_gridlines(2)
    ws.set_column(0, 0, 2)
    ws.set_column(1, 12, 12.5)
    ws.set_column(13, 13, 2)
    for r in range(0, 4):
        ws.set_row(r, 24)
        for c in range(0, 14):
            ws.write_blank(r, c, None, f["band"])
    ws.set_row(4, 5)
    for c in range(0, 14):
        ws.write_blank(4, c, None, f["accent"])
    col = 1
    for logo in ("seal.png", "coe.png"):
        path = os.path.join(STATIC, logo)
        if os.path.isfile(path):
            ws.insert_image(0, col, path, {"x_scale": 0.21, "y_scale": 0.21, "x_offset": 6, "y_offset": 6, "object_position": 3})
            col += 1
    ws.write_string(0, 3, "Prince Mohammad Bin Fahd University · Electrical Engineering Department", f["subtitle"])
    ws.write_string(1, 3, "%s: results" % ses["name"], f["title"])
    ws.set_row(1, 34)
    ws.write_string(2, 3, "Mock Exit Exam · %s · %d questions and %d points per student · %d minutes · pass mark %d%%" % (
        time.strftime("%d %B %Y", time.localtime(ses["created_at"])), ov["bank"]["exam_questions"], ov["bank"]["exam_points"], ses["duration_min"], ses["pass_mark"]), f["subtitle"])
    ws.write_string(3, 3, "Exported %s" % time.strftime("%d %B %Y, %H:%M", time.localtime(ov.get("server_time") or time.time())), f["subtitle"])

    tiles = [("Average score", st["average"], "kpi_pct", "median %s%%" % st["median"] if st["median"] is not None else "no submissions yet"),
             ("Pass rate", st["pass_rate"], "kpi_pct", "%d of %d passed" % (st["passed"], st["submitted"])),
             ("Students", st["students"], "kpi_value", "%d submitted, %d in progress" % (st["submitted"], st["in_progress"])),
             ("Highest score", st["highest"], "kpi_pct", "lowest %s%%" % st["lowest"] if st["lowest"] is not None else ""),
             ("Spread (std. dev.)", st["std_dev"], "kpi_value", "percentage points"),
             ("Average time", _mins(st["average_seconds"]), "kpi_value", "minutes of %d allowed" % ses["duration_min"])]
    ws.set_row(6, 18)
    ws.set_row(7, 36)
    ws.set_row(8, 18)
    for k, (label, value, vfmt, note) in enumerate(tiles):
        c = 1 + 2 * k
        ws.merge_range(6, c, 6, c + 1, label, f["kpi_label"])
        if value is None:
            ws.merge_range(7, c, 7, c + 1, "–", f["kpi_value"])
        else:
            ws.merge_range(7, c, 7, c + 1, value, f[vfmt])
        ws.merge_range(8, c, 8, c + 1, note, f["kpi_note"])

    # ----- chart data -----
    data.set_column(0, 0, 30)
    data.set_column(1, 6, 14)
    row = 0

    def block(title, headers, rows, fmts):
        nonlocal row
        data.write_string(row, 0, title, f["h2"])
        for c, h in enumerate(headers):
            data.write_string(row + 1, c, h, f["head"])
        first = row + 2
        for r, values in enumerate(rows):
            for c, v in enumerate(values):
                _put(data, first + r, c, v, f[fmts[c]])
        row = first + len(rows) + 1
        return first, first + len(rows) - 1

    bands = ["%d–%d%%" % (i * 10, i * 10 + 9 if i < 9 else 100) for i in range(10)]
    h0, h1 = block("Score distribution", ["Band", "Students"], list(zip(bands, st["histogram"])), ["text", "int"])
    s0, s1 = block("Average by section", ["Section", "Average"], [(s["section"], _frac(s["percent"])) for s in ov["sections"]] or [("No data", None)], ["text", "pct"])
    not_passed = st["submitted"] - st["passed"]
    p0, p1 = block("Result", ["Result", "Students"], [("Passed", st["passed"]), ("Not passed", not_passed), ("Still writing", st["in_progress"])], ["text", "int"])
    l0, l1 = block("Accuracy by question weight", ["Weight", "Answered correctly"], [("%d-point" % l["points"], _frac(l["percent"])) for l in ov["levels"]], ["text", "pct"])
    ranked = sorted(done, key=lambda d: d["percent"], reverse=True)
    r0, r1 = block("Students ranked by score", ["Student", "Score", "Pass mark"], [(d["student_id"], _frac(d["percent"]), ses["pass_mark"] / 100) for d in ranked] or [("No data", None, None)], ["mono", "pct1", "pct"])
    hard = ov["item_analysis"][:10]
    q0, q1 = block("Hardest questions", ["Question", "Answered correctly"], [("Q%d · %s" % (i["qid"], i["section"]), _frac(i["percent"])) for i in hard] or [("No data", None)], ["text", "pct"])
    o0 = o1 = None
    if outcomes:
        o0, o1 = block("Average by learning outcome", ["Outcome", "Average"], [(o["outcome"], _frac(o["percent"])) for o in ov["outcomes"]], ["text", "pct"])
    t0, t1 = block("Time used", ["Student", "Minutes"], [(d["student_id"], _mins(d["seconds_used"])) for d in ranked] or [("No data", None)], ["mono", "num1"])
    D = "Chart data"

    hist = wb.add_chart({"type": "column"})
    pm_band = min(9, ses["pass_mark"] // 10)
    hist.add_series({"name": "Students", "categories": [D, h0, 0, h1, 0], "values": [D, h0, 1, h1, 1], "gap": 40, "fill": {"color": NAVY},
                     "points": [{"fill": {"color": "#8FA6C4" if i < pm_band else NAVY}} for i in range(10)], "data_labels": {"value": True, "font": {"size": 9, "color": GREY}}})
    _style(hist, "Score distribution (lighter bars are below the pass mark)")
    ws.insert_chart(10, 1, hist, {"x_scale": 1.12, "y_scale": 1.15, "object_position": 2})

    sec = wb.add_chart({"type": "bar"})
    sec.add_series({"name": "Average", "categories": [D, s0, 0, s1, 0], "values": [D, s0, 1, s1, 1], "gap": 60, "fill": {"color": ORANGE},
                    "data_labels": {"value": True, "num_format": "0%", "font": {"size": 9, "color": NAVY}}})
    _style(sec, "Average score by section", pct_axis=True, horizontal=True)
    ws.insert_chart(10, 7, sec, {"x_scale": 1.12, "y_scale": 1.15, "object_position": 2})

    pie = wb.add_chart({"type": "doughnut"})
    pie.add_series({"name": "Result", "categories": [D, p0, 0, p1, 0], "values": [D, p0, 1, p1, 1],
                    "points": [{"fill": {"color": GREEN}}, {"fill": {"color": RED}}, {"fill": {"color": "#B9C7DA"}}],
                    "data_labels": {"value": True, "font": {"size": 10, "bold": True, "color": "#FFFFFF"}}})
    pie.set_title({"name": "Passed and not passed", "name_font": {"name": "Calibri", "size": 12, "bold": True, "color": NAVY}})
    pie.set_hole_size(58)
    pie.set_legend({"position": "bottom", "font": {"size": 9, "color": GREY}})
    pie.set_chartarea({"border": {"color": "#D5DCE6"}})
    ws.insert_chart(28, 1, pie, {"x_scale": 0.73, "y_scale": 1.1, "object_position": 2})

    lev = wb.add_chart({"type": "column"})
    lev.add_series({"name": "Answered correctly", "categories": [D, l0, 0, l1, 0], "values": [D, l0, 1, l1, 1], "gap": 90, "fill": {"color": NAVY},
                    "points": [{"fill": {"color": "#8FA6C4"}}, {"fill": {"color": NAVY}}, {"fill": {"color": ORANGE}}],
                    "data_labels": {"value": True, "num_format": "0%", "font": {"size": 9, "color": NAVY}}})
    _style(lev, "Accuracy by question weight", pct_axis=True)
    ws.insert_chart(28, 5, lev, {"x_scale": 0.73, "y_scale": 1.1, "object_position": 2})

    hq = wb.add_chart({"type": "bar"})
    hq.add_series({"name": "Answered correctly", "categories": [D, q0, 0, q1, 0], "values": [D, q0, 1, q1, 1], "gap": 50, "fill": {"color": RED},
                   "data_labels": {"value": True, "num_format": "0%", "font": {"size": 9, "color": NAVY}}})
    _style(hq, "Hardest questions (see the Questions sheet)", pct_axis=True, horizontal=True)
    ws.insert_chart(28, 9, hq, {"x_scale": 0.73, "y_scale": 1.1, "object_position": 2})

    rank = wb.add_chart({"type": "column"})
    rank.add_series({"name": "Score", "categories": [D, r0, 0, r1, 0], "values": [D, r0, 1, r1, 1], "gap": 30, "fill": {"color": NAVY}})
    line = wb.add_chart({"type": "line"})
    line.add_series({"name": "Pass mark", "categories": [D, r0, 0, r1, 0], "values": [D, r0, 2, r1, 2], "line": {"color": ORANGE, "width": 2, "dash_type": "dash"}})
    rank.combine(line)
    _style(rank, "Every student's score, highest first", pct_axis=True, legend=True)
    rank.set_x_axis({"num_font": {"size": 8, "color": GREY, "rotation": -60}, "line": {"color": "#B9C7DA"}})
    ws.insert_chart(45, 1, rank, {"x_scale": 2.26, "y_scale": 1.25, "object_position": 2})

    next_row = 65
    if outcomes:
        oc = wb.add_chart({"type": "bar"})
        oc.add_series({"name": "Average", "categories": [D, o0, 0, o1, 0], "values": [D, o0, 1, o1, 1], "gap": 60, "fill": {"color": NAVY},
                       "data_labels": {"value": True, "num_format": "0%", "font": {"size": 9, "color": NAVY}}})
        _style(oc, "Average score by learning outcome", pct_axis=True, horizontal=True)
        ws.insert_chart(next_row, 1, oc, {"x_scale": 1.12, "y_scale": 1.15, "object_position": 2})
    tm = wb.add_chart({"type": "scatter"})
    tm.add_series({"name": "Students", "categories": [D, t0, 1, t1, 1], "values": [D, r0, 1, r1, 1],
                   "marker": {"type": "circle", "size": 7, "fill": {"color": ORANGE}, "border": {"color": "#FFFFFF"}}})
    _style(tm, "Score against time used (each dot is one student)", pct_axis=False)
    tm.set_x_axis({"name": "Minutes used", "name_font": {"size": 9, "color": GREY}, "num_font": {"size": 9, "color": GREY}, "major_gridlines": {"visible": True, "line": {"color": "#E3E9F2", "width": 0.75}}})
    tm.set_y_axis({"name": "Score", "min": 0, "max": 1, "major_unit": 0.2, "num_format": "0%", "name_font": {"size": 9, "color": GREY}, "num_font": {"size": 9, "color": GREY},
                   "major_gridlines": {"visible": True, "line": {"color": "#E3E9F2", "width": 0.75}}})
    ws.insert_chart(next_row, 7 if outcomes else 1, tm, {"x_scale": 1.12, "y_scale": 1.15, "object_position": 2})

    ws.merge_range(84, 1, 85, 12, "Sheets in this workbook: Students (one row per student, filterable), Sections, %sQuestions (how each question performed), Answers (every answer), "
                           "Invigilation (window-leave log) and Chart data." % ("Outcomes, " if outcomes else ""), f["note"])
    ws.set_portrait()
    ws.set_paper(9)
    ws.fit_to_pages(1, 1)
    ws.set_footer("&L%s&RPage &P of &N" % ses["name"].replace("&", "&&"))


def bank_template():
    """An Excel workbook with the bank's columns, two example rows and drop-down lists, for departments that
    prefer Excel to a CSV file. It uploads as it is."""
    from exam_core import CSV_HEADER, CSV_OPTIONAL
    buf = io.BytesIO()
    wb = xlsxwriter.Workbook(buf, {"in_memory": True})
    ws = wb.add_worksheet("Questions")
    head = wb.add_format({"bold": True, "bg_color": "#0C2A4D", "font_color": "#FFFFFF", "border": 1, "text_wrap": True, "valign": "top"})
    optional = wb.add_format({"bold": True, "bg_color": "#F4E3D7", "font_color": "#0C2A4D", "border": 1, "text_wrap": True, "valign": "top"})
    wrap = wb.add_format({"text_wrap": True, "valign": "top"})
    for col, name in enumerate(CSV_HEADER + CSV_OPTIONAL):
        ws.write(0, col, name, head if col < len(CSV_HEADER) else optional)
    ws.set_column(0, 0, 20, wrap); ws.set_column(1, 1, 8, wrap); ws.set_column(2, 2, 60, wrap); ws.set_column(3, 6, 22, wrap); ws.set_column(7, 7, 9, wrap); ws.set_column(8, 16, 18, wrap)
    ws.write_row(1, 0, ["Circuits", 1, "Which quantity is measured in siemens?", "Resistance", "Conductance", "Inductance", "Capacitance", "B", "", "LO1 Circuits", "Conductance is 1/R.", "no"])
    ws.write_row(2, 0, ["Circuits", 2, "What is $V$ across 2 Ω carrying 3 A?", "6 V", "5 V", "1.5 V", "0.67 V", "A", "", "", "", "yes"])
    ws.data_validation(1, 1, 2500, 1, {"validate": "list", "source": [1, 2, 4], "error_message": "Points must be 1, 2 or 4."})
    ws.data_validation(1, 7, 2500, 7, {"validate": "list", "source": ["A", "B", "C", "D"], "error_message": "Correct must be A, B, C or D."})
    ws.data_validation(1, 11, 2500, 11, {"validate": "list", "source": ["yes", "no"]})
    ws.freeze_panes(1, 0)
    notes = wb.add_worksheet("How to use")
    notes.set_column(0, 0, 110, wrap)
    for i, line in enumerate([
            "Write one question per row on the Questions sheet. Only the first sheet is read.",
            "The dark blue columns are required. The others are optional and may be left empty or deleted.",
            "Points must be 1, 2 or 4. Correct is A, B, C or D. Practice = yes keeps a question for practice only.",
            "Formulas in a question go between dollar signs, for example $V = IR$.",
            "Pictures: type the picture's file name (for example fig1.png) in the image column, or in image_a to image_d for an option,",
            "or in explanation_image. Then put this workbook and the pictures in one ZIP file and upload the ZIP.",
            "Pictures pasted into Excel cells are not read. Without pictures, upload this workbook as it is.",
            "Delete the two example rows before you upload."]):
        notes.write(i, 0, line)
    wb.close()
    return buf.getvalue()
