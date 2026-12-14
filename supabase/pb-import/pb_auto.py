"""Auto mode for import_pb.py: take every PropertyBoss export in a folder (PDF, CSV, Excel), work out what each one is,
parse it, and write idempotent SQL for pb_reports / pb_report_lines / pb_report_rows (plus the older pb_* tables for
ledgers, receipts, aging, recurring charges and deposits).

Privacy: phones, emails and SSN/card-like digit runs are masked in stored text and row data. Phones/emails from
lease listings go to a separate *_contacts.sql (resident_contacts, admin/manager only) that is applied on purpose.
Accounting reports are audience 'owner' (Brian only); unknown reports default to 'owner' too.
"""
import csv, datetime as dt, hashlib, json, os, re, subprocess, uuid

import pb_pdf, pb_pdf2
import pb_pdf3  # noqa: F401  batches 15/16 parsers (registers into pb_pdf2.DETECT2)

SC = "stone-creek"
OTHER_CODES = {"Sugarmill": "sugarmill", "606 Cold Water Creek": "606-cold-water-creek", "Frank Pichon": "frank-pichon", "Sawmill Rd": "sawmill-rd"}

KIND_BY_CODE = {"A410": "rent_roll", "A411": "rent_roll_recurring", "A158": "lease_listing", "A140": "expirations", "A310": "occupancy",
                "A135": "vacancy", "A450": "community_status", "A578": "open_items", "B320": "receipts_by_charge", "B525": "deposit_batches"}
# Dec 13 batch: owner-only because they are accounting / money-movement history (staff see balances through the aging and rent-roll reports)
OWNER_KINDS_NEW = {"deposit_transactions", "collections_activity", "activity_consolidation", "autopost_log", "deposit_activity",
                   # batches 2-6: bank-side money movement (EFT drafts, deposit batches and processor deposit summaries) stays owner-only until Brian decides
                   "eft_drafts", "deposit_summary", "deposit_summary_paylease", "deposit_summary_propay",
                   # batch 10: owner financials (income/expense, revenue, P&L)
                   "income_expense_12mo", "community_revenue", "pl_detail",
                   # batch 11: owner financials (P&L summary, PM P/L statement, P&L by property)
                   "pl_summary", "pl_by_property",
                   # batch 14 (Dec 14): owner-only copies loaded with --owner-copy
                   "rent_roll_owner", "receipts_by_charge_owner",
                   # batches 15/16 (Dec 14): accounting / GL / collections recap, and birthday lists (full birth dates + addresses)
                   "subsidy_activity", "collections_recap", "recap_journal", "check_register", "gl_detail", "birthdays",
                   # batch 17 (Dec 14): PB 2026 income statement, EFT reconciliation, owner copies of B525 deposit batches
                   "income_statement_pb", "eft_reconciliation", "deposit_batches_owner"}
OWNER_KINDS = OWNER_KINDS_NEW | {"gl", "trial_balance", "bills", "vendors", "checks", "bank_deposits", "income_statement", "budget", "balance_sheet",
               "cash_flow", "owner_statement", "journal", "unknown"}
TRANSACTIONAL = {"ledger", "receipts", "gl", "journal", "checks", "bank_deposits", "bills", "deposit_batches", "moves", "notices"}
LEGACY = {"ledger", "receipts", "aging", "recurring", "deposits", "directory", "settings"}

# order matters: specific before general; accounting words before tenant words that overlap
NAME_RULES = [
    (r"trial\s*balance", "trial_balance"), (r"general\s*ledger|\bg/?l\b|gl detail|gl summary", "gl"), (r"journal", "journal"),
    (r"accounts?\s*payable|\bbills?\b|\ba/?p\b|invoice|payables", "bills"), (r"vendor", "vendors"),
    (r"check\s*register|checks?\s*written|disbursement|check\s*list", "checks"),
    (r"bank\s*(deposit|rec|statement|register)|reconcil", "bank_deposits"),
    (r"income\s*statement|profit|p\s*&\s*l|operating\s*statement|statement of operations", "income_statement"),
    (r"budget", "budget"), (r"balance\s*sheet", "balance_sheet"), (r"cash\s*flow", "cash_flow"),
    (r"owner\s*(statement|report|distribution)", "owner_statement"),
    (r"rent\s*roll.*(repeat|recur|reoccur)|(repeat|recur|reoccur).*rent\s*roll", "rent_roll_recurring"),
    (r"rent\s*roll", "rent_roll"),
    (r"tenant\s*ledger|resident\s*ledger|resident\s*(history|statement)|tenant\s*statement|transaction\s*history|\bledger", "ledger"),
    (r"deposit\s*summary|receipts?\s*by\s*charge", "receipts_by_charge"),
    (r"transactions?\s*for\s*deposit|deposit\s*(list|register|batch)", "deposit_batches"),
    (r"receipt|payments?\s*received|payment\s*(list|register)", "receipts"),
    (r"aged|aging|delinquen", "aging"), (r"open\s*items|accounts?\s*receivable|\ba/?r\b", "open_items"),
    (r"(repeat|recur|reoccur)\w*\s*charge", "recurring"),
    (r"security\s*deposit|deposits?\s*held|pet\s*deposit", "deposits"),
    (r"move[-\s]*(in|out)|moves", "moves"), (r"notice|renewal", "notices"),
    (r"late\s*fee|fee\s*setting|settings", "settings"), (r"lease\s*history|prior\s*leases?", "lease_history"),
    (r"expir", "expirations"), (r"vacan", "vacancy"), (r"occupan", "occupancy"), (r"community\s*status", "community_status"),
    (r"directory|contact|phone", "directory"), (r"lease\s*listing|unit.*tenant.*info|tenant\s*info", "lease_listing"),
]

