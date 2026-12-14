"""
PropertyBoss PDF report parsers (text from 'pdftotext -layout').
Each parser returns a Parsed object: rows for its table plus printed totals and checks, so a load can be
compared against the totals PropertyBoss printed on the report itself.
Proven on real Stone Creek reports (Nov 18 - Dec 9, 2026): A410, A411, A158, A140, A310, A578, B320, B525, A450, A135.
"""
import re, datetime as dt

MONEY = r"\(?-?\$[\d,]+\.\d{2}\)?"
DATE = r"\b\d{1,2}/\d{1,2}/\d{4}\b"
OTHER_PROPS = {"frank pichon": "Frank Pichon", "sawmill road": "Sawmill Rd", "sawmill rd": "Sawmill Rd", "sugarmill": "Sugarmill",
               "606 cold water creek": "606 Cold Water Creek", "606 cold water": "606 Cold Water Creek"}

def money(s):
    if s is None: return None
    s = str(s).strip()
    if not s or s in ("-", "--"): return None
    neg = s.startswith("(") or s.startswith("-")
    v = re.sub(r"[^\d.]", "", s)
    if not v or v == ".": return None
    x = round(float(v), 2)
    return -x if neg else x

def pdate(s):
    if not s: return None
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})$", str(s).strip())
    if not m: return None
    try: return dt.date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
    except ValueError: return None

def ukey(b, u):
    """unit key that public.match_unit() understands: 402-04, 1101, 625; other properties by name."""
    if b is None and u is None: return None
    if b in OTHER_PROPS.values(): return b
    u = str(u)
    if len(u) >= 3: return u
    return "%s-%02d" % (b, int(u))

UNIT_PATTERNS = [
    ("cont", re.compile(r"^\s*\.\s+(\d{1,4})\b(?:\s+Joseph Street,?)?")),
    ("b10", re.compile(r"^\s*Building 10\s*-\s*(\d{4})\b(?:\s+Joseph(?:\s+Street,?)?)?")),
    ("full", re.compile(r"^\s*(\d{3,4}) J\w+\s+Str\w*\s*-\s*(\d{1,4})\b")),
    ("partial", re.compile(r"^\s*(\d{3,4}) Joseph(?=\s{2,}|\s*$)")),
    ("other", re.compile(r"^\s*(Frank Pichon|Sawmill Road|Sawmill Rd|Sugarmill|606 Cold Water Creek|606 Cold Water)\b", re.I)),
]

def unit_at_start(line, cur_bld):
    """-> (building, unit or None, end_index) or None. building '1000' for Building 10."""
    for kind, rx in UNIT_PATTERNS:
        m = rx.match(line)
        if not m: continue
        if kind == "cont":
            if cur_bld is None: return None
            return (cur_bld, m.group(1), m.end())
        if kind == "b10": return ("1000", m.group(1), m.end())
        if kind == "full": return (m.group(1), m.group(2), m.end())
        if kind == "partial": return (m.group(1), None, m.end())
        if kind == "other": return (OTHER_PROPS[m.group(1).lower()], "", m.end())
    return None

def pages(text):
    return text.split("\f")

def tokens(line, start=0):
    """(kind, text, start, end) for money, dates and plain words/phrases (runs separated by 2+ spaces)."""
    out = []; taken = [False] * len(line)
    for kind, rx in (("date", DATE), ("money", MONEY)):
        for m in re.finditer(rx, line):
            if m.start() < start or any(taken[m.start():m.end()]): continue
            out.append((kind, m.group(0), m.start(), m.end()))
            for i in range(m.start(), m.end()): taken[i] = True
    for m in re.finditer(r"\S+(?: \S+)*", line):
        if m.start() < start: continue
        seg = [(i, c) for i, c in enumerate(line[m.start():m.end()], m.start())]
        buf = ""; bs = None
        for i, c in seg + [(m.end(), " ")]:
            if i < len(taken) and taken[i] or i == m.end():
                if buf.strip(): out.append(("text", buf.strip(), bs, bs + len(buf.rstrip())))
                buf = ""; bs = None
            else:
                if bs is None: bs = i
                buf += c
    return sorted(out, key=lambda t: t[2])

def anchors(header_lines, names):
    """names: {col: regex}. Center x of the first match in any header line."""
    a = {}
    for col, rx in names.items():
        for hl in header_lines:
            m = re.search(rx, hl)
            if m: a[col] = (m.start() + m.end()) / 2.0; break
    return a

def assign(toks, anc, cols, edge="end"):
    """greedy: each token to the nearest free anchor among cols; returns {col: token_text}."""
    pairs = []
    for ti, t in enumerate(toks):
        x = t[3] if edge == "end" else (t[2] if edge == "start" else (t[2] + t[3]) / 2.0)
        for c in cols:
            if c in anc: pairs.append((abs(anc[c] - x), ti, c))
    pairs.sort(); used_t = set(); used_c = set(); res = {}
    for d, ti, c in pairs:
        if ti in used_t or c in used_c: continue
        res[c] = toks[ti][1]; used_t.add(ti); used_c.add(c)
    return res

class Parsed:
    def __init__(self, kind, code, title):
        self.kind = kind; self.code = code; self.title = title
        self.as_of = None; self.period_start = None; self.period_end = None
        self.rows = []; self.extra = {}   # extra: other tables -> rows
        self.printed = {}; self.parsed = {}; self.checks = []; self.notes = []
    def check(self, name, printed, parsed, tol=0.011):
        ok = printed is not None and parsed is not None and abs(float(printed) - float(parsed)) <= tol
        self.checks.append((name, ok, printed, parsed)); return ok

