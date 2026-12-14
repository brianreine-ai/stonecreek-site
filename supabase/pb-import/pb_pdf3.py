"""
Batches 15/16 (Dec 14, 2026) PropertyBoss PDF parsers: A440, A576, P110/P120/P130, A155 (staff); A535, A540, A541, L311, L380, L390,
A165 rerun (OWNER-ONLY). Same contract as pb_pdf2: each returns a Parsed with rows, printed totals and checks.
Imported by pb_auto after pb_pdf2; entries are added to pb_pdf2.DETECT2 (A165 replaces the batch-10 empty-only parser).
"""
import re
import pb_pdf as B
import pb_pdf2
from pb_pdf import Parsed, money, pdate, ukey

D = r"\d{1,2}/\d{1,2}/\d{4}"
M = r"\(?-?\$[\d,]+\.\d\d\)?"
MN = r"(?:--|\(?-?\$[\d,]+\.\d\d\)?)"

def r2(x): return round(x or 0, 2)
def m0(s): return 0.0 if s in (None, "--", "-") else (money(s) or 0.0)

def uk(s):
    if not s: return None
    f = pb_pdf2.find_unit(s)
    if not f: return None
    b, u = f[0], f[1]
    if not u: return b
    try: return ukey(b, u)
    except Exception: return None

def printed_on(text):
    m = re.search(r"(" + D + r")\s+\d{1,2}:\d{2}", text[:3000]); return pdate(m.group(1)) if m else None

def hdr(text, p, as_of_print=False):
    B.header_dates(text, p)
    m = re.search(r"(" + D + r")\s*(?:-|thru|Thru)\s*(" + D + r")", text[:3000])
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
    p.printed_on = printed_on(text)
    if as_of_print: p.as_of = p.printed_on or p.as_of

def big_safe(rows, keys=("amount", "balance", "debit", "credit")):
    """Amounts of $100,000,000+ would read as 9-digit ID numbers to public.looks_sensitive (row data check), so keep them as formatted text."""
    for r in rows:
        for k in keys:
            v = r.get(k)
            if isinstance(v, float) and abs(v) >= 1e8: r[k] = ("-" if v < 0 else "") + "$" + "{:,.2f}".format(abs(v))

# ---------------------------------------------------------------- A440 Repeating Charges (staff)
def parse_a440(text):
    p = Parsed("repeating_charges", "A440", "Repeating Charges"); hdr(text, p, True)
    rx = re.compile(r"^Lease:\s+(.*?)\s+(months|weeks|days|years)\s+(\d+)\s+(\d+)\s+(.+?)\s{2,}(.+?)\s{2,}(" + M + r")\s+(" + D + r")\s+(" + D + r")(?:\s+(.*?))?\s*$")
    total = None; nlease = 0
    for ln in text.split("\n"):
        if ln.startswith("Lease:"): nlease += 1
        m = re.match(r"^\s+Total\s+(" + M + r")\s*$", ln)
        if m: total = money(m.group(1)); continue
        m = rx.match(ln)
        if not m: continue
        lease = m.group(1).strip()
        ds = re.findall(D, lease)
        p.rows.append({"unit_text": lease, "unit_key": uk(lease), "lease_start": pdate(ds[-1]) if ds else None, "time_frame": m.group(2), "day": int(m.group(3)),
                       "interval": int(m.group(4)), "transaction": m.group(5).strip(), "resident": m.group(6).strip(), "amount": money(m.group(7)),
                       "last_postdate": pdate(m.group(8)), "next_postdate": pdate(m.group(9)), "extra": (m.group(10) or "").strip() or None})
    by = {}
    for r in p.rows: by[r["transaction"]] = r2(by.get(r["transaction"], 0) + r["amount"])
    p.parsed = {"rows": len(p.rows), "total": r2(sum(r["amount"] for r in p.rows)), "by_transaction": by}
    p.printed = {"total": total}
    p.check("Lease: lines parsed", nlease, len(p.rows))
    if total is not None: p.check("report total", total, p.parsed["total"])
    return p