def kind_from_text(s):
    s = (s or "").lower()
    for rx, k in NAME_RULES:
        if re.search(rx, s): return k
    return None

def audience(kind):
    return "owner" if kind in OWNER_KINDS or (kind or "").endswith("_owner") else "staff"

# raw text of these is never stored: it carries comments, employers, birthdays, license and partial SSN fields (the parsed rows keep names, units and amounts only)
NO_RAW_LINES = {"A490", "A491", "A492", "A111", "P110"}   # P110 (batch 15): prospect addresses/phones/emails
CODE_FROM_NAME = re.compile(r"^([A-Z]\d{3})_")

# ---------- masking (mirrors public.looks_sensitive plus phones and emails) ----------
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PHONES = [re.compile(r"\(\d{3}\)\s*\d{3}-\d{4}"), re.compile(r"(?<!\d)\d{3}[-. ]\d{3}[-. ]\d{4}(?!\d)"), re.compile(r"(?<!\d)\d{10,12}(?!\d)"),
          re.compile(r"(?<![\w/$.,-])\d{3}-\d{4}(?![\w-])"), re.compile(r"\(\d{3}\)")]
SENS = [re.compile(r"(?<!\d)\d{3}[- ]\d{2}[- ]\d{4}(?!\d)"), re.compile(r"[*xX•]{3}[- ][*xX•]{2}[- ]\d{4}"), re.compile(r"(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}(?!\d)"),
        re.compile(r"(?<!\d)\d{4}[ -]\d{6}[ -]\d{5}(?!\d)"), re.compile(r"(?<!\d)\d{13,19}(?!\d)"), re.compile(r"(?<!\d)\d{9}(?!\d)")]

def mask(s):
    if s is None: return None
    s = EMAIL.sub("[email]", str(s))
    for rx in SENS: s = rx.sub("[masked]", s)
    for rx in PHONES: s = rx.sub("[phone]", s)
    return s

def mask_obj(o):
    if isinstance(o, dict): return {k: mask_obj(v) for k, v in o.items() if k not in ("phones", "emails", "x")}
    if isinstance(o, list): return [mask_obj(v) for v in o]
    if isinstance(o, str): return mask(o)
    if isinstance(o, (dt.date, dt.datetime)): return o.isoformat()
    return o

# ---------- SQL helpers ----------
def q(v):
    if v is None: return "null"
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, (int, float)): return repr(round(float(v), 2)) if isinstance(v, float) else str(v)
    if isinstance(v, (dt.date, dt.datetime)): return "'%s'" % v.isoformat()
    return "'" + str(v).replace("'", "''") + "'"

def qd(v): return "null::date" if not v else "'%s'::date" % (v.isoformat() if hasattr(v, "isoformat") else v)
def qj(o): return q(json.dumps(o, default=str, sort_keys=True)) + "::jsonb"
def hsh(*p): return hashlib.sha1("|".join("" if x is None else str(x) for x in p).encode()).hexdigest()

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()

def date_in_name(name):
    m = re.search(r"(20\d\d)-(\d\d)-(\d\d)", name)
    if m: return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.search(r"(\d{1,2})[-_.](\d{1,2})[-_.](20\d\d)", name)
    if m:
        try: return dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
        except ValueError: return None
    return None

# ---------- reading ----------
def pdf_text(path):
    return subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True, text=True, check=True).stdout

def table_rows(path):
    import import_pb
    return import_pb.read_rows(path)