def header_dates(text, p):
    m = re.search(r"As of (" + DATE + ")", text[:4000])
    if m: p.as_of = pdate(m.group(1))
    m = re.search(r"(" + DATE + r")\s*(?:-|through|thru|to|and)\s*(" + DATE + ")", text[:4000])
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2))
    if not p.as_of:
        m = re.search(r"\b(" + DATE + r")\s+\d{1,2}:\d{2}", text[:4000])   # print date
        if m: p.as_of = pdate(m.group(1))
    if not p.as_of and p.period_end: p.as_of = p.period_end

def is_noise(line):
    s = line.strip()
    return (not s or re.match(r"^(Page \d+ of \d+|Release [\d.]+|Phone: |Fax: |Slidell, LA 7045|400 Joseph Street\s*$|Stone Creek Apartments\s*$)", s)
            or re.search(r"Page \d+ of \d+", s) or re.match(r"^\S{1,4}$", s))

# ---------------------------------------------------------------- A410 Rent Roll
def parse_a410(text):
    p = Parsed("rent_roll", "A410", "Rent Roll"); header_dates(text, p)
    cur = None
    for pg in pages(text):
        lines = [re.sub(r"([A-Za-z\)])(\d{1,2}/\d{1,2}/\d{4})", lambda m_: m_.group(1) + " " + m_.group(2), l) for l in pg.split("\n")]   # name and date can touch in the PDF text
        hdr = [l for l in lines if re.search(r"Unit Type|Market|Footage|Starts|Held", l)]
        anc = anchors(hdr, {"start": r"Starts", "end": r"Lease Ends", "market": r"Market", "rent": r"Lease\s+Rent|(?<=\s)Rent(?=\s+Held)|Rent\s*$",
                            "dep": r"Deposits|Held", "bal": r"Balance", "sqft": r"Square|Footage", "cost": r"Cost|/SF"})
        # second "Rent" header (lease rent) sits after Market Rent
        mh = [l for l in hdr if "Market" in l and "Lease" in l]
        if mh:
            l0 = mh[0]; i = l0.find("Market"); j = l0.find("Lease", i)
            if j > 0: anc["rent"] = j + 2.5
        for ln in lines:
            if re.search(r"Units & Leases|Unit Type|Footage|\(\d+ leases\)|Release|Rent Roll Report|As of", ln): continue
            u = unit_at_start(ln, cur)
            if not u:
                if re.match(r"^\s*Street-(\d+)", ln) and p.rows and p.rows[-1]["unit"] is None:
                    p.rows[-1]["unit"] = re.match(r"^\s*Street-(\d+)", ln).group(1); p.rows[-1]["unit_key"] = ukey(p.rows[-1]["bld"], p.rows[-1]["unit"])
                m = re.search(r"^\s*Total\s+(" + MONEY + r")\s+(\d+)\s*$", ln)
                if m: p.printed["units"] = int(m.group(2))
                if re.match(r"^\s*Totals\b", ln): p.extra["tot1"] = [money(x) for x in re.findall(MONEY, ln)]; p.extra["tot_next"] = True; continue
                if p.extra.get("tot_next") and re.findall(MONEY, ln):
                    p.extra["tot2"] = [money(x) for x in re.findall(MONEY, ln)]; p.extra["tot_next"] = False
                continue
            b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
            toks = tokens(ln, e)
            txt = [t for t in toks if t[0] == "text"]
            # unit type, sqft, resident: text tokens before the first date/money in order
            words = " ".join(t[1] for t in txt if not re.match(r"^\d[\d,]*$", t[1]))
            sq = [t for t in txt if re.match(r"^\d[\d,]*$", t[1])]
            moneys = [t for t in toks if t[0] == "money"]
            dates = [t for t in toks if t[0] == "date"]
            mcols = assign(moneys, anc, ["cost", "market", "rent", "dep", "bal"], "end")
            dates = sorted(dates, key=lambda t: t[2])
            dcols = {"start": dates[0][1], "end": dates[1][1]} if len(dates) >= 2 else assign(dates, anc, ["start", "end"], "start")
            vac = "Vacant" in words
            if vac: dcols = {"start": None, "end": None}
            ut, res = (words.split(" Vacant")[0].strip(), None) if vac else split_type_name(words)
            p.rows.append({"bld": b, "unit": un, "unit_key": ukey(b, un) if un is not None else None, "unit_text": ln[:e].strip(),
                           "unit_type": ut, "primary_resident": res, "vacant": vac, "sqft": int(sq[0][1].replace(",", "")) if sq else None,
                           "lease_start": pdate(dcols.get("start")), "lease_end": pdate(dcols.get("end")),
                           "market_rent": money(mcols.get("market")), "lease_rent": money(mcols.get("rent")),
                           "deposits_held": money(mcols.get("dep")), "balance": money(mcols.get("bal"))})
    p.parsed = {"units": len(p.rows), "market_rent": round(sum(r["market_rent"] or 0 for r in p.rows), 2),
                "lease_rent": round(sum(r["lease_rent"] or 0 for r in p.rows), 2), "deposits_held": round(sum(r["deposits_held"] or 0 for r in p.rows), 2),
                "balance": round(sum(r["balance"] or 0 for r in p.rows), 2)}
    p.check("leases ending before they start", 0, sum(1 for r in p.rows if r["lease_start"] and r["lease_end"] and r["lease_end"] < r["lease_start"]))
    # printed totals: the line with 4+ money values after the last unit (market, lease rent, deposits, balance)
    t1, t2 = p.extra.pop("tot1", []), p.extra.pop("tot2", []); p.extra.pop("tot_next", None)
    if len(t1) == 2 and len(t2) == 2:
        p.printed.update({"market_rent": t1[0], "deposits_held": t1[1], "lease_rent": t2[0], "balance": t2[1]})
    for k in ("units", "market_rent", "lease_rent", "deposits_held", "balance"):
        if k in p.printed: p.check(k, p.printed[k], p.parsed[k])
    return p

