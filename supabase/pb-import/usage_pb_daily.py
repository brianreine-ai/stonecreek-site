#!/usr/bin/env python3
"""Nightly PropertyBoss activity counts for the owner-only Staff usage page (preview, Dec 15 2026).

Reads the daily PropertyBoss pulls in /workspace/stonecreek/pb-daily/<YYYY-MM-DD>/ and COUNTS activity only:
  A110 lease activity   -> new_leases (Move-Ins), move_outs, renewals, other_lease_activity
  C232 move-in/move-out -> move_ins, move_outs (only if A110 is missing)
  B310 deposit summary  -> deposits (deposit batches closed)
  B320 deposits by charges paid -> receipt_lines (charge lines paid in those deposits)
  A120 work order status -> work_orders
No names, units or dollar amounts are written. The script only READS the PDFs and WRITES a .sql file of
upserts into public.usage_pb_daily; apply that file with the Supabase SQL tool.

Usage:
  python3 supabase/pb-import/usage_pb_daily.py                  # latest dated folder
  python3 supabase/pb-import/usage_pb_daily.py --date 2026-12-15
  python3 supabase/pb-import/usage_pb_daily.py --all            # every dated folder
"""
import argparse, datetime as dt, glob, os, re, subprocess, sys

ROOT = "/workspace/stonecreek/pb-daily"
OUT = "/workspace/stonecreek/usage-pb"


def text(path):
    return subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True, text=True).stdout


def find(folder, code):
    hits = sorted(glob.glob(os.path.join(folder, code + "_*.pdf")))
    return hits[0] if hits else None


def period(t):
    m = re.search(r"(\d{1,2}/\d{1,2}/\d{4})\s*(?:-|thru|to|and)\s*(\d{1,2}/\d{1,2}/\d{4})", t)
    if not m:
        return None, None
    f = lambda s: dt.datetime.strptime(s, "%m/%d/%Y").date().isoformat()
    return f(m.group(1)), f(m.group(2))


def a110(t):
    counts = {}
    prev = None
    for line in t.splitlines():
        s = line.strip()
        m = re.match(r"^(Move-Ins|Move-Outs|Renewals|Transfers|Evicted|Skipped|Notices[A-Za-z ]*?)\s+Activity Count:\s*(\d+)", s)
        if m:
            cur = (m.group(1), int(m.group(2)))
            # a section heading repeated on the next page (same name, same count) is a continuation, not new activity
            if cur != prev:
                counts[cur[0]] = counts.get(cur[0], 0) + cur[1]
            prev = cur
    new = counts.get("Move-Ins", 0)
    outs = counts.get("Move-Outs", 0)
    ren = counts.get("Renewals", 0)
    other = sum(v for k, v in counts.items() if k not in ("Move-Ins", "Move-Outs", "Renewals"))
    return {"new_leases": new, "move_outs": outs, "renewals": ren, "other_lease_activity": other}


def c232(t):
    # count dated detail rows under Move-In / Move-Out headings when present
    ins = outs = 0
    mode = None
    for line in t.splitlines():
        s = line.strip()
        if re.match(r"^Move[- ]Ins?\b", s, re.I):
            mode = "in"; continue
        if re.match(r"^Move[- ]Outs?\b", s, re.I):
            mode = "out"; continue
        if mode and re.search(r"\d{1,2}/\d{1,2}/\d{4}", s) and not re.search(r"thru|Release", s):
            if mode == "in": ins += 1
            else: outs += 1
    return ins, outs


def b310(t):
    m = re.findall(r"^\s*Count:\s*(\d+)", t, re.M)
    if m:
        return sum(int(x) for x in m)
    # fallback: deposit detail rows starting with a date
    n, in_detail = 0, False
    for line in t.splitlines():
        s = line.strip()
        if s.startswith("Deposit Detail"): in_detail = True; continue
        if s.startswith("Deposit Totals") or s.startswith("NSF"): in_detail = False
        if in_detail and re.match(r"^\d{1,2}/\d{1,2}/\d{4}\s+PB-", s): n += 1
    return n


def b320(t):
    n, started = 0, False
    for line in t.splitlines():
        s = line.strip()
        if s.startswith("Transaction Name"): started = True; continue
        if s.startswith("Total Applied"): started = False
        if started and s and "$" in s and not s.startswith("$") and not re.match(r"^(Sawmill|Sugarmill)", s):
            n += 1
    return n


def a120(t):
    m = re.search(r"Total Work Orders\s+(\d+)", t) or re.search(r"^\s*Work Orders\s+(\d+)\s*$", t, re.M)
    if m:
        return int(m.group(1))
    return len(re.findall(r"^\s*\d{1,2}/\d{1,2}/\d{4}\s+.*?W\d{6,}", t, re.M))


def q(s):
    return "null" if s is None else "'" + str(s).replace("'", "''") + "'"


def process(folder):
    day = os.path.basename(folder.rstrip("/"))
    rows = []
    p_a110 = find(folder, "A110")
    if p_a110:
        t = text(p_a110); ps, pe = period(t)
        for k, v in a110(t).items():
            rows.append((k, v, ps, pe, os.path.basename(p_a110)))
    p_c232 = find(folder, "C232")
    if p_c232:
        t = text(p_c232); ps, pe = period(t)
        ins, outs = c232(t)
        rows.append(("move_ins", ins, ps, pe, os.path.basename(p_c232)))
        if not p_a110:
            rows.append(("move_outs", outs, ps, pe, os.path.basename(p_c232)))
    for code, fn, metric in (("B310", b310, "deposits"), ("B320", b320, "receipt_lines"), ("A120", a120, "work_orders")):
        p = find(folder, code)
        if p:
            t = text(p); ps, pe = period(t)
            rows.append((metric, fn(t), ps, pe, os.path.basename(p)))
    return day, rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--root", default=ROOT)
    a = ap.parse_args()
    folders = sorted(f for f in glob.glob(os.path.join(a.root, "20??-??-??")) if os.path.isdir(f))
    if not folders:
        sys.exit("no daily folders in " + a.root)
    if a.date:
        folders = [f for f in folders if os.path.basename(f) == a.date]
    elif not a.all:
        folders = folders[-1:]
    os.makedirs(OUT, exist_ok=True)
    sql = ["-- PropertyBoss daily activity counts for Staff usage. Counts only."]
    for folder in folders:
        day, rows = process(folder)
        print(day)
        for metric, n, ps, pe, src in rows:
            print("  %-22s %s  (%s to %s, %s)" % (metric, n, ps, pe, src))
            sql.append("insert into public.usage_pb_daily (pull_date, metric, n, period_start, period_end, source_file) values (%s, %s, %s, %s, %s, %s)\n"
                       "  on conflict (pull_date, metric) do update set n = excluded.n, period_start = excluded.period_start, period_end = excluded.period_end, source_file = excluded.source_file, loaded_at = now();"
                       % (q(day), q(metric), "null" if n is None else int(n), q(ps), q(pe), q(src)))
    name = "all" if a.all else os.path.basename(folders[0].rstrip("/"))
    out = os.path.join(OUT, "usage_pb_%s.sql" % name)
    open(out, "w").write("\n".join(sql) + "\n")
    print("SQL:", out)


if __name__ == "__main__":
    main()
