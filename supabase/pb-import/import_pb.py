#!/usr/bin/env python3
"""
Stone Creek: turn PropertyBoss report exports (CSV or Excel) into SQL for the Supabase tables.

Nothing here touches PropertyBoss or QuickBooks, and nothing connects to the database:
the script only READS the export and WRITES .sql files. Apply those with the Supabase SQL tool.
Re-running the same file is safe: every row has a hash and "on conflict do nothing".

  python3 import_pb.py KIND FILE --as-of 2026-12-14 [--period-start 2025-01-01 --period-end 2026-12-14]
                       [--property stone-creek] [--out ./out] [--check]

KIND   ledger | receipts | aging | recurring | deposits | directory | settings
--check  prints how headers were matched, row counts, totals and sample rows, and writes no SQL.

Expected columns (header names are matched loosely: case, spaces and punctuation ignored; extra columns are ignored;
title rows above the header are skipped). See README.md for the full list and aliases.
"""
import json, sys
import argparse, csv, datetime as dt, hashlib, os, re, sys, uuid

PROPERTY_DEFAULT = "stone-creek"

# ---------- header aliases (normalized: lowercase letters and digits only) ----------
UNIT = ["unit", "unitnumber", "unitno", "unitname", "units", "unitsleases", "unitleases", "unitid", "apt", "apartment", "address", "unitaddress"]
ALIASES = {
  "ledger": {
    "unit": UNIT, "lease_start": ["leasestart", "leasestarts", "leasestartdate", "leasefrom"],
    "date": ["date", "transactiondate", "txndate", "postdate", "postingdate", "posted", "datedue", "duedate"],
    "description": ["description", "transaction", "txnname", "transactionname", "memo", "comments", "note", "detail"],
    "code": ["chargecode", "code", "charge", "chargetype", "account", "accountname", "item", "chargename"],
    "type": ["type", "transactiontype", "txntype", "category"],
    "charge": ["charges", "chargeamount", "debit", "debits", "billed", "amountcharged"],
    "payment": ["payments", "paymentamount", "credit", "credits", "paid", "receipts", "amountpaid", "payment"],
    "amount": ["amount", "amt", "total", "transactionamount"],
    "balance": ["balance", "runningbalance", "balancedue", "endingbalance"],
  },
  "receipts": {
    "unit": UNIT, "date": ["date", "receiveddate", "receiptdate", "paymentdate", "depositdate", "datereceived", "closed", "dateclosed"],
    "method": ["method", "paymentmethod", "paymenttype", "type", "tender", "source"],
    "charge": ["charge", "chargeapplied", "appliedto", "chargename", "chargecode", "account", "txnname", "description"],
    "deposit": ["deposit", "depositnumber", "depositno", "batch", "depositid"],
    "amount": ["amount", "amt", "total", "paid", "payment", "paymentamount", "receipt", "receiptamount"],
  },
  "aging": {
    "unit": UNIT, "name": ["resident", "tenant", "name", "primaryresident", "residentname", "customer"],
    "current": ["current", "notdue", "notyetdue", "future"],
    "b30": ["030", "030days", "130", "130days", "0to30", "1to30", "30", "30days", "b30", "days030"],
    "b60": ["3160", "3160days", "31to60", "60", "60days", "b60", "days3160"],
    "b90": ["6190", "6190days", "61to90", "b90", "days6190"],
    "b90p": ["90", "90days", "90plus", "over90", "91", "91plus", "morethan90", "b90plus", "days90plus", "9100"],
    "total": ["total", "totaldue", "balance", "totalbalance", "amountdue"],
    "status": ["status", "residentstatus", "leasestatus"],
  },
  "recurring": {
    "unit": UNIT, "charge": ["charge", "chargename", "chargecode", "description", "item", "chargetype", "transaction", "txnname"],
    "amount": ["amount", "amt", "monthlyamount", "rate", "recurringamount"],
    "start": ["start", "startdate", "from", "begin", "effective", "effectivedate"], "end": ["end", "enddate", "to", "through", "thru"],
  },
  "deposits": {
    "unit": UNIT, "kind": ["kind", "type", "deposittype", "deposit", "chargename", "description", "account", "name"],
    "amount": ["amount", "amt", "held", "depositheld", "balance", "total", "depositsheld"],
  },
  "directory": {
    "unit": UNIT, "name": ["resident", "name", "residentname", "tenant", "tenantname", "occupant", "person", "primaryresident"],
    "role": ["role", "residenttype", "type", "relationship", "status", "occupanttype"],
    "phone": ["phone", "phonenumber", "homephone", "cell", "cellphone", "mobile", "workphone", "phone1", "telephone"],
    "phone2": ["phone2", "otherphone", "workphone", "alternatephone", "cellphone", "mobile"],
    "email": ["email", "emailaddress", "email1", "e-mail"],
  },
  "settings": {"key": ["setting", "key", "name", "item", "option"], "value": ["value", "settingvalue", "amount", "current"]},
}
REQUIRED = {"ledger": ["unit", "date"], "receipts": ["unit", "date", "amount"], "aging": ["unit", "total"], "recurring": ["unit", "charge", "amount"],
            "deposits": ["unit", "amount"], "directory": ["unit", "name"], "settings": ["key", "value"]}