TYPES = ["Acadianne", "Evangeline", "Feliciana", "Vermillion", "LR Handicap", "SM Handicap", "SM Vermillion", "Lafourche", "Terrebonne"]
def split_type_name(words):
    w = words.strip()
    for t in sorted(TYPES, key=len, reverse=True):
        if w.startswith(t): return t, w[len(t):].strip() or None
    if re.match(r"^[^,]+,\s", w): return None, w   # no unit type printed: the text is the tenant name (Surname, First)
    m = re.match(r"^(\S+)\s+(.*)$", w)
    return (m.group(1), m.group(2)) if m else (None, w or None)

# ---------------------------------------------------------------- A411 Rent Roll Repeating Charges
def parse_a411(text):
    p = Parsed("rent_roll", "A411", "Rent Roll Repeating Charges"); header_dates(text, p)
    cur = None; recs = []
    for pg in pages(text):
        for ln in pg.split("\n"):
            if re.search(r"Unit Type|Footage|\(\d+ rows\)|Release|Repeating Charges Report|As of|Other\s*$|Recurring\s*$", ln): continue
            u = unit_at_start(ln, cur)
            if u:
                b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
                recs.append({"bld": b, "unit": un, "text": ln[e:], "unit_text": ln[:e].strip()}); continue
            m = re.match(r"^\s*Street-(\d+)", ln)
            if m and recs and recs[-1]["unit"] is None: recs[-1]["unit"] = m.group(1); continue
            if re.match(r"^\s*Slidell, LA 704\s*$", ln): continue
            if recs and ln.strip() and not re.search(MONEY, recs[-1]["text"]) :
                recs[-1]["text"] += " " + ln.strip(); continue
            if recs and ln.strip() and re.match(r"^\s{20,}\S", ln) and not re.search(r"Total|Occupied|Vacant\s+\d", ln) and len(re.findall(MONEY, ln)) < 3:
                recs[-1]["text"] += " " + ln.strip(); continue
            m = re.search(r"Total\s+(\d+)\s+(" + MONEY + ")", ln)
            if m: p.printed["units"] = int(m.group(1)); p.printed["market_rent"] = money(m.group(2))
            if len(re.findall(MONEY, ln)) >= 4 and re.match(r"^\s{30,}", ln):
                p.extra.setdefault("tot", []).append([money(x) for x in re.findall(MONEY, ln)])
    for r in recs:
        t = re.sub(r"\s+", " ", r["text"]).strip()
        mm = re.match(r"^(.*?)(?:\s+|(?<=[A-Za-z.)]))(\d[\d,]*)[A-Z]{0,3}\s+(" + MONEY + r")\s+(" + MONEY + r")\s+(--|" + MONEY + r")\s+(" + MONEY + r")\s*(.*)$", t)
        if not mm: p.notes.append("unparsed A411 row: " + r["unit_text"]); continue
        words, sq, mk, rr, oth1, tot, rest = mm.groups()
        vac = "Vacant" in words
        ut, res = (words.replace("Vacant", "").strip(), None) if vac else split_type_name(words)
        d = re.findall(DATE, rest)
        slots = re.sub(DATE, " ", rest).replace("(o)", " ").split()
        slots = [s for s in slots if s == "-" or re.match(MONEY, s)]
        charges = [money(s) if s != "-" else None for s in slots]
        p.rows.append({"bld": r["bld"], "unit": r["unit"], "unit_key": ukey(r["bld"], r["unit"]), "unit_text": r["unit_text"], "unit_type": ut,
                       "primary_resident": res, "vacant": vac, "sqft": int(sq.replace(",", "")), "market_rent": money(mk), "lease_rent": money(rr),
                       "total_rent": money(tot), "lease_start": pdate(d[0]) if d else None, "lease_end": pdate(d[1]) if len(d) > 1 else None,
                       "recurring": charges, "other_recurring": charges[-1] if charges else None})
    p.parsed = {"units": len(p.rows), "market_rent": round(sum(r["market_rent"] or 0 for r in p.rows), 2),
                "lease_rent": round(sum(r["lease_rent"] or 0 for r in p.rows), 2),
                "other_recurring": round(sum(r["other_recurring"] or 0 for r in p.rows), 2)}
    for t in p.extra.pop("tot", []):
        if len(t) >= 5 and "lease_rent" not in p.printed: p.printed["lease_rent"] = t[0]; p.printed["other_recurring"] = t[-1]
    for k in ("units", "market_rent", "lease_rent", "other_recurring"):
        if k in p.printed: p.check(k, p.printed[k], p.parsed[k])
    # recurring charge rows (only non-zero)
    p.extra["recurring"] = [{"unit_key": r["unit_key"], "unit_text": r["unit_text"], "charge_name": "Other recurring charge" if i == len(r["recurring"]) - 1 else "Recurring column %d" % (i + 1),
                             "amount": v} for r in p.rows for i, v in enumerate(r["recurring"]) if v]
    return p