def rows_to_text(rows):
    return "\n".join("   ".join("" if c is None else str(c) for c in r) for r in rows)

# ---------- per-row normalisation for pb_report_rows ----------
RES_KEYS = ("primary_resident", "resident", "prospect_name", "tenant", "name", "primary")
DATE_KEYS = ("txn_date", "date", "received_date", "date_opened", "lease_end", "move_date", "lease_start", "changed", "paid_date")
AMT_KEYS = ("amount", "amount_due", "total", "lease_rent", "applied_as_of", "balance", "debit", "credit", "balance_due", "ending_balance", "unpaid", "total_charges")

def norm_row(kind, r):
    d = dict(r)
    res = None
    for k in RES_KEYS:
        if d.get(k): res = d[k]; break
    if res is None and isinstance(d.get("res"), list) and d["res"]: res = d["res"][0].get("name")
    if isinstance(d.get("res"), list):
        d["residents"] = [{"name": x.get("name"), "phones": len(x.get("phones", [])), "emails": len(x.get("emails", []))} for x in d.pop("res")]
    td = None
    for k in DATE_KEYS:
        if d.get(k): td = d[k]; break
    amt = None
    for k in AMT_KEYS:
        if isinstance(d.get(k), (int, float)): amt = d[k]; break
    uk = d.get("unit_key")
    return {"unit_key": uk, "unit_text": d.get("unit_text"), "resident": res, "txn_date": td, "amount": amt, "data": mask_obj(d)}

# ---------- one file ----------
class Report:
    pass