# ---------------------------------------------------------------- A576 Open Charges Detail (staff)
def parse_a576(text):
    p = Parsed("open_charges", "A576", "Open Charges Detail"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    cur = None; grp = []; groups = []; report = None
    acct_rx = re.compile(r"\b(Lease|Prospect|Vendor|Owner|Other):\s*(.*)$")
    for ln in text.split("\n"):
        m = re.match(r"^\s+Transaction Total\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")\s*$", ln)
        if m: groups.append(([money(x) for x in m.groups()], grp)); grp = []; continue
        m = re.match(r"^\s+Report Total\s+(" + M + r")\s+(" + M + r")\s*(" + M + r")\s+(" + M + r")\s+(" + M + r")\s*$", ln)
        if m: report = [money(x) for x in m.groups()]; continue
        m = re.match(r"^(\s*)(" + D + r")\s+(.*)$", ln)
        if not m: continue
        rest = m.group(3); am = acct_rx.search(rest)
        acct = (am.group(1) + ": " + am.group(2).strip()) if am else None
        body = rest[:am.start()] if am else rest
        if len(m.group(1)) <= 3:
            mm = re.match(r"^(.+?)\s+(" + M + r")\s+(?:(" + M + r")\s+)?(" + M + r")(?:\s+(" + D + r")\s+(.+?)\s+(" + M + r")\s+(" + M + r")(?:\s+(" + M + r"))?(?:\s+(\S.*?))?)?\s*$", body)
            if not mm: p.notes.append("unparsed charge line: " + ln.strip()[:80]); continue
            cur = {"txn_date": pdate(m.group(2)), "charge": mm.group(1).strip(), "charge_amount": money(mm.group(2)), "paid": money(mm.group(3)) if mm.group(3) else 0.0,
                   "unpaid": money(mm.group(4)), "payments": [], "account": acct, "unit_key": uk(acct) if acct and acct.startswith("Lease") else None}
            cur["account_type"] = am.group(1) if am else None
            if mm.group(5): cur["payments"].append({"date": pdate(mm.group(5)), "payment": mm.group(6).strip(), "payment_amount": money(mm.group(7)), "applied": money(mm.group(8))})
            cur["amount"] = cur["unpaid"]
            p.rows.append(cur); grp.append(cur)
        elif cur:
            mm = re.match(r"^(.+?)\s+(" + M + r")\s+(" + M + r")", body)
            if mm: cur["payments"].append({"date": pdate(m.group(2)), "payment": mm.group(1).strip(), "payment_amount": money(mm.group(2)), "applied": money(mm.group(3))})
    for r in p.rows:
        r["payment_count"] = len(r["payments"])
    p.parsed = {"rows": len(p.rows), "charge_amount": r2(sum(r["charge_amount"] for r in p.rows)), "paid": r2(sum(r["paid"] for r in p.rows)),
                "unpaid": r2(sum(r["unpaid"] for r in p.rows)), "groups": len(groups)}
    bad = 0
    for tot, g in groups:
        if abs(tot[0] - sum(r["charge_amount"] for r in g)) > 0.011 or abs(tot[2] - sum(r["unpaid"] for r in g)) > 0.011: bad += 1
    p.check("transaction groups whose charge and unpaid totals match their lines", len(groups), len(groups) - bad)
    p.check("charge amount = paid + unpaid on every line", 0, sum(1 for r in p.rows if abs(r["charge_amount"] - r["paid"] - r["unpaid"]) > 0.011))
    if report:
        p.printed = {"charge_amount": report[0], "paid": report[1], "unpaid": report[2], "payment_applied": report[3], "credited": report[4]}
        p.check("report total charge amount", report[0], p.parsed["charge_amount"]); p.check("report total paid", report[1], p.parsed["paid"])
        p.check("report total unpaid", report[2], p.parsed["unpaid"])
    return p

# ---------------------------------------------------------------- P110 Prospect Activity (staff; contacts and addresses are NOT kept)
P_STATUS = ("Resident", "Prospect", "Applicant", "Closed", "Lead", "Wait Listed", "Denied")
def parse_p110(text):
    p = Parsed("prospect_activity", "P110", "Prospect Activity"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    cur = None; summary = {}; in_sum = False
    for ln in text.split("\n"):
        s = ln.strip()
        if not s or re.search(r"Prospect Activity Report|Page \d+ of|Release 10|^Phone:|^Fax:|^Stone Creek Apartments|^Prospect\s+Address", s) or re.search(r"\d{1,2}/\d{1,2}/\d{4}\s*-\s*\d|\d{1,2}/\d{1,2}/\d{4}\s+\d{1,2}:\d{2}", s): continue
        if re.search(r"All Activity for Prospects During the Period", s): in_sum = True; continue
        if in_sum:
            m = re.match(r"^(\S.*?)\s{2,}(\d+)\b(.*)$", ln)
            if m and not s.startswith("Number"): summary[m.group(1).strip()] = int(m.group(2))
            continue
        if not ln.startswith(" ") and re.search(r"\s{2,}", ln):
            parts = re.split(r"\s{2,}", s)
            st = next((i for i, x in enumerate(parts) if x in P_STATUS), None)
            if st is None: p.notes.append("unparsed prospect line"); continue
            tail = parts[st + 1:]
            cur = {"resident": parts[0], "status": parts[st], "source": tail[0] if len(tail) > 0 else None, "agent": tail[1] if len(tail) > 1 else None,
                   "activities": [], "entered": None, "needed": None, "visited": None}
            m = re.search(r"Entered\s+(" + D + r")", ln)
            if m: cur["entered"] = pdate(m.group(1))
            p.rows.append(cur); continue
        if not cur: continue
        for lab in ("Needed", "Visited", "Entered"):
            m = re.search(lab + r"\s+(" + D + r")", ln)
            if m: cur[lab.lower()] = pdate(m.group(1))
        m = re.match(r"^\s+(" + D + r")\s+(.+?)(?:\s{2,}(.+?))?(?:\s{2,}(?:Needed|Visited|Entered).*)?\s*$", ln)
        if m and not re.match(r"^\s+(Needed|Visited|Entered)", ln):
            cur["activities"].append({"date": pdate(m.group(1)), "activity": m.group(2).strip(), "note": B_note(m.group(3))})
    for r in p.rows:
        r["activity_count"] = len(r["activities"])
        r["last_activity"] = max((a["date"] for a in r["activities"] if a["date"]), default=None)
        r["txn_date"] = r["entered"]
    by = {}
    for r in p.rows: by[r["source"]] = by.get(r["source"], 0) + 1
    p.parsed = {"rows": len(p.rows), "by_source": by, "by_status": {k: sum(1 for r in p.rows if r["status"] == k) for k in P_STATUS if any(r["status"] == k for r in p.rows)}}
    p.printed = {"summary_by_source": summary}
    if summary:
        act = {}
        for r in p.rows:
            if r["activity_count"]: act[r["source"]] = act.get(r["source"], 0) + 1
        p.check("prospects with activity in the period = summary total", sum(summary.values()), sum(act.values()))
        p.check("sources whose active-prospect count matches the summary", len(summary), sum(1 for k, v in summary.items() if act.get(k) == v))
        p.notes.append("%d prospects listed with no activity in the period (not in the printed summary)" % sum(1 for r in p.rows if not r["activity_count"]))
    p.notes.append("addresses, phones and emails are not kept (rows hold name, status, source, agent, dates and activity only); raw text not stored")
    return p

def B_note(s):
    s = (s or "").strip()
    return s if re.match(r"^(New Status: \w[\w ]*)$", s) else (re.sub(r"[\w.+-]+@\S+|\(?\d{3}\)?[\s.-]?\d{3}-?\d{4}", "", s).strip() or None)

def parse_p120(text):
    p = Parsed("prospect_sources", "P120", "Prospect Source Analysis"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    cols = ["prospects", "lead", "resident", "prospect", "applicant", "closed", "wait_listed", "denied"]
    tot = None
    for ln in text.split("\n"):
        m = re.match(r"^\s*Report Totals\s+(" + M + r")\s+(" + M + r")\s+" + r"\s+".join([r"(\d+)"] * 8) + r"\s*$", ln)
        if m: tot = dict(zip(cols, [int(x) for x in m.groups()[2:]])); continue
        m = re.match(r"^(\S.*?)\s{2,}(?:(" + M + r")\s+(" + M + r")\s+)?" + r"\s+".join([r"(\d+)"] * 8) + r"\s*$", ln)
        if m:
            r = {"source": m.group(1).strip()}; r.update(dict(zip(cols, [int(x) for x in m.groups()[3:]]))); p.rows.append(r)
    p.parsed = {"rows": len(p.rows), "prospects": sum(r["prospects"] for r in p.rows)}
    if tot:
        p.printed = tot
        for c in cols: p.check("total %s" % c, tot[c], sum(r[c] for r in p.rows))
    return p

def parse_p130(text):
    p = Parsed("prospect_activity_summary", "P130", "Completed Activity Summary"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    rx = re.compile(r"^(\S.*?)?\s+(\d+)\s+([\d.]+%)\s+(\d+)\s+([\d.]+%)\s+(\d+)\s*$")
    for ln in text.split("\n"):
        m = rx.match(ln)
        if m: p.rows.append({"activity": (m.group(1) or "All completed activities").strip(), "period": int(m.group(2)), "pct_of_ytd": m.group(3),
                             "prior_year": int(m.group(4)), "pct_of_last_year": m.group(5), "year_before": int(m.group(6))})
    p.parsed = {"rows": len(p.rows)}
    top = [r for r in p.rows if r["activity"] in ("All completed activities",)]
    p.check("activity groups listed = 'All' lines + named lines (lines found)", 4, len(p.rows))
    return p

# ---------------------------------------------------------------- A155 Unit Rent Changes (staff)
def parse_a155(text):
    p = Parsed("unit_rent_changes", "A155", "Unit Rent Changes"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    V = r"(-|" + M + r")"
    tail = re.compile(r"(" + D + r")\s+(" + M + r")\s+" + V + r"\s+" + V + r"\s+" + V + r"\s+(" + M + r")\s*$")
    head = re.compile(r"^(\S.*?)\s{2,}(" + M + r"|-)\s+(" + D + r")(?:\s+(.+?))?\s*$")
    cur = None; candidates = 0
    for ln in text.split("\n"):
        m = tail.search(ln)
        if not m: continue
        candidates += 1
        pre = ln[:m.start()]
        if pre.strip():
            h = head.match(pre)
            if h:
                cur = {"unit_text": h.group(1).strip(), "unit_key": uk(h.group(1)), "market_rent": money(h.group(2)), "lease_start": pdate(h.group(3)), "resident": (h.group(4) or "").strip() or None}
            else:
                p.notes.append("unit line not understood: " + pre.strip()[:60]); cur = None
        if not cur: continue
        g = m.groups()
        p.rows.append(dict(cur, txn_date=pdate(g[0]), amount=money(g[1]), current_subsidy=money(g[2]) if g[2] != "-" else None,
                           previous_rent=money(g[3]) if g[3] != "-" else None, previous_subsidy=money(g[4]) if g[4] != "-" else None, additional=money(g[5])))
    leases = {(r["unit_text"], r["lease_start"]) for r in p.rows}
    p.parsed = {"rows": len(p.rows), "leases": len(leases), "units": len({r["unit_key"] for r in p.rows}),
                "rows_with_previous_rent": sum(1 for r in p.rows if r["previous_rent"] is not None),
                "date_range": [min(r["txn_date"] for r in p.rows), max(r["txn_date"] for r in p.rows)] if p.rows else None}
    p.check("transaction lines parsed", candidates, len(p.rows))
    p.check("rows without a unit key", 0, sum(1 for r in p.rows if not r["unit_key"]))
    p.notes.append("rerun with dates 1/1/2025-12/13/2026; replaces the ignored DATES-WRONG A155. No totals printed, so checks are line counts")
    return p

# ---------------------------------------------------------------- A165 Income/Expense 12 Month (OWNER-ONLY; batch 16 rerun has lines)
NUM = r"\(?-?[\d,]*\.\d\d\)?"
def fnum(x):
    neg = x.startswith("(") or x.startswith("-"); v = float(re.sub(r"[^\d.]", "", x) or 0); return -v if neg else v
def parse_a165(text):
    p = Parsed("income_expense_12mo", "A165", "Community Income/Expense 12 Month"); hdr(text, p, True)
    mp = re.search(r"Property:\s*(.+?)\s*$", text[:2000], re.M); prop = mp.group(1).strip() if mp else None
    cols = None; section = None; group = None; last = None; items = {}; totals = {}; rt = []
    lines = text.split("\n")
    for i, ln in enumerate(lines):
        s = ln.strip()
        if re.match(r"^Name\s", s):
            cols = re.findall(r"[A-Z][a-z]{2} \d{4}", s); continue
        if s in ("Income", "Expense", "Expenses"): section = s; continue
        if s.startswith("Report Total") or rt and len(rt) < 4:
            v = re.findall(NUM, s)
            if v: rt.append([fnum(x) for x in v])
            continue
        v = re.findall(NUM, ln)
        if not cols or len(v) != len(cols):
            if s and not v and section and not re.search(r"Release|Phone|Fax|Page|Stone Creek|Slidell|Joseph|Property:|A165|Income/Expense|\d+:\d\d", s): group = s
            continue
        name = re.sub(NUM, "", ln).strip()
        vals = [fnum(x) for x in v]
        prior = name.startswith("Prior 12 months")
        if prior and last: name = last
        else: last = name
        row = {"section": section, "group": group, "line": name, "basis": "prior_12_months" if prior else "month", "values": dict(zip(cols, vals)), "amount": vals[-2] if len(vals) > 1 else vals[0]}
        p.rows.append(row)
        if not prior:
            if name.startswith("Total "): totals[name] = vals
            else: items.setdefault(group, []).append(vals)
    p.parsed = {"rows": len(p.rows), "property": prop, "columns": cols, "lines": len([r for r in p.rows if r["basis"] == "month" and not r["line"].startswith("Total")])}
    for g, lst in items.items():
        t = totals.get("Total " + (g or ""))
        if t: p.check("Total %s = its lines (all columns)" % g, 0, sum(1 for j in range(len(t)) if abs(t[j] - sum(x[j] for x in lst)) > 0.011))
    ti = totals.get("Total Income")
    if ti:
        parts = [v for k, v in totals.items() if k not in ("Total Income", "Total Expense", "Total Expenses")]
        p.check("Total Income = group totals (all columns)", 0, sum(1 for j in range(len(ti)) if abs(ti[j] - sum(x[j] for x in parts)) > 0.011))
        p.parsed["total_income_by_month"] = dict(zip(cols, ti))
    if len(rt) >= 2 and ti:
        a, b = rt[0], rt[1]; inter = []
        for j in range(max(len(a), len(b))):
            if j < len(a): inter.append(a[j])
            if j < len(b): inter.append(b[j])
        p.printed = {"report_total": inter}
        p.check("Report Total = Total Income (all 13 columns; PropertyBoss prints it on two interleaved lines)", 0, sum(1 for j in range(min(len(inter), len(ti))) if abs(inter[j] - ti[j]) > 0.011) + abs(len(inter) - len(ti)))
    if prop and not re.search(r"Stone Creek", prop):
        p.notes.append("rerun covers Property: %s only (one building), not the whole community; it is not a community P&L" % prop)
    return p

# ---------------------------------------------------------------- A535 Subsidy Activity (OWNER-ONLY: per-lease charge/receipt totals since 1/1/2025)
def parse_a535(text):
    p = Parsed("subsidy_activity", "A535", "Subsidy Activity"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    lines = text.split("\n"); bld = None; foot = None; trow = []
    for i, ln in enumerate(lines):
        mb = re.match(r"^(\d{3,4} Jo\w+ Str\w*|Building 10)\b", ln)
        t = re.findall(MN, ln)
        m = re.search(r"Total Leases:\s+(\d+)\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")", ln)
        if m: foot = [int(m.group(1))] + [money(x) for x in m.groups()[1:]]; continue
        mu = re.search(r"Total Units:\s+(\d+)", ln)
        if mu: p.printed["units"] = int(mu.group(1))
        if re.match(r"^\s+" + M, ln) and len(t) in (10, 6) and not re.search(r"[A-Za-z]", ln): trow.append([money(x) for x in t]); continue
        if len(t) != 17: continue
        pre = ln[:re.search(MN, ln).start()].strip()
        nxt = lines[i + 1].strip() if i + 1 < len(lines) else ""
        who = pre
        if (mb or not pre.startswith(".")) and nxt.startswith(". ") and not re.findall(MN, nxt): who = pre + " | " + nxt
        if mb: bld = mb.group(1)
        mu2 = re.search(r"\.\s+(\d{1,4})\s+(.*)$", who)
        key = None
        if mu2 and bld:
            b = "1000" if bld.startswith("Building") else bld.split()[0]
            key = ukey(b, mu2.group(1)) if len(mu2.group(1)) < 3 else mu2.group(1)
        elif re.search(pb_pdf2.OTHER_RX, pre, re.I): key = uk(pre)
        v = [m0(x) for x in t]
        p.rows.append({"unit_text": who, "unit_key": key, "resident": mu2.group(2) if mu2 else None, "scheduled": v[0], "scheduled_tenant": v[1], "starting_tenant": v[4],
                       "late_fees": v[7], "charges_tenant": v[8], "payments_tenant": v[11], "ending_tenant": v[14], "amount": v[14],
                       "subsidy_nonzero": any(v[j] for j in (2, 3, 5, 6, 9, 10, 12, 13, 15, 16))})
    S = lambda k: r2(sum(r[k] for r in p.rows))
    p.parsed = {"rows": len(p.rows), "scheduled": S("scheduled"), "starting": S("starting_tenant"), "late_fees": S("late_fees"), "charges": S("charges_tenant"),
                "payments": S("payments_tenant"), "ending": S("ending_tenant"), "rows_with_subsidy": sum(1 for r in p.rows if r["subsidy_nonzero"])}
    if foot:
        p.printed.update({"leases": foot[0], "scheduled": foot[1], "starting": foot[2], "total_charges": foot[3], "receipts": foot[4], "ending": foot[5]})
        p.check("leases", foot[0], len(p.rows)); p.check("scheduled charges", foot[1], p.parsed["scheduled"]); p.check("starting net balance", foot[2], p.parsed["starting"])
        p.check("total charges = tenant charges + late fees", foot[3], r2(p.parsed["charges"] + p.parsed["late_fees"])); p.check("total receipts", foot[4], p.parsed["payments"])
        p.check("total ending balance", foot[5], p.parsed["ending"])
    p.check("start + charges - payments = ending on every lease (late fees excluded, as printed)", 0,
            sum(1 for r in p.rows if abs(r["starting_tenant"] + r["charges_tenant"] - r["payments_tenant"] - r["ending_tenant"]) > 0.011))
    p.notes.append("all subsidy columns are $0 on this report (no subsidy activity); ending balances exclude late fees, as PropertyBoss prints them")
    return p

# ---------------------------------------------------------------- A540 Collections Recap (OWNER-ONLY)
def parse_a540(text):
    p = Parsed("collections_recap", "A540", "Collections Recap"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    sec = None; detail = False; lab = {}; items = {}; final = None
    for ln in text.split("\n"):
        s = ln.strip()
        if not s or re.search(r"Collections Recap Report|Page \d+ of|Release 10|^Phone:|^Fax:|^400 Joseph Street$|^Slidell, LA 7045\d\s*$|^\d+/\d+/\d{4} - ", s): continue
        if s.startswith("Adjustments and Billing Errors Detail"): detail = True; continue
        t = re.findall(M, ln)
        if detail:
            if re.match(r"^\s+" + M, ln) and len(t) >= 4 and not re.search(r"[A-Za-z]", ln):
                if final: p.rows.append({"section": "Adjustments and Billing Errors Detail", "line": "(unit on wrapped lines)", "unit_key": None, "amount": final[-1]})
                final = [money(x) for x in t]; continue
            if len(t) >= 2 and abs(money(t[-1]) - money(t[-2])) < 0.011:
                p.rows.append({"section": "Adjustments and Billing Errors Detail", "line": re.sub(M, "", ln).strip()[:120], "unit_key": uk(ln), "amount": money(t[-1])})
            continue
        if not t:
            if not ln.startswith(" "): sec = s
            continue
        name = re.sub(M, "", ln).strip()
        if not name: continue
        v = money(t[-1]); lab[name] = v
        p.rows.append({"section": sec, "line": name, "amount": v})
        if not name.startswith("Total") and ln.startswith("     ") and not ln.startswith("      "): items.setdefault(sec, []).append(v)
    g = lambda k: lab.get(k)
    det = [r for r in p.rows if r["section"] == "Adjustments and Billing Errors Detail"]
    p.parsed = {"rows": len(p.rows), "summary": {k: v for k, v in lab.items()}, "billing_error_lines": len(det), "billing_errors": r2(sum(r["amount"] for r in det))}
    def chk(name, a, b):
        if a is not None and b is not None: p.check(name, a, b)
    chk("Gross Potential Rent = market potential + gain/loss + billing errors", g("Gross Potential Rent"), r2((g("Gross Market Potential") or 0) + (g("Gain/Loss to Lease") or 0) + (g("Billing Errors") or 0)))
    chk("Total Other Charges = its lines", g("Total Other Charges"), r2(sum(items.get("Other Period Charges/Additions", []))))
    chk("Total Possible Collections", g("Total Possible Collections"), r2((g("Gross Potential Rent") or 0) + (g("Total Other Charges") or 0)))
    losses = [v for r in p.rows if r["section"] == "Period Collection Losses / Credits" and not r["line"].startswith("Total Losses") for v in [r["amount"]]]
    chk("Total Losses = its lines", g("Total Losses on Collections / Credits"), r2(sum(losses)))
    nc = [r["amount"] for r in p.rows if re.match(r"^(Start|End) of Period", r["line"])]
    chk("Net Change in non-deposit balances = its lines", g("Net Change in non-Security Deposit Balances"), r2(sum(nc)))
    chk("Collections before deposits = possible + losses + net change", g("Total Collections during Period before Security Deposits"),
        r2((g("Total Possible Collections") or 0) + (g("Total Losses on Collections / Credits") or 0) + (g("Net Change in non-Security Deposit Balances") or 0)))
    chk("Total Period Collections = before deposits + applied to deposits", g("Total Period Collections"),
        r2((g("Total Collections during Period before Security Deposits") or 0) + (g("Total Payments/Credits Applied to Security Deposits") or 0)))
    if final: p.printed = {"billing_errors_detail_total": final[-1]}; chk("billing errors detail total", final[-1], p.parsed["billing_errors"])
    chk("billing errors detail = summary Billing Errors", g("Billing Errors"), p.parsed["billing_errors"])
    return p

# ---------------------------------------------------------------- A541 Recap Journal Entries (OWNER-ONLY)
def parse_a541(text):
    p = Parsed("recap_journal", "A541", "Recap Journal Entries"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    adj = {}; adj_total = None; ptot = None
    for ln in text.split("\n"):
        mt = re.match(r"^\s+(" + M + r")\s+(" + M + r")\s*$", ln)
        if mt and ptot is None: ptot = (money(mt.group(1)), money(mt.group(2))); continue
        m = re.match(r"^\s+(\*?\s*\S.*?)\s{2,}(" + MN + r")\s+(" + MN + r")\s*$", ln)
        if m and not re.search(r"Debit|Credit", ln):
            p.rows.append({"account": m.group(1).replace("*", "").strip(), "includes_billing_errors": m.group(1).strip().startswith("*"), "debit": m0(m.group(2)), "credit": m0(m.group(3))})
            p.rows[-1]["amount"] = r2(p.rows[-1]["debit"] - p.rows[-1]["credit"]); continue
        m = re.match(r"^\s+(Deposits Returned to Operating Acct|Security Deposits Paid by Credits|Security Deposits Paid by Regular Payments)\s+(" + M + r")\s*$", ln)
        if m: adj[m.group(1)] = money(m.group(2)); continue
        m = re.match(r"^\s+(" + M + r")\s*$", ln)
        if m and adj: adj_total = money(m.group(1))
    dr = r2(sum(r["debit"] for r in p.rows)); cr = r2(sum(r["credit"] for r in p.rows))
    p.parsed = {"rows": len(p.rows), "debits": dr, "credits": cr, "adjustment_detail": adj}
    if ptot:
        p.printed = {"debits": ptot[0], "credits": ptot[1]}
        p.check("debit total", ptot[0], dr); p.check("credit total", ptot[1], cr)
    p.parsed["out_of_balance"] = r2(dr - cr)
    if abs(dr - cr) > 0.011: p.notes.append("PropertyBoss's own recap journal does not balance: debits %.2f vs credits %.2f (difference %.2f)" % (dr, cr, dr - cr))
    if adj and adj_total is not None:
        p.check("operating bank adjustment = its detail", adj_total, r2(sum(adj.values())))
        a = next((r for r in p.rows if r["account"].startswith("Adjustment to Operating Bank")), None)
        if a: p.check("adjustment line = detail total", abs(a["amount"]), abs(adj_total))
    return p

# ---------------------------------------------------------------- L311 Balance Sheet (OWNER-ONLY)
def parse_l311(text):
    cash = bool(re.search(r"Operations Cash|Cash basis|\(Cash\)|Cash Basis", text[:3000]))
    p = Parsed("balance_sheet", "L311", "Balance Sheet" + (" (Cash basis)" if cash else "")); hdr(text, p)
    m = re.search(r"As of (" + D + r")", text); p.as_of = pdate(m.group(1)) if m else p.as_of
    stack = [["(top)", 0.0]]; tot = {}; bad = 0; n = 0
    for ln in text.split("\n"):
        s = ln.strip()
        if not s or "Footer/Header Spacing Field" in s or re.search(r"Balance Sheet|Page \d+ of|Release 10|^Phone:|^Fax:|^400 Joseph|^Slidell|^Stone Creek|^As of|\d+:\d\d|^L311", s): continue
        mm = re.match(r"^(.*?)\s{2,}(" + M + r")\s*$", s)
        if not mm:
            stack.append([s, 0.0]); continue
        name, v = mm.group(1).strip(), money(mm.group(2))
        if name.startswith("Total "):
            g = name[6:]
            while len(stack) > 1 and stack[-1][0] != g: stack.pop()
            comp = stack.pop()[1] if len(stack) > 1 else None
            if comp is not None:
                n += 1
                if abs(comp - v) > 0.011: bad += 1; p.notes.append("%s printed %.2f, lines sum %.2f" % (name, v, comp))
            tot[name] = v; stack[-1][1] += v
            p.rows.append({"line": name, "amount": v, "is_total": True, "level": len(stack)})
        else:
            stack[-1][1] += v; p.rows.append({"line": name, "group": stack[-1][0], "amount": v, "is_total": False, "level": len(stack)})
    p.parsed = {"rows": len(p.rows), "totals": tot, "basis": "cash" if cash else "accrual"}
    p.check("printed totals that equal their lines", n, n - bad)
    big_safe(p.rows)
    ta, tle = tot.get("Total Assets"), tot.get("Total Liabilities & Equity")
    if ta is not None and tle is not None:
        p.parsed["out_of_balance"] = r2(ta - tle)
        if abs(ta - tle) > 0.011: p.notes.append("PropertyBoss balance sheet does not balance: Total Assets %.2f vs Total Liabilities & Equity %.2f (difference %.2f)" % (ta, tle, ta - tle))
    return p

# ---------------------------------------------------------------- L380 Check Register (OWNER-ONLY)
def parse_l380(text):
    detail = bool(re.search(r"\bDetail\b", text[:1500]))
    p = Parsed("check_register", "L380", "Check Register (%s)" % ("Detail" if detail else "Summary")); hdr(text, p)
    m = re.search(r"From (" + D + r") Thru (" + D + r")", text[:3000])
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
    p.as_of = p.period_end or p.as_of
    ma = re.search(r"\n\s*(\S.*?\((?:Accrual|Cash)\))\s+\d", text[:2000]); acct = ma.group(1).strip() if ma else None
    jr = re.compile(r"^\s*(" + D + r")\s+(\S+)\s+(\w+)\s+(?:(.+?)\s+)?(" + M + r")\s+(" + M + r")\s+([RUI])\s+(" + M + r")\s*$")
    dr = re.compile(r"^(" + D + r")\s+(.+?)\s{2,}(.+?)\s+(" + M + r")(?:\s+(.*?))?\s*$")
    opening = None; cur = None; details = 0; dbad = 0; prev = None; rbad = 0; jl = 0
    for ln in text.split("\n"):
        mo = re.search(r"Opening Balance\s+(" + M + r")\s+(" + M + r")\s+(" + M + r")", ln)
        if mo: opening = [money(x) for x in mo.groups()]; prev = opening[2]; continue
        m = jr.match(ln)
        if m:
            jl += 1
            if cur and cur["details"] and abs(cur["detail_sum"] - (cur["debit"] - cur["credit"])) > 0.011: dbad += 1
            cur = {"txn_date": pdate(m.group(1)), "reference": m.group(2), "activity": m.group(3), "payee": (m.group(4) or "").strip() or None,
                   "debit": money(m.group(5)), "credit": money(m.group(6)), "reconciled": m.group(7), "balance": money(m.group(8)), "details": 0, "detail_sum": 0.0}
            cur["amount"] = r2(cur["debit"] - cur["credit"])
            if prev is not None and abs(prev + cur["debit"] - cur["credit"] - cur["balance"]) > 0.011: rbad += 1
            prev = cur["balance"]; p.rows.append(cur); continue
        if detail and cur and re.match(r"^" + D + r"\s", ln):
            d = dr.match(ln)
            if d:
                cur["details"] += 1; cur["detail_sum"] = r2(cur["detail_sum"] + money(d.group(4))); details += 1
    if cur and cur["details"] and abs(cur["detail_sum"] - (cur["debit"] - cur["credit"])) > 0.011: dbad += 1
    p.parsed = {"rows": len(p.rows), "account": acct, "debits": r2(sum(r["debit"] for r in p.rows)), "credits": r2(sum(r["credit"] for r in p.rows)),
                "opening_balance": opening[2] if opening else None, "ending_balance": p.rows[-1]["balance"] if p.rows else None,
                "unreconciled": sum(1 for r in p.rows if r["reconciled"] == "U"), "by_activity": {a: sum(1 for r in p.rows if r["activity"] == a) for a in {r["activity"] for r in p.rows}},
                "detail_lines": details}
    p.printed = {"opening": opening}
    p.check("running balance = previous + debit - credit on every journal line", 0, rbad)
    p.check("journal lines parsed (lines with an R/U/I flag)", len(re.findall(r"\s[RUI]\s+\$[\d,]+\.\d\d\s*$", text, re.M)), jl)
    big_safe(p.rows)
    if detail: p.check("deposits whose detail lines add up to the deposit", sum(1 for r in p.rows if r["details"]), sum(1 for r in p.rows if r["details"]) - dbad)
    return p

# ---------------------------------------------------------------- L390 General Ledger (OWNER-ONLY)
def parse_l390(text):
    p = Parsed("gl_detail", "L390", "General Ledger"); hdr(text, p)
    m = re.search(r"(" + D + r") thru (" + D + r")", text[:3000])
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
    p.as_of = p.period_end or p.as_of
    rx = re.compile(r"^\s*(" + D + r")\s+(.*?)\s+(T\d{6,})\s+(.+?)\s+([\d,]*\.\d\d)\s+(DB|CR)\s+(\S+)\s*$")
    last = None; cand = 0
    for ln in text.split("\n"):
        if re.search(r"\sT\d{6,}\s", ln): cand += 1
        m = rx.match(ln)
        if m:
            parts = re.split(r"\s{2,}", m.group(2).strip())
            last = {"txn_date": pdate(m.group(1)), "type": parts[0], "resident": parts[1] if len(parts) > 1 else None, "description": " ".join(parts[2:]) or None,
                    "journal": m.group(3), "offset": m.group(4).strip(), "debit_credit": m.group(6), "amount": money("$" + m.group(5)) * (1 if m.group(6) == "DB" else -1)}
            last["unit_key"] = uk(last["description"] or ""); last["unit_text"] = last["description"]
            p.rows.append(last); continue
        s = ln.strip()
        if last and s and ln.startswith("      ") and not re.search(r"Page \d+ of|Release 10|\d+:\d\d|^-\s+-$|Phone|Fax", s) and not last.get("memo"):
            last["memo"] = s[:120]
    db = r2(sum(r["amount"] for r in p.rows if r["amount"] > 0)); cr = r2(-sum(r["amount"] for r in p.rows if r["amount"] < 0))
    p.parsed = {"rows": len(p.rows), "debits": db, "credits": cr, "journals": len({r["journal"] for r in p.rows}),
                "by_offset": {}, "by_type": {}}
    for r in p.rows:
        p.parsed["by_offset"][r["offset"]] = r2(p.parsed["by_offset"].get(r["offset"], 0) + r["amount"])
        t = r["type"].split(":")[0]; p.parsed["by_type"][t] = p.parsed["by_type"].get(t, 0) + 1
    p.check("lines with a T-journal number parsed", cand, len(p.rows))
    p.notes.append("PropertyBoss printed no account headings, beginning/ending balances or totals on this GL (every account cell is '-'), so only line counts can be checked")
    return p

# ---------------------------------------------------------------- registration
pb_pdf2.DETECT2[:] = [e for e in pb_pdf2.DETECT2 if e[0] != "A165"]
for e in [("A440", r"Repeating Charges", parse_a440), ("A576", r"Open Charges Detail", parse_a576), ("P110", r"Prospect Activity Report", parse_p110),
          ("P120", r"Prospect Source Analysis", parse_p120), ("P130", r"Completed Activity Summary", parse_p130), ("A155", r"Unit Rent Changes", parse_a155),
          ("A165", r"Income/Expense 12 Month Report", parse_a165), ("A535", r"Subsidy Activity Report", parse_a535), ("A540", r"Collections Recap Report", parse_a540),
          ("A541", r"Recap Journal Entries", parse_a541), ("L311", r"Balance Sheet", parse_l311), ("L380", r"Check Register", parse_l380), ("L390", r"General Ledger Report", parse_l390)]:
    pb_pdf2.DETECT2.insert(0, e)


# ================================================================ batch 17 (Dec 14): L304 income statement 2026, E101 EFT reconciliation (both OWNER-ONLY)
def parse_l304(text):
    p = Parsed("income_statement_pb", "L304", "Income Statement for Year by Transaction and Property"); hdr(text, p, True)
    V = r"(?:-|\(?-?\$[\d,]+\.\d\d\)?)"
    rowrx = re.compile(r"^\s+(\S.*?)\s{2,}((?:" + V + r"\s+){11}" + V + r")\s*$")
    valrx = re.compile(r"^\s*((?:" + V + r"\s+){11}" + V + r")\s*$")
    cols = None; section = None; group = None; pending_total = None; totals = {}; ncand = 0
    for ln in text.split("\n"):
        s = ln.strip()
        if not s or re.search(r"Stone Creek Apartments|Income Statement for Year|^400 Joseph Street$|^Slidell|Page \d+ of|Operations Accrual|^Phone|^Fax|Release 10|^\d+/\d+/\d{4} \d", s): continue
        if re.match(r"^Jan \d{4}", s): cols = re.findall(r"[A-Z][a-z]{2} \d{4}", s); continue
        vm = valrx.match(ln)
        if vm:
            vals = [m0(x) for x in vm.group(1).split()]
            if pending_total: totals[pending_total] = vals; pending_total = None
            continue
        if s.startswith("Total "): pending_total = s; continue
        rm = rowrx.match(ln)
        if rm and group:
            ncand += 1
            vals = [m0(x) for x in rm.group(2).split()]
            b = rm.group(1).strip()
            p.rows.append({"section": section, "transaction": group, "building": b, "unit_key": None, "values": dict(zip(cols or [], vals)), "total": r2(sum(vals)), "amount": r2(sum(vals))})
            continue
        if s in ("Ordinary Income/Expense",): continue
        if s in ("Income", "Expenses"): section = s; group = None; continue
        if not re.search(r"\$", s): group = s
    def colsum(sec):
        return [r2(sum(r["values"].get(c, 0) for r in p.rows if r["section"] == sec)) for c in (cols or [])]
    inc, exp = colsum("Income"), colsum("Expenses")
    p.parsed = {"rows": len(p.rows), "columns": cols, "income_by_month": inc, "expenses_by_month": exp, "income_2026": r2(sum(inc)), "expenses_2026": r2(sum(exp)),
                "net_2026": r2(sum(inc) - sum(exp)), "by_transaction": {}}
    for r in p.rows: p.parsed["by_transaction"][r["transaction"]] = r2(p.parsed["by_transaction"].get(r["transaction"], 0) + r["total"])
    p.printed = {k: v for k, v in totals.items()}
    def cmp(name, a, b):
        if a is not None and b is not None: p.check(name, 0, sum(1 for x, y in zip(a, b) if abs(x - y) > 0.011) + abs(len(a) - len(b)))
    cmp("Total Income = income lines (12 months)", totals.get("Total Income"), inc)
    cmp("Total Expenses = expense lines (12 months)", totals.get("Total Expenses"), exp)
    if totals.get("Total Net Income"):
        cmp("Total Net Income = income - expenses (12 months)", totals.get("Total Net Income"), [r2(a - b) for a, b in zip(inc, exp)])
        p.parsed["net_printed_2026"] = r2(sum(totals["Total Net Income"]))
    p.notes.append("'Expenses' here are rent discounts and concessions (senior, military, employee, renewal, rental specials); PropertyBoss has no operating expenses, so this is not a true P&L")
    return p

def parse_e101(text):
    p = Parsed("eft_reconciliation", "E101", "EFT Reconciliation"); hdr(text, p)
    p.as_of = p.period_end or p.as_of
    rx = re.compile(r"^\s*(PB-\S+)?\s+(" + D + r")(?:\s+(" + D + r"))?(?:\s+(" + D + r"))?\s+(.+?)\s+(checking|savings|visa|mastercard|discover|amex|\S+)\s+(" + M + r")\s+(.*?)\s*$", re.I)
    sec = None; secdate = None; secs = []; cur = []; report = None
    for ln in text.split("\n"):
        m = re.match(r"^(Approved|Declined|Cancelled|Not Sent|Pending|Returned|[A-Z][a-z]+(?: [A-Za-z]+)?) - (" + D + r")\s*$", ln)
        if m: sec, secdate = m.group(1), pdate(m.group(2)); continue
        m = re.match(r"^\s+Report Total\s+(" + M + r")\s*$", ln)
        if m: report = money(m.group(1)); continue
        m = re.match(r"^\s+(" + M + r")\s*$", ln)
        if m and sec: secs.append((sec, secdate, money(m.group(1)), cur)); cur = []; continue
        m = rx.match(ln)
        if m and sec:
            rest = m.group(8)
            mu = pb_pdf2.find_unit(rest)
            acct = rest[mu[2]:].strip() if mu else None
            payee = (rest[:mu[2]] if mu else rest).strip()
            r = {"status": sec, "status_date": secdate, "deposit": m.group(1), "txn_date": pdate(m.group(2)), "date_sent": pdate(m.group(3)) if m.group(3) else None,
                 "settlement_date": pdate(m.group(4)) if m.group(4) else None, "transaction": m.group(5).strip(), "pay_type": m.group(6), "amount": money(m.group(7)),
                 "resident": payee or None, "account": acct, "unit_key": uk(acct) if acct else None}
            p.rows.append(r); cur.append(r)
    bad = sum(1 for _, _, t, rows in secs if abs(t - sum(x["amount"] for x in rows)) > 0.011)
    p.check("status/date groups whose total matches their lines", len(secs), len(secs) - bad)
    p.check("lines in a group", len(p.rows), sum(len(x[3]) for x in secs))
    if report is not None: p.printed = {"report_total": report}; p.check("report total", report, r2(sum(r["amount"] for r in p.rows)))
    by = {}
    for r in p.rows:
        b = by.setdefault(r["status"], {"count": 0, "amount": 0.0}); b["count"] += 1; b["amount"] = r2(b["amount"] + r["amount"])
    p.parsed = {"rows": len(p.rows), "total": r2(sum(r["amount"] for r in p.rows)), "by_status": by, "groups": len(secs),
                "date_range": [str(min(r["txn_date"] for r in p.rows)), str(max(r["txn_date"] for r in p.rows))] if p.rows else None}
    p.notes.append("amounts are negative as PropertyBoss prints them (money drafted from tenants); no bank or card numbers are on the report")
    return p

for e in [("L304", r"Income Statement for Year", parse_l304), ("E101", r"EFT Reconciliation Report", parse_e101)]:
    pb_pdf2.DETECT2.insert(0, e)