# ---------------------------------------------------------------- A158 Current Lease Listing (tenant directory)
def parse_a158(text):
    p = Parsed("lease_listing", "A158", "Current Lease Listing"); header_dates(text, p)
    cur = None; done = False
    for pg in pages(text):
        if done: break
        lines = pg.split("\n")
        hdr = [l for l in lines if re.search(r"(?:Community|Property)-Unit\s+Address\s+(?:Residents|Tenants)", l)]
        if not hdr: continue
        h = hdr[0]; lx = h.find("Lease"); sx = h.find("Specifications"); nx = h.find("Notes")
        rec = None
        for ln in lines[lines.index(h) + 1:]:
            if re.match(r"^Average Number of Days Occupied", ln):
                done = True; break
            u = unit_at_start(ln, cur)
            if u:
                b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
                rec = {"bld": b, "unit": un, "unit_text": ln[:e].strip(), "res": [], "lease": {}, "specs": {}, "status": None, "lab": {}}
                p.rows.append(rec)
            m = re.match(r"^\s*Str\w*-(\d+)", ln)
            if m and rec and rec["unit"] is None: rec["unit"] = m.group(1)
            if rec is None: continue
            cutm = re.search(r"\s{2,}(Starts|Ends|Rent|Days|Occupied|Vacant|Notice\w*|Eviction\w*|Pre-?Leased)\b", ln[60:])
            cut = 60 + cutm.start() if cutm else min(len(ln), sx - 6 if sx > 0 else len(ln))
            spec_at = sx + 8 if sx > 0 else len(ln)
            left = ln[:cut]
            lease = ln[cut:spec_at]
            spec = ln[spec_at:]
            # resident columns
            lm = re.search(r"(Name|Home Phone|Cell Phone|Work Phone|E-Mail)\b", left)
            if lm:
                lab = lm.group(1); vals = [(m2.start(), m2.group(0)) for m2 in re.finditer(r"\S+(?: \S+)*", left[lm.end():])]
                base = lm.end()
                for x, v in vals:
                    x += base
                    if lab == "Name":
                        rec["res"].append({"name": v, "x": x, "phones": [], "emails": []})
                    elif rec["res"]:
                        r0 = min(rec["res"], key=lambda r: abs(r["x"] - x))
                        if lab == "E-Mail":
                            if "@" in v: r0["emails"].append(v.lower())
                        elif len(re.sub(r"\D", "", v)) >= 7: r0["phones"].append({"label": lab.split()[0].lower(), "value": v})
            for k, rx in (("starts", r"Starts\s+(" + DATE + ")"), ("ends", r"Ends\s+(" + DATE + ")"), ("rent", r"Rent\s+(" + MONEY + ")"), ("days", r"Days\s+(\d+)")):
                m = re.search(rx, lease)
                if m: rec["lease"][k] = m.group(1)
            m = re.search(r"\b(Occupied|Vacant|Notice\w*|Eviction\w*|Pre-?Leased)\b", lease)
            if m: rec["status"] = m.group(1)
            for m in re.finditer(r"([A-Z][A-Za-z ]+?)\s{2,}([\w.]+(?: [\w.]+)*)", spec):
                rec["specs"][m.group(1).strip()] = m.group(2).strip()
            if re.match(r"^\s*(Microwave|Dishwasher|Washer|Dryer)\s*$", spec): rec["specs"][spec.strip()] = "yes"
    for r in p.rows:
        r["unit_key"] = ukey(r["bld"], r["unit"]) if r["unit"] is not None else None
        for x in r["res"]: x.pop("x", None)
        r["lease_start"] = pdate(r["lease"].get("starts")); r["lease_end"] = pdate(r["lease"].get("ends")); r["lease_rent"] = money(r["lease"].get("rent"))
        r["days"] = int(r["lease"]["days"]) if r["lease"].get("days") else None
        r.pop("lab", None)
    m = re.findall(r"Page \d+ of (\d+)", text)
    p.parsed = {"units": len(p.rows), "residents": sum(len(r["res"]) for r in p.rows), "phones": sum(len(x["phones"]) for r in p.rows for x in r["res"]),
                "emails": sum(len(x["emails"]) for r in p.rows for x in r["res"]), "lease_rent": round(sum(r["lease_rent"] or 0 for r in p.rows), 2)}
    occ = [r for r in p.rows if r["status"] == "Occupied"]
    p.check("occupied units missing rent or lease end", 0, sum(1 for r in occ if not r["lease_rent"] or not r["lease_end"]))
    p.check("units without a unit key", 0, sum(1 for r in p.rows if not r["unit_key"]))
    return p

# ---------------------------------------------------------------- A140 Expiration List
PHONE_RX = r"(?:[whc]:\s*)?(?:\(\d{3}\)\s*\d{3}-\d{4}|\(\d{3}\)|\d{3}-\d{4}|\d{10})"
def blank(ln, rx):
    return re.sub(rx, lambda m: " " * len(m.group(0)), ln)