def analyse(path, hint=None, prop=SC):
    """Return a Report with everything needed for SQL and the --check summary."""
    R = Report(); R.path = path; R.file_name = os.path.basename(path); R.sha = sha256(path)
    R.id = str(uuid.uuid5(uuid.NAMESPACE_URL, "stonecreek/pb/" + R.sha)); R.property = prop
    R.code = None; R.kind = None; R.title = None; R.parser = None; R.status = "raw"; R.rows = []; R.legacy = None
    R.as_of = R.period_start = R.period_end = R.printed_on = None; R.printed = {}; R.parsed = {}; R.checks = []; R.notes = []
    R.contacts = []; R.pages = None
    ext = os.path.splitext(path)[1].lower()
    hint = hint or {}
    try:
        if ext == ".pdf":
            text = pdf_text(path); R.pages = text.count("\f") + (1 if text.strip() else 0)
        elif ext in (".csv", ".xlsx", ".xlsm", ".xls", ".txt"):
            if ext == ".txt": text = open(path, encoding="utf-8", errors="replace").read(); trows = None
            else: trows = table_rows(path); text = rows_to_text(trows)
        else:
            R.status = "failed"; R.notes.append("unsupported file type " + ext); R.kind = "unknown"; R.lines = []; return R
    except Exception as e:  # noqa
        R.status = "failed"; R.notes.append("could not read: %s" % e.__class__.__name__); R.kind = "unknown"; R.lines = []; return R
    head = "\n".join(text.split("\n")[:15])
    cn = CODE_FROM_NAME.match(R.file_name)
    m = re.search(r"\b([ABCW]\d{3})\b", head); R.code = (cn.group(1) if cn else None) or (hint.get("code") or None) or (m.group(1) if m else None)
    R.title = next((l.strip() for l in text.split("\n")[:12] if re.search(r"Report|Listing|Roll|Summary|Occupancy|Ledger|Register|Statement|Balance|Budget|Aging|Receivable|Payable", l)), None)
    if R.title and re.match(r"Late Payment Report\s{2,}A190\s*$", R.title): R.title = "Late Payment Report"   # batch 12: keep older titles unchanged
    if R.title and R.code in TITLE_FIRST_CELL: R.title = re.split(r"\s{2,}", R.title)[0]   # batches 15/16: drop "Page 1 of 1" / code from the title
    if not R.title and R.code in TITLE_FIRST_CELL: R.title = hint.get("title") or None
    code, fn = pb_pdf.detect_pdf(text, R.code)
    if code: R.code = code
    k = KIND_BY_CODE.get(R.code) if fn else None
    if not k: k = kind_from_text(" ".join(x for x in (hint.get("title"), R.title, R.file_name.replace("-", " ").replace("_", " ")) if x))
    R.kind = k or "unknown"
    if R.code == "A496": R.kind = "birthdays"; R.notes.append("birthday list with full birth dates and addresses: owner-only, kept as a file/text only")
    if R.code in ("O270", "O273"): R.kind = "owner_statement"; R.notes.append("headings only (no owners set up in PropertyBoss): kept as a file/text only, not shown as data")
    # parse
    if fn:
        try:
            p = pb_pdf2.call_parser(fn, text, path); R.parser = fn.__module__ + "." + fn.__name__; R.status = "parsed"
            if fn.__module__ in ("pb_pdf2", "pb_pdf3") and p.kind: R.kind = p.kind
            if R.code == "A410" and re.search(r"future", R.file_name + " " + (hint.get("title") or ""), re.I): R.kind = "rent_roll_future"
            if R.code == "A530": R.kind = "collections_activity"
            R.as_of = p.as_of; R.period_start = p.period_start; R.period_end = p.period_end
            if not R.title and R.code in TITLE_FIRST_CELL: R.title = p.title
            if R.code == "A155" and "_v2_" in R.file_name:   # batch 17: second A155 print lists a different set of leases; kept beside v1, not instead of it
                R.kind = "unit_rent_changes_alt"; R.notes.append("second print (13:25) of the same criteria lists 229 leases vs 250 in v1 (3,518 lines in common); shown on its own tab")
            R.printed_on = getattr(p, "printed_on", None)
            R.printed = p.printed; R.parsed = p.parsed; R.checks = [list(c) for c in p.checks]; R.notes += p.notes
            rows = p.rows
            if R.kind == "lease_listing":
                for r in rows:
                    for i, x in enumerate(r.get("res", [])):
                        R.contacts.append({"unit_key": r.get("unit_key"), "name": x["name"], "role": "primary" if i == 0 else "co_tenant",
                                           "phones": [ph["value"] for ph in x.get("phones", [])], "emails": x.get("emails", [])})
            R.rows = [dict(norm_row(R.kind, r), kind=R.kind) for r in rows]
            for r in p.extra.get("recurring", []) if isinstance(p.extra.get("recurring"), list) else []:
                R.rows.append(dict(norm_row("recurring", r), kind="recurring"))
        except Exception as e:  # noqa
            R.status = "failed"; R.notes.append("parser error: %s: %s" % (e.__class__.__name__, str(e)[:200]))
    elif ext in (".csv", ".xlsx", ".xlsm", ".xls") and trows:
        import import_pb
        if R.kind in LEGACY:
            try:
                hi = import_pb.find_header(trows, R.kind); mp = import_pb.map_cols(trows[hi], R.kind)
                miss = [f for f in import_pb.REQUIRED.get(R.kind, []) if mp.get(f) is None]
                if not miss:
                    class A: pass
                    a = A(); a.property = prop; a.period_start = None; a.period_end = None
                    a.as_of = ((pb_pdf.pdate(hint["as_of"]) if hint.get("as_of") else None) or date_in_name(R.file_name) or dt.date.today()).isoformat()
                    data = import_pb.build(R.kind, trows, hi, mp, a)
                    R.legacy = (trows, hi, mp, a, data); R.parser = "import_pb." + R.kind; R.status = "parsed"
                    R.as_of = dt.date.fromisoformat(a.as_of)
                    R.parsed = {"rows": len(data)}
                    for kk in ("amount", "total"):
                        if data and kk in data[0]: R.parsed["sum_" + kk] = round(sum(x[kk] for x in data), 2)
            except Exception as e:  # noqa
                R.notes.append("legacy mapping failed: %s" % e.__class__.__name__)
        if R.status != "parsed":
            hi = next((i for i, r in enumerate(trows[:40]) if sum(1 for c in r if isinstance(c, str) and c.strip() and not re.match(r"^[\d$,.()-]+$", c.strip())) >= 3), None)
            if hi is not None:
                hdr = [re.sub(r"\s+", " ", str(c or "")).strip() or "col%d" % j for j, c in enumerate(trows[hi])]
                for r in trows[hi + 1:]:
                    if not any(c not in (None, "") for c in r): continue
                    d = {hdr[j]: (c.isoformat() if hasattr(c, "isoformat") else c) for j, c in enumerate(r) if j < len(hdr) and c not in (None, "")}
                    lk = {re.sub(r"[^a-z]", "", k.lower()): v for k, v in d.items()}
                    row = {"unit_text": lk.get("unit") or lk.get("unitnumber") or lk.get("unitsleases"), "data": d}
                    row["unit_key"] = import_pb.unit_key(row["unit_text"]) if row["unit_text"] else None
                    td = next((import_pb.pdate(lk[x]) for x in ("date", "txndate", "transactiondate", "postdate", "checkdate", "duedate", "invoicedate") if lk.get(x)), None)
                    amt = next((import_pb.money(lk[x]) for x in ("amount", "total", "net", "balance", "debit", "credit", "actual") if lk.get(x) not in (None, "")), None)
                    R.rows.append({"kind": R.kind, "unit_key": row["unit_key"], "unit_text": row["unit_text"], "resident": lk.get("name") or lk.get("resident") or lk.get("tenant"),
                                   "txn_date": td, "amount": amt, "data": mask_obj(d)})
                R.parser = "generic_table"; R.status = "parsed" if R.rows else "raw"
                R.parsed = {"rows": len(R.rows), "amount": round(sum(r["amount"] or 0 for r in R.rows), 2)}
    if not R.as_of:
        R.as_of = (pb_pdf.pdate(hint["as_of"]) if hint.get("as_of") else None) or R.period_end or date_in_name(R.file_name)
    if not R.as_of:
        m = re.search(r"As of (\d{1,2}/\d{1,2}/\d{4})", text); R.as_of = pb_pdf.pdate(m.group(1)) if m else None
    R.audience = audience(R.kind)
    R.lines = []
    page = 1
    if R.code in NO_RAW_LINES:
        R.notes.append("raw text not stored for %s (free-text comments / personal fields); parsed rows only" % R.code); return R
    for i, ln in enumerate(text.split("\n")):
        if "\f" in ln: page += ln.count("\f"); ln = ln.replace("\f", "")
        ln = mask(ln.rstrip())
        if ln.strip(): R.lines.append((i + 1, page, ln))
    return R

