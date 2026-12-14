"""
Parsers for the Dec 13, 2026 PropertyBoss export batch (A511, A510, A180, A574, A530, A590 ...). Same contract as pb_pdf.py:
each parser returns a Parsed with rows, printed totals and checks against the totals printed on the report.
"""
import re, datetime as dt
import pb_pdf as B
from pb_pdf import Parsed, money, pdate, ukey, MONEY, DATE, OTHER_PROPS, unit_at_start, tokens, pages

MN = r"(?:--|\(?-?\$[\d,]+\.\d{2}\)?)"      # money or "--"
PHONE_RX = r"(?:[whcWHC]:\s*)?(?:\(\d{3}\)\s*\d{3}-\d{4}|\(\d{3}\)|\d{3}-\d{4}|\d{10})"
STATUS_RX = r"(Past Lease|Current Lease|Sent to(?: Collections)?|On Notice(?: to(?: Move-Out)?)?|Month-to-Month(?: Lease)?|Pre-?Leased|Evicted|Future Lease)\s*$"
OTHER_RX = r"(Frank Pichon|Sawmill Road|Sawmill Rd|Sugarmill|606 Cold Water Creek|606 Cold Water)"
NOISE_RX = r"^(Page \d+ of \d+|Release [\d.]+|Phone: |Fax: |Slidell, LA 7045|400 Joseph Street\s*$|Stone Creek Apartments\s*$)|Page \d+ of \d+|^\s*Release 10"

def blank(ln, rx):
    return re.sub(rx, lambda m: " " * len(m.group(0)), ln)

def find_unit(s, cur=None):
    """unit inside a sentence: '400 Joseph Street-02 - 12/1/2026', 'Building 10-1003 Joseph Street', 'Sugarmill - 8/7/2026' -> (bld, unit, start, end)"""
    m = re.search(r"(\d{3,4}) J\w+\s+Str\w*\s*-\s*(\d{1,4})\b", s)
    if m: return (m.group(1), m.group(2), m.start(), m.end())
    m = re.search(r"Building 10\s*-\s*(\d{4})\b", s)
    if m: return ("1000", m.group(1), m.start(), m.end())
    m = re.search(OTHER_RX, s, re.I)
    if m: return (OTHER_PROPS[m.group(1).lower()], "", m.start(), m.end())
    return None

def norm_status(s):
    s = (s or "").strip()
    if s.startswith("Sent"): return "Sent to Collections"
    if s.startswith("On Notice"): return "On Notice to Move-Out"
    if s.startswith("Month"): return "Month-to-Month Lease"
    return s or None

def is_noise_line(ln):
    s = ln.strip()
    return (not s) or bool(re.search(NOISE_RX, s)) or bool(re.match(r"^\S{1,4}$", s)) or bool(re.match(r"^(As of|Includes|Delinquency Communication|\(Within|Unit\s+Primary|Late Payment|Delinquent|Delinquents and|Stone Creek)", s))