def parse_a140(text):
    p = Parsed("expirations", "A140", "Expiration List"); header_dates(text, p)
    cur = None; group = None; recs = []
    for pg in pages(text):
        lines = pg.split("\n")
        hi = [i for i, l in enumerate(lines) if re.search(r"Unit\s+Primary Resident", l)]
        if not hi: continue
        h1, h2 = lines[hi[0]], lines[hi[0] + 1] if hi[0] + 1 < len(lines) else ""
        anc = {}
        for col, ln_, rx in (("start", h2, r"Starts"), ("end", h2, r"Ends"), ("planned", h1, r"Planned"), ("moveout", h1, r"Move-Out(?= Renewal)"),
                             ("renewal", h1, r"Renewal"), ("rent", h1, r"Lease(?= Market)"), ("market", h1, r"Market"), ("loss", h1, r"Loss to"),
                             ("chg_date", h2, r"Changed"), ("prev", h2, r"Amount")):
            m = re.search(rx, ln_)
            if m: anc[col] = (m.start() + m.end()) / 2.0
        pend = None   # unit seen on a line with no resident yet
        for raw in lines[hi[0] + 2:]:
            g = re.match(r"^\s*([A-Z][a-z]+, \d{4}) Expirations", raw)
            if g: group = g.group(1); continue
            m = re.search(r"(\d+) Expirations on this report\.\s+(" + MONEY + ")", raw)
            if m:
                p.printed["rows"] = int(m.group(1)); mm_ = [money(x) for x in re.findall(MONEY, raw)]
                p.printed["lease_rent"] = mm_[0]
                if len(mm_) > 1: p.printed["loss_to_lease"] = mm_[1]
                p.extra["tot_next"] = True; continue
            if p.extra.get("tot_next"):
                mm_ = re.findall(MONEY, raw)
                if mm_: p.printed["market_rent"] = money(mm_[0]); p.extra["tot_next"] = False; continue
            if re.search(r"Expirations in |^\s*\S{0,4}\s*$", raw): continue
            if re.match(r"^\s*(Street, )?Slidell, LA", raw): continue
            ln = blank(raw, PHONE_RX)
            u = unit_at_start(ln, cur); e = 0
            if u:
                b, un, e = u; cur = b if b not in OTHER_PROPS.values() else cur
                if re.match(r"^\s*Street, Slidell", ln): continue
            rest = ln[e:]
            nm = re.match(r"^\s*([A-Za-z][\w'\-]*(?: [\w'\-.]+)*, [\w'\-.]+(?: [\w'\-.()]+)*)", rest)
            dt_only = (not u) and (not nm) and re.search(DATE, ln)
            toks = [t for t in tokens(ln, e) if t[0] in ("date", "money")]
            if u:
                pend = {"bld": b, "unit": un, "unit_text": ln[:e].strip(), "group": group, "name": None, "toks": []}
                recs.append(pend)
            elif pend is None: continue
            elif not nm and not dt_only: continue   # subtotal / phone-wrap lines carry no lease data
            elif nm and pend["name"] is not None:   # a second lease on the same unit
                pend = {"bld": pend["bld"], "unit": pend["unit"], "unit_text": pend["unit_text"], "group": group, "name": None, "toks": []}; recs.append(pend)
            if nm and pend["name"] is None: pend["name"] = nm.group(1).strip()
            pend["toks"] += [t + (anc,) for t in toks]
    for r in recs:
        dates = [t for t in r["toks"] if t[0] == "date"]; ms = [t for t in r["toks"] if t[0] == "money"]
        if len(dates) < 2: p.notes.append("A140 row without dates: " + str(r["unit_text"])); continue
        anc = dates[0][4]
        d = {"start": dates[0][1], "end": dates[1][1]}
        first_money = min([t[2] for t in ms] or [10**6])
        d.update(assign([t[:4] for t in dates[2:] if t[2] < first_money], anc, ["planned", "moveout", "renewal"], "start"))
        allt = sorted([t[:4] for t in r["toks"]], key=lambda t: t[2])
        mc = {}; seen_money = False; after = []; i = 0
        for t in allt:
            if t[0] == "money" and "chg" not in mc:
                seen_money = True
                for c in ("rent", "market", "loss"):
                    if c not in mc: mc[c] = t[1]; break
            elif t[0] == "date" and seen_money: mc["chg"] = t[1]; d["chg_date"] = t[1]
            elif t[0] == "money" and "chg" in mc: mc["prev"] = t[1]
        p.rows.append({"bld": r["bld"], "unit": r["unit"], "unit_key": ukey(r["bld"], r["unit"]), "unit_text": r["unit_text"], "group_month": r["group"],
                       "primary_resident": r["name"], "lease_start": pdate(d["start"]), "lease_end": pdate(d["end"]), "planned_move_out": pdate(d.get("planned")),
                       "move_out_date": pdate(d.get("moveout")), "renewal_date": pdate(d.get("renewal")), "lease_rent": money(mc.get("rent")),
                       "market_rent": money(mc.get("market")), "loss_to_lease": money(mc.get("loss")), "prior_change_date": pdate(d.get("chg_date")),
                       "prior_amount": money(mc.get("prev"))})
    p.parsed = {"rows": len(p.rows), "lease_rent": round(sum(r["lease_rent"] or 0 for r in p.rows), 2),
                "market_rent": round(sum(r["market_rent"] or 0 for r in p.rows), 2),
                "loss_to_lease": round(sum(r["loss_to_lease"] or 0 for r in p.rows), 2)}
    p.extra.pop("tot_next", None)
    for k in ("rows", "lease_rent", "market_rent", "loss_to_lease"):
        if k in p.printed: p.check(k, p.printed[k], p.parsed[k])
    return p