# ---------- SQL for one report ----------
def unit_sql(alias="v"):
    other = " ".join("when %s.unit_key = %s then (select u.id from public.units u join public.properties pp on pp.id = u.property_id where pp.code = %s order by u.unit_number limit 1)"
                     % (alias, q(k), q(c)) for k, c in OTHER_CODES.items())
    return "case %s else public.match_unit((select id from public.properties where code = %s), %s.unit_key) end" % (other, q(SC), alias)

def report_sql(R, chunk_rows=500, chunk_lines=1500):
    out = []
    cols = "id, property_id, code, kind, title, file_name, sha256, as_of, period_start, period_end, printed_on, audience, parser, status, row_count, pages, printed, parsed, checks, notes"
    vals = ", ".join([q(R.id), "(select id from public.properties where code = %s)" % q(R.property), q(R.code), q(R.kind), q(mask(R.title)), q(mask(R.file_name)), q(R.sha),
                      qd(R.as_of), qd(R.period_start), qd(R.period_end), qd(R.printed_on), q(R.audience), q(R.parser), q(R.status),
                      str(len(R.legacy[4]) if R.legacy else len(R.rows)), str(R.pages or 0) if R.pages else "null", qj(mask_obj(R.printed)), qj(mask_obj(R.parsed)),
                      qj(mask_obj(R.checks)), qj(mask_obj(R.notes[:50]))])
    s = ("insert into public.pb_reports (%s) values (%s)\non conflict (sha256) do update set code = excluded.code, kind = excluded.kind, title = excluded.title, "
         "as_of = excluded.as_of, period_start = excluded.period_start, period_end = excluded.period_end, printed_on = excluded.printed_on, audience = excluded.audience, "
         "parser = excluded.parser, status = excluded.status, row_count = excluded.row_count, pages = excluded.pages, printed = excluded.printed, parsed = excluded.parsed, "
         "checks = excluded.checks, notes = excluded.notes, loaded_at = now();\n" % (cols, vals))
    if R.audience == "staff":
        s += ("insert into public.data_sources (id, name, report_code, as_of, period_start, period_end, row_count, property_id) values (%s, %s, %s, %s, %s, %s, %d, "
              "(select id from public.properties where code = %s)) on conflict (id) do update set row_count = excluded.row_count, loaded_at = now();\n"
              % (q(R.id), q("PropertyBoss %s %s (%s)" % (R.code or "", R.kind, mask(R.file_name))), q(R.code or R.kind.upper()), qd(R.as_of), qd(R.period_start), qd(R.period_end),
                 len(R.rows), q(R.property)))
    out.append(s)
    for i in range(0, len(R.lines), chunk_lines):
        part = R.lines[i:i + chunk_lines]
        out.append("insert into public.pb_report_lines (report_id, line_no, page, text) values\n" +
                   ",\n".join("(%s, %d, %d, %s)" % (q(R.id), n, pg, q(t)) for n, pg, t in part) + "\non conflict (report_id, line_no) do update set text = excluded.text, page = excluded.page;\n")
    seen = {}; rows = []
    for n, r in enumerate(R.rows):
        if r["kind"] in TRANSACTIONAL:
            key = (r["kind"], R.property, r["unit_key"], r["txn_date"], r["amount"], json.dumps(r["data"], sort_keys=True, default=str))
            seen[key] = seen.get(key, 0) + 1; rh = hsh(*key, seen[key])
        else:
            rh = hsh(R.sha, r["kind"], n)
        rows.append((n, r, rh))
    for i in range(0, len(rows), chunk_rows):
        part = rows[i:i + chunk_rows]
        vals = ",\n".join("(%d, %s, %s, %s, %s, %s, %s::numeric, %s, %s)" % (n, q(r["kind"]), q(r["unit_key"]), q(mask(r["unit_text"])), q(mask(r["resident"])),
                                                                             qd(r["txn_date"]), q(r["amount"]), qj(r["data"]), q(rh)) for n, r, rh in part)
        conflict = ("do nothing" if part[0][1]["kind"] in TRANSACTIONAL else
                    "do update set row_no = excluded.row_no, kind = excluded.kind, unit_id = excluded.unit_id, lease_id = excluded.lease_id, unit_key = excluded.unit_key, "
                    "unit_text = excluded.unit_text, resident = excluded.resident, txn_date = excluded.txn_date, amount = excluded.amount, data = excluded.data")
        out.append("with v (row_no, kind, unit_key, unit_text, resident, txn_date, amount, data, row_hash) as (values\n%s),\n"
                   "m as (select v.*, %s uid from v)\n"
                   "insert into public.pb_report_rows (report_id, row_no, kind, property_id, unit_id, lease_id, unit_key, unit_text, resident, txn_date, amount, data, row_hash)\n"
                   "select %s, m.row_no, m.kind, coalesce((select u.property_id from public.units u where u.id = m.uid), (select id from public.properties where code = %s)), m.uid,\n"
                   "  (select l.id from public.leases l where l.unit_id = m.uid and l.is_current limit 1), m.unit_key, m.unit_text, m.resident, m.txn_date, m.amount, m.data, m.row_hash from m\n"
                   "on conflict (row_hash) %s;\n" % (vals, unit_sql("v"), q(R.id), q(R.property), conflict))
    if not any(r[1]["kind"] in TRANSACTIONAL for r in rows):
        out.append("delete from public.pb_report_rows where report_id = %s and row_no >= %d;\n" % (q(R.id), len(rows)))
    return out