# ---------------------------------------------------------------- A511 Delinquent Rent / A510 Delinquents and Prepaids
def _delinq(text, code, title, nm, tail_money, extra_ints):
    p = Parsed("delinquents" if code == "A511" else "delinquents_prepaids", code, title); B.header_dates(text, p)
    m = re.search(r"As of (" + DATE + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    cur = None; rec = None; total_line = None; total_due = None
    row_rx = re.compile(r"^(.*?)\s+" + (r"(\d+)\s+(\d+)\s+(\d+)\s+" if extra_ints else r"") + r"(" + MN + r"(?:\s+" + MN + r"){" + str((4 if code == "A510" else tail_money - 1)) + "," + str(tail_money - 1) + r"})(?:\s+(\S.*))?$")
    for pg in pages(text):
        lines = pg.split("\n")
        for ln in lines:
            if re.search(r"Report Totals", ln):
                total_line = [money(x) for x in re.findall(MN, ln) if x != "--"] if not total_line else total_line
                total_line = [money(x) for x in re.findall(MN, ln)]; continue
            m = re.search(r"Total Due\s+(" + MONEY + ")", ln)
            if m: total_due = money(m.group(1)); continue
            hm = re.search(r"^\s*(?:Unit\s+)?Primary", ln) or re.match(r"^Unit\s+Primary", ln)
            if re.match(r"^Unit\s+Primary", ln): name_col = ln.index("Primary"); continue
            if is_noise_line(ln): continue
            raw = ln
            ln = blank(ln, PHONE_RX)
            mm = row_rx.match(ln)
            u = unit_at_start(ln, cur)
            pros = re.match(r"^\s*(?:Prospect:)", ln)
            if mm and (u or pros or ln[:12].strip() == "" ):
                head = mm.group(1)
                if u:
                    b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
                    mid = head[e:]; unit_text = head[:e].strip()
                    ukk = ukey(b, un) if un is not None else None
                else:
                    b = un = ukk = None; mid = head; unit_text = None
                ms = re.search(STATUS_RX, mid.strip())
                if not ms and code == "A510": ms2 = None
                status = ms.group(1) if ms else None
                name = (mid.strip()[:ms.start()] if ms else mid.strip()).strip()
                gi = 5 if extra_ints else 2
                tailtxt = mm.group(gi)
                vals = [None if x == "--" else money(x) for x in re.findall(MN, tailtxt)]
                rec = {"bld": b, "unit": un, "unit_key": ukk, "unit_text": unit_text, "name": name, "status": status, "values": vals,
                       "prospect": bool(pros or name.startswith("Prospect:")), "comment": (mm.group(gi + 1) or "").strip()[:200] or None}
                if rec["prospect"]: rec["name"] = name.replace("Prospect:", "").strip()
                p.rows.append(rec)
            elif rec is not None and not re.search(MN, ln) and (len(ln) - len(ln.lstrip())) <= name_col + 3 + (0 if code == "A511" else 12):
                # wrapped name / status / unit tail
                s = ln.strip()
                if re.match(r"^(Collections|Move-Out|Lease)$", s):
                    rec["status"] = ((rec["status"] or "") + " " + s).strip(); continue
                mu = re.match(r"^\s*Street-(\d+)\s*$", ln)
                if mu and rec["unit"] is None: rec["unit"] = mu.group(1); rec["unit_key"] = ukey(rec["bld"], rec["unit"]); continue
                parts = [x for x in re.split(r"\s{2,}", ln.strip()) if x]
                if parts and not re.match(r"^(Slidell|LA \d)", parts[0]) and len(parts[0]) < 40:
                    rec["name"] = (rec["name"] + " " + parts[0]).strip()
                    if len(parts) > 1 and re.match(r"^(Collections|Move-Out|Lease)$", parts[-1]): rec["status"] = ((rec["status"] or "") + " " + parts[-1]).strip()
    names = ["b30", "b60", "b90", "b90plus", "prepaid", "total", "tenant_total"] if code == "A510" else ["b30", "b60", "b90", "b90plus", "total"]
    for r in p.rows:
        v = r.pop("values"); r["status"] = norm_status(r["status"])
        r.update({n: x for n, x in zip(names, v)})
        if code == "A510" and len(v) == 5:   # zero total/tenant total are left blank by PropertyBoss
            r["total"] = r["tenant_total"] = round(sum((r.get(k) or 0) for k in ("b30", "b60", "b90", "b90plus", "prepaid")), 2)
        if code == "A511" and len(names) == 5: pass
        r["former_resident"] = bool(r["status"] and r["status"] in ("Past Lease", "Sent to Collections"))
    def S(k): return round(sum((r.get(k) or 0) for r in p.rows), 2)
    p.parsed = {"rows": len(p.rows), **{k: S(k) for k in names}}
    if total_line:
        for n, x in zip(names, total_line): p.printed[n] = x
        for n in names: p.check("sum of %s" % n, p.printed.get(n), p.parsed[n])
    if code == "A510":
        gross = round(S("b30") + S("b60") + S("b90") + S("b90plus"), 2); p.parsed["gross_due"] = gross
        if total_due is not None: p.printed["gross_due"] = total_due; p.check("total due (all delinquent charges)", total_due, gross)
    return p

def parse_a511(text): return _delinq(text, "A511", "Delinquent Rent", None, 5, False)
def parse_a510(text): return _delinq(text, "A510", "Delinquents and Prepaids", None, 7, True)

# ---------------------------------------------------------------- A180 Late Payment Aging
BUCKETS = {"Less than 30 days": "b0_30", "31 to 60 days": "b31_60", "61 to 90 days": "b61_90", "More than 90 days": "b90plus"}
def parse_a180(text):
    p = Parsed("aging_items", "A180", "Late Payment Aging"); B.header_dates(text, p)
    m = re.search(r"As of (" + DATE + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    bucket = None; last = None; sect_tot = []; rep_tot = None
    item_rx = re.compile(r"^\s*(" + DATE + r")\s+(.+?)\s+(" + MONEY + r")\s+(" + MONEY + r")\s+(\S.*)$")
    first_on_page = False
    for ln in text.split("\n"):
        if "\f" in ln: first_on_page = True; ln = ln.replace("\f", "")
        s = ln.strip()
        if s in BUCKETS: bucket = BUCKETS[s]; continue
        m = re.search(r"Total for Period\s+(" + MONEY + r")\s+(" + MONEY + ")", ln)
        if m: sect_tot.append((money(m.group(1)), money(m.group(2)))); continue
        m = re.search(r"Total for Report\s+(" + MONEY + r")\s+(" + MONEY + ")", ln)
        if m: rep_tot = (money(m.group(1)), money(m.group(2))); continue
        if bucket is None or is_noise_line(ln) and not item_rx.match(ln): continue
        mm = item_rx.match(ln)
        if mm and not re.match(r"^\s*Payments\b", ln):
            rest = blank(mm.group(5), PHONE_RX)
            u = find_unit(rest)
            if "Prospect:" in rest:
                who = rest.split("Prospect:", 1)[1].strip()
                who = re.split(r"\s{3,}", who)[0]
                rec = {"unit_key": None, "unit_text": "Prospect", "primary": who, "account_type": "prospect", "lease_start": None}
            else:
                lsm = re.search(r"-\s*(" + DATE + ")", rest[u[3]:]) if u else None
                tail = rest[(u[3] + (lsm.end() if lsm else 0)):] if u else rest
                rec = {"unit_key": ukey(u[0], u[1]) if u else None, "unit_text": rest[:u[3]].strip() if u else None,
                       "primary": re.split(r"\s{3,}", tail.strip())[0] if tail.strip() else None, "account_type": "lease",
                       "lease_start": pdate(lsm.group(1)) if lsm else None}
            rec.update({"bucket": bucket, "date": pdate(mm.group(1)), "transaction": mm.group(2).strip(), "amount": money(mm.group(3)), "unpaid": money(mm.group(4)),
                        "payments": []})
            if first_on_page and last is not None and all(last.get(k) == rec.get(k) for k in ("date", "transaction", "amount", "unpaid", "unit_text", "primary")):
                first_on_page = False; continue    # an item split across a page break is printed again; its payment lines carry on under the repeat
            first_on_page = False
            p.rows.append(rec); last = rec
        elif last is not None and re.match(r"^\s*(Payments\s+)?" + DATE, ln):
            pm = re.search(r"(" + DATE + r")\s+(.+?)\s+(?:[A-Za-z][^\$]*?\s{2,})?(" + MONEY + r")\s*$", ln)
            if pm: last["payments"].append({"date": pdate(pm.group(1)), "name": pm.group(2).strip()[:60], "amount": money(pm.group(3))})
    for r in p.rows: r["paid_on_item"] = round(sum(x["amount"] or 0 for x in r["payments"]), 2) if r["payments"] else 0
    def S(b, k): return round(sum(r[k] for r in p.rows if b is None or r["bucket"] == b), 2)
    p.parsed = {"rows": len(p.rows), "amount": S(None, "amount"), "unpaid": S(None, "unpaid"),
                **{n: S(n, "unpaid") for n in BUCKETS.values()}}
    order = list(BUCKETS.values())
    for i, (a, u) in enumerate(sect_tot[:4]):
        n = order[i]; p.printed[n] = u; p.check("%s unpaid" % n, u, p.parsed[n]); p.check("%s amount" % n, a, S(n, "amount"))
    if rep_tot:
        p.printed["amount"], p.printed["unpaid"] = rep_tot
        p.check("total amount", rep_tot[0], p.parsed["amount"]); p.check("total unpaid", rep_tot[1], p.parsed["unpaid"])
    return p

DETECT2 = [
    ("A511", r"Delinquent Rent Report", parse_a511),
    ("A510", r"Delinquents and Prepaids Report", parse_a510),
    ("A180", r"Late Payment Aging Report", parse_a180),
]

# ---------------------------------------------------------------- A574 Open Transactions
def parse_a574(text):
    p = Parsed("open_transactions", "A574", "Open Transactions"); B.header_dates(text, p)
    m = re.search(r"As of (" + DATE + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    rx = re.compile(r"^\s*(" + DATE + r")\s+(.+?)\s{2,}(" + MONEY + r")\s+(" + MONEY + r")?\s*(" + MONEY + r")?\s*((?:Lease:|Prospect:).*)?$")
    last = None
    for ln in text.split("\n"):
        ln = ln.replace("\f", "")
        m = re.match(r"^\s*(" + DATE + r")\s+(\S.*?)\s+(" + MONEY + r")(.*)$", ln)
        if m:
            rest = m.group(4); amt = money(m.group(3))
            pos = [(t.start(), t.group(0)) for t in re.finditer(MONEY, rest)]
            src = re.search(r"((?:Lease|Prospect):.*)$", rest)
            body = rest[:src.start()] if src else rest
            ms = re.findall(MONEY, body)
            # one trailing amount: open charge (positive) or open payment (negative)
            oc = op = None
            if ms:
                v = money(ms[-1])
                if len(ms) == 1: (op if (amt or 0) < 0 else oc) is None
                if (amt or 0) < 0: op = v
                else: oc = v
            srctxt = src.group(1) if src else ""
            rec = {"date": pdate(m.group(1)), "transaction": m.group(2).strip(), "amount": amt, "open_charge": oc, "open_payment": op, "source": srctxt[:120], "unit_key": None,
                   "unit_text": None, "account_type": "prospect" if srctxt.startswith("Prospect") else ("lease" if srctxt.startswith("Lease") else "none"), "primary": None, "lease_start": None}
            u = find_unit(srctxt)
            if u:
                rec["unit_key"] = ukey(u[0], u[1]) if u[1] != "" else u[0]; rec["unit_text"] = srctxt[:u[3]].replace("Lease:", "").strip()
                dm = re.search(r"(" + DATE + ")", srctxt[u[3]:]); rec["lease_start"] = pdate(dm.group(1)) if dm else None
            elif srctxt.startswith("Prospect:"): rec["primary"] = srctxt.split(":", 1)[1].strip()
            p.rows.append(rec); last = rec
        elif last is not None and last["lease_start"] is None and re.match(r"^\s*" + DATE + r"\s*$", ln) and last["account_type"] == "lease":
            last["lease_start"] = pdate(ln.strip())
    p.parsed = {"rows": len(p.rows), "open_charge": round(sum(r["open_charge"] or 0 for r in p.rows), 2),
                "open_payment": round(sum(r["open_payment"] or 0 for r in p.rows), 2)}
    p.parsed["net_open"] = round(p.parsed["open_charge"] + p.parsed["open_payment"], 2)
    p.extra["no_totals_printed"] = True
    return p

DETECT2.append(("A574", r"Open Transactions Report", parse_a574))

# ---------------------------------------------------------------- word positions (pdftotext -bbox) for column-heavy reports
import subprocess, html
CURRENT_PDF = None      # set by call_parser(); parsers that need exact x positions read the PDF again with -bbox

def bbox_pages(path):
    out = subprocess.run(["pdftotext", "-bbox", path, "-"], capture_output=True, text=True).stdout
    pgs = []
    for pm in re.finditer(r"<page[^>]*>(.*?)</page>", out, re.S):
        ws = [(html.unescape(m.group(4)), float(m.group(1)), float(m.group(3)), float(m.group(2))) for m in
              re.finditer(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="[\d.]+">(.*?)</word>', pm.group(1))]
        pgs.append(ws)
    return pgs

def _fix_words(ws):
    """merge a lone dollar sign with the number after it; split glued money like '$120.00($1,370.00)'"""
    out = []; i = 0
    while i < len(ws):
        t, x0, x1, y = ws[i]
        if t.endswith("$") and i + 1 < len(ws) and re.match(r"^[\d,]+\.\d{2}\)?$", ws[i + 1][0]) and abs(ws[i + 1][3] - y) < 2:
            n = ws[i + 1]; t = t + n[0]; x1 = n[2]; i += 1
        ms = list(re.finditer(MONEY, t))
        if len(ms) > 1 or (ms and ms[0].group(0) != t):
            L = len(t)
            for m in ms: out.append((m.group(0), x0 + (x1 - x0) * m.start() / L, x0 + (x1 - x0) * m.end() / L, y))
            rest = re.sub(MONEY, "", t).strip()
            if rest: out.append((rest, x0, x1, y))
        else: out.append((t, x0, x1, y))
        i += 1
    return out

def to_lines(words, tol=2.6):
    """words: (text, x0, x1, y) -> list of lines, each a list of words sorted by x"""
    words = _fix_words(sorted(words, key=lambda w: (round(w[3]), w[1])))
    lines = []
    for w in sorted(words, key=lambda w: (w[3], w[1])):
        if lines and abs(lines[-1][0][3] - w[3]) <= tol: lines[-1].append(w)
        else: lines.append([w])
    return [sorted(l, key=lambda w: w[1]) for l in lines]

IS_MONEY = re.compile(r"^\(?-?\$[\d,]+\.\d{2}\)?$")
IS_DATE = re.compile(r"^\d{1,2}/\d{1,2}/\d{4}$")

def call_parser(fn, text, path=None):
    global CURRENT_PDF
    CURRENT_PDF = path
    try: return fn(text)
    finally: CURRENT_PDF = None

# ---------------------------------------------------------------- A530 Collections (and Deposits) Activity
A530_COLS = ["prior_due", "prior_prepaid", "rent_charges", "other_charges", "payments", "other_credits", "balance_due", "prepaid",
             "sd_starting", "sd_paid", "sd_interest", "sd_returned", "sd_ending"]

def _cluster(xs, gap=3.0):
    xs = sorted(xs); cl = []
    for x in xs:
        if cl and x - cl[-1][-1] <= gap: cl[-1].append(x)
        else: cl.append([x])
    return cl

def parse_a530(text):
    p = Parsed("collections", "A530", "Collections and Deposits Activity"); B.header_dates(text, p)
    if not CURRENT_PDF:
        p.notes.append("A530 needs the PDF file for column positions"); return p
    cur = None; rows = []; rec = None; totals = []; after_totals = 0; in_pros = False
    for pw in bbox_pages(CURRENT_PDF):
        L = to_lines(pw); skip = set()
        for k, ln in enumerate(L):
            if " ".join(w[0] for w in ln).strip() == "Totals":
                for kk in (k - 1, k + 1):
                    if 0 <= kk < len(L) and all(IS_MONEY.match(w[0]) for w in L[kk]):
                        totals.append((kk, [(w[2], money(w[0])) for w in L[kk]])); skip.add(kk)
                skip.add(k)
        totals = [t for t in sorted(totals, key=lambda t: t[0])] if False else totals
        for k, ln in enumerate(L):
            txt = " ".join(w[0] for w in ln)
            if k in skip: rec = None; continue
            if re.match(r"^(Total Units|Total Leases|Definitions|Collections:|and all past|Balances with|\*\*|Starting Net|Stone Creek|Page |Release|Phone|Fax|Slidell|400 Joseph Street$|Lease Information|Property-Unit|Tenant$|\(a\)|Due Balance|Prior|Period|Charges|Starting|Collections and Deposits|Collections Activity|Include|Lease Dates)", txt) or re.search(r"Page \d+ of", txt):
                if not re.match(r"^\d", txt): continue
            if re.match(r"^\d{1,2}/\d{1,2}/\d{4} - ", txt): continue
            u = unit_at_start(txt, cur) if not txt.startswith("Prospect-") else None
            if txt.startswith("Prospect-"):
                rec = {"unit_key": None, "unit_text": "Prospect", "account_type": "prospect", "name": [], "m": [], "d": []}; rows.append(rec); in_pros = True
                body = [w for w in ln if w[0] != "Prospect-"]
            elif u:
                b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur; in_pros = False
                rec = {"unit_key": ukey(b, un) if un is not None else None, "unit_text": txt[:e].strip(), "account_type": "lease", "name": [], "m": [], "d": []}; rows.append(rec)
                body = [w for w in ln if w[1] >= 100]
            elif in_pros and ln[0][0] == "." and len(ln) > 1 and not IS_MONEY.match(ln[1][0]) and not IS_DATE.match(ln[1][0]):
                rec = {"unit_key": None, "unit_text": "Prospect", "account_type": "prospect", "name": [], "m": [], "d": []}; rows.append(rec)
                body = ln[1:]
            else:
                if rec is None: continue
                body = [w for w in ln if w[1] >= 100] if rec["account_type"] == "lease" else ln
            for w in body:
                if IS_MONEY.match(w[0]): rec["m"].append((w[2], money(w[0])))
                elif IS_DATE.match(w[0]): rec["d"].append((w[1], pdate(w[0])))
                elif w[0] != "**": rec["name"].append(w[0])
    ends = [x for r in rows for x, v in r["m"]]
    cl = [c for c in _cluster(ends) if len(c) >= max(8, len(rows) // 40)]; centers = [sum(c) / len(c) for c in cl]
    p.extra["column_clusters"] = len(cl)
    names = A530_COLS if len(cl) == 13 else (A530_COLS[:10] + A530_COLS[11:] if len(cl) == 12 else None)
    col = lambda x: min(range(len(centers)), key=lambda i: abs(centers[i] - x))
    dxs = sorted(x for r in rows for x, v in r["d"])
    mid = (dxs[0] + dxs[-1]) / 2.0 if dxs else 0
    for r in rows:
        d = {"unit_key": r["unit_key"], "unit_text": r["unit_text"], "account_type": r["account_type"], "name": " ".join(r["name"])[:80]}
        mi = sorted(v for x, v in r["d"] if x <= mid); mo = sorted(v for x, v in r["d"] if x > mid)
        d["move_in"] = mi[0] if mi else None; d["move_out"] = mo[0] if mo else None
        for x, v in r["m"]:
            if names: d[names[col(x)]] = v   # outlier x (a stray total) lands on the nearest column
        p.rows.append(d)
    if not names: p.notes.append("A530: %d money columns found, amounts not assigned" % len(cl))
    cols = names or []
    S = lambda k: round(sum((r.get(k) or 0) for r in p.rows), 2)
    p.parsed = {"rows": len(p.rows), **{k: S(k) for k in cols}}
    if "balance_due" in p.parsed: p.parsed["net_balance"] = round(S("balance_due") + S("prepaid"), 2)
    if names:
        t1n = ["prior_due", "rent_charges", "payments", "balance_due", "sd_starting", "sd_ending"]
        t2n = ["prior_prepaid", "other_charges", "other_credits", "prepaid", "sd_paid", "sd_returned"]
        totals = [t[1] if isinstance(t, tuple) else t for t in totals]
        for t, nn in zip(totals[:2], (t1n, t2n)):
            if len(t) == len(nn):
                for (x, v), n in zip(t, nn): p.printed[n] = v
            else: p.notes.append("A530 totals line has %d values, expected %d" % (len(t), len(nn)))
        for n, v in p.printed.items():
            if n in p.parsed: p.check("sum of %s" % n, v, p.parsed[n])
    m = re.search(r"Ending Net Balance\s*\n.*?(" + MONEY + r")\s+(" + MONEY + r")\s+(" + MONEY + r")\s+(" + MONEY + ")", text, re.S)
    if m and "net_balance" in p.parsed:
        p.printed["net_balance"] = money(m.group(4)); p.check("ending net balance", money(m.group(4)), p.parsed["net_balance"])
    m = re.search(r"Total Units:\s+(\d+)", text)
    if m: p.printed["units"] = int(m.group(1))
    return p

# ---------------------------------------------------------------- A590 Activity Consolidation (cross-check between reports)
def parse_a590(text):
    p = Parsed("activity_consolidation", "A590", "Activity Consolidation"); B.header_dates(text, p)
    for ln in text.split("\n"):
        m = re.match(r"^\s*([A-Za-z][A-Za-z ]+?)\s+(" + MONEY + r")\s+(" + MONEY + r"|--)?\s+(.*?)\s{2,}(" + MONEY + r")\s*$", ln)
        if m:
            p.rows.append({"name": m.group(1).strip(), "a530_value": money(m.group(2)), "comparative_value": money(m.group(3)) if m.group(3) != "--" else None,
                           "comparative_name": m.group(4).strip(), "difference": money(m.group(5))})
    nz = [r for r in p.rows if abs(r["difference"] or 0) > 0.005]
    p.parsed = {"rows": len(p.rows), "max_abs_difference": max([abs(r["difference"] or 0) for r in p.rows] or [0]), "nonzero_differences": len(nz)}
    p.extra = {"nonzero": [(r["name"], r["comparative_name"], r["difference"]) for r in nz]}
    for r in p.rows:      # every printed difference is A530 value minus the comparative value
        if r["comparative_value"] is not None: p.check("difference = A530 - comparative: %s" % r["name"], r["difference"], round(r["a530_value"] - r["comparative_value"], 2))
    V = {r["name"]: r["a530_value"] for r in p.rows}
    def ident(label, a, b):
        if a is not None and b is not None: p.check(label, a, round(b, 2))
    ident("Charges Total = Rent Due + Charges Other", V.get("Charges Total"), (V.get("Rent Due") or 0) + (V.get("Charges Other") or 0))
    ident("Payments And Credits = Payments + Credits", V.get("Payments And Credits"), (V.get("Payments") or 0) + (V.get("Credits") or 0))
    ident("Ending Balance = Starting Net + Charges + Payments And Credits", V.get("Ending Balance Net"), (V.get("Starting Net") or 0) + (V.get("Charges Total") or 0) + (V.get("Payments And Credits") or 0))
    ident("Ending Balance Net = Ending Balance + Ending Prepaid", V.get("Ending Balance Net"), (V.get("Ending Balance") or 0) + (V.get("Ending Prepaid") or 0))
    for r in p.rows:
        if r["name"] in ("Ending Balance", "Ending Prepaid", "Ending Balance Net"): p.printed[r["name"]] = r["a530_value"]
    return p

DETECT2.append(("A530", r"Collections (and Deposits )?Activity Report", parse_a530))
DETECT2.append(("A590", r"Activity Consolidation Report", parse_a590))


# ---------------------------------------------------------------- A412 Rent Roll with Charges and Credits (monthly rent due, per unit)
def parse_a412(text):
    p = Parsed("rent_roll_charges", "A412", "Rent Roll Charges and Credits"); B.header_dates(text, p)
    cur = None; recs = []; summ = {"charges": {}, "credits": {}}; tot = None; in_tot = False
    for pw in bbox_pages(CURRENT_PDF):
        for ln in to_lines(pw):
            txt = " ".join(w[0] for w in ln)
            if re.search(r"Release 10|Phone:|Fax:|Page \d+ of|Stone Creek Apartments|^400 Joseph Street$|Slidell, LA|Rent Roll|As of|^Unit |Net Change|\(\d+ rows\)|Charges -|^- - -", txt) and not any(IS_MONEY.match(w[0]) for w in ln): continue
            if re.match(r"^[-\s]+(Charges|Credits)", txt) or set(txt) <= set("- "): continue
            if ln[0][0] == "Totals":
                tot = [money(w[0]) for w in ln if IS_MONEY.match(w[0])]; in_tot = True; continue
            mk = [w for w in ln if IS_MONEY.match(w[0])]
            def col(lo, hi): return [w for w in mk if lo <= w[2] <= hi]
            mkt = col(190, 240); chg = col(425, 475); crd = col(560, 606); lease = col(615, 660); bal = col(675, 718)
            nm_c = " ".join(w[0] for w in ln if 349 <= w[1] < 430 and not IS_MONEY.match(w[0]))
            nm_k = " ".join(w[0] for w in ln if 480 <= w[1] < 560 and not IS_MONEY.match(w[0]))
            if in_tot:
                if chg and nm_c: summ["charges"][nm_c] = summ["charges"].get(nm_c, 0) + money(chg[0][0])
                if crd and nm_k: summ["credits"][nm_k] = summ["credits"].get(nm_k, 0) + money(crd[0][0])
                continue
            head = [w for w in ln if w[2] < 140]
            if mkt and head:
                u = unit_at_start(" ".join(w[0] for w in head), cur)
                if not u: continue
                b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
                utype = " ".join(w[0] for w in ln if 140 <= w[1] < 200)
                prim = " ".join(w[0] for w in ln if 240 <= w[1] < 349 and not IS_MONEY.match(w[0]))
                recs.append({"bld": b, "unit": un, "unit_key": ukey(b, un) if un is not None else None, "unit_type": utype or None,
                             "primary_resident": (None if prim in ("", "Vacant") else prim), "vacant": prim == "Vacant",
                             "market_rent": money(mkt[0][0]), "charges": [], "credits": [], "lease_rent": None, "balance": None})
            if not recs: continue
            r = recs[-1]
            if chg and nm_c: r["charges"].append({"name": nm_c, "amount": money(chg[0][0])})
            if crd and nm_k: r["credits"].append({"name": nm_k, "amount": money(crd[0][0])})
            if lease and r["lease_rent"] is None and mkt: r["lease_rent"] = money(lease[0][0])
            if bal and r["balance"] is None and mkt: r["balance"] = money(bal[0][0])
    for r in recs:
        r["rent_due"] = round(sum(c["amount"] for c in r["charges"] if c["name"] == "Rent Due"), 2)
        r["charges_total"] = round(sum(c["amount"] for c in r["charges"]), 2)
        r["credits_total"] = round(sum(c["amount"] for c in r["credits"]), 2)
    p.rows = recs
    p.parsed = {"units": len(recs), "market_rent": round(sum(r["market_rent"] for r in recs), 2),
                "lease_rent": round(sum(r["lease_rent"] or 0 for r in recs), 2), "balance": round(sum(r["balance"] or 0 for r in recs), 2),
                "charges": round(sum(r["charges_total"] for r in recs), 2), "credits": round(sum(r["credits_total"] for r in recs), 2)}
    m = re.search(r"\((\d+) rows\)", text)
    if m: p.printed["units"] = int(m.group(1))
    if tot and len(tot) == 5:
        p.printed.update({"market_rent": tot[0], "balance": tot[4], "lease_rent": tot[3]})
        p.extra["printed_charges_total"] = tot[1]   # printed 875 above the sum of the per-unit charges (one vacant unit); the per-type totals below tie exactly
    for k in ("units", "market_rent", "lease_rent", "balance"):
        if k in p.printed: p.check(k, p.printed[k], p.parsed[k])
    chg_by = {}; crd_by = {}
    for r in recs:
        for c in r["charges"]: chg_by[c["name"]] = chg_by.get(c["name"], 0) + c["amount"]
        for c in r["credits"]: crd_by[c["name"]] = crd_by.get(c["name"], 0) + c["amount"]
    for nm, v in summ["charges"].items(): p.check("charge total: " + nm, round(v, 2), round(chg_by.get(nm, 0), 2))
    for nm, v in summ["credits"].items(): p.check("credit total: " + nm, round(v, 2), round(crd_by.get(nm, 0), 2))
    p.extra["charge_totals"] = summ["charges"]; p.extra["credit_totals"] = summ["credits"]
    return p
DETECT2.append(("A412", r"Rent Roll (Report )?with Charges|Charges and Credits", parse_a412))


# ---------------------------------------------------------------- A140 Expiration List (Release 10.03 layout with phone column)
UNIT_START = re.compile(r"^(?:\.|(\d{3,4}) J\w+\s+Str\w*\s*-\s*(\d{1,4})|Building 10\s*-\s*(\d{4})|(Sugarmill|Frank Pichon|Sawmill Road|606 Cold Water\w*))")
def _unit_head(ln, cur):
    """(bld, unit, end-col) from the start of a line; '.' reuses the building"""
    m = re.match(r"^\s*\.\s+(\d{1,4})\b", ln)
    if m and cur: return cur, m.group(1), m.end()
    f = find_unit(ln[:40])
    if f and f[2] <= 2: return f[0], f[1], f[3]
    return None
def parse_a140(text):
    p = Parsed("lease_expirations", "A140", "Expiration List"); B.header_dates(text, p)
    cur = None; month = None; month_rows = {}; month_tot = {}; tot = None; last_tot = None; pend = None; units = []
    for ln in text.split("\n"):
        s_ = ln.rstrip()
        if last_tot is not None and re.match(r"^\s+(" + MN + r")\s*$", s_):
            last_tot.append(money(s_.strip())); last_tot = None; continue
        m = re.match(r"^\s*([A-Z][a-z]+, \d{4}) Expirations\s*$", s_)
        if m: month = m.group(1); (units.append(pend) if pend else None); pend = None; continue
        m = re.match(r"^\s*(\d+) Expirations in ([A-Z][a-z]+, \d{4})\s+(.*)$", s_)
        if m:
            (units.append(pend) if pend else None); pend = None
            mv = [money(x) for x in re.findall(MONEY, m.group(3))]
            month_tot[m.group(2)] = (int(m.group(1)), mv); last_tot = mv; continue
        m = re.match(r"^\s*(\d+) Expirations on this report\.\s+(.*)$", s_)
        if m: (units.append(pend) if pend else None); pend = None; tot = (int(m.group(1)), [money(x) for x in re.findall(MONEY, m.group(2))]); last_tot = tot[1]; continue
        h = _unit_head(s_, cur)
        if not h:
            if pend is not None and s_.strip() and not re.match(r"^\s*(Release|Page|Phone|Fax|Unit |Primary)", s_): pend["text"] += "   " + s_.strip()
            continue
        b, un, e = h; cur = b if b not in OTHER_PROPS.values() else cur
        if pend is not None: units.append(pend)
        pend = {"b": b, "un": un, "text": s_[e:], "month": month}
    if pend is not None: units.append(pend)
    for u_ in units:
        b, un, month = u_["b"], u_["un"], u_["month"]
        rest = blank(u_["text"], r"[whcWHC]:\s*(?:\(\d{3}\)(?:\s*\d{3}-\d{4})?|\d{3}-\d{4}|\d{3}\s?\d{7})")
        rest = blank(rest, r"[whcWHC]:\s*$"); rest = blank(rest, r"(?<=\s)[whcWHC]:(?=\s)")
        dates = [(mm.start(), mm.group(0)) for mm in re.finditer(DATE, rest)]
        moneys = [(mm.start(), mm.group(0)) for mm in re.finditer(MONEY, rest)]
        if len(dates) < 2: continue
        name = re.sub(r"\s+", " ", re.sub(r"\s*[whcWHC]:\s*$", "", rest[:dates[0][0]])).strip()
        name = re.sub(r"(?<=[a-z])[whc]:\s*$", "", name).strip()
        mpos = moneys[0][0] if moneys else 10**6
        dbefore = [d for d in dates if d[0] < mpos]; dafter = [d for d in dates if d[0] > mpos]
        mb = [x for x in moneys if not dafter or x[0] < dafter[-1][0]]; ma = [x for x in moneys if dafter and x[0] > dafter[-1][0]]
        vals = [money(x[1]) for x in mb]
        if len(vals) < 2: continue
        rent, mkt = vals[0], vals[1]; loss = round(rent - mkt, 2)   # printed column is lease rent minus market rent
        row = {"bld": b, "unit": un, "unit_key": ukey(b, un), "tenant": name or None, "lease_start": pdate(dates[0][1]), "lease_end": pdate(dates[1][1]),
               "move_out_planned": pdate(dbefore[2][1]) if len(dbefore) >= 3 else None, "renewal_date": pdate(dbefore[-1][1]) if len(dbefore) >= 3 and len(dbefore) >= 4 else (pdate(dbefore[-1][1]) if len(dbefore) == 3 and False else None),
               "lease_rent": rent, "market_rent": mkt, "loss_to_lease": loss, "month": month,
               "prev_change_date": pdate(dafter[-1][1]) if dafter else None, "prev_amount": money(ma[0][1]) if ma else None}
        p.rows.append(row); month_rows.setdefault(month, []).append(row)
    p.parsed = {"rows": len(p.rows), "lease_rent": round(sum(r["lease_rent"] for r in p.rows), 2), "market_rent": round(sum(r["market_rent"] for r in p.rows), 2),
                "loss_to_lease": round(sum(r["loss_to_lease"] for r in p.rows), 2)}
    if tot:
        p.printed = {"rows": tot[0]}
        if len(tot[1]) == 3: p.printed.update({"lease_rent": tot[1][0], "loss_to_lease": tot[1][1], "market_rent": tot[1][2]})
        for k in p.printed: p.check(k, p.printed[k], p.parsed[k])
    for mo, (n, mv) in month_tot.items():
        rows = month_rows.get(mo, [])
        p.check("month " + mo + " count", n, len(rows))
        if mv: p.check("month " + mo + " lease rent", mv[0], round(sum(r["lease_rent"] for r in rows), 2))
    return p
DETECT2.insert(0, ("A140", r"Expiration List Report", parse_a140))


# ---------------------------------------------------------------- A152 Lease Account Status (balance and December charges per unit)
def parse_a152(text):
    p = Parsed("lease_account_status", "A152", "Lease Account Status"); B.header_dates(text, p)
    cur = None; rec = None; recs = []; held_end = None; prev_head = None; applied_pos = None; cur_pos = 0
    for ln in text.split("\n"):
        if re.search(r"Transaction\s+Prior", ln):
            ap_ = ln.find("Applied to Charge"); cp_ = ln.find("Current Charges")
            if ap_ > 0 and cp_ > 0: applied_pos = ap_; cur_pos = cp_
            continue
        if "Starting Balance" not in ln: prev_head = ln.rstrip() if (_unit_head(ln.rstrip(), cur) and re.search(r"Starts\s+[A-Za-z]", ln.rstrip()) and not re.search(DATE, ln)) else None
        if "Starting Balance" in ln:
            m = re.match(r"^(.*?)\s*Starting Balance\s+(" + MN + r")(.*)$", ln.rstrip())
            if not m: p.notes.append("unparsed start: " + ln[:80]); continue
            head = m.group(1); h = _unit_head(head, cur)
            if not h and prev_head:
                head = re.sub(r"\s+Starts\s+", "  ", prev_head) + "  " + head.strip(); h = _unit_head(head, cur)
            if not h: p.notes.append("no unit: " + ln[:60]); continue
            b, un, e = h; cur = b if b not in OTHER_PROPS.values() else cur
            name = re.sub(r"\s+", " ", re.sub(r"\s*Starts\s*\d{1,2}/\d{1,2}/\d{4}", "", head[e:])).strip()
            mm = re.search(r"Starts\s+(\d{1,2}/\d{1,2}/\d{4})", ln)
            rec = {"bld": b, "unit": un, "unit_key": ukey(b, un) if un is not None else None, "tenant": None if (not name or name == "Vacant") else name,
                   "vacant": name.strip() == "Vacant" if name else True, "lease_start": pdate(mm.group(1)) if mm else None, "lease_end": None,
                   "starting_balance": money(m.group(2)), "charges": None, "payments": None, "ending_balance": None, "charge_lines": []}
            tail = m.group(3)
            ds = [(x.end(), money(x.group(0))) for x in re.finditer(MONEY, ln)]
            rec["_tail"] = tail; rec["_off"] = len(ln.rstrip()) - len(tail)
            # deposits held per unit come from A410 (the A152 Held column drifts across pages)
            recs.append(rec); continue
        if rec is None: continue
        if rec.get("_tail"):
            t_ = rec.pop("_tail")
            mm2 = re.search(r"([A-Z][A-Za-z/\-\. ]*?)\s+(?:(" + MN + r")\s+)?(" + DATE + r")\s+(" + MN + r")\b", t_)
            if mm2 and (not applied_pos or rec.pop("_off", 0) + mm2.start(3) < (applied_pos + cur_pos) / 2): rec["charge_lines"].append({"name": mm2.group(1).strip(), "prior": money(mm2.group(2)) if mm2.group(2) else None, "due": pdate(mm2.group(3)), "current": money(mm2.group(4))})
        m = re.match(r"^\s+Ends\s*(\d{1,2}/\d{1,2}/\d{4})", ln)
        if m: rec["lease_end"] = pdate(m.group(1))
        ln2 = blank(ln, r"(?<![A-Za-z])(Charges|Payments)\s+" + MN); ln2 = blank(ln2, r"Ending Balance\s+" + MN)
        if not re.search(r"Starting|Totals", ln2):
            mm2 = re.search(r"([A-Z][A-Za-z/\-\. ]*?)\s+(?:(" + MN + r")\s+)?(" + DATE + r")\s+(" + MN + r")\b", ln2)
            if mm2 and mm2.group(1).strip() not in ("Starts", "Ends") and (not applied_pos or mm2.start(3) < (applied_pos + cur_pos) / 2):
                rec["charge_lines"].append({"name": mm2.group(1).strip(), "prior": money(mm2.group(2)) if mm2.group(2) else None, "due": pdate(mm2.group(3)), "current": money(mm2.group(4))})
        m = re.search(r"(?<![A-Za-z])Charges\s+(" + MN + r")", ln)
        if m and rec["charges"] is None: rec["charges"] = money(m.group(1)); continue
        m = re.search(r"(?<![A-Za-z])Payments\s+(" + MN + r")", ln)
        if m and rec["payments"] is None: rec["payments"] = money(m.group(1)); continue
        m = re.search(r"Ending Balance\s+(" + MN + r")", ln)
        if m and rec["ending_balance"] is None: rec["ending_balance"] = money(m.group(1)); continue
    p.rows = recs
    bad = [r["unit_key"] for r in recs if None in (r["charges"], r["payments"], r["ending_balance"])]
    p.notes += ["missing summary for " + str(bad[:5])] if bad else []
    r2 = lambda x: round(x, 2)
    p.parsed = {"accounts": len(recs), "occupied": sum(1 for r in recs if not r["vacant"]), "starting_balance": r2(sum(r["starting_balance"] or 0 for r in recs)),
                "charges": r2(sum(r["charges"] or 0 for r in recs)), "payments": r2(sum(r["payments"] or 0 for r in recs)),
                "ending_balance": r2(sum(r["ending_balance"] or 0 for r in recs))}
    for r in recs:
        r.pop("_tail", None); r.pop("_off", None)
        r["rent_due"] = round(sum(c["current"] for c in r["charge_lines"] if c["name"] == "Rent Due"), 2)
    p.parsed["rent_due_lines"] = round(sum(r["rent_due"] for r in recs), 2)
    p.parsed["charge_lines_total"] = round(sum(c["current"] for r in recs for c in r["charge_lines"]), 2)
    monthly = bool(p.period_start and p.period_end and p.period_start.month == p.period_end.month and p.period_start.year == p.period_end.year)
    if monthly: p.check("charge detail lines add up to the Charges summary (per account)", 0, sum(1 for r in recs if r["charges"] is not None and abs(round(sum(c["current"] for c in r["charge_lines"]), 2) - r["charges"]) > 0.011))
    p.check("every account has start+charges+payments = ending", 0, sum(1 for r in recs if None not in (r["charges"], r["payments"], r["ending_balance"]) and abs(r["starting_balance"] + r["charges"] + r["payments"] - r["ending_balance"]) > 0.011))
    if p.period_start and p.period_end and p.period_start.month == p.period_end.month and p.period_start.year == p.period_end.year:
        p.check("accounts printed in header (194 units)", 194, len(recs))
    else: p.kind = "lease_account_history"
    return p
DETECT2.append(("A152", r"Lease Account Status", parse_a152))


# ---------------------------------------------------------------- A170 Monthly Security Deposit Activity
def parse_a170(text):
    p = Parsed("deposit_activity", "A170", "Security Deposit Activity"); B.header_dates(text, p)
    sec = None; printed = {}
    rx = re.compile(r"^(.*?)\s+(" + DATE + r")\s+(" + MN + r")\s+(" + DATE + r")\s+([A-Z][A-Za-z\- ]*?)\s+(" + DATE + r")\s+([A-Z][A-Za-z\(\)\. \-/]*?)(?:\s{2,}(\S+))?\s*$")
    for ln in text.split("\n"):
        s_ = ln.rstrip()
        if re.match(r"^\s*Payments toward Security Deposits", s_): sec = "payment"; continue
        if re.match(r"^\s*Return of Security Deposits", s_): sec = "return"; continue
        m = re.match(r"^\s*Total (Security Deposit Payments|Return of Security Deposits)\s+(" + MN + r")", s_)
        if m: printed["payment" if "Payments" in m.group(1) else "return"] = money(m.group(2)); continue
        m = rx.match(s_)
        if not m or not sec: continue
        acct = m.group(1).strip(); f = find_unit(acct)
        tenant = acct.split(" - ")[-1].strip() if " - " in acct else re.sub(r"^Prospect:\s*", "", acct)
        p.rows.append({"section": sec, "account": acct[:60], "unit_key": (ukey(f[0], f[1]) if f and f[1] is not None else (f[0] if f else None)), "tenant": tenant,
                       "paid_date": pdate(m.group(2)), "amount": money(m.group(3)), "deposit_date": pdate(m.group(4)), "deposit_type": m.group(5).strip(),
                       "txn_date": pdate(m.group(6)), "txn_name": m.group(7).strip(), "batch": m.group(8)})
    r2 = lambda x: round(x, 2)
    pay = [r for r in p.rows if r["section"] == "payment"]; ret = [r for r in p.rows if r["section"] == "return"]
    p.parsed = {"payments": r2(sum(r["amount"] for r in pay)), "returns": r2(sum(r["amount"] for r in ret)), "payment_rows": len(pay), "return_rows": len(ret)}
    if "payment" in printed: p.check("total security deposit payments", printed["payment"], p.parsed["payments"])
    if "return" in printed: p.check("total return of security deposits", printed["return"], p.parsed["returns"])
    p.printed = {"payments": printed.get("payment"), "returns": printed.get("return")}
    return p
DETECT2.append(("A170", r"Monthly Security Deposit Activity", parse_a170))


# ---------------------------------------------------------------- A110 Lease Activity (move-ins, move-outs, transfers, notices, renewals)
def parse_a110(text):
    p = Parsed("lease_activity", "A110", "Lease Activity"); B.header_dates(text, p)
    cur = None; sec = None; groups = []; hdr = {}; last_head = None
    for ln in text.split("\n"):
        s_ = ln.rstrip()
        m = re.match(r"^(Move-Ins|Move-Outs|Evicted|Skipped|Transfers|Notices Given in Period|Renewals|[A-Z][A-Za-z\- ]{3,30}?)\s+Activity Count:\s+(\d+)\s*$", s_)
        if m:
            sec = m.group(1).strip(); n = int(m.group(2))
            if groups and groups[-1]["name"] == sec and groups[-1]["count"] == n and last_head == "cont": pass
            else: groups.append({"name": sec, "count": n, "rows": []})
            last_head = "head"; continue
        if re.match(r"^\s+Unit\s+", s_):
            hdr = {"held": (re.search(r"Held", s_).end() if re.search(r"Held", s_) else None), "bal": (re.search(r"Balance\s*$", s_).end() if re.search(r"Balance\s*$", s_) else None)}
            continue
        if re.search(r"Release 10|Page \d+ of", s_): last_head = "cont"
        if not s_.strip() or not groups: continue
        h2 = _unit_head(s_.strip(), cur) if s_[:1] != " " or re.match(r"^\s{0,3}\S", s_) else None
        if not h2:
            # a second account in the same unit: no unit label, dates start the line
            if not (re.match(r"^\s{10,}" + DATE, s_) and groups[-1]["rows"] and re.search(MONEY, s_)): continue
            prev = groups[-1]["rows"][-1]; b, un, e = prev["bld"], prev["unit"], 0; off = 0
        else:
            b, un, e = h2; cur = b if b not in OTHER_PROPS.values() else cur
            off = len(s_) - len(s_.lstrip()) + e
        rest = s_[off:]
        dates = [pdate(x.group(0)) for x in re.finditer(DATE, rest)]
        ms = [(x.end() + off, money(x.group(0))) for x in re.finditer(MONEY, rest)]
        mm = re.search(r"([A-Z][A-Za-z'\.\-]*(?: [A-Za-z'\.\-]+)*, [A-Za-z'\.\-\(\)\d ]+?)(?:\s{2,}|$)", rest)
        bal = held = None
        if hdr.get("bal") and ms:
            for en, v in ms:
                if abs(en - hdr["bal"]) <= 9: bal = v
                elif hdr.get("held") and abs(en - hdr["held"]) <= 9: held = v
        row = {"section": groups[-1]["name"], "bld": b, "unit": un, "unit_key": ukey(b, un) if un is not None else None, "tenant": mm.group(1).strip() if mm else None,
               "dates": dates, "amounts": [v for en, v in ms], "deposits_held": held, "balance": bal}
        groups[-1]["rows"].append(row); p.rows.append(row)
    p.parsed = {g["name"] + " rows": 0 for g in groups}
    for g in groups: p.parsed[g["name"] + " rows"] += len(g["rows"])
    printed = {}
    for g in groups: printed[g["name"] + " rows"] = printed.get(g["name"] + " rows", 0) + g["count"]
    p.printed = printed
    for k in printed: p.check("activity count: " + k, printed[k], p.parsed[k])
    return p
DETECT2.append(("A110", r"Lease Activity Report", parse_a110))


# ---------------------------------------------------------------- A490 Tenant/Resident List and A492 Resident List With Charges
# Phones, employers, comments and emails are NOT stored (staff contact data lives in resident_contacts, loaded on purpose).
LIST_ROW = re.compile(r"^(.{0,54}?)\s{2,}([A-Z][A-Za-z'\.\- ]*, [A-Za-z\u00c0-\u017f'\.\-\(\)\d, ]+?)\s+(\d{1,2}/\d{1,2}/\d{4})\s+(.*)$")
def _list_unit(txt, cur):
    t = txt.strip()
    if re.match(r"^Building 10\s*$", t): return "1000", "1000"
    m = re.match(r"^(\d{4}) Joseph Street,", t)
    if m: return "1000", m.group(1)
    f = find_unit(t)
    if f and f[2] <= 1: return f[0], f[1]
    m = re.match(r"^\.?\s*(\d{1,4})$", t)
    if m and cur: return cur, m.group(1)
    m = re.match(r"^(\d{3,4}) Joseph Street\s*$", t)
    return None
def parse_a490(text):
    title = "Resident List" if "Resident List Report" in text[:800] else "Tenant List"
    p = Parsed("tenant_list" if title == "Tenant List" else "resident_list", "A490", title); B.header_dates(text, p)
    cur = None
    for ln in text.split("\n"):
        ln = re.sub(r"^(\s*\d{4} Joseph Street,)(?= \S)", lambda m_: m_.group(1) + "   ", ln)
        ln = re.sub(r"(Slidell, LA 704)(?= [A-Z])", lambda m_: m_.group(1) + "   ", ln)
        m = LIST_ROW.match(ln.rstrip())
        if not m: continue
        u = _list_unit(m.group(1), cur)
        if not u and not m.group(1).strip() and p.rows:
            pr = p.rows[-1]   # an extra occupant listed under the previous unit
            p.rows.append({"bld": pr["bld"], "unit": pr["unit"], "unit_key": pr["unit_key"], "tenant": m.group(2).strip(), "lease_start": pdate(m.group(3)), "total_charges": None, "move_in_amount": None, "co_occupant": True}); continue
        if not u: p.notes.append("unit? " + m.group(1)[:30]); continue
        b, un = u; cur = b if b not in OTHER_PROPS.values() else cur
        ms = re.findall(MONEY, m.group(4))
        p.rows.append({"bld": b, "unit": un, "unit_key": ukey(b, un) if un is not None else None, "tenant": m.group(2).strip(), "lease_start": pdate(m.group(3)),
                       "total_charges": money(ms[0]) if ms else None, "move_in_amount": money(ms[1]) if len(ms) > 1 else None})
    p.parsed = {"tenants": len(p.rows), "total_charges": round(sum(r["total_charges"] or 0 for r in p.rows), 2)}
    return p
DETECT2.append(("A490", r"(Tenant|Resident) List Report", parse_a490))

def parse_a492(text):
    p = Parsed("resident_charges", "A492", "Resident List With Charges"); B.header_dates(text, p)
    cur = None; rec = None; pend_bld = None
    for ln in text.split("\n"):
        s_ = ln.rstrip()
        s_ = re.sub(r"^(\s*\d{4} Joseph Street,)(?= \S)", lambda m_: m_.group(1) + "   ", s_)
        m = re.match(r"^(.{0,34}?)\s{2,}([A-Z][A-Za-z'\.\- ]*, [A-Za-z\u00c0-\u017f'\.\-\(\)\d, ]+?)\s+(\d{1,2}/\d{1,2}/\d{4})\s+(.*)$", s_)
        if m:
            u = _list_unit(m.group(1), cur)
            if u: b, un = u; cur = b if b not in OTHER_PROPS.values() else cur
            else:
                f = re.match(r"^(\d{3,4}) Joseph Street\s*$", m.group(1).strip())
                b, un = (f.group(1), None) if f else (None, None)
                if f: cur = b
            co = (not m.group(1).strip()) and bool(p.rows)
            if co: b, un = p.rows[-1]["bld"], p.rows[-1]["unit"]
            rec = {"bld": b, "unit": un, "unit_key": (ukey(b, un) if un is not None else None), "tenant": m.group(2).strip(), "lease_start": pdate(m.group(3)), "charges": [], "total": None}
            if co: rec["co_occupant"] = True
            p.rows.append(rec); rest = m.group(4)[:44]
        elif rec is not None:
            mu = re.match(r"^\s{0,6}(\d{1,4})(\s{3,}.*)?$", s_)
            if mu and rec["unit"] is None:
                rec["unit"] = mu.group(1); rec["unit_key"] = ukey(rec["bld"], mu.group(1))
                if not mu.group(2): continue
                s_ = " " * 62 + mu.group(2).strip()   # keep the charge text of this line
            if len(s_) < 64: continue
            rest = s_[62:100].strip()
        else: continue
        m2 = re.match(r"^(?:\d{1,2}/\d{1,2}/\d{4}\s+)?([A-Z][A-Za-z/\-\. ]*?)\s+(" + MN + r")\b", rest)
        if m2 and rec is not None:
            if m2.group(1).strip() == "Total": rec["total"] = money(m2.group(2))
            else: rec["charges"].append({"name": m2.group(1).strip(), "amount": money(m2.group(2))})
    bad = [r for r in p.rows if r["total"] is not None and abs(round(sum(c["amount"] for c in r["charges"]), 2) - r["total"]) > 0.011]
    p.parsed = {"tenants": len(p.rows), "total": round(sum(r["total"] or 0 for r in p.rows), 2)}
    p.check("per-tenant charges add up to the printed Total", 0, len(bad))
    p.check("tenants without a unit", 0, sum(1 for r in p.rows if not r["unit_key"]))
    return p
DETECT2.append(("A492", r"Resident List - With Charges", parse_a492))


# ---------------------------------------------------------------- A111 Autopost Transaction Log (amounts rounded to dollars as printed)
def _d2(x):
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{2})$", x)
    return dt.date(2000 + int(m.group(3)), int(m.group(1)), int(m.group(2))) if m else pdate(x)
def parse_a111(text):
    p = Parsed("autopost_log", "A111", "Autopost Transaction Log"); B.header_dates(text, p)
    LAB = r"(\d{3,4} Joseph Str\w*(?:\s+\d{1,4})?|Building 10\s+\d{4}|Sugarmill|Frank Pichon|Sawmill Road|606 Cold Water(?: Creek)?)"
    rx = re.compile(r"^\s*(\d{1,2}/\d{1,2}/\d{2})\s+(.+?)\s{2,}(.+?)\s+" + LAB + r"(?:\s+(" + DATE + r"))?(?:\s+(\(?\$[\d,]+(?:\.\d{2})?\)?))?(?:\s+(.*))?\s*$")
    seen = 0
    for ln in text.split("\n"):
        if not re.match(r"^\s*\d{1,2}/\d{1,2}/\d{2}\s{2,}\S", ln): continue
        if re.search(r"Web Activity -\s+Report Number", ln): p.extra["web_report_events"] = p.extra.get("web_report_events", 0) + 1; continue   # no unit on these lines
        seen += 1
        m = rx.match(ln.rstrip())
        if not m: p.notes.append("unparsed: " + ln[:70]); continue
        lab = m.group(4); mm = re.match(r"^(\d{3,4}) Joseph Str\w*\s+(\d{1,4})$", lab)
        mb = re.match(r"^Building 10\s+(\d{4})$", lab)
        if not mm and re.match(r"^\d{3,4} Joseph Str\w*$", lab): lab = "WEB-NOUNIT"
        if mm: uk = ukey(mm.group(1), mm.group(2))
        elif mb: uk = ukey("1000", mb.group(1))
        elif lab == "WEB-NOUNIT": uk = None
        else:
            f = find_unit(lab); uk = f[0] if f else None
        a_ = m.group(6); lvl = m.group(3).strip()
        if m.group(2).strip().startswith("Web Activity") or (lvl not in ("lease", "unit", "aicash") and lvl.split()[0] not in ("lease", "unit")): lvl = "web activity"
        if a_:
            neg = a_.startswith("(") ; v = float(re.sub(r"[^\d.]", "", a_)); amt = -v if neg else v
        else: amt = None
        p.rows.append({"changed": _d2(m.group(1)), "transaction": re.sub(r"\s*-\s*$", "", m.group(2).strip()), "level": lvl, "unit_key": uk,
                       "txn_date": pdate(m.group(5)) if m.group(5) else None, "amount": amt, "unit_wrapped": lab == "WEB-NOUNIT"})
    p.parsed = {"rows": len(p.rows)}
    p.check("every dated line parsed", seen, len(p.rows))
    p.check("rows without a unit (other than web-activity entries)", 0, sum(1 for r in p.rows if not r["unit_key"] and not r["unit_wrapped"]))
    return p
DETECT2.append(("A111", r"Autopost Transaction Log", parse_a111))

# ---------------------------------------------------------------- C232 Move-In Move-Out (Affordable)
def parse_c232(text):
    p = Parsed("affordable_moves", "C232", "Move-In Move-Out (Affordable)"); B.header_dates(text, p)
    body = [l for l in text.split("\n") if l.strip() and not re.search(r"C232|Move-In Move-Out|thru|400 Joseph|Slidell|Phone|Fax|Release|Page \d", l)]
    p.parsed = {"rows": len(body)}
    p.check("report is empty (no affordable-housing moves in the period)", 0, len(body))
    if p.period_end: p.as_of = p.period_end
    p.notes.append("empty report: no affordable-housing activity %s - %s" % (p.period_start, p.period_end))
    return p
DETECT2.append(("C232", r"Move-In Move-Out Report", parse_c232))

# ---------------------------------------------------------------- W310 Work Order Print (phones and contact details are not stored)
def parse_w310(text):
    p = Parsed("work_order_print", "W310", "Work Order Print"); B.header_dates(text, p)
    def g(rx):
        m = re.search(rx, text); return m.group(1).strip() if m else None
    wo = g(r"Work Order-(W\d+)")
    unit = g(r"Property\s+(.*)"); f = find_unit(unit or "")
    r = {"work_order": wo, "status": g(r"Status\s+(.*)"), "work_order_type": g(r"Work Order\s{2,}(\S.*?)\s*\n\s+Status"),
         "property": unit, "unit_key": (ukey(f[0], f[1]) if f and f[1] is not None else None), "scheduled": g(r"Date\s+(\w+day, \w+ \d+, \d{4})"),
         "requested_by": g(r"Requested By\s+(.*)"), "short": g(r"Short Description\s+(.*)"), "long": re.sub(r"\s+", " ", (g(r"Long Description\s+(.*)") or ""))[:400] or None,
         "requested_for": g(r"Requested Schedule Date:\s*(\S+ \S+)")}
    p.rows.append(r)
    p.parsed = {"work_orders": 1}
    p.check("work order number found", 1, 1 if wo else 0)
    return p
DETECT2.append(("W310", r"Work Order Print", parse_w310))

# ---------------------------------------------------------------- A491 Tenant/Resident List - Detail (personal detail pages: only names + lease status are kept)
def parse_a491(text):
    title = "Resident" if "Resident List - Detail" in text[:900] else "Tenant"
    p = Parsed("tenant_detail_index", "A491", title + " List - Detail"); B.header_dates(text, p)
    lines = text.split("\n"); n_ssn = 0
    for i, ln in enumerate(lines):
        st = re.match(r"^\s{2}(Current Lease|Past Lease|Future Lease|Pre-?Leased|On Notice[ a-z\-]*|Month-to-Month[ A-Za-z]*|Evicted|Sent to Collections|Applicant|Prospect[ A-Za-z]*)\s*$", ln)
        if st:
            j = i - 1
            while j >= 0 and not lines[j].strip(): j -= 1
            nm = lines[j].strip() if j >= 0 else ""
            if re.match(r"^[A-Za-z\u00c0-\u017f'\.\- ]+, [A-Za-z\u00c0-\u017f'\.\-\(\)\d, ]+$", nm): p.rows.append({"name": nm, "lease_status": st.group(1).strip()})
        if re.search(r"SSN", ln) and re.search(r"\d{3}-\d{2}-\d{4}|\*{3}-\*{2}-\d{4}", ln): n_ssn += 1
    p.parsed = {"records": len(p.rows)}
    cnt = {}
    for r in p.rows: cnt[r["lease_status"]] = cnt.get(r["lease_status"], 0) + 1
    p.extra["by_status"] = cnt; p.extra["records_with_ssn_text"] = n_ssn
    m = re.search(r"Page \d+ of (\d+)", text); 
    p.notes.append("detail pages hold birthdays, SSN fragments and license numbers; none are stored (names and lease status only)")
    return p
DETECT2.append(("A491", r"(Tenant|Resident) List - Detail", parse_a491))


# ================================================================ Dec 13 batches 2-6: B310 B311 B312 E102 A512, A590 (period report)
MNY = r"\(?-?\$[\d,]+\.\d{2}\)?"
B31_TYPES = ["Deposits-Payments", "Lease-Payments", "Correcting- Reg", "NSF - Deposits", "EFT Batch", "Correcting-Reg", "NSF-Deposits"]
KIND_B31 = {"B310": ("deposit_summary", "Deposit Summary"), "B311": ("deposit_summary_paylease", "PayLease Deposit Summary"),
            "B312": ("deposit_summary_propay", "ProPay Deposit Summary")}
PROP_NAME = {"Operations": "stone-creek", "Sawmill": "Sawmill Rd", "Sugarmill": "Sugarmill"}

def _r2(x): return round(x + 0.0, 2)

def _b31(text, code):
    kind, title = KIND_B31[code]
    p = Parsed(kind, code, title); B.header_dates(text, p)
    m = re.search(r"Deposits closed between (" + DATE + r") and (" + DATE + ")", text)
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2)); p.as_of = p.period_end
    prop = None; sec = None; hdr = None; cnt_rows = []
    unb_blocks = {"unbatched": [], "reversed": []}; cur_block = None; cur_rows = []; blocks_seen = {"unbatched": 0, "reversed": 0}
    first_block = {}
    nsf_sec = None; nsf_entry = None; nsf_totals = {}
    in_types = False; types_tbl = {}; types_tot = None
    row_rx = re.compile(r"^\s*(" + DATE + r")\s+(\S+?-\d{4}\w-\d{4}|VPP\d:\S+)\s*(.*)$")
    unb_rx = re.compile(r"^\s*(" + DATE + r")\s+Lease:\s+(.*?)\s{2,}(.+?)\s{2,}(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(\w+)\s*$")
    sec_tot = {}   # (prop, section) -> printed (count, sec, other, total)
    prop_rows = {}
    deposit_sections = []
    def flush_nsf():
        nonlocal nsf_entry
        if not nsf_entry: return
        t = re.sub(r"\s{2,}", " | ", " ".join(nsf_entry[1]))
        am = re.search(MNY, t)
        if am:
            dn = re.search(r"\b[A-Z]{2,3}-\d{4}\w-\d{4}\b", t)
            dts = re.findall(DATE, t)
            u = find_unit(nsf_entry[1][0])
            head = t[:am.start()]
            tail_date = pdate(re.findall(DATE, t[am.end():])[0]) if re.findall(DATE, t[am.end():]) else None
            pieces = [x.strip() for x in head.split("|") if x.strip()]
            who = pieces[-1] if pieces else None
            p.rows.append({"section": nsf_entry[0], "unit_key": ukey(u[0], u[1]) if u and u[1] else (u[0] if u else None), "unit_text": nsf_entry[1][0][:44].strip(),
                           "date": pdate(dts[0]) if dts else None, "deposit": dn.group(0) if dn else None,
                           "transaction": (re.sub(r"\b[A-Z]{2,3}-\d{4}\w-\d{4}\b", "", " ".join(pieces[1:-1])).strip() or None) if len(pieces) > 2 else None,
                           "payee": who, "amount": money(am.group(0)), "other_date": tail_date, "property": prop})
            nsf_entry = None
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(r"Page \d+ of \d+|Release 10|^\s*(Phone|Fax):|Slidell, LA|By Deposit and Date|Deposits closed between", s) or re.match(r"^\s*(\S+ Summary( Report)?|B31\d|400 Joseph Street)\s*$", s):
                continue
            pm = re.match(r"^(Operations|Sawmill|Sugarmill|[A-Z][A-Za-z0-9 ]{2,24}?)\s{3,}Primary\b", s)
            if pm:
                flush_nsf(); prop = pm.group(1).strip(); sec = None; nsf_sec = None; in_types = False
                if "No Deposits Closed" in s: deposit_sections.append((prop, "none"))
                continue
            if re.match(r"^\s*Deposit Detail", s): continue
            if re.match(r"^\s*Payments\s*$", s): sec = "Payments"; continue
            if re.match(r"^\s*Deposits by Date\s*$", s): sec = "Deposits"; continue
            m = re.match(r"^\s*Other --\s*(.+?)\s*$", s)
            if m: sec = m.group(1); continue
            if re.search(r"Date Closed\s+Deposit Number", s):
                hdr = {"sec": s.find("Security Deposits") + len("Security Deposits") if "Security Deposits" in s else None, "oth": s.find("Other") + 5 if "Other" in s else None}
                continue
            if re.match(r"^\s*Transactions Not Assigned a Batch", s):
                flush_nsf(); sec = None
                if not (cur_block == "unbatched" and cur_rows): cur_block = "unbatched"; cur_rows = []     # same list carried over a page break
                continue
            if re.match(r"^\s*Reversed Transactions Not Assigned", s):
                flush_nsf(); sec = None
                if not (cur_block == "reversed" and cur_rows): cur_block = "reversed"; cur_rows = []
                continue
            um = unb_rx.match(s)
            if um and cur_block:
                u = find_unit(um.group(2))
                cur_rows.append({"section": cur_block, "date": pdate(um.group(1)), "unit_key": ukey(u[0], u[1]) if u and u[1] else None, "lease": um.group(2).strip(), "transaction": um.group(3).strip(),
                                 "amount": float(um.group(4)), "account_amount": float(um.group(5)), "open_amount": float(um.group(6)), "source": um.group(7), "lease_start": None, "property": None})
                continue
            if cur_rows and re.match(r"^\s+\d{4}-\d{2}-\d{2}\s*$", s) and cur_block:
                cur_rows[-1]["lease_start"] = pdate("%d/%d/%d" % tuple(int(x) for x in (lambda a: (a[1], a[2], a[0]))(s.strip().split("-")))); continue
            m = re.match(r"^\s+Totals\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$", s)
            if m and cur_block:
                blocks_seen[cur_block] += 1
                tot = (float(m.group(1)), float(m.group(2)), float(m.group(3)))
                p.check("%s block %d: amount total (%d rows)" % (cur_block, blocks_seen[cur_block], len(cur_rows)), tot[0], _r2(sum(r["amount"] for r in cur_rows)))
                p.check("%s block %d: open total" % (cur_block, blocks_seen[cur_block]), tot[2], _r2(sum(r["open_amount"] for r in cur_rows)))
                key = [(r["date"], r["lease"], r["transaction"], r["amount"], r["open_amount"]) for r in cur_rows]
                if cur_block not in first_block:
                    first_block[cur_block] = key; p.rows.extend(cur_rows); p.printed[cur_block + "_total"] = tot[0]
                else:
                    p.check("%s block %d repeats the first block" % (cur_block, blocks_seen[cur_block]), 1, 1 if key == first_block[cur_block] else 0)
                cur_rows = []; cur_block = None; continue
            # NSF detail
            m = re.match(r"^\s*(NSF Reversals entered during the period|NSF Repayments for the period|NSF Reversals unpaid at end of the period)", s)
            if m:
                flush_nsf(); nsf_sec = {"NSF Reversals entered": "nsf_reversal", "NSF Repayments for": "nsf_repayment", "NSF Reversals unpaid": "nsf_unpaid"}[next(k for k in ("NSF Reversals entered", "NSF Repayments for", "NSF Reversals unpaid") if m.group(1).startswith(k))]; sec = None; continue
            if nsf_sec:
                m = re.match(r"^\s+Total\s+(" + MNY + r")\s*$", s)
                if m:
                    flush_nsf(); nsf_totals[(prop, nsf_sec)] = money(m.group(1)); nsf_sec = None; continue
                if re.match(r"^\s*(Unit\s+Date|NSF Transaction Detail)", s): continue
                if re.match(r"^\s*\d{3,4} Joseph Street\s*-", s) or re.match(r"^\s*(Sugarmill|Sawmill)", s):
                    flush_nsf(); nsf_entry = [nsf_sec, [s.strip()]]
                    if re.search(MNY, s): flush_nsf()
                elif nsf_entry:
                    nsf_entry[1].append(s.strip())
                    if re.search(MNY, s): flush_nsf()
                continue
            # deposit type totals
            if re.match(r"^\s*Deposit Totals by Deposit Type", s): in_types = True; types_tbl = {}; continue
            if in_types:
                m = re.match(r"^\s+(Totals)\s+(" + MNY + r")\s+(" + MNY + r")\s+(" + MNY + r")\s*$", s)
                if m:
                    pr = [r for r in p.rows if r.get("property") == prop and r.get("section") not in ("unbatched", "reversed") and "deposit_number" in r]
                    for t, vals in types_tbl.items():
                        mine = [r for r in pr if r["deposit_type"] == t]
                        p.check("%s type %s total" % (prop, t), vals[2], _r2(sum(r["total"] for r in mine)))
                        if vals[0] is not None or vals[1] is not None:
                            p.check("%s type %s other" % (prop, t), vals[1] or 0, _r2(sum(r["other"] or 0 for r in mine)))
                    p.check("%s all types total" % prop, money(m.group(4)), _r2(sum(r["total"] for r in pr)))
                    p.printed["%s_deposits_total" % prop] = money(m.group(4)); in_types = False; continue
                m = re.match(r"^\s+(\S.*?)\s{2,}(" + MNY + r")\s+(" + MNY + r")\s+(" + MNY + r")\s*$", s)
                if m: types_tbl[m.group(1).strip()] = (money(m.group(2)), money(m.group(3)), money(m.group(4)))
                continue
            # count lines
            m = re.match(r"^\s+Count:\s*(\d+)\s+(" + MNY + r")(?:\s+(" + MNY + r"))?(?:\s+(" + MNY + r"))?\s*$", s)
            if m:
                mine = [r for r in p.rows if r.get("_sec") == (prop, sec)]
                vals = [money(x) for x in m.groups()[1:] if x]
                p.check("%s %s: count" % (prop, sec), int(m.group(1)), len(mine))
                p.check("%s %s: deposit total" % (prop, sec), vals[-1], _r2(sum(r["total"] for r in mine)))
                if len(vals) == 3:
                    p.check("%s %s: security deposits" % (prop, sec), vals[0], _r2(sum(r["security"] or 0 for r in mine)))
                    p.check("%s %s: other" % (prop, sec), vals[1], _r2(sum(r["other"] or 0 for r in mine)))
                continue
            # B311/B312 balance lines
            m = re.match(r"^\s+Total Deposits for Date Range\s+(" + MNY + ")", s)
            if m:
                p.printed["%s_range_total" % prop] = money(m.group(1))
                mine = [r for r in p.rows if r.get("_sec") and r["_sec"][0] == prop]
                p.check("%s total deposits for date range" % prop, money(m.group(1)), _r2(sum(r["total"] for r in mine))); continue
            m = re.match(r"^\s+Deposit Summary Total\s+(" + MNY + ")", s)
            if m: p.printed["%s_summary_total" % prop] = money(m.group(1)); continue
            # deposit rows
            rm = row_rx.match(s)
            if rm and prop and sec:
                rest = rm.group(3)
                ms = list(re.finditer(MNY, rest))
                if not ms: continue
                head = rest[:ms[0].start()].strip()
                typ = next((t for t in sorted(B31_TYPES, key=len, reverse=True) if head.startswith(t)), None)
                if typ is None: typ = re.split(r"\s{2,}", head)[0] if head else None
                desc = head[len(typ):].strip() if typ else head
                vals = [money(x.group(0)) for x in ms]
                sec_v = oth_v = None
                off = len(s) - len(rest)
                if code == "B310" and hdr and hdr["sec"] and hdr["oth"]:
                    if len(ms) == 3: sec_v, oth_v = vals[0], vals[1]
                    elif len(ms) == 2:
                        end = off + ms[0].end()
                        if abs(end - hdr["sec"]) <= abs(end - hdr["oth"]): sec_v = vals[0]
                        else: oth_v = vals[0]
                total = vals[-1]
                if code == "B310" and len(ms) == 1: oth_v = total
                p.rows.append({"property": prop, "section": sec, "deposit_number": rm.group(2), "date_closed": pdate(rm.group(1)), "deposit_type": typ, "description": desc[:60] or None,
                               "security": sec_v, "other": oth_v, "total": total, "_sec": (prop, sec)})
    flush_nsf()
    # B311/B312: the section key is irrelevant, rows belong to the property
    for r in p.rows: r.pop("_sec", None) if False else None
    dep = [r for r in p.rows if "deposit_number" in r]
    p.parsed = {"rows": len(p.rows), "deposits": len(dep), "deposit_total": _r2(sum(r["total"] for r in dep)),
                "unbatched_rows": len([r for r in p.rows if r.get("section") == "unbatched"]), "nsf_rows": len([r for r in p.rows if str(r.get("section", "")).startswith("nsf_")])}
    for (pr, k), v in nsf_totals.items():
        mine = [r for r in p.rows if r.get("section") == k and r.get("property") == pr]
        p.check("%s %s total (%d rows)" % (pr, k, len(mine)), v, _r2(sum(r["amount"] for r in mine)))
    nr = [r for r in p.rows if r.get("section") == "nsf_reversal"]; nd = [r for r in dep if r["deposit_type"] and r["deposit_type"].startswith("NSF")]
    if nr and nd: p.check("NSF reversals = NSF deposits total", _r2(sum(r["total"] for r in nd)), _r2(sum(r["amount"] for r in nr)))
    if code == "B312" or (code == "B311" and not dep):
        p.check("report has no deposit lines", 0, len(dep))
    for r in p.rows: r.pop("_sec", None)
    return p

def parse_b310(text): return _b31(text, "B310")
def parse_b311(text): return _b31(text, "B311")
def parse_b312(text): return _b31(text, "B312")
DETECT2.append(("B310", r"Deposit Summary Report", parse_b310))
DETECT2.append(("B311", r"PayLease Deposit Summary", parse_b311))
DETECT2.append(("B312", r"ProPay Deposit Summary", parse_b312))


# ---------------------------------------------------------------- E102 EFT report (scheduled drafts / expiring cards)
def parse_e102(text):
    p = Parsed("eft_drafts", "E102", "EFT Report (expiring cards and scheduled drafts)"); B.header_dates(text, p)
    rx = re.compile(r"^(.*?)\s{2,}(" + DATE + r")\s+(" + MONEY + r")\s+(" + DATE + r")\s+(" + DATE + r")\s+(\w[\w ]*?)\s+(\d{1,2}/\d{4})\s*$")
    pend = None; tot = None; last = None
    for ln in text.split("\n"):
        s_ = ln.rstrip()
        m = rx.match(s_)
        if m and re.search(r"Joseph|Sugarmill|Sawmill|Building|-", m.group(1)):
            acct = m.group(1).strip(); f = find_unit(acct)
            tenant = acct.split(" - ")[-1].strip()
            last = {"account": acct, "unit_key": ukey(f[0], f[1]) if f and f[1] else None, "tenant": tenant, "lease_end": pdate(m.group(2)), "draft_amount": money(m.group(3)),
                    "next_draft": pdate(m.group(4)), "draft_ends": pdate(m.group(5)), "card_type": m.group(6).strip(), "card_expiration": m.group(7)}
            p.rows.append(last); continue
        if last is not None and re.match(r"^[A-Z][A-Za-z\.\-' ]{0,20}$", s_.strip()) and s_.startswith("  ") is False and len(s_.strip()) < 25 and not re.search(r"Total|Page|Release|Phone|Fax|Account", s_):
            last["tenant"] = (last["tenant"] + " " + s_.strip()).strip(); last = None; continue
        m = re.search(r"Total Draft Amount:\s+(" + MONEY + ")", s_)
        if m: tot = money(m.group(1))
    p.parsed = {"rows": len(p.rows), "draft_total": round(sum(r["draft_amount"] or 0 for r in p.rows), 2)}
    if tot is not None: p.printed["draft_total"] = tot; p.check("total draft amount", tot, p.parsed["draft_total"])
    return p
DETECT2.append(("E102", r"EFT Report", parse_e102))

# ---------------------------------------------------------------- A512 Delinquency by Transaction
A512_B = ["b30", "b60", "b90", "b90plus", "total"]
def parse_a512(text):
    p = Parsed("delinquency_by_transaction", "A512", "Delinquency by Transaction"); B.header_dates(text, p)
    m = re.search(r"As of (" + DATE + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    mn = re.compile(r"(--|" + MONEY + r")")
    cols = None; cur = None; since_total = []; rep_tot = None; summary = {}; in_sum = False
    def money_cells(ln):
        return [(m_.start(), m_.group(1)) for m_ in re.finditer(r"(?<!\S)(--|\(?-?\$[\d,]+\.\d{2}\)?)(?!\S)", ln)]
    for pg in pages(text):
        cols = None
        for ln in pg.split("\n"):
            s_ = ln.rstrip()
            if re.match(r"^Unit\s+Primary", s_.lstrip()) or re.match(r"^\s*Unit\s+Primary\s+Phone", s_):
                cols = {"unit": s_.index("Unit"), "primary": s_.index("Primary"), "phone": s_.index("Phone"), "trans": s_.index("Transaction")}; continue
            if re.match(r"^\s*Transaction Summary", s_): in_sum = True; cols = None; continue
            if in_sum:
                m_ = re.match(r"^\s+(\S.*?)\s{2,}((?:--|\(?-?\$[\d,]+\.\d{2}\)?)(?:\s+(?:--|\(?-?\$[\d,]+\.\d{2}\)?)){4})\s*$", s_)
                if m_ and not s_.strip().startswith("Transaction"):
                    v = [money(x) for x in re.findall(r"(?:--|\(?-?\$[\d,]+\.\d{2}\)?)", m_.group(2))]
                    summary[m_.group(1).strip()] = v
                continue
            m_ = re.search(r"Report Totals\s+((?:--|\(?-?\$[\d,]+\.\d{2}\)?)(?:\s+(?:--|\(?-?\$[\d,]+\.\d{2}\)?)){4})", s_)
            if m_: rep_tot = [money(x) for x in re.findall(r"(?:--|\(?-?\$[\d,]+\.\d{2}\)?)", m_.group(1))]; continue
            if cols is None or not s_.strip() or is_noise_line(s_) and not re.search(r"Total|\$", s_): continue
            cells = [c for c in money_cells(s_) if c[0] >= cols["trans"]]
            tm = re.match(r"^\s+Total\s", s_)
            if tm and len(cells) >= 5:
                v = [money(c[1]) or 0 for c in cells[:5]]
                tot = [round(sum((r[k] or 0) for r in since_total), 2) for k in A512_B]
                p.check("account total (%s)" % ((cur or {}).get("primary") or "?")[:28], v[4], tot[4]) if abs(v[4] - tot[4]) > 0.011 else None
                p.parsed.setdefault("account_totals_ok", 0); p.parsed["account_totals_ok"] += 1 if abs(v[4] - tot[4]) <= 0.011 else 0
                p.parsed.setdefault("account_totals", 0); p.parsed["account_totals"] += 1
                since_total = []; continue
            if len(cells) < 5: 
                # name continuation (only primary column filled)
                if cur is not None and s_[cols["primary"]:cols["phone"]].strip() and not s_[:cols["primary"]].strip() and not s_[cols["trans"]:].strip():
                    cur["primary"] = (cur["primary"] + " " + s_[cols["primary"]:cols["phone"]].strip()).strip()
                continue
            first_money = cells[0][0]
            unit_txt = s_[cols["unit"]:cols["primary"]].strip(); prim = s_[cols["primary"]:cols["phone"]].strip()
            trans = s_[cols["trans"]:first_money].strip()
            if not trans: continue
            if not unit_txt and prim and cur is not None and cur["account_type"] == "lease" and not prim.startswith("Prospect") and re.sub(STATUS_RX, "", prim).strip() == cur["primary"] and since_total:
                pass    # the account's name is repeated at the top of the next page
            elif not unit_txt and prim and cur is not None and cur["account_type"] == "lease" and not prim.startswith("Prospect") and re.sub(STATUS_RX, "", prim).strip() == cur["primary"]:
                pass
            elif unit_txt or prim:
                st = re.search(STATUS_RX, prim)
                status = norm_status(st.group(1)) if st else None
                if st: prim = prim[:st.start()].strip()
                f = find_unit(unit_txt) if unit_txt else None
                cur = {"unit_key": ukey(f[0], f[1]) if f and f[1] else (f[0] if f else None), "unit_text": unit_txt or "Prospect", "primary": re.sub(r"^Prospect:\s*", "", prim).strip(),
                       "account_type": "prospect" if prim.startswith("Prospect") or not unit_txt else "lease", "status": status}
            vals = [money(c[1]) or 0 for c in cells[:5]]
            rec = dict(cur or {}); rec["transaction"] = trans; rec["_cur"] = cur
            for k, v in zip(A512_B, vals): rec[k] = v
            p.rows.append(rec); since_total.append(rec)
    # fix names that wrapped onto lines after the first transaction line (shared dict -> all rows of the account see it)
    for r in p.rows:
        c_ = r.pop("_cur", None)
        if c_: r["primary"] = c_["primary"]
    def S(k, f=None): return round(sum(r[k] for r in p.rows if (f is None or f(r))), 2)
    p.parsed.update({"rows": len(p.rows), **{k: S(k) for k in A512_B}})
    if rep_tot:
        for k, v in zip(A512_B, rep_tot): p.printed[k] = v; p.check("report total " + k, v, p.parsed[k])
    for t, v in summary.items():
        if t == "Total":
            for k, x in zip(A512_B, v): p.check("transaction summary total " + k, x, p.parsed[k])
        else:
            for k, x in zip(A512_B, v): p.check("%s %s" % (t, k), x or 0, S(k, lambda r, t=t: r["transaction"] == t))
    if p.parsed.get("account_totals") is not None:
        p.check("account Total lines that add up (%d)" % p.parsed["account_totals"], p.parsed["account_totals"], p.parsed.get("account_totals_ok", 0))
    return p
DETECT2.append(("A512", r"Delinquency by Transaction", parse_a512))


# ================================================================ batch 7: A120 Work Order Status, B330 Transactions for a Deposit
A120_STATUS = r"(Web Request|Web Update|New|Open|Pending|Completed|Complete|Closed|On Hold|Cancel+ed|Scheduled|In Progress|Assigned)"
def parse_a120(text):
    p = Parsed("work_order_status", "A120", "Work Order Status"); B.header_dates(text, p)
    sec = None; printed = {}; grand = {}; bld = None; pending = None; in_tot = None
    D_ = r"\d{1,2}/\d{1,2}/\d{4}"
    head_rx = re.compile(r"^\s*(" + D_ + r")?\s*(" + D_ + r")?\s*([IWP]\d{6,8}(?:-[A-Z]{1,3})?)\b\s*(.*)$")
    def finish(rec, chunks):
        nonlocal bld
        chunks = [c for c in chunks if c]
        # unit: last chunk when it looks like a unit / property
        if chunks and re.search(r"Joseph|Street|^\.\s*\S+$|Sugarmill|Sawmill|Pichon|Cold Water|Building", chunks[-1]):
            u = chunks.pop(-1); rec["unit_text"] = u
            m = re.match(r"^\.\s*(\S+)$", u)
            if m and bld: rec["unit_key"] = ukey(bld, m.group(1))
            else:
                f = find_unit(u)
                if f: bld = f[0]; rec["unit_key"] = ukey(f[0], f[1]) if f[1] else f[0]
                else:
                    m2 = re.search(r"(\d{3,4}) Joseph Street\s*-\s*(\d{1,4})", u)
                    if m2: bld = m2.group(1); rec["unit_key"] = ukey(m2.group(1), m2.group(2))
        for c in chunks:
            st = re.match(r"^(?:(\S+)\s+)?" + A120_STATUS + r"(?:\s+(" + DATE + r"))?(?:\s+(.*))?$", c)
            if "Checklist" in c and not rec.get("checklist"): rec["checklist"] = c; continue
            if st and not rec.get("status"):
                if st.group(1): rec["assigned_to"] = st.group(1)
                rec["status"] = st.group(2)
                if st.group(3): rec["completed"] = pdate(st.group(3))
                if st.group(4): rec["comments"] = (rec.get("comments", "") + " " + st.group(4)).strip()[:200]
                continue
            if re.match(r"^" + DATE + "$", c) and not rec.get("scheduled"): rec["scheduled"] = pdate(c); continue
            if re.match(r"^\d+(\s+\d+)?$", c): 
                n = c.split(); rec["days_open"] = int(n[0]); rec["actual_days"] = int(n[1]) if len(n) > 1 else None; continue
            if re.match(r"^[a-z][a-z0-9_.]{2,20}$", c) and not rec.get("assigned_to"): rec["assigned_to"] = c; continue
            if re.match(r"^\d+(\.\d+)?$", c): rec["hours"] = float(c); continue
            if not rec.get("description"): rec["description"] = c
            else: rec["comments"] = (rec.get("comments", "") + " " + c).strip()[:200]
    for pg in pages(text):
        for ln in pg.split("\n"):
            s_ = ln.rstrip()
            if not s_.strip(): continue
            if re.match(r"^(Inspections|Work Orders|Service Requests|Make Ready|Recurring Work Orders|Preventive Maintenance)\s*$", s_.strip()) and not s_.startswith("  "):
                if pending: finish(*pending); pending = None
                sec = s_.strip(); continue
            m = re.match(r"^\s*Totals for (.+?)\s*$", s_)
            if m:
                if pending: finish(*pending); pending = None
                in_tot = m.group(1); printed[in_tot] = {}; continue
            if re.match(r"^\s*Grand Total\s*$", s_): in_tot = "__grand"; printed[in_tot] = {}; continue
            m = re.match(r"^\s*(Total )?(Work Orders|Pending|Completed|Manhours)\s+(\d+(?:\.\d+)?)\s*$", s_)
            if m and in_tot: printed[in_tot][m.group(2)] = float(m.group(3)); continue
            hm = head_rx.match(s_)
            if hm:
                if pending: finish(*pending)
                rest = hm.group(4)
                parts = re.split(r"\s{2,}", rest.strip())
                desc = parts[0] if parts else None
                rec = {"section": sec, "entered": pdate(hm.group(1)) if hm.group(1) else None, "scheduled": pdate(hm.group(2)) if hm.group(2) else None, "work_order": hm.group(3),
                       "description": desc, "unit_key": None, "unit_text": None, "status": None}
                p.rows.append(rec); pending = (rec, parts[1:])
                if rec and parts[1:] and re.search(A120_STATUS, " ".join(parts[1:])): finish(*pending); pending = None
                continue
            if pending and not re.search(r"Page \d+ of|Release 10|Work Order Status Report|Stone Creek Apartments|Joseph Street\s*$|Slidell|Phone:|Fax:|All Work Orders|All Groups|Entered|Date\s+Date|^\s*" + DATE + r"\s+-\s+" + DATE, s_):
                rec0 = pending[0]; s2 = s_.strip()
                while True:
                    dm = re.match(r"^(" + D_ + r")\s*", s2)
                    if not dm: break
                    if not rec0.get("entered"): rec0["entered"] = pdate(dm.group(1))
                    elif not rec0.get("scheduled"): rec0["scheduled"] = pdate(dm.group(1))
                    s2 = s2[dm.end():]
                parts = re.split(r"\s{2,}", s2.strip())
                pending = (rec0, pending[1] + parts); finish(*pending); pending = None
    if pending: finish(*pending)
    cnt = {}
    for r in p.rows: cnt.setdefault(r["section"], []).append(r)
    p.parsed = {"rows": len(p.rows), **{"%s rows" % k: len(v) for k, v in cnt.items()}, "with_status": sum(1 for r in p.rows if r.get("status")), "with_unit": sum(1 for r in p.rows if r.get("unit_text"))}
    done = lambda rs: sum(1 for r in rs if (r.get("status") or "").startswith("Complet"))
    for k, v in printed.items():
        rs = p.rows if k == "__grand" else cnt.get(k, [])
        lab = "grand total" if k == "__grand" else k
        if "Work Orders" in v: p.check("%s: work orders" % lab, v["Work Orders"], len(rs))
        if "Completed" in v: p.check("%s: completed" % lab, v["Completed"], done(rs))
        if "Pending" in v: p.check("%s: pending" % lab, v["Pending"], len(rs) - done(rs))
        if "Manhours" in v: p.check("%s: manhours" % lab, v["Manhours"], round(sum(r.get("hours") or 0 for r in rs), 2))
    p.check("every work order has a status", len(p.rows), p.parsed["with_status"])
    p.printed = printed
    return p
DETECT2.append(("A120", r"Work Order Status Report", parse_a120))

def parse_b330(text):
    p = Parsed("deposit_transactions", "B330", "Transactions for a Deposit"); B.header_dates(text, p)
    m = re.search(r"Deposit:[ \t]*(\S.*)?$", text, re.M); dep = (m.group(1) or "").strip() if m else ""
    for ln in text.split("\n"):
        mm = re.match(r"^\s*(" + DATE + r")\s+(\S+)\s+(.+?)\s{2,}(.+?)\s{2,}(.+?)\s+(" + MONEY + r")(?:\s+(.*))?$", ln)
        if mm: p.rows.append({"date": pdate(mm.group(1)), "ref": mm.group(2), "name": mm.group(3).strip(), "account": mm.group(4).strip(), "payee": mm.group(5).strip(), "amount": money(mm.group(6))})
    p.parsed = {"rows": len(p.rows), "deposit": dep or None, "amount": round(sum(r["amount"] or 0 for r in p.rows), 2)}
    if not dep: p.notes.append("no deposit was picked when this was printed: the report has headings only")
    return p
DETECT2.append(("B330", r"Transactions for a Deposit", parse_b330))


# ================================================================ batch 8: A125 Work Order Completion (summary), A130 Unit Availability and Pre-Leased
def _n(x):
    x = x.strip()
    return 0.0 if x in ("-", "") else float(x.replace(",", "").replace("$", ""))
def parse_a125(text):
    p = Parsed("work_order_completion", "A125", "Work Order Completion"); B.header_dates(text, p)
    first = text.split("\f")[0]
    m = re.search(r"Duration Based on (.+?)\s{2,}", first); basis = m.group(1).strip() if m else None
    num = r"([\d,.]+|-)"
    rx = re.compile(r"^\s*(.+?)\s{2,}" + r"\s+".join([num] * 10) + r"\s*$")
    tot = None
    for ln in first.split("\n"):
        mm = rx.match(ln)
        if not mm or re.search(r"Category|Backlog", ln): continue
        v = [_n(x) for x in mm.groups()[1:]]
        rec = {"category": mm.group(1).strip(), "starting_backlog": v[0], "new": v[1], "completed": v[2], "ending_backlog": v[3], "manhours_completed": v[4],
               "avg_manhours": v[5], "within_24h": v[6], "within_48h": v[7], "within_7d": v[8], "over_7d": v[9], "basis": basis}
        if rec["category"].startswith("Report Total"): tot = rec
        else: p.rows.append(rec)
    p.parsed = {"rows": len(p.rows), "starting_backlog": sum(r["starting_backlog"] for r in p.rows), "new": sum(r["new"] for r in p.rows),
                "completed": sum(r["completed"] for r in p.rows), "ending_backlog": sum(r["ending_backlog"] for r in p.rows)}
    if tot:
        p.printed = {k: tot[k] for k in ("starting_backlog", "new", "completed", "ending_backlog")}
        for k in ("starting_backlog", "new", "completed", "ending_backlog"): p.check("report total %s" % k.replace("_", " "), tot[k], p.parsed[k])
    for r in p.rows:   # PropertyBoss arithmetic: start + new - completed should equal end
        p.check("%s: starting + new - completed = ending backlog" % r["category"], r["ending_backlog"], r["starting_backlog"] + r["new"] - r["completed"])
    p.notes.append("summary report: counts only, no cost columns")
    return p
DETECT2.append(("A125", r"Work Order Completion Report", parse_a125))

def parse_a130(text):
    p = Parsed("unit_availability", "A130", "Unit Availability and Pre-Leased"); B.header_dates(text, p)
    first = text.split("\f")[0]; sec = None; printed = {}; totals = {}
    for ln in first.split("\n"):
        s_ = ln.rstrip()
        m = re.match(r"^(Available|Pre-Leased|Unavailable|Not Available)[^\n]*?;\s*([A-Za-z -]+?)\s{2,}Total Units\s+(\d+)", s_)
        if m: sec = m.group(1) + "; " + m.group(2).strip(); printed[sec] = {"units": int(m.group(3))}; continue
        m = re.match(r"^\s*Total Market Rent for (.+?)\s+(" + MONEY + r")\s*$", s_)
        if m and sec: printed[sec]["market_rent"] = money(m.group(2)); continue
        m = re.match(r"^\s*Total Market Rent\s+(" + MONEY + r")\s*$", s_)
        if m: totals["market_rent"] = money(m.group(1)); continue
        if not sec or re.match(r"^\s*(Unit|Not Completed|Make Ready|Market)", s_.strip() and s_.strip() or "x"): continue
        m = re.match(r"^(\S.*?)\s{2,}(?:(\S.*?)\s{2,})?\s*(" + MONEY + r")\s+(\d{1,2}/\d{1,2}/\d{4})\s+(\d+)\s*(\S.*)?$", s_)
        if not m: continue
        unit = m.group(1).strip(); rest = (m.group(6) or "").strip()
        wo = re.match(r"^([\d,]+)(?:\s{2,}(.*))?$", rest)
        rec = {"section": sec, "unit_text": unit, "unit_type": (m.group(2) or "").strip() or None, "market_rent": money(m.group(3)),
               "date": pdate(m.group(4)), "date_is": "move_out" if "Notice" in sec else "vacant_since", "days_vacant": int(m.group(5)),
               "make_ready_open": wo.group(1) if wo else None, "comments": (wo.group(2) if wo else rest) or None, "unit_key": None}
        u = re.search(r"(\d{3,4}) Joseph Str\w*\s*-\s*(\d{1,4})", unit)
        if u: rec["unit_key"] = ukey(u.group(1), u.group(2))
        else: rec["unit_key"] = unit
        rec["make_ready_open_count"] = len(rec["make_ready_open"].split(",")) if rec["make_ready_open"] else 0
        p.rows.append(rec)
    p.printed = {"sections": printed, **totals}
    p.parsed = {"rows": len(p.rows), "market_rent": round(sum(r["market_rent"] for r in p.rows), 2)}
    for k, v in printed.items():
        rs = [r for r in p.rows if r["section"] == k]
        p.check("%s: units" % k, v["units"], len(rs))
        if "market_rent" in v: p.check("%s: market rent" % k, v["market_rent"], round(sum(r["market_rent"] for r in rs), 2))
    if "market_rent" in totals: p.check("total market rent", totals["market_rent"], p.parsed["market_rent"])
    return p
DETECT2.append(("A130", r"Unit Availability and Pre-Leased Report", parse_a130))


# ================================================================ batch 9: A154 Lease Rent Changes History, A156 Renewal Report, A136 Property Vacancy Summary
D9 = r"\d{1,2}/\d{1,2}/\d{4}"
M9 = r"\(?\$[\d,]+\.\d\d\)?|--"
def _unit9(txt, bld):
    txt = txt.strip()
    m = re.search(r"(\d{3,4}) Jo\w+ Str\w*\s*-\s*(\d{1,4})", txt)
    if m: return m.group(1), ukey(m.group(1), m.group(2))
    m = re.search(r"Building (\d+)\s*-\s*(\d{1,4})", txt)
    if m: return bld, ukey(m.group(1), m.group(2))
    m = re.match(r"^(\d{2,4})$", txt)
    if m and bld: return bld, ukey(bld, m.group(1))
    return bld, txt
def _m9(x): return None if x == "--" else money(x)
def parse_a154(text):
    p = Parsed("lease_rent_changes", "A154", "Lease Rent Changes History"); B.header_dates(text, p)
    p.period_start = p.period_end = None   # as-of report; date pairs in the body are lease terms
    bld = None; rec = None; tot = None
    head_rx = re.compile(r"^(\S.*?)\s{2,}(" + D9 + r")\s*-\s*(" + D9 + r")?\s*(.*)$")
    cont_rx = re.compile(r"^\s{10,}(" + D9 + r")\s*-\s*(" + D9 + r")?\s*(.*)$")
    for pg in pages(text):
        for ln in pg.split("\n"):
            if not ln.strip() or re.search(r"Page \d+ of|Release 10|Lease Rent Changes History|Stone Creek Apartments|Slidell, LA 70458\s*$|Phone:|Fax:|Current Leases|Unit\s+Lease Start|^\s+Date\s|^\s+Amount\s*$", ln): continue
            m = re.match(r"^\s*Totals\s+(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")", ln)
            if m: tot = [_m9(x) for x in m.groups()]; continue
            hm = head_rx.match(ln)
            if hm and not ln.startswith(" "):
                bld, uk = _unit9(hm.group(1), bld)
                rest = hm.group(4)
                mm = re.search(D9 + "|" + M9, rest); name = (rest[:mm.start()] if mm else rest).strip()
                toks = re.findall(D9 + "|" + M9, rest[mm.start():] if mm else "")
                if rec and uk == rec["unit_key"] and pdate(hm.group(2)) == rec["lease_start"]:   # same lease repeated after a page break: history only
                    i = next((k for k, t in enumerate(toks) if re.match(D9, t)), None)
                    if i is not None and len(toks[i + 1:i + 4]) == 3:
                        a = toks[i + 1:i + 4]; rec["changes"].append({"effective": pdate(toks[i]), "previous": _m9(a[0]), "new": _m9(a[1]), "change": _m9(a[2])})
                    continue
                rec = {"unit_text": hm.group(1).strip(), "unit_key": uk, "lease_start": pdate(hm.group(2)), "lease_end": pdate(hm.group(3)) if hm.group(3) else None,
                       "resident": name or None, "market_rent": None, "current_rent": None, "repeating": None, "changes": []}
                p.rows.append(rec)
                mon = [t for t in toks if not re.match(D9, t)]
                if len(mon) >= 3: rec["market_rent"], rec["current_rent"], rec["repeating"] = _m9(mon[0]), _m9(mon[1]), _m9(mon[2])
                i = next((k for k, t in enumerate(toks) if re.match(D9, t)), None)
                if i is not None:
                    a = toks[i + 1:i + 4]
                    if len(a) == 3: rec["changes"].append({"effective": pdate(toks[i]), "previous": _m9(a[0]), "new": _m9(a[1]), "change": _m9(a[2])})
                continue
            cm = cont_rx.match(ln)
            if rec and cm:
                if not rec["lease_end"] and cm.group(2): rec["lease_end"] = pdate(cm.group(2))
                toks = re.findall(D9 + "|" + M9, cm.group(3))
                if toks and re.match(D9, toks[0]) and len(toks) >= 4:
                    rec["changes"].append({"effective": pdate(toks[0]), "previous": _m9(toks[1]), "new": _m9(toks[2]), "change": _m9(toks[3])})
                continue
            m = re.match(r"^\s{30,}(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")(.*)$", ln)
            if rec and m and rec["current_rent"] is None:   # money columns wrapped onto the next line (long names)
                rec["market_rent"], rec["current_rent"], rec["repeating"] = _m9(m.group(1)), _m9(m.group(2)), _m9(m.group(3))
                toks = re.findall(D9 + "|" + M9, m.group(4))
                if toks and re.match(D9, toks[0]) and len(toks) >= 4:
                    rec["changes"].append({"effective": pdate(toks[0]), "previous": _m9(toks[1]), "new": _m9(toks[2]), "change": _m9(toks[3])})
                continue
            m = re.match(r"^\s{10,}(" + D9 + r")\s*$", ln)
            if rec and m and not rec["lease_end"]: rec["lease_end"] = pdate(m.group(1)); continue
            m = re.match(r"^\s{10,}(" + D9 + r")\s+(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")\s*$", ln)
            if rec and m: rec["changes"].append({"effective": pdate(m.group(1)), "previous": _m9(m.group(2)), "new": _m9(m.group(3)), "change": _m9(m.group(4))})
    for r in p.rows:
        r["n_changes"] = len(r["changes"]); r["last_change"] = max((c["effective"] for c in r["changes"] if c["effective"]), default=None)
    p.parsed = {"rows": len(p.rows), "market_rent": round(sum(r["market_rent"] or 0 for r in p.rows), 2), "current_rent": round(sum(r["current_rent"] or 0 for r in p.rows), 2),
                "repeating": round(sum(r["repeating"] or 0 for r in p.rows), 2), "changes": sum(r["n_changes"] for r in p.rows)}
    if tot:
        p.printed = {"market_rent": tot[0], "current_rent": tot[1], "repeating": tot[2]}
        for k in ("market_rent", "current_rent", "repeating"): p.check("total %s" % k.replace("_", " "), p.printed[k], p.parsed[k])
    p.check("every lease has a current rent", len(p.rows), sum(1 for r in p.rows if r["current_rent"] is not None))
    p.check("each change: new - previous = change", 0, sum(1 for r in p.rows for c in r["changes"] if None not in (c["previous"], c["new"], c["change"]) and abs(c["new"] - c["previous"] - c["change"]) > 0.011))
    return p
DETECT2.append(("A154", r"Lease Rent Changes History Report", parse_a154))

def parse_a156(text):
    p = Parsed("renewals", "A156", "Renewal Report"); B.header_dates(text, p)
    bld = None; rec = None
    head_rx = re.compile(r"^(\S.*?|\s+\d{2,4})\s{2,}(\S.*?)\s{2,}(\S.*?)\s{2,}(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")(?:\s+(" + M9 + r"))?\s+(" + D9 + r")\s*$")
    for ln in text.split("\f")[0].split("\n"):
        hm = head_rx.match(ln)
        if hm and not re.search(r"Description of Charges", ln):
            bld, uk = _unit9(hm.group(1), bld)
            rec = {"unit_text": hm.group(1).strip(), "unit_key": uk, "resident": hm.group(2).strip(), "charges": [{"name": hm.group(3).strip(), "amount": _m9(hm.group(4))}],
                   "new_rent": _m9(hm.group(5)), "increase": _m9(hm.group(6)), "additional_deposit": _m9(hm.group(7)) if hm.group(7) else None, "due_by": pdate(hm.group(8)), "total": None}
            p.rows.append(rec); continue
        m = re.match(r"^\s{30,}(\S.*?)\s{2,}(" + M9 + r")\s*$", ln)
        if rec and m:
            if m.group(1).strip() == "Total": rec["total"] = _m9(m.group(2))
            else: rec["charges"].append({"name": m.group(1).strip(), "amount": _m9(m.group(2))})
    for r in p.rows:
        if r["total"] is None: r["total"] = round(sum(c["amount"] or 0 for c in r["charges"]), 2)
    p.parsed = {"rows": len(p.rows), "new_rent": round(sum(r["new_rent"] or 0 for r in p.rows), 2), "total": round(sum(r["total"] for r in p.rows), 2)}
    p.check("each lease: charges add up to its total", 0, sum(1 for r in p.rows if abs(sum(c["amount"] or 0 for c in r["charges"]) - r["total"]) > 0.011))
    p.check("every row has a renewal due-by date", len(p.rows), sum(1 for r in p.rows if r["due_by"]))
    p.notes.append("PropertyBoss default criteria: due-by dates run 2017-2024, so this is a list of old renewal offers, not upcoming renewals")
    return p
DETECT2.append(("A156", r"Renewal Report", parse_a156))

def parse_a136(text):
    p = Parsed("vacancy_summary", "A136", "Property Vacancy Summary"); B.header_dates(text, p)
    m = re.search(r"As Of (" + D9 + ")", text); p.as_of = pdate(m.group(1)) if m else p.as_of
    m = re.search(r"Statuses:\s*(\S.*)", text); st = m.group(1).strip() if m else None
    for ln in text.split("\f")[0].split("\n"):
        m = re.match(r"^(\S.*?)\s{2,}Rent:\s*(" + M9 + r")\s+Date Available:\s*(" + D9 + ")", ln)
        if m:
            _, uk = _unit9(m.group(1), None)
            p.rows.append({"unit_text": m.group(1).strip(), "unit_key": uk, "rent": _m9(m.group(2)), "available": pdate(m.group(3)), "statuses": st})
    p.parsed = {"rows": len(p.rows), "statuses": st}
    p.check("unit headings = unit detail lines", len(re.findall(r"^\S.*Street-\d+\s*$", text, re.M)), len(p.rows))
    return p
DETECT2.append(("A136", r"Property Vacancy Summary Report", parse_a136))


# ================================================================ batch 10 (OWNER-ONLY financials): A165 Income/Expense 12 Month, A166 Community Revenue, A175 Community P&L Detail
def parse_a165(text):
    p = Parsed("income_expense_12mo", "A165", "Community Income/Expense 12 Month"); B.header_dates(text, p)
    body = [l for l in text.split("\n") if l.strip() and not re.search(r"A165|Income/Expense 12 Month|Stone Creek Apartments|400 Joseph|Slidell|Phone|Fax|Release|Page \d|Property: |^\s*\d{1,2}/\d{1,2}/\d{4} \d{1,2}:\d{2}\s*$", l)]
    p.parsed = {"rows": len(body)}
    p.check("report is empty (PropertyBoss printed headings only)", 0, len(body))
    p.notes.append("empty report: PropertyBoss printed the heading (Property: 00 Stone Creek Apartments) with no income or expense lines")
    return p
DETECT2.append(("A165", r"Income/Expense 12 Month Report", parse_a165))

def parse_a166(text):
    p = Parsed("community_revenue", "A166", "Community Revenue"); B.header_dates(text, p)
    bld = None; tot = None; listed = None; sec = None
    rx = re.compile(r"^(\S.*?)\s{2,}(" + M9 + r")\s+(?:([\d.]+%)\s+)?(?:(" + M9 + r")\s+)?(" + M9 + r")(?:\s+(Vacant|" + D9 + r"))?(?:\s{2,}(\S.*?))?\s*$")
    for ln in text.split("\n"):
        if re.match(r"^Properties rented by", ln): sec = ln.strip(); continue
        m = re.match(r"^\s*(\d+) properties listed\.\s+Totals\s+(" + M9 + r")\s+(" + M9 + r")", ln)
        if m: listed = int(m.group(1)); tot = (money(m.group(2)), money(m.group(3))); continue
        m = rx.match(ln)
        if not m or re.match(r"^(Property|Management)", ln): continue
        ut = m.group(1).strip()
        mm = re.match(r"^\.\s+(\d{1,4})\b", ut)
        if mm and bld: uk = ukey(bld, mm.group(1))
        else:
            mb = re.match(r"^Building (\d+)-(\d{3,4})", ut)
            if mb: bld = mb.group(1); uk = ukey(bld, mb.group(2))
            else: bld, uk = _unit9(re.sub(r"(\D)-(\d)", r"\1 - \2", ut), bld)
        p.rows.append({"unit_text": ut, "unit_key": uk, "section": sec, "amount": money(m.group(2)), "percent": m.group(3), "fixed": money(m.group(4)) if m.group(4) else None,
                       "total": money(m.group(5)), "ends": m.group(6), "vacant": m.group(6) == "Vacant", "resident": m.group(7)})
    p.parsed = {"rows": len(p.rows), "amount": round(sum(r["amount"] for r in p.rows), 2), "total": round(sum(r["total"] for r in p.rows), 2),
                "occupied_total": round(sum(r["total"] for r in p.rows if not r["vacant"]), 2), "vacant_total": round(sum(r["total"] for r in p.rows if r["vacant"]), 2),
                "vacant_units": sum(1 for r in p.rows if r["vacant"])}
    if listed is not None:
        p.printed = {"properties": listed, "amount": tot[0], "total": tot[1]}
        p.check("properties listed", listed, len(p.rows)); p.check("total amount", tot[0], p.parsed["amount"]); p.check("total", tot[1], p.parsed["total"])
    return p
DETECT2.append(("A166", r"Community Revenue Report", parse_a166))

def parse_a175(text):
    p = Parsed("pl_detail", "A175", "Community P&L (Detail)"); B.header_dates(text, p)
    rx = re.compile(r"^\s*(" + D9 + r")\s+(.+?)\s+(" + M9 + r")\s+(" + D9 + r")\s+(.+?)\s+(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")\s+(\S.*)$")
    printed = {}; report_total = None
    for ln in text.split("\n"):
        m = re.match(r"^\s*Total for (.+?)\s{2,}(" + M9 + r")\s*$", ln)
        if m: printed[m.group(1).strip()] = money(m.group(2)); continue
        m = re.match(r"^\s*Report Total\s+(" + M9 + r")\s*$", ln)
        if m: report_total = money(m.group(1)); continue
        m = rx.match(ln)
        if not m: continue
        acct = m.group(9).strip()
        rec = {"charge_date": pdate(m.group(1)), "charge": m.group(2).strip(), "charge_amount": money(m.group(3)), "payment_date": pdate(m.group(4)),
               "payment": m.group(5).strip(), "payment_amount": money(m.group(6)), "applied": money(m.group(7)), "pl": money(m.group(8)), "account": acct, "unit_key": None}
        am = re.match(r"^(Lease|Prospect):\s*(.*)$", acct)
        rec["account_type"] = am.group(1) if am else None
        if am and am.group(1) == "Lease":
            parts = [x.strip() for x in re.split(r"\s+-\s+", am.group(2))]
            if len(parts) >= 3: _, uk = _unit9(parts[0] + " - " + parts[1], None); rec["unit_key"] = uk; rec["resident"] = " - ".join(parts[2:])
            elif len(parts) == 2: rec["unit_key"] = parts[0]; rec["resident"] = parts[1]
        elif am: rec["resident"] = am.group(2)
        p.rows.append(rec)
    by = {}
    for r in p.rows: by[r["charge"]] = round(by.get(r["charge"], 0) + r["pl"], 2)
    p.parsed = {"rows": len(p.rows), "pl_total": round(sum(r["pl"] for r in p.rows), 2), "by_charge": by}
    p.printed = {"by_charge": printed, "report_total": report_total}
    for k, v in printed.items(): p.check("total for %s" % k, v, by.get(k, 0))
    p.check("charge names with rows = charge totals printed", len(printed), len(by))
    if report_total is not None: p.check("report total", report_total, p.parsed["pl_total"])
    p.check("|profit/loss| = applied on every line", 0, sum(1 for r in p.rows if abs(abs(r["pl"]) - abs(r["applied"])) > 0.011))
    return p
DETECT2.append(("A175", r"Community PL \(Detail\)|Community P&L", parse_a175))


# ================================================================ batch 11: A168 Unit Status (staff), A220 / A222 Community P&L summary and by property (OWNER-ONLY)
MONTHS11 = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
TOK11 = re.compile(r"\(?\$[\d,]+\.\d\d\)?|(?<!\S)-(?!\S)")
def _pl_line(ln):
    m = re.match(r"^\s*(.+?)\s{2,}(?=\(?\$|-\s)", ln)
    if not m: return None
    toks = TOK11.findall(ln[m.end():])
    if len(toks) != 13: return None
    v = [0.0 if t == "-" else money(t) for t in toks]
    return m.group(1).strip(), v
def _pl_parse(text, p, by_property):
    sec = None; printed = {}; grand = None
    for ln in text.split("\n"):
        if not ln.strip() or re.search(r"Page \d+ of|Release 10|Community PL|Profit/Loss Statement|Stone Creek Apartments\s*$|^\s+400 Joseph Street\s*$|Slidell, LA 70458|Phone:|Fax:|Transaction Name|^\s+\d{1,2}/\d{1,2}/\d{4}", ln): continue
        if by_property and not ln.startswith(" ") and not TOK11.search(ln): sec = ln.strip(); continue
        r = _pl_line(ln)
        if not r: continue
        name, v = r
        if name == "Grand Totals" or (not by_property and name == "Totals"): grand = v; continue
        if name == "Totals": printed[sec] = v; continue
        rec = {"property": sec, "transaction": name, "total": v[12], **{MONTHS11[i]: v[i] for i in range(12)}}
        p.rows.append(rec)
    p.check("every line: 12 months add up to its total", 0, sum(1 for r in p.rows if abs(sum(r[m] for m in MONTHS11) - r["total"]) > 0.011))
    for sec_, v in printed.items():
        rs = [r for r in p.rows if r["property"] == sec_]
        bad = [MONTHS11[i] for i in range(12) if abs(sum(r[MONTHS11[i]] for r in rs) - v[i]) > 0.011] + (["total"] if abs(sum(r["total"] for r in rs) - v[12]) > 0.011 else [])
        p.check("%s totals by month and year (lines not matching)" % sec_, 0, len(bad))
        if bad: p.notes.append("%s: printed totals differ for %s" % (sec_, ",".join(bad)))
    if grand:
        p.printed = {"grand": dict(zip(MONTHS11 + ["total"], grand)), "properties": len(printed)}
        for i, k in enumerate(MONTHS11 + ["total"]): p.check("grand total %s" % k, grand[i], round(sum(r[k] for r in p.rows), 2))
    by = {}
    for r in p.rows: by[r["transaction"]] = round(by.get(r["transaction"], 0) + r["total"], 2)
    p.parsed = {"rows": len(p.rows), "total": round(sum(r["total"] for r in p.rows), 2), "rent_due": by.get("Rent Due"), "by_transaction": by,
                "by_month": {k: round(sum(r[k] for r in p.rows), 2) for k in MONTHS11}, "properties": len({r["property"] for r in p.rows})}
    p.period_start = p.period_start or None
    return p
def parse_a220(text):
    title = "Property Manager Profit/Loss Statement" if "Profit/Loss Statement" in text[:2000] else "Community P&L (Summary)"
    p = Parsed("pl_summary", "A220", title); B.header_dates(text, p)
    return _pl_parse(text, p, False)
DETECT2.append(("A220", r"Community PL \(Summary\)|Property Manager Profit/Loss Statement", parse_a220))
def parse_a222(text):
    p = Parsed("pl_by_property", "A222", "Community P&L (by Property)"); B.header_dates(text, p)
    return _pl_parse(text, p, True)
DETECT2.append(("A222", r"Community PL \(by Property\)", parse_a222))

def parse_a168(text):
    p = Parsed("unit_status", "A168", "Unit Status"); B.header_dates(text, p)
    m = re.search(r"As of (" + D9 + ")", text); p.as_of = pdate(m.group(1)) if m else p.as_of
    lines = text.split("\n"); mode = None; typ = None; summ = []; summ_tot = None; grp = {}; rep_tot = None
    sx = re.compile(r"^(\S+)?\s+(\d+)\s+(\d+)\s+(" + M9 + r")\s+(" + M9 + r")\s+(" + M9 + r")\s+(?:(" + M9 + r")\s+)?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s*$")
    for ln in lines:
        if re.match(r"^Summary by Type", ln): mode = "sum"; continue
        if re.match(r"^Detail by Type", ln): mode = "det"; typ = ""; continue
        if mode == "sum":
            mm = sx.match(ln)
            if mm:
                g = mm.groups()
                rec = {"sq_ft_type": g[0] or "", "units": int(g[1]), "footage": int(g[2]), "avg_market": money(g[3]), "market_per_sqft": money(g[4]), "avg_actual": money(g[5]),
                       "actual_per_sqft": money(g[6]) if g[6] else None, "occupied": int(g[7]), "vacant": int(g[8]), "on_notice": int(g[9]), "notice_preleased": int(g[10]), "vacant_preleased": int(g[11]), "occupied_pct": int(g[12])}
                if g[0] is None and summ: summ_tot = rec
                else: summ.append(rec)
            continue
        if mode != "det": continue
        m = re.match(r"^Report Totals\s+(\d+)\s+([\d.]+)\s+(" + M9 + r")\s+(" + M9 + r")\s+(\d+)%", ln)
        if m: rep_tot = {"units": int(m.group(1)), "potential": money(m.group(3)), "market_total": money(m.group(4))}; continue
        m = re.match(r"^([\d.]+)\s*$", ln)
        if m: typ = m.group(1); continue
        m = re.match(r"^\s+(\d+)\s+([\d.]+)\s+(" + M9 + r")\s+(" + M9 + r")\s+(\d+)%\s*$", ln)
        if m: grp[typ] = {"units": int(m.group(1)), "potential": money(m.group(3)), "market_total": money(m.group(4))}; continue
        m = re.match(r"^(vacant|occupied|on notice|notice preleased|vacant preleased|pre-?leased)\s+(\d+)\s+([\d.]+)\s+(.*)$", ln, re.I)
        if m:
            mons = [money(x) for x in re.findall(M9, m.group(4))]
            if len(mons) == 4: continue     # status subtotal line
            st = m.group(1).lower()
            rec = {"row_type": "unit", "sq_ft_type": typ, "status": st, "sq_ft": float(m.group(3)), "lease_rent": None, "market": None}
            if len(mons) == 2: rec["lease_rent"], rec["market"] = mons
            elif len(mons) == 1:
                if st == "vacant": rec["market"] = mons[0]
                else: rec["lease_rent"] = mons[0]
            p.rows.append(rec)
    for r in summ: p.rows.append(dict(r, row_type="summary"))
    units = [r for r in p.rows if r["row_type"] == "unit"]
    cnt = {}
    for r in units: cnt[r["status"]] = cnt.get(r["status"], 0) + 1
    p.parsed = {"units": len(units), "by_status": cnt, "lease_rent": round(sum(r["lease_rent"] or 0 for r in units), 2), "market": round(sum(r["market"] or 0 for r in units), 2), "types": len(summ)}
    p.printed = {"summary_total": summ_tot, "report_total": rep_tot, "groups": grp}
    if rep_tot:
        p.check("report total units", rep_tot["units"], len(units)); p.check("report total lease rent (potential)", rep_tot["potential"], p.parsed["lease_rent"]); p.check("report total market", rep_tot["market_total"], p.parsed["market"])
    if summ_tot:
        p.check("summary total units = unit lines", summ_tot["units"], len(units))
        p.check("summary occupied = occupied + on notice lines", summ_tot["occupied"], cnt.get("occupied", 0) + cnt.get("on notice", 0))
        p.check("summary vacant = vacant lines", summ_tot["vacant"], cnt.get("vacant", 0))
        p.check("summary on notice = on-notice lines", summ_tot["on_notice"], cnt.get("on notice", 0))
        for k in ("units", "occupied", "vacant", "on_notice"): p.check("summary types add up: %s" % k, summ_tot[k], sum(r[k] for r in summ))
    p.check("type groups whose units or money differ from their unit lines", 0, len([t for t, g in grp.items() if g["units"] != sum(1 for r in units if r["sq_ft_type"] == t)
        or abs(g["potential"] - sum(r["lease_rent"] or 0 for r in units if r["sq_ft_type"] == t)) > 0.011 or abs(g["market_total"] - sum(r["market"] or 0 for r in units if r["sq_ft_type"] == t)) > 0.011]))
    p.notes.append("no unit numbers on this report: units are listed by square-foot type and status only")
    return p
DETECT2.append(("A168", r"Unit Status Report", parse_a168))


# ================================================================ batch 12: A186 Move Out Comments (reasons), A190 Late Payment
D12 = r"\d{1,2}/\d{1,2}/\d{4}"
def _uk12(prop, unit):
    prop = prop.replace("Strteet", "Street").strip(); unit = unit.strip()
    if unit == "DummyUnit" or prop.lower() in OTHER_PROPS: return prop, OTHER_PROPS.get(prop.lower(), prop)
    m = re.match(r"(\d{3,4}) Joseph", prop)
    if m: return prop, ukey(m.group(1), unit)
    m = re.match(r"(\d{4})", unit)
    if prop.startswith("Building 10") and m: return prop, ukey("1000", m.group(1))
    return prop, unit
def parse_a186(text):
    p = Parsed("move_out_reasons", "A186", "Move Out Comments"); B.header_dates(text, p)
    m = re.search(r"From (" + D12 + r") Thru (" + D12 + r")", text[:3000])
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
    if p.period_end: p.as_of = p.period_end
    sec = None; sec_tot = {}; rep_tot = None; moveouts = None; pend = None; last = None
    row_rx = re.compile(r"^(\S.*?)\s{2,}(\S+)\s{2,}(\S.*?)\s+(" + D12 + r")\s+(" + D12 + r")\s*$")
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(r"A186\s*$|Move Out Comments Report|Page \d+ of|From \d+/\d+/\d{4} Thru|Release 10|Phone: |Fax: |Slidell, LA 70458\s*$|^ 400 Joseph Street\s*$", s): continue
            if re.match(r"^\s+Property\s+Unit\s+Lease Contact", s): continue
            m = re.match(r"^\s*Report Total\s+(\d+)", s)
            if m: rep_tot = int(m.group(1)); continue
            m = re.match(r"^\s*Total Move-Outs\s+(\d+)", s)
            if m: moveouts = int(m.group(1)); continue
            m = re.match(r"^(\S.*?) Total\s+(\d+)\s*$", s)
            if m: sec_tot[m.group(1).strip()] = int(m.group(2)); continue
            m = re.match(r"^Building 10\s+(\d{4}) Joseph Street, Slidell, LA(.*)$", s)
            if m and not re.search(D12, s): pend = (m.group(1), m.group(2).strip()); continue
            if pend:
                m = re.match(r"^\s+\d+\s+(.*?)\s+(" + D12 + r")\s+(" + D12 + r")\s*$", s)
                if m:
                    last = {"reason": sec, "property": "Building 10", "unit_key": ukey("1000", pend[0]), "unit_text": pend[0] + " Joseph Street", "lease_contact": (pend[1] + " " + m.group(1)).strip(),
                            "lease_start": pdate(m.group(2)), "cancel_date": pdate(m.group(3))}
                    p.rows.append(last); pend = None; continue
            m = row_rx.match(s)
            if m and sec:
                prop, uk = _uk12(m.group(1), m.group(2))
                last = {"reason": sec, "property": prop, "unit_key": uk, "unit_text": m.group(2), "lease_contact": m.group(3).strip(), "lease_start": pdate(m.group(4)), "cancel_date": pdate(m.group(5))}
                p.rows.append(last); continue
            if s.startswith(" ") and last and not re.search(D12, s):
                last["lease_contact"] = (last["lease_contact"] + ("" if last["lease_contact"].endswith(";") or len(s.strip()) < 3 else " ") + s.strip()).strip(); continue
            if not s.startswith(" ") and not re.search(D12, s):
                sec = s.strip(); continue
            p.notes.append("unparsed: " + s.strip()[:60])
    for r in p.rows: r["lease_contact"] = re.sub(r"\s+", " ", r["lease_contact"]).replace(" ;", ";")
    keys = {(r["unit_key"], r["lease_start"], r["cancel_date"]) for r in p.rows}
    by = {}
    for r in p.rows: by[r["reason"]] = by.get(r["reason"], 0) + 1
    p.parsed = {"rows": len(p.rows), "move_outs": len(keys), "reasons": by}
    for k, v in sec_tot.items(): p.check("%s total" % k, v, by.get(k, 0))
    if rep_tot is not None: p.printed["report_total"] = rep_tot; p.check("report total (reasons)", rep_tot, len(p.rows))
    if moveouts is not None: p.printed["move_outs"] = moveouts; p.check("total move-outs (distinct leases)", moveouts, len(keys))
    p.check("rows without a unit", 0, sum(1 for r in p.rows if not r["unit_key"]))
    p.notes.append("reason codes only; the report carries no free-text comments")
    return p
DETECT2.append(("A186", r"Move Out Comments Report", parse_a186))

def parse_a190(text):
    p = Parsed("late_payments", "A190", "Late Payment"); B.header_dates(text, p)
    m = re.search(r"Paid Thru Date Earlier Than (" + D12 + ")", text); p.as_of = pdate(m.group(1)) if m else p.as_of
    p.period_start = p.period_end = None
    bld = None; last = None; tot = None; nlate = None; pend = None
    row_rx = re.compile(r"^(\S.*?)\s{2,}(" + D12 + r")\s+(?:(" + D12 + r")\s+)?(monthly|weekly|bi-?weekly|semi-?monthly|yearly|daily)\s+(\(?\$[\d,]+\.\d\d\)?)\s+(" + D12 + r")\s+(" + D12 + r")\s*(.*)$", re.I)
    def names(rest):
        rest = re.sub(r"(Cell|Work|Home|Fax|Other):\s*\S.*$", "", rest)
        return rest.strip()
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(r"Stone Creek Apartments|Late Payment Report|Page \d+ of|Paid Thru Date Earlier|Release 10|Phone: |Fax: |Slidell, LA 70458\s*$|^\s+400 Joseph Street\s*$|^\s+\d+/\d+/\d{4} \d\d:\d\d\s*$|^\s+End\s+Cancel|^Unit\s+Date", s): continue
            m = re.search(r"Total Outstanding Balance\s+(\$[\d,]+\.\d\d)\s+(\d+) leases are late", s)
            if m: tot = money(m.group(1)); nlate = int(m.group(2)); continue
            m = row_rx.match(s)
            if m:
                u = m.group(1).strip(); start = None
                mm = re.match(r"^\.\s*(\d{1,4})-(" + D12 + r")$", u)
                if mm: uk = ukey(bld, mm.group(1)); start = pdate(mm.group(2))
                else:
                    mm = re.match(r"^(\d{3,4}) Jo\w+ Str\w*-(\d{1,4})-(" + D12 + r")$", u)
                    if mm: bld = mm.group(1); uk = ukey(bld, mm.group(2)); start = pdate(mm.group(3))
                    else:
                        mm = re.match(r"^Building 10-(\d{4}) Joseph", u)
                        if mm: bld = "1000"; uk = ukey("1000", mm.group(1)); pend = True
                        else:
                            mm = re.match(r"^(" + OTHER_RX[1:-1] + r")-(" + D12 + r")$", u, re.I)
                            uk = OTHER_PROPS.get(mm.group(1).lower()) if mm else None; start = pdate(mm.group(2)) if mm else None
                rest = m.group(8); ph = re.findall(r"(?:Cell|Work|Home|Fax|Other):", rest)
                nm = names(rest)
                last = {"unit_key": uk, "unit_text": u, "lease_start": start, "lease_end": pdate(m.group(2)), "cancel_date": pdate(m.group(3)) if m.group(3) else None,
                        "type": m.group(4).lower(), "balance": money(m.group(5)), "last_payment": pdate(m.group(6)), "paid_thru": pdate(m.group(7)),
                        "tenants": [nm] if nm else [], "comment": None}
                p.rows.append(last); continue
            if pend and last:
                mm = re.match(r"^(\d{3})-(" + D12 + r")\s*$", s.strip())
                if mm: last["lease_start"] = pdate(mm.group(2)); pend = None; continue
            mm = re.match(r"^\.\s*(\d{1,4})-(" + D12 + r")", s.strip())
            if mm and last is not None:
                p.notes.append("unparsed unit line: " + s.strip()[:40]); continue
            if last is not None and s.startswith(" "):
                nm = names(s)
                if nm: last["tenants"].append(nm)
                continue
            p.notes.append("unparsed: " + s.strip()[:60])
    for r in p.rows:
        r["resident"] = r["tenants"][0] if r["tenants"] else None
        r["tenant_count"] = len(r["tenants"])
        r["days_behind"] = (p.as_of - r["paid_thru"]).days if p.as_of and r["paid_thru"] else None
    bal = round(sum(r["balance"] or 0 for r in p.rows), 2)
    p.parsed = {"rows": len(p.rows), "total_balance": bal, "zero_balance": sum(1 for r in p.rows if not r["balance"])}
    if tot is not None: p.printed["total_balance"] = tot; p.check("total outstanding balance", tot, bal)
    if nlate is not None: p.printed["leases_late"] = nlate; p.check("leases late", nlate, len(p.rows))
    p.check("rows without a unit", 0, sum(1 for r in p.rows if not r["unit_key"]))
    p.check("rows without a lease start", 0, sum(1 for r in p.rows if not r["lease_start"]))
    p.notes.append("phones on the report are not stored")
    return p
DETECT2.append(("A190", r"Late Payment Report", parse_a190))



# ================================================================ batch 13: A241, A260, A421 (empty), A310 Suite Occupancy, A311 Units Held by Type, A312 Snapshot, A420 Scheduled Charges
D13 = r"\d{1,2}/\d{1,2}/\d{4}"
M13 = r"\(?-?\$[\d,]+\.\d\d\)?|--"
HDR13 = r"Page \d+ of|Release 10|Phone: |Fax: |Slidell, LA 70458\s*$|^\s+400 Joseph Street\s*$|Stone Creek Apartments\s*$|^\s+A\d{3}\s*$|As of \d|\d+/\d+/\d{4} \d\d:\d\d\s*$"
def _printed13(text):
    m = re.search(r"(\d{1,2}/\d{1,2}/\d{4}) \d\d:\d\d", text[:3000]); return pdate(m.group(1)) if m else None
def _bld13(name):
    name = name.replace("Strteet", "Street").strip()
    m = re.match(r"(\d{3,4}) Joseph Street$", name)
    if m: return m.group(1), name
    if name.startswith("Building 10"): return "1000", name
    return OTHER_PROPS.get(name.lower(), name), name
def _uk13(bld, u):
    u = u.strip()
    if u == "DummyUnit" or bld in OTHER_PROPS.values(): return bld
    m = re.match(r"(\d{1,4})(?: Joseph|$)", u)
    if m: return ukey(bld, m.group(1))
    return u
def _empty13(code, kind, title, rx_body_head):
    def f(text):
        p = Parsed(kind, code, title); B.header_dates(text, p)
        m = re.search(r"(" + D13 + r")\s*(?:-|thru|Thru)\s*(" + D13 + r")", text[:3000])
        if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
        p.as_of = _printed13(text) or p.period_end
        body = [l for l in text.split("\n") if l.strip() and not re.search(HDR13 + "|" + rx_body_head + r"|^400 Joseph Street\s*$|thru|This Period|Last Period|^\s*\d+/\d+/\d{4} - \d+/\d+/\d{4}\s*$", l)]
        p.parsed = {"rows": len(body)}
        p.check("report is empty (no data lines)", 0, len(body))
        p.notes.append("empty report: PropertyBoss printed headings only (%s - %s)" % (p.period_start, p.period_end))
        return p
    return f
parse_a241 = _empty13("A241", "lease_options", "Lease Options Expiration", r"Lease Options Expiration")
parse_a260 = _empty13("A260", "financial_aid", "Financial Aid Expected", r"Financial Aid Expected|^\s*Date\s+Cleared|^Expected\s+Transaction")
parse_a421 = _empty13("A421", "posted_charges_compare", "Posted Charges Comparison", r"Posted Charges Comparison")
DETECT2.append(("A241", r"Lease Options Expiration", parse_a241))
DETECT2.append(("A260", r"Financial Aid Expected", parse_a260))
DETECT2.append(("A421", r"Posted Charges Comparison", parse_a421))

def parse_a310(text):
    p = Parsed("suite_occupancy", "A310", "Suite Occupancy"); B.header_dates(text, p)
    m = re.search(r"As of (" + D13 + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    p.period_start = p.period_end = None
    bld = prop = None; last = None
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(HDR13 + r"|Suite Occupancy|^\s+Unit Gender|^Suite\s+Unit", s): continue
            if re.match(r"^\s*Summary for All Units", s): break
            if not s.startswith(" "):
                bld, prop = _bld13(s); continue
            m = re.match(r"^\s{4,12}(\S+(?: Joseph Street, Slidell, LA \d+)?)\s{2,}(.*)$", s)
            if m and prop and not re.match(r"^\s{20,}", s):
                rest = m.group(2).strip(); uk = _uk13(bld, m.group(1))
                if rest == "vacant": last = {"property": prop, "unit_key": uk, "unit_text": m.group(1), "status": "vacant", "resident": None, "lease_start": None, "lease_end": None}
                else:
                    mm = re.match(r"^(.*?)\s+(\d\d/\d\d/\d{4})\s*-\s*(\d\d/\d\d/\d{4})?\s*(.*)$", rest)
                    last = {"property": prop, "unit_key": uk, "unit_text": m.group(1), "status": "current lease", "resident": mm.group(1).strip() if mm else rest,
                            "lease_start": pdate(mm.group(2)) if mm else None, "lease_end": pdate(mm.group(3)) if mm and mm.group(3) else None, "held": (mm.group(4).strip() or None) if mm else None}
                p.rows.append(last); continue
            mm = re.match(r"^\s{20,}(\d\d/\d\d/\d{4})\s*$", s)
            if mm and last and last["lease_end"] is None: last["lease_end"] = pdate(mm.group(1)); continue
            p.notes.append("unparsed: " + s.strip()[:50])
    occ = sum(1 for r in p.rows if r["status"] != "vacant")
    exp = sum(1 for r in p.rows if r["status"] == "vacant")
    p.parsed = {"rows": len(p.rows), "units": len(p.rows), "with_current_lease": occ, "vacant": exp}
    p.check("every lease line has start and end dates", 0, sum(1 for r in p.rows if r["status"] != "vacant" and not (r["lease_start"] and r["lease_end"])))
    p.check("rows without a unit", 0, sum(1 for r in p.rows if not r["unit_key"]))
    p.check("no duplicate units", len(p.rows), len({r["unit_key"] for r in p.rows}))
    p.notes.append("'vacant' here means no unexpired lease: holdover leases past their end date show as vacant. The printed summary covers only the last property, so it is not used.")
    return p
# A310 keeps the original pb_pdf.parse_a310 (kind "occupancy", same rows), so the existing Occupancy tab and unit history pick it up. parse_a310 above is kept for reference only.

def parse_a311(text):
    p = Parsed("units_held_by_type", "A311", "Units Reserved / Held by Unit Type"); B.header_dates(text, p)
    m = re.search(r"As of (" + D13 + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    p.period_start = p.period_end = None
    prop = None; since = []; ptot = {}
    num = r"(\d+)"
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(HDR13 + r"|Units Reserved / Held|Specific Units Held|^\s+Unit Type\s+Count", s): continue
            m = re.match(r"^Property Totals\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$", s)
            if m:
                v = [int(x) for x in m.groups()]; rows = [r for r in p.rows if r["property"] == prop]
                p.check("%s property total count" % prop, v[0], sum(r["count"] for r in rows)); p.check("%s property total occupied" % prop, v[4], sum(r["total"] for r in rows)); continue
            m = re.match(r"^\s+Totals\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)", s)
            if m: continue
            if not s.startswith(" "): _, prop = _bld13(s); continue
            m = re.match(r"^\s+(\S.*?)?\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$", s)
            if m and prop:
                p.rows.append({"property": prop, "unit_type": (m.group(1) or "").strip() or "(no type)", "count": int(m.group(2)), "males": int(m.group(3)), "females": int(m.group(4)), "unknown": int(m.group(5)), "total": int(m.group(6))}); continue
            p.notes.append("unparsed: " + s.strip()[:50])
    p.parsed = {"rows": len(p.rows), "units": sum(r["count"] for r in p.rows), "occupied": sum(r["total"] for r in p.rows), "properties": len({r["property"] for r in p.rows})}
    p.notes.append("'Total' = units with a current (unexpired) lease, as in A310; nothing is held by unit type.")
    return p
DETECT2.append(("A311", r"Units Reserved / Held by Unit Type", parse_a311))

def parse_a312(text):
    p = Parsed("suite_snapshot", "A312", "Suite Occupancy Snapshot"); B.header_dates(text, p)
    m = re.search(r"As of (" + D13 + ")", text[:3000]); p.as_of = pdate(m.group(1)) if m else p.as_of
    p.period_start = p.period_end = None
    prop = None; summ = False
    slot = re.compile(r"\?\s+(?:([CMFST])\s+)?\?(?:\s+([^?\s][^?]*?))?(?=\s*\?|\s*$)")
    for pg in pages(text):
        for ln in pg.split("\n"):
            s = ln.rstrip()
            if not s.strip() or re.search(HDR13 + r"|Suite Occupancy Snapshot|^\s+Unit 1\s+Unit 2|^\s*Suite\s+Unit Source|M = Male|F = Female|P = Prospect|^\s+Unit\s+Source\s+Tenant", s): continue
            if re.match(r"^\s*Summary for All Units", s): summ = True; continue
            if summ: continue
            if not s.startswith(" "): _, prop = _bld13(s); continue
            for sm in slot.finditer(s):
                nm = (sm.group(2) or "").strip()
                p.rows.append({"property": prop, "source": sm.group(1), "resident": nm or None, "status": "occupied" if nm else "vacant"})
    occ = sum(1 for r in p.rows if r["status"] == "occupied")
    p.parsed = {"rows": len(p.rows), "units": len(p.rows), "occupied": occ, "vacant": len(p.rows) - occ, "summary_section": summ}
    p.check("every slot has a property", 0, sum(1 for r in p.rows if not r["property"]))
    p.notes.append("a grid cell that wraps across two lines is not counted (2 on this print: one in 500, one in 600)")
    p.notes.append("grid shows no unit numbers; counted by slot. PropertyBoss failed to load the nested summary (a312_ii), so only the last property's summary printed; not used.")
    return p
DETECT2.append(("A312", r"Suite Occupancy Snapshot", parse_a312))

def parse_a420(text):
    p = Parsed("scheduled_charges_compare", "A420", "Scheduled Charges Comparison"); B.header_dates(text, p)
    m = re.search(r"For (January|February|March|April|May|June|July|August|September|October|November|December)", text[:3000]); month = m.group(1) if m else None
    p.as_of = _printed13(text) or p.as_of; p.period_start = p.period_end = None
    names = re.findall(r"^\s{60,}(\S[\w./ -]*?)\s{2,}(" + M13 + r")\s+(" + M13 + r")\s+(" + M13 + r")\s*$", text.split("Totals")[-1], re.M) if "Totals" in text else []
    tnames = sorted({n[0] for n in names} | {"Rent Due", "Pet Fee", "MTM Charge"}, key=len, reverse=True)
    trx = "(" + "|".join(re.escape(x) for x in tnames) + ")"
    cols = None; cur = None; tot = None; sub_ok = sub_n = 0; nrows = None; in_tot = False
    def mv(x): return 0.0 if x == "--" else money(x)
    for pg in pages(text):
        cols = None
        for ln in pg.split("\n"):
            s = ln.rstrip()
            mm = re.search(r"\((\d+) rows\)", s)
            if mm: nrows = int(mm.group(1)); continue
            if re.match(r"^\s+Unit\s+Lease\s+Lease", s) or re.search(r"Based on Contractual", s): continue
            if re.search(r"Start Date\s+End Date\s+Bill To", s): cols = {"bill": s.index("Bill To"), "prim": s.index("Primary Tenant"), "agr": s.index("Agreement"), "trans": s.index("Transaction Name")}; continue
            mt = re.match(r"^\s+Totals\s+(" + M13 + r")\s+(" + M13 + r")\s+(" + M13 + r")\s*$", s)
            if mt: tot = [mv(x) for x in mt.groups()]; in_tot = True; continue
            if in_tot or not s.strip() or re.search(HDR13 + r"|Scheduled Charges Comparison|For (January|February|March|April|May|June|July|August|September|October|November|December)", s): continue
            am = re.search(r"(" + M13 + r")\s+(" + M13 + r")\s+(" + M13 + r")\s*$", s)
            if not am:
                if cur is not None and cols and len(s) > cols["prim"] and s[cols["prim"]:cols["agr"]].strip() and not s[:cols["bill"]].strip():
                    cur["primary"] = (cur["primary"] + " " + s[cols["prim"]:cols["agr"]].strip()).strip()
                continue
            vals = [mv(x) for x in am.groups()]; head = s[:am.start()]
            um = re.match(r"^(\S.*?)\s+(" + D13 + r")\s+(" + D13 + r")\s", head)
            tm = re.search(trx + r"\s*$", head)
            if um:
                ut = um.group(1).strip(); f = find_unit(ut)
                if not f and ut.startswith("Building 10-"): f = ("1000", re.match(r"Building 10-(\d{4})", ut).group(1), 0, 0)
                uk = (ukey(f[0], f[1]) if f and f[1] else (f[0] if f else None))
                prim = head[cols["prim"]:cols["agr"]].strip() if cols else None
                agr = head[cols["agr"]:cols["trans"]].strip() if cols else None
                if not (cur is not None and not cur.get("closed") and cur["unit_text"] == ut and cur["lease_start"] == pdate(um.group(2))):   # same unit repeated after a page break
                    cur = {"unit_key": uk, "unit_text": ut, "lease_start": pdate(um.group(2)), "lease_end": pdate(um.group(3)), "primary": prim or "", "agreement": agr or None, "lines": []}
            if tm and cur is not None:
                rec = {"unit_key": cur["unit_key"], "unit_text": cur["unit_text"], "lease_start": cur["lease_start"], "lease_end": cur["lease_end"], "agreement": cur["agreement"], "_cur": cur,
                       "transaction": tm.group(1), "prev_amount": vals[0], "cur_amount": vals[1], "variance": vals[2], "row_type": "charge"}
                p.rows.append(rec); cur["lines"].append(rec); continue
            if cur is not None and not head.strip():
                sub_n += 1; cur["closed"] = True
                ok_ = all(abs(round(sum(r[k] for r in cur["lines"]), 2) - v) < 0.011 for k, v in zip(("prev_amount", "cur_amount", "variance"), vals))
                sub_ok += 1 if ok_ else 0
                if not ok_: p.notes.append("subtotal mismatch " + str(cur["unit_key"]))
                continue
            p.notes.append("unparsed: " + s.strip()[:60])
    for r in p.rows:
        c_ = r.pop("_cur"); r["resident"] = c_["primary"] or None
    S = lambda k, f=None: round(sum(r[k] for r in p.rows if f is None or f(r)), 2)
    p.parsed = {"rows": len(p.rows), "units": len({(r["unit_key"], r["lease_start"]) for r in p.rows}), "month": month, "prev_total": S("prev_amount"), "cur_total": S("cur_amount"), "variance": S("variance"),
                "by_transaction": {t: S("cur_amount", lambda r, t=t: r["transaction"] == t) for t in sorted({r["transaction"] for r in p.rows})}}
    if tot:
        p.printed.update({"prev_total": tot[0], "cur_total": tot[1], "variance": tot[2]})
        for k, v in zip(("prev_total", "cur_total", "variance"), tot): p.check("report total " + k, v, p.parsed[k])
    for n in names:
        for k, x in zip(("prev_amount", "cur_amount", "variance"), n[1:]): p.check("%s %s" % (n[0], k), mv(x), S(k, lambda r, t=n[0]: r["transaction"] == t))
    p.check("unit subtotals that add up (%d)" % sub_n, sub_n, sub_ok)
    if nrows is not None: p.printed["rows"] = nrows; p.check("printed row count vs charge lines", nrows, len(p.rows))
    p.check("rows without a unit", 0, sum(1 for r in p.rows if not r["unit_key"]))
    dup = sorted({str(r["unit_key"]) for r in p.rows if sum(1 for x in p.rows if x["unit_key"] == r["unit_key"] and x["lease_start"] == r["lease_start"] and x["transaction"] == r["transaction"]) > 1})
    p.parsed["same_charge_twice"] = dup
    if dup: p.notes.append("same charge scheduled twice on one lease: " + ", ".join(dup))
    p.notes.append("Bill To names are not stored; amounts are contractual (scheduled), not posted")
    return p
DETECT2.append(("A420", r"Scheduled Charges Comparison", parse_a420))