# ---------------------------------------------------------------- A310 Suite Occupancy
def parse_a310(text):
    p = Parsed("occupancy", "A310", "Suite Occupancy")
    m = re.search(r"As of (\d{1,2}/\d{1,2}/\d{4})", text)
    p.as_of = pdate(m.group(1)) if m else None
    m = re.search(r"\d{1,2}/\d{1,2}/\d{4} \d{1,2}:\d{2}", text)
    p.printed_on = pdate(m.group(0).split()[0]) if m else None
    bld = None; last = None
    for pg in pages(text):
        for ln in pg.split("\n"):
            m = re.match(r"^(\d{3,4}) Joseph Str\w*\s*$|^(Building 10)\s*$|^(Frank Pichon|Sawmill Road|Sawmill Rd|Sugarmill|606 Cold Water Creek)\b", ln)
            if m:
                bld = m.group(1) or ("1000" if m.group(2) else OTHER_PROPS[m.group(3).lower()]); last = None; continue
            m = re.match(r"^\s{35,}(\d{2}/\d{2}/\d{4})\s*$", ln)
            if m and last is not None and last["lease_end"] is None:
                last["lease_end"] = pdate(m.group(1)); continue
            m = re.match(r"^\s{4,}(\d{1,4}|DummyUnit)(?: Joseph Street, Slidell, LA \d+)?\s{3,}(.*)$", ln)
            if not m or bld is None: continue
            un, rest = m.group(1), m.group(2).strip()
            if un == "DummyUnit": un = bld
            vac = rest.lower().startswith("vacant")
            mm = re.match(r"^(.*?)\s+(\d{2}/\d{2}/\d{4}) -\s*(\d{2}/\d{2}/\d{4})?(.*)$", rest)
            last = {"bld": bld, "unit": un, "unit_key": ukey(bld, un), "unit_text": (bld if bld == un else bld + "-" + un), "vacant": vac,
                    "resident": None if vac or not mm else mm.group(1).strip(),
                    "lease_start": pdate(mm.group(2)) if mm else None, "lease_end": pdate(mm.group(3)) if mm and mm.group(3) else None,
                    "held_for": (mm.group(4).strip() or None) if mm else (rest[6:].strip() or None if vac else None)}
            p.rows.append(last)
    p.parsed = {"units": len(p.rows), "vacant": sum(1 for r in p.rows if r["vacant"]),
                "no_end_date": sum(1 for r in p.rows if not r["vacant"] and not r["lease_end"])}
    m = re.search(r"^\s+Total\s+(\d+)\s+(\d+)\s+(\d+)\s*$", text, re.M)
    if m: p.printed["summary_total"] = int(m.group(1))
    p.check("occupied units missing lease end", 0, p.parsed["no_end_date"])
    return p

# ---------------------------------------------------------------- A578 Accounts Receivable (open items)
def parse_a578(text):
    p = Parsed("ar_open_items", "A578", "Accounts Receivable"); header_dates(text, p)
    gt = {}
    for pg in pages(text):
        for ln in pg.split("\n"):
            m = re.match(r"^\s*(" + DATE + r")\s{2,}(.+?)\s{2,}((?:Lease|Prospect|Resident|Applicant|Former)[^$]*?)\s{2,}(" + MONEY + r")(?:\s+(.*))?$", ln)
            if m:
                acct = m.group(3).strip()
                p.rows.append({"txn_date": pdate(m.group(1)), "txn_name": m.group(2).strip(), "account_label": acct, "amount_due": money(m.group(4)),
                               "comments": (m.group(5) or "").strip() or None}); continue
            m = re.match(r"^\s{20,}((?:LA|Slidell)[^$]*?)\s*$", ln)
            if m and p.rows: p.rows[-1]["account_label"] += " " + m.group(1).strip(); continue
            m = re.match(r"^\s*Transaction Total (.+?)\s{2,}(" + MONEY + r")\s*$", ln)
            if m: gt[m.group(1).strip()] = money(m.group(2)); continue
            m = re.search(r"Report Total\s+(" + MONEY + ")", ln)
            if m: p.printed["total"] = money(m.group(1))
    for r in p.rows:
        a = r["account_label"]; r["account_type"] = a.split(":")[0]
        m = re.match(r"^Lease: (.+?) - (\S+?)(?: Joseph Street, Slidell,\s*LA 704)? - (" + DATE + r")$", a)
        m2 = re.match(r"^Lease: (Frank Pichon|Sawmill Road|Sawmill Rd|Sugarmill|606 Cold Water Creek) - (" + DATE + r")$", a)
        if m2: r.update(building=OTHER_PROPS[m2.group(1).lower()], unit_number="", lease_start=pdate(m2.group(2)), unit_key=OTHER_PROPS[m2.group(1).lower()])
        elif m:
            bb = m.group(1).replace("Strteet", "Street"); un = m.group(2); r.update(building=bb, unit_number=un, lease_start=pdate(m.group(3)))
            bn = "1000" if bb.startswith("Building 10") else re.match(r"(\d+)", bb).group(1) if re.match(r"(\d+)", bb) else None
            r["unit_key"] = ukey(bn, un) if bn and un.isdigit() else None
        else: r.update(building=None, unit_number=None, lease_start=None, unit_key=None)
        r["prospect_name"] = a.split(":", 1)[1].strip() if r["account_type"] != "Lease" and ":" in a else None
        r["unit_text"] = a
    p.parsed = {"rows": len(p.rows), "total": round(sum(r["amount_due"] for r in p.rows), 2)}
    p.parsed["groups_ok"] = all(abs(v - round(sum(r["amount_due"] for r in p.rows if r["txn_name"] == k), 2)) < 0.02 for k, v in gt.items())
    p.check("total", p.printed.get("total"), p.parsed["total"])
    p.checks.append(("every 'Transaction Total' group", p.parsed["groups_ok"], len(gt), len(gt)))
    return p