def contacts_sql(R):
    """Optional: add phones/emails from a lease listing to resident_contacts (admin/manager only). Never runs by itself."""
    import import_pb
    class A: pass
    a = A(); a.property = R.property; a.as_of = R.as_of.isoformat() if R.as_of else None
    rows = [{"unit_key": c["unit_key"], "name": c["name"], "role": c["role"], "phones": c["phones"], "emails": c["emails"]} for c in R.contacts if c["unit_key"]]
    return import_pb.directory_sql(rows, R.id, a)

def read_index(path):
    hints = {}
    if not path or not os.path.exists(path): return hints
    with open(path, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            lk = {re.sub(r"[^a-z]", "", (k or "").lower()): (v or "").strip() for k, v in row.items()}
            fn = next((lk[k] for k in ("file", "filename", "path", "filepath", "name") if lk.get(k)), None)
            if not fn: continue
            hints[os.path.basename(fn)] = {"code": next((lk[k] for k in ("code", "reportcode", "reportid") if lk.get(k)), None),
                                           "title": next((lk[k] for k in ("report", "reportname", "title", "description") if lk.get(k)), None),
                                           "as_of": next((lk[k] for k in ("asof", "date", "reportdate", "periodend") if lk.get(k)), None)}
    return hints

def files_in(target):
    if os.path.isdir(target):
        out = []
        for root, _, fs in os.walk(target):
            for f in fs:
                if f.lower() == "index.csv" or f.startswith("."): continue
                if os.path.splitext(f)[1].lower() in (".pdf", ".csv", ".xlsx", ".xlsm", ".xls"): out.append(os.path.join(root, f))
        return sorted(out)
    return [target]

def cross_checks(reps):
    """Reports from the same day must agree with each other; each tie is added to the report that is checked against the other."""
    by = {}
    for R in reps:
        if R.status == "parsed" and R.as_of: by.setdefault(R.kind, []).append(R)
    def one(kind): return (by.get(kind) or [None])[0]
    def tie(R, label, other, a, b):
        if R is None or other is None or a is None or b is None: return
        ok = abs(float(a) - float(b)) <= 0.011
        R.checks.append([label % other.code, ok, b, a])
    a510, a574, a530, a180, a410, a412, a411, a152 = (one("delinquents_prepaids"), one("open_transactions"), one("collections_activity"), one("aging_items"),
                                                       one("rent_roll"), one("rent_roll_charges"), one("rent_roll_recurring"), one("lease_account_status"))
    if a510:
        g, pp, net = a510.parsed.get("gross_due"), a510.parsed.get("prepaid"), a510.parsed.get("total")
        for X in (a574,):
            if X: tie(X, "open charges = %s gross due", a510, X.parsed.get("open_charge"), g); tie(X, "open payments = %s prepaid", a510, X.parsed.get("open_payment"), pp); tie(X, "net open = %s net balance", a510, X.parsed.get("net_open"), net)
        if a530: tie(a530, "balance due total = %s gross due", a510, a530.parsed.get("balance_due"), g); tie(a530, "prepaid total = %s prepaid", a510, a530.parsed.get("prepaid"), pp)
        if a180: tie(a180, "unpaid total = %s gross due", a510, a180.parsed.get("unpaid"), g)
    a512 = one("delinquency_by_transaction")
    if a512 and a510:
        tie(a512, "total = %s gross due", a510, a512.parsed.get("total"), a510.parsed.get("gross_due"))
    if a512 and a180: tie(a512, "total = %s unpaid", a180, a512.parsed.get("total"), a180.parsed.get("unpaid"))
    if a410:
        if a152: tie(a152, "ending balances = %s balance", a410, a152.parsed.get("ending_balance"), a410.parsed.get("balance"))
        if a412: tie(a412, "balance = %s balance", a410, a412.parsed.get("balance"), a410.parsed.get("balance")); tie(a412, "market rent = %s market rent", a410, a412.parsed.get("market_rent"), a410.parsed.get("market_rent"))
        if a411: tie(a411, "market rent = %s market rent", a410, a411.parsed.get("market_rent"), a410.parsed.get("market_rent")); tie(a411, "lease rent = %s lease rent", a410, a411.parsed.get("lease_rent"), a410.parsed.get("lease_rent"))

RAW_DEDUPE = {"A496", "O270", "O273"}
TITLE_FIRST_CELL = {"L304", "E101", "A440", "A535", "A540", "A541", "A576", "L311", "L380", "L390", "P110", "P120", "P130", "A155", "A165", "A496", "O270", "O273"}
BLANK_PRINT_CODES = {"B310", "B311", "B320"}   # deposit-family reports that B310 detail can contradict (B312 ProPay is separate)
def blank_prints(reps):
    """A header-only print for a period in which a loaded B310 shows deposits is an incomplete print: keep the file, do not let it become 'latest'."""
    b310 = [R for R in reps if R.code == "B310" and R.status == "parsed" and R.rows]
    for R in reps:
        if "DATES-WRONG" in (R.file_name or ""):
            R.status = "raw"; R.notes.append("ignored: PropertyBoss From date was not set (report starts 12/13/2026); kept as a file only, not used on any page")
            continue
        if "Brian-SelectAll-Print" in (R.path or "") and R.status in ("parsed", "raw"):
            R.status = "raw"; R.notes.append("ignored: blank Select-All print run on PropertyBoss defaults (batch 7); the full-range reports from batch 4 are used instead")
            continue
        if R.code == "B330" and R.status == "parsed" and not R.rows and not R.parsed.get("deposit"):
            R.status = "raw"; R.notes.append("kept as a file only: no deposit was picked, headings only"); continue
        if R.code not in BLANK_PRINT_CODES or R.status != "parsed" or R.rows or not (R.period_start and R.period_end): continue
        best = None
        for X in b310:
            dc = lambda r: str((r.get("data") or {}).get("date_closed") or r.get("txn_date") or "")[:10]
            hit = [r for r in X.rows if dc(r) and R.period_start.isoformat() <= dc(r) <= R.period_end.isoformat()]
            ndep = len({(r.get("data") or {}).get("deposit_number") for r in hit})
            if hit and (best is None or ndep > best[1]): best = (X, ndep, round(sum(r.get("amount") or 0 for r in hit), 2))
        if best:
            R.status = "raw"
            R.notes.append("header-only print: %s %s lists %d deposits ($%.2f) closed %s to %s, so this print is incomplete; kept as a file only" %
                           (best[0].code, best[0].file_name, best[1], best[2], R.period_start.isoformat(), R.period_end.isoformat()))

def owner_copy_of(R):
    """--owner-copy (batch 14): load a report as an owner-only copy under '<kind>_owner' so the staff pages that read '<kind>' do not change."""
    if R.status != "parsed" or not R.kind: return
    if R.legacy: raise SystemExit("--owner-copy does not support table (CSV) imports that write ledger tables: %s" % R.file_name)
    if not R.kind.endswith("_owner") and R.kind not in OWNER_KINDS: R.kind = R.kind + "_owner"
    for r in R.rows: r["kind"] = R.kind
    R.audience = "owner"; R.contacts = []
    R.notes.append("owner-only copy (--owner-copy): kind %s, audience owner" % R.kind)

def run(target, out_dir, check, prop=SC, index=None, owner_copy=False):
    idx = read_index(index or (os.path.join(target, "index.csv") if os.path.isdir(target) else None))
    reps = []; summary = []
    for f in files_in(target):
        reps.append(analyse(f, idx.get(os.path.basename(f)), prop))
    cross_checks(reps)
    blank_prints(reps)
    if owner_copy:
        for R in reps: owner_copy_of(R)
    for R in reps:
        bad = sum(1 for c in R.checks if not c[1]); ok = sum(1 for c in R.checks if c[1])
        summary.append({"file": R.file_name, "code": R.code, "kind": R.kind, "audience": R.audience, "status": R.status, "parser": R.parser,
                        "as_of": R.as_of.isoformat() if R.as_of else None, "rows": len(R.legacy[4]) if R.legacy else len(R.rows), "lines": len(R.lines), "checks_ok": ok, "checks_bad": bad,
                        "no_unit_key": sum(1 for r in R.rows if not r.get("unit_key")), "contacts": len(R.contacts),
                        "checks": [[c[0], bool(c[1]), c[2], c[3]] for c in R.checks], "notes": R.notes[:5], "sha256": R.sha})
    # same file twice (same hash), or the same report saved twice (same code, kind, date and identical parsed rows): keep one
    seen = set(); uniq = []; sig_seen = {}
    for R in reps:
        if R.sha in seen: continue
        sig = hsh(R.code, R.kind, R.as_of, json.dumps(R.parsed, sort_keys=True, default=str), json.dumps(sorted(json.dumps(r["data"], sort_keys=True, default=str) for r in R.rows))) if R.rows else (hsh(R.code, R.kind, R.as_of, "empty", json.dumps(R.parsed, sort_keys=True, default=str), json.dumps(getattr(R, "checks", None), sort_keys=True, default=str)) if R.status == "parsed" and R.code in ("A241", "A260", "A421") else None)   # batch 13: identical empty prints
        if not sig and R.status == "raw" and R.code in RAW_DEDUPE:   # batches 15/16: identical text-only prints (print time / list title aside)
            body = [t for _, _, t in R.lines if not re.search(r"\d{1,2}/\d{1,2}/\d{4} \d{1,2}:\d{2}|Birthday List", t)]
            sig = hsh(R.code, R.kind, "rawtext", R.file_name.split("_")[1] if R.code != "A496" else "", json.dumps(body))
        if sig and sig in sig_seen:
            for sm in summary:
                if sm["sha256"] == R.sha: sm["duplicate_of"] = sig_seen[sig]
            continue
        if sig: sig_seen[sig] = R.file_name
        seen.add(R.sha); uniq.append(R)
    if not check:
        os.makedirs(out_dir, exist_ok=True)
        for i, R in enumerate(uniq):
            base = "%03d_%s_%s" % (i + 1, (R.code or R.kind), re.sub(r"[^A-Za-z0-9]+", "-", os.path.splitext(R.file_name)[0])[:50])
            for j, c in enumerate(report_sql(R)):
                open(os.path.join(out_dir, "%s_%02d.sql" % (base, j + 1)), "w", encoding="utf-8").write(c)
            if R.legacy:
                import import_pb
                trows, hi, mp, a, data = R.legacy
                chunks = (import_pb.directory_sql(data, R.id, a) if R.kind == "directory" else import_pb.settings_sql(data, R.id, a) if R.kind == "settings"
                          else import_pb.table_sql(R.kind, data, R.id, a))
                for j, c in enumerate(chunks):
                    open(os.path.join(out_dir, "%s_legacy_%02d.sql" % (base, j + 1)), "w", encoding="utf-8").write(c)
            if R.contacts:
                os.makedirs(os.path.join(out_dir, "contacts"), exist_ok=True)
                for j, c in enumerate(contacts_sql(R)):
                    open(os.path.join(out_dir, "contacts", "%s_contacts_%02d.sql" % (base, j + 1)), "w", encoding="utf-8").write(c)
        json.dump(summary, open(os.path.join(out_dir, "manifest.json"), "w"), indent=1, default=str)
    return summary