MULTI = {"phone", "phone2", "email"}

def norm(s):
    return re.sub(r"[^a-z0-9]", "", str(s if s is not None else "").lower())

def money(v):
    if v is None: return None
    if isinstance(v, (int, float)): return round(float(v), 2)
    s = str(v).strip()
    if s in ("", "-", "--"): return None
    neg = s.startswith("(") and s.endswith(")") or s.startswith("-") or s.endswith("-") or s.upper().endswith("CR")
    s = re.sub(r"[^0-9.]", "", s)
    if s in ("", "."): return None
    x = round(float(s), 2)
    return -x if neg else x

def pdate(v):
    if v is None or v == "": return None
    if isinstance(v, dt.datetime): return v.date()
    if isinstance(v, dt.date): return v
    s = str(v).strip()
    for f in ("%m/%d/%Y", "%m/%d/%y", "%Y-%m-%d", "%m-%d-%Y", "%b %d, %Y", "%d-%b-%Y"):
        try: return dt.datetime.strptime(s, f).date()
        except ValueError: pass
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})", s)
    if m: return dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    return None

def unit_key(s):
    """Reduce the printed unit to what public.match_unit() understands: 402-04 or 1101."""
    t = str(s or "").strip()
    m = re.search(r"\b(\d{3})\s*Joseph\s*St\w*\s*[-–]\s*0*(\d{1,2})\b(?!\d)", t, re.I)
    if m: return "%s-%02d" % (m.group(1), int(m.group(2)))
    m = re.search(r"Joseph\s*St\w*\s*[-–]\s*(\d{3,4})\b", t, re.I)
    if m: return m.group(1)
    m = re.match(r"^\W*(\d{3})\s*[-/#]\s*0*(\d{1,2})\W*$", t)
    if m: return "%s-%02d" % (m.group(1), int(m.group(2)))
    m = re.search(r"(\d{3,4})\D*$", t)
    return m.group(1) if m else t