# ---------------------------------------------------------------- B320 Deposit Summary by Charges Paid
def parse_b320(text):
    p = Parsed("receipts_by_charge", "B320", "Deposit Summary by Charges Paid"); header_dates(text, p)
    m = re.search(r"Deposits closed between (" + DATE + r") and (" + DATE + ")", text)
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2)); p.as_of = p.period_end
    comm = None; tot = {}
    for pg in pages(text):
        for ln in pg.split("\n"):
            m = re.match(r"^(\S.*?)\s{2,}Primary\s*$", ln)
            if m: comm = m.group(1).strip(); continue
            m = re.match(r"^\s{3,}(\S.*?)\s{2,}(\S.*?)\s{2,}(" + MONEY + r")\s+(" + MONEY + r")\s*$", ln)
            if m and comm and not re.search(r"Total", m.group(1)):
                p.rows.append({"community": comm, "txn_name": m.group(1).strip(), "building": m.group(2).strip().replace("Strteet", "Street"),
                               "applied_at_close": money(m.group(3)), "applied_as_of": money(m.group(4))}); continue
            m = re.match(r"^\s+Total (Applied|Unapplied)\s+(" + MONEY + r")\s+(" + MONEY + r")", ln)
            if m and comm: tot[(comm, m.group(1))] = (money(m.group(2)), money(m.group(3)))
    for (c, k), v in tot.items():
        if k == "Applied":
            s = round(sum(r["applied_at_close"] for r in p.rows if r["community"] == c), 2)
            p.check("%s applied at close" % c, v[0], s)
            p.check("%s applied as of" % c, v[1], round(sum(r["applied_as_of"] for r in p.rows if r["community"] == c), 2))
        else: p.notes.append("%s unapplied: %s / %s" % (c, v[0], v[1]))
    p.parsed = {"rows": len(p.rows), "communities": sorted({r["community"] for r in p.rows})}
    return p

# ---------------------------------------------------------------- B525 Deposit Summary Balancing
def parse_b525(text):
    p = Parsed("deposit_batches", "B525", "Deposit Summary Balancing"); header_dates(text, p)
    sec = None; stot = {}; grand = None
    for pg in pages(text):
        for ln in pg.split("\n"):
            m = re.match(r"^([A-Z][A-Za-z ]+?)\s*$", ln)
            if m and not re.search(r"Deposit Summary|Date Opened|Joseph|Phone|Fax", ln) and len(m.group(1)) < 40: sec = m.group(1).strip(); continue
            m = re.match(r"^\s*(" + DATE + r")\s+(\S+)\s+(" + MONEY + r")\s+Deposit Closed (" + DATE + r")\s*(.*)$", ln)
            if m and sec:
                cm = m.group(5).strip() or None
                p.rows.append({"section": sec, "date_opened": pdate(m.group(1)), "deposit_number": m.group(2), "total": money(m.group(3)),
                               "date_closed": pdate(m.group(4)), "comment": cm, "is_cash": bool(sec == "Regular Deposit" and cm and re.match(r"(?i)^ca", cm))}); continue
            m = re.match(r"^\s*(" + DATE + r")\s+(\S+)\s+(" + MONEY + r")\s*(.*)$", ln)
            if m and sec:
                p.rows.append({"section": sec, "date_opened": pdate(m.group(1)), "deposit_number": m.group(2), "total": money(m.group(3)),
                               "date_closed": None, "comment": m.group(4).strip() or None, "is_cash": False}); continue
            m = re.match(r"^\s*Total for (.+?)\s{2,}(" + MONEY + r")", ln)
            if m: stot[m.group(1).strip()] = money(m.group(2)); continue
            m = re.match(r"^\s*(?:Grand Total|Report Total|Total)\s{2,}(" + MONEY + r")", ln)
            if m: grand = money(m.group(1))
    for k, v in stot.items(): p.check("section " + k, v, round(sum(r["total"] for r in p.rows if r["section"] == k), 2))
    p.parsed = {"rows": len(p.rows), "total": round(sum(r["total"] for r in p.rows), 2)}
    if grand is not None: p.printed["total"] = grand; p.check("total", grand, p.parsed["total"])
    return p

# ---------------------------------------------------------------- A450 Community Status Summary
A450_SECTION = {"Pre-Leases": "Lease Activity This Period", "Occupied Notice Given": "Lease Activity This Period", "Net Lease Activity": "Lease Activity This Period",
                "Batches Closed": "Collections Summary", "Delinquent Rent": "Collections Summary", "Delinquent Deposits": "Collections Summary",
                "Delinquent Other": "Collections Summary", "Total Unpaid Charges": "Collections Summary", "Total Prepayments": "Collections Summary",
                "Leases Expiring this Period": "Renewal Activity This Period", "Leases Renewed this Period": "Renewal Activity This Period",
                "Renewal Percentage": "Renewal Activity This Period", "3 Month Avg Renewal Percentage": "Renewal Activity This Period"}

def parse_a450(text):
    p = Parsed("community_status", "A450", "Community Status Summary"); header_dates(text, p)
    m = re.search(r"Activity for Period (" + DATE + r") through (" + DATE + ")", text)
    if m: p.period_start, p.period_end = pdate(m.group(1)), pdate(m.group(2)); p.as_of = p.period_end
    sec = None
    for ln in text.split("\n"):
        hs = re.findall(r"(Occupancy This Period|Renewal Activity This Period|Lease Activity This Period|Traffic Activity By Status|Work Order Activity This Period|Collections Summary)", ln)
        if hs:
            sec = hs; secx = [ln.index(h) for h in hs]; continue
        if re.search(r"Exposure to Vacancy", ln): sec = None; continue
        if sec:
            for mm in re.finditer(r"((?:(?<!\d)\d (?=Month))?[A-Z][A-Za-z0-9 \-/']*?[A-Za-z])\s{1,}(\(?-?\$?[\d,]+(?:\.\d+)?\)?%?)(?:\s+(-?\d+(?:\.\d+)?%))?(?=\s|$)", ln):
                label = re.split(r"\s{3,}", mm.group(1).strip())[-1]
                if label in ("Rel",): continue
                section = sec[0] if len(sec) == 1 or mm.start() < (secx[0] + secx[1]) / 2 else sec[1]
                section = A450_SECTION.get(label, section)
                p.rows.append({"section": section, "metric": label, "value": mm.group(2), "pct": mm.group(3)})
        m = re.match(r"^\s*(Report Totals|[A-Z][A-Za-z ]+?)?\s{2,}(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(\d+)\s+(\d+)%((?:\s+\d+){0,7})(?=\s|$)(.*)$", ln)
        if m and not sec:
            more = m.group(8).split()
            p.rows.append({"section": "Units by type", "metric": (m.group(1) or "(no type)").strip(), "value": m.group(2),
                           "pct": "occupied %s (%s%%)" % (m.group(6), m.group(7)),
                           "detail": dict(zip(["units", "vacant_not_ready", "vacant_ready", "vacant_pct", "occupied", "occupied_pct", "expiring", "on_notice",
                                               "pre_leased", "vacant_pre_leased", "exposure", "projected_vacancy", "projected_occupancy"],
                                              [m.group(k) for k in range(2, 8)] + more)), "rest": m.group(9).split()})
    tot = [r for r in p.rows if r["metric"] == "Report Totals"]
    if tot: p.printed["units"] = int(tot[0]["value"]); p.check("units by type add up", p.printed["units"], sum(int(r["value"]) for r in p.rows if r["section"] == "Units by type" and r["metric"] != "Report Totals"))
    p.parsed = {"metrics": len(p.rows)}
    return p

# ---------------------------------------------------------------- A135 Community Vacancy
def parse_a135(text):
    p = Parsed("vacancy", "A135", "Community Vacancy"); header_dates(text, p)
    m = re.search(r"\b(" + DATE + r")\s+\d{1,2}:\d{2}", text[:3000])
    if m: p.as_of = pdate(m.group(1))
    cur = None; rec = None
    for ln in text.split("\n"):
        u = unit_at_start(ln, cur) if not re.search(r"Community Vacancy|Joseph Street\s*$", ln) else None
        m = re.search(r"\b(monthly|weekly|yearly)\s+(" + MONEY + r")\s+(" + DATE + ")", ln)
        if m and (u or re.match(r"^(Frank Pichon|Sawmill Road|Sugarmill)", ln)):
            if u: b, un, e = u
            else: b, un, e = OTHER_PROPS[re.match(r"^(\S+(?: \S+)?)", ln).group(1).lower()], "", 0
            rec = {"bld": b, "unit": un, "unit_key": ukey(b, un), "unit_text": ln[:m.start()].strip(), "monthly_rate": money(m.group(2)),
                   "available_date": pdate(m.group(3)), "ready_status": None, "security_deposit": None, "cleaning_deposit": None, "other_deposit": None, "attrs": {}}
            p.rows.append(rec); continue
        if rec is None: continue
        m = re.search(r"\b(Not Ready|Ready)\b", ln)
        if m and rec["ready_status"] is None: rec["ready_status"] = m.group(1)
        for lab, k in (("Security Deposit", "security_deposit"), ("Cleaning Deposit", "cleaning_deposit")):
            m = re.search(lab + r"\s+(" + MONEY + ")", ln)
            if m: rec[k] = money(m.group(1))
        m = re.match(r"^\s{30,}(" + MONEY + r")\s*$", ln)
        if m: rec["other_deposit"] = money(m.group(1))
        for m in re.finditer(r"(Nbr of Bedrooms|Nbr Bathrooms|Square Feet)\s+([\d.,]+)", ln): rec["attrs"][m.group(1)] = m.group(2)
    p.parsed = {"rows": len(p.rows)}
    return p

DETECT = [
    ("A411", r"Rent Roll Repeating Charges", parse_a411),
    ("A410", r"Rent Roll Report", parse_a410),
    ("A158", r"Current Lease Listing", parse_a158),
    ("A140", r"Expiration List", parse_a140),
    ("A310", r"Suite Occupancy", parse_a310),
    ("A578", r"Accounts Receivable Report", parse_a578),
    ("B320", r"Deposit Summary by Charges Paid", parse_b320),
    ("B525", r"Deposit Summary Balancing", parse_b525),
    ("A450", r"Community Status Summary", parse_a450),
    ("A135", r"Community Vacancy Report", parse_a135),
]

# parsers for later export batches live in pb_pdf2.py (loaded on first use so either module can be imported first)
def all_detect():
    import pb_pdf2
    return pb_pdf2.DETECT2 + DETECT   # newer parsers win

def detect_pdf(text, code_hint=None):
    """Find the parser: by the code in the file name / index.csv first, then by title or code in the page header."""
    table = all_detect()
    if code_hint:
        for code, _, fn in table:
            if code == code_hint: return code, fn
    head = text[:6000]
    for code, title_rx, fn in table:
        if re.search(title_rx, head) or re.search(r"\b" + code + r"\b", head[:2500]): return code, fn
    return None, None