# ---------- reading ----------
def read_rows(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        import openpyxl
        wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
        ws = wb.worksheets[0]
        return [list(r) for r in ws.iter_rows(values_only=True)]
    if ext == ".xls":
        sys.exit("Old .xls files are not supported: re-save as .xlsx or CSV.")
    if ext == ".pdf":
        sys.exit("PDF is not supported: ask for CSV or Excel (or, in PropertyBoss, the Export button).")
    with open(path, newline="", encoding="utf-8-sig", errors="replace") as f:
        sample = f.read(4096); f.seek(0)
        try: dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error: dialect = csv.excel
        return [r for r in csv.reader(f, dialect)]

def find_header(rows, kind):
    al = ALIASES[kind]; best = (0, None)
    for i, r in enumerate(rows[:60]):
        cells = [norm(c) for c in r]
        hit = sum(1 for f, names in al.items() if any(c in names for c in cells))
        req = all(any(c in al[f] for c in cells) for f in REQUIRED[kind])
        if req and hit > best[0]: best = (hit, i)
    if best[1] is None: sys.exit("Could not find a header row with the columns %s. Run with --check and see README.md." % ", ".join(REQUIRED[kind]))
    return best[1]

def map_cols(header, kind):
    cells = [norm(c) for c in header]; al = ALIASES[kind]; m = {}; used = set()
    for f, names in al.items():
        idx = [i for i, c in enumerate(cells) if c in names and i not in used]
        if idx:
            m[f] = idx if f in MULTI else idx[0]
            used.update(idx if f in MULTI else [idx[0]])
    return m

def get(row, m, f):
    i = m.get(f)
    if i is None or isinstance(i, list): return None
    return row[i] if i < len(row) else None

def sql(v):
    if v is None: return "null"
    if isinstance(v, (dt.date, dt.datetime)): return "'%s'::date" % v.isoformat()
    if isinstance(v, bool): return "true" if v else "false"
    if isinstance(v, (int, float)): return repr(round(float(v), 2)) if isinstance(v, float) else str(v)
    return "'" + str(v).replace("'", "''") + "'"

def h(*parts):
    return hashlib.sha1("|".join("" if p is None else str(p) for p in parts).encode()).hexdigest()

# ---------- per kind: rows -> list of dicts ----------
def classify(code, desc, typ):
    t = " ".join(x for x in (code, desc, typ) if x).lower()
    if re.search(r"late", t): return "late_fee"
    if re.search(r"payment|receipt|paid|check|eft|ach\b|cash|money order|card|online", t): return "payment"
    if re.search(r"credit|concession|waive|waiver|write.?off", t): return "credit"
    if re.search(r"adjust", t): return "adjustment"
    return "charge"

def chargecode(code, desc):
    t = " ".join(x for x in (code, desc) if x).lower()
    if re.search(r"late", t): return "LATE"
    if re.search(r"\brent\b", t): return "RENT"
    if re.search(r"pet", t): return "PET"
    if re.search(r"deposit", t): return "DEPOSIT"
    return (code or "").strip().upper()[:20] or None

def build(kind, rows, hi, m, a):
    out = []; seen = {}
    for rn, row in enumerate(rows[hi + 1:], start=hi + 2):
        if not any(c not in (None, "") for c in row): continue
        u = get(row, m, "unit")
        if kind != "settings" and (u is None or str(u).strip() == "" or re.match(r"(?i)^(total|grand total|subtotal)", str(u).strip())): continue
        d = {"unit_text": str(u).strip() if u is not None else None, "unit_key": unit_key(u) if u is not None else None}
        if kind == "ledger":
            dd = pdate(get(row, m, "date"))
            if not dd: continue
            code, desc, typ = (get(row, m, "code") or ""), (get(row, m, "description") or ""), (get(row, m, "type") or "")
            ch, pay, amt = money(get(row, m, "charge")), money(get(row, m, "payment")), money(get(row, m, "amount"))
            ttype = classify(str(code), str(desc), str(typ))
            if ch is not None or pay is not None:
                val = (ch or 0) - abs(pay or 0)
                if ch is None or ch == 0: ttype = ttype if ttype in ("payment", "credit") else "payment"
            elif amt is not None:
                val = -abs(amt) if ttype in ("payment", "credit") and amt > 0 else amt
            else: continue
            if val == 0: continue
            d.update(lease_start=pdate(get(row, m, "lease_start")), txn_date=dd, txn_type=ttype, charge_code=chargecode(str(code), str(desc)),
                     description=(str(desc) or str(code))[:300], amount=round(val, 2), balance_after=money(get(row, m, "balance")))
            key = (d["unit_key"], d["lease_start"], dd, ttype, d["charge_code"], d["description"], d["amount"])
        elif kind == "receipts":
            dd = pdate(get(row, m, "date")); amt = money(get(row, m, "amount"))
            if not dd or amt is None: continue
            d.update(received_date=dd, method=(str(get(row, m, "method") or "")[:40] or None), charge_applied=(str(get(row, m, "charge") or "")[:120] or None),
                     deposit_number=(str(get(row, m, "deposit") or "")[:40] or None), amount=amt)
            key = (d["unit_key"], dd, d["method"], d["charge_applied"], d["deposit_number"], amt)
        elif kind == "aging":
            tot = money(get(row, m, "total"))
            if tot is None: continue
            b = {f: (money(get(row, m, f)) or 0) for f in ("current", "b30", "b60", "b90", "b90p")}
            st = str(get(row, m, "status") or "").lower()
            d.update(bucket_current=b["current"], bucket_30=b["b30"], bucket_60=b["b60"], bucket_90=b["b90"], bucket_90plus=b["b90p"], total=tot,
                     former_resident=bool(re.search(r"former|past|prior|moved|notice", st)))
            key = (d["unit_key"], tot, b["current"], b["b30"], b["b60"], b["b90"], b["b90p"])
        elif kind == "recurring":
            amt = money(get(row, m, "amount"))
            if amt is None: continue
            d.update(charge_name=str(get(row, m, "charge") or "")[:120], amount=amt, start_date=pdate(get(row, m, "start")), end_date=pdate(get(row, m, "end")))
            key = (d["unit_key"], d["charge_name"], amt, d["start_date"], d["end_date"])
        elif kind == "deposits":
            amt = money(get(row, m, "amount"))
            if amt is None: continue
            k = str(get(row, m, "kind") or "").lower()
            d.update(kind="pet" if "pet" in k else ("security" if (not k or "secur" in k or "deposit" in k) else "other"), amount=amt)
            key = (d["unit_key"], d["kind"], amt)
        elif kind == "directory":
            nm = str(get(row, m, "name") or "").strip()
            if not nm: continue
            role = str(get(row, m, "role") or "").lower()
            ph = [str(row[i]).strip() for i in m.get("phone", []) + m.get("phone2", []) if i < len(row) and row[i] not in (None, "")]
            em = [str(row[i]).strip().lower() for i in m.get("email", []) if i < len(row) and row[i] not in (None, "")]
            ph = list(dict.fromkeys(x for x in ph if len(re.sub(r"\D", "", x)) >= 7))
            em = list(dict.fromkeys(e for e in em if "@" in e))
            d.update(name=nm, role=("primary" if re.search(r"primary|resident|tenant|lessee", role) and "co" not in role else
                                    "occupant" if re.search(r"occupant|minor|child|other", role) else "co_tenant" if role else "primary"),
                     phones=ph, emails=em)
            key = (d["unit_key"], nm.lower())
        else:  # settings
            k = str(get(row, m, "key") or "").strip(); v = str(get(row, m, "value") or "").strip()
            if not k: continue
            d.update(key=k[:120], value=v[:300]); key = (k,)
        seen[key] = seen.get(key, 0) + 1
        d["row_hash"] = h(kind, a.as_of, a.property, *key, seen[key])  # same line twice in a file stays two rows
        d["src_row"] = rn
        out.append(d)
    return out

# ---------- SQL ----------
def source_row(kind, a, n, total, path):
    sid = str(uuid.uuid5(uuid.NAMESPACE_URL, "stonecreek/%s/%s/%s/%s" % (kind, a.property, a.as_of, os.path.basename(path))))
    names = {"ledger": "Tenant ledger", "receipts": "Receipts by unit", "aging": "Aged receivables", "recurring": "Recurring charges (A411)",
             "deposits": "Deposits held by unit", "directory": "Unit and Tenants Info", "settings": "PropertyBoss settings"}
    nm = "%s (PropertyBoss export %s), as of %s" % (names[kind], os.path.basename(path), a.as_of)
    s = ("insert into public.data_sources (id, name, report_code, as_of, period_start, period_end, row_count, printed_total, property_id) values "
         "(%s, %s, %s, %s, %s, %s, %d, %s, (select id from public.properties where code = %s)) "
         "on conflict (id) do update set row_count = excluded.row_count, printed_total = excluded.printed_total, loaded_at = now();\n"
         % (sql(sid), sql(nm), sql("IMPORT_" + kind.upper()), sql(dt.date.fromisoformat(a.as_of)), sql(dt.date.fromisoformat(a.period_start) if a.period_start else None),
            sql(dt.date.fromisoformat(a.period_end) if a.period_end else None), n, sql(total), sql(a.property)))
    return sid, s

COLS = {
  "ledger": ["lease_start", "txn_date", "txn_type", "charge_code", "description", "amount", "balance_after"],
  "receipts": ["received_date", "method", "charge_applied", "deposit_number", "amount"],
  "aging": ["bucket_current", "bucket_30", "bucket_60", "bucket_90", "bucket_90plus", "total", "former_resident"],
  "recurring": ["charge_name", "amount", "start_date", "end_date"],
  "deposits": ["kind", "amount"],
}
TABLE = {"ledger": "pb_ledger_items", "receipts": "pb_receipts", "aging": "pb_aging", "recurring": "pb_recurring_charges", "deposits": "pb_deposit_detail"}
TYPES = {"lease_start": "date", "txn_date": "date", "received_date": "date", "start_date": "date", "end_date": "date", "amount": "numeric", "balance_after": "numeric",
         "total": "numeric", "bucket_current": "numeric", "bucket_30": "numeric", "bucket_60": "numeric", "bucket_90": "numeric", "bucket_90plus": "numeric", "former_resident": "boolean"}

def table_sql(kind, rows, sid, a):
    cols = COLS[kind]; chunks = []
    vcols = ["unit_text", "unit_key", "row_hash"] + cols
    for i in range(0, len(rows), 400):
        part = rows[i:i + 400]
        vals = ",\n".join("(" + ", ".join(sql(r.get(c)) + ("::" + TYPES[c] if c in TYPES and r.get(c) is None else "") for c in vcols) + ")" for r in part)
        if kind == "aging": ins_cols = ["as_of"] + cols
        elif kind in ("recurring", "deposits"): ins_cols = cols + ["as_of"]
        else: ins_cols = cols
        sel = ", ".join("v." + c for c in cols)
        asof = "%s::date" % sql(a.as_of)
        select = (("%s, " % asof) if kind == "aging" else "") + sel + ((", %s" % asof) if kind in ("recurring", "deposits") else "")
        lease_join = ("(select l.id from public.leases l where l.unit_id = m.uid and (l.start_date = v.lease_start or (v.lease_start is null and l.is_current)) order by l.is_current desc limit 1)" if kind == "ledger" else
                      "(select l.id from public.leases l where l.unit_id = m.uid and l.is_current limit 1)")
        chunks.append(
            "with p as (select id from public.properties where code = %s),\n"
            "v (%s) as (values\n%s),\n"
            "m as (select v.*, public.match_unit((select id from p), v.unit_key) uid from v)\n"
            "insert into public.%s (source_id, property_id, unit_id, lease_id, unit_text, row_hash, %s)\n"
            "select %s, (select id from p), v.uid, %s, v.unit_text, v.row_hash, %s from m v\n"
            "on conflict (row_hash) do nothing;\n" % (sql(a.property), ", ".join(vcols), vals, TABLE[kind], ", ".join(ins_cols), sql(sid),
                                                       lease_join.replace("m.uid", "v.uid"), select))
    return chunks

def directory_sql(rows, sid, a):
    """Match each person to the lease on that unit by name; add phones/emails that are not there yet; add new people."""
    chunks = []
    for i in range(0, len(rows), 150):
        part = rows[i:i + 150]; st = ["do $$ declare pid uuid; uid uuid; lid uuid; rid uuid; begin\n  select id into pid from public.properties where code = %s;" % sql(a.property)]
        for r in part:
            st.append("  uid := public.match_unit(pid, %s); lid := null; rid := null;" % sql(r["unit_key"]))
            st.append("  select l.id into lid from public.leases l where l.unit_id = uid and l.is_current limit 1;")
            st.append("  if lid is not null then")
            st.append("    select x.id into rid from public.lease_residents lr join public.residents x on x.id = lr.resident_id where lr.lease_id = lid "
                      "and regexp_replace(lower(x.full_name), '[^a-z]', '', 'g') = regexp_replace(lower(%s), '[^a-z]', '', 'g') limit 1;" % sql(r["name"]))
            st.append("    if rid is null then insert into public.residents (full_name, property_id) values (%s, pid) returning id into rid;" % sql(r["name"]))
            st.append("      insert into public.lease_residents (lease_id, resident_id, role) values (lid, rid, %s) on conflict do nothing; end if;" % sql("co_tenant" if r["role"] == "primary" else r["role"]))
            for p in r["phones"]:
                st.append("    insert into public.resident_contacts (resident_id, kind, label, value, source_id) values (rid, 'phone', null, %s, %s) on conflict do nothing;" % (sql(p), sql(sid)))
            for e in r["emails"]:
                st.append("    insert into public.resident_contacts (resident_id, kind, label, value, source_id) values (rid, 'email', null, %s, %s) on conflict do nothing;" % (sql(e), sql(sid)))
            st.append("  end if;")
        st.append("end $$;\n")
        chunks.append("\n".join(st))
    return chunks

def settings_sql(rows, sid, a):
    vals = ",\n".join("(%s, %s)" % (sql(r["key"]), sql(r["value"])) for r in rows)
    return ["insert into public.pb_settings (source_id, property_id, key, value, as_of)\n"
            "select %s, (select id from public.properties where code = %s), v.k, v.v, %s::date from (values %s) v(k, v)\n"
            "on conflict (property_id, key, as_of) do update set value = excluded.value;\n" % (sql(sid), sql(a.property), sql(a.as_of), vals)]

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kind", choices=list(ALIASES) + ["auto"]); ap.add_argument("file", help="a file, or a folder for 'auto'")
    ap.add_argument("--as-of"); ap.add_argument("--period-start"); ap.add_argument("--period-end")
    ap.add_argument("--property", default=PROPERTY_DEFAULT); ap.add_argument("--out", default="./out"); ap.add_argument("--check", action="store_true")
    ap.add_argument("--index", help="auto: index.csv with file,code,report,as_of hints (default: <folder>/index.csv)")
    ap.add_argument("--json", action="store_true", help="auto: print the summary as JSON")
    ap.add_argument("--owner-copy", action="store_true", help="auto: load every parsed report as an owner-only copy (kind '<kind>_owner')")
    a = ap.parse_args()
    if a.kind == "auto":
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import pb_auto
        summ = pb_auto.run(a.file, a.out, a.check, a.property, a.index, owner_copy=a.owner_copy)
        if a.json: print(json.dumps(summ, indent=1, default=str)); return
        print("%-60s %-5s %-20s %-6s %-7s %-10s %5s %5s  checks" % ("file", "code", "kind", "aud", "status", "as_of", "rows", "lines"))
        for x in summ:
            print("%-60s %-5s %-20s %-6s %-7s %-10s %5d %5d  %d ok / %d bad%s" % (x["file"][:60], x["code"] or "-", x["kind"], x["audience"], x["status"], x["as_of"] or "-",
                  x["rows"], x["lines"], x["checks_ok"], x["checks_bad"], ("  [" + "; ".join(c[0] for c in x["checks"] if not c[1]) + "]") if x["checks_bad"] else ""))
        print("%d file(s); %s" % (len(summ), "dry run, nothing written" if a.check else "SQL written to " + a.out))
        return
    if not a.as_of: ap.error("--as-of is required for %s" % a.kind)
    rows = read_rows(a.file); hi = find_header(rows, a.kind); m = map_cols(rows[hi], a.kind)
    data = build(a.kind, rows, hi, m, a)
    print("file: %s   header row: %d   data rows kept: %d" % (os.path.basename(a.file), hi + 1, len(data)))
    for f in ALIASES[a.kind]:
        i = m.get(f); lab = ", ".join(str(rows[hi][j]) for j in i) if isinstance(i, list) else (str(rows[hi][i]) if i is not None else "(not found)")
        print("  %-14s <- %s" % (f, lab))
    unm = [str(c) for j, c in enumerate(rows[hi]) if c not in (None, "") and j not in set(sum([v if isinstance(v, list) else [v] for v in m.values()], []))]
    if unm: print("  ignored columns:", ", ".join(unm))
    total = None
    for k in ("amount", "total"):
        if data and k in data[0]: total = round(sum(r[k] for r in data), 2); print("  sum of %s: %.2f" % (k, total))
    units = sorted({r["unit_key"] for r in data if r.get("unit_key")}); print("  distinct units: %d" % len(units))
    for r in data[:3]: print("  sample:", {k: v for k, v in r.items() if k not in ("row_hash",)})
    if a.check or not data: return
    sid, src = source_row(a.kind, a, len(data), total, a.file)
    if a.kind == "directory": chunks = directory_sql(data, sid, a)
    elif a.kind == "settings": chunks = settings_sql(data, sid, a)
    else: chunks = table_sql(a.kind, data, sid, a)
    os.makedirs(a.out, exist_ok=True); base = "%s_%s_%s" % (a.as_of, a.kind, os.path.splitext(os.path.basename(a.file))[0])
    paths = []
    for i, c in enumerate(chunks):
        p = os.path.join(a.out, "%s_%02d.sql" % (base, i + 1)); open(p, "w", encoding="utf-8").write((src if i == 0 else "") + c); paths.append(p)
    print("wrote %d SQL file(s) in %s. Apply in order; unmatched units load with unit_id null (see README: checks after loading)." % (len(paths), a.out))

if __name__ == "__main__":
    main()
