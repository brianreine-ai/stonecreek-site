// Owner view (Brian only). Everything comes from one database call, public.owner_dashboard(), which refuses any login
// that is not the owner (public.is_owner(): Brian's own user id + brian@ email). Admin and manager logins get nothing.
// Decisions are saved in owner_decisions and bill files sit in the private owner-files bucket, both owner-only by RLS.
// All text goes on the page with textContent only.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el, money = S.money, day = S.day;
  var CAT = { hvac: "HVAC", water_heater: "Water heaters", appliance: "Appliances", plumbing: "Plumbing", electrical: "Electrical", roof_gutters: "Roofs, gutters, siding", fire_sprinkler: "Fire and sprinklers", pest: "Pest and termite", doors_locks_windows: "Doors, locks, windows", interior: "Interior", exterior: "Exterior", amenities: "Gym and amenities", general: "General handyman", other: "Other" };
  var KIND = { bill: "Bill", quote: "Quote", book: "QuickBooks book figure", premium: "Premium", assessor: "Assessor amount", other: "" };
  var ISSUE = { past_end: "Leases past their end date", no_floor_plan: "Units missing a floor plan", lease_note: "Lease notes to check", duplicate_resident: "Same name on two leases" };
  var st = { viewOnly: false, d: null, year: String(new Date().getFullYear()), mprop: "Stone Creek Apartments", showAllDel: false, open: {} };

  function num(n) { return n == null ? "" : Number(n).toLocaleString("en-US"); }
  function pct(a, b) { return b ? (Math.round(a / b * 1000) / 10) + "%" : ""; }
  function unit(b, u) { return S.unitLabel(b, u) || u || ""; }
  function addDays(iso, n) { var d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
  function daysUntil(iso) { if (!iso) return null; return Math.round((new Date(iso + "T12:00:00") - new Date(st.d.today + "T12:00:00")) / 86400000); }
  function src(text, asof) { return el("p", "src", "Source: " + text + (asof ? ". As of " + day(asof) + "." : "")); }
  function badge(cls, t) { return el("span", "badge " + cls, t); }
  function li(main, right, sub, extra) {
    var x = el("li"); x.appendChild(el("span", "m", main));
    if (right) x.appendChild(el("span", "r", right));
    (Array.isArray(sub) ? sub : [sub]).forEach(function (s) { if (s) x.appendChild(el("span", "sub", s)); });
    if (extra) x.appendChild(extra);
    return x;
  }
  function card(id, title, headline) {
    var d = el("details", "ocard"); d.id = id; if (st.open[id]) d.open = true;
    d.addEventListener("toggle", function () { st.open[id] = d.open; });
    var s = el("summary"); s.appendChild(el("span", "ot", title)); s.appendChild(el("span", "oh", headline || "")); d.appendChild(s);
    var b = el("div", "ob"); d.appendChild(b); $("cards").appendChild(d); return b;
  }
  function kpi(k, v, s) { var x = el("div", "okpi"); x.appendChild(el("div", "k", k)); x.appendChild(el("div", "v", v || "Blank")); if (s) x.appendChild(el("div", "s", s)); $("okpis").appendChild(x); }
  function items(section) { return st.d.items.filter(function (i) { return i.section === section; }); }
  function groups(list) { var g = [], m = {}; list.forEach(function (i) { var k = i.grp || ""; if (!m[k]) { m[k] = []; g.push(k); } m[k].push(i); }); return g.map(function (k) { return [k, m[k]]; }); }
  function sc(list) { return list.filter(function (x) { return x.property === "Stone Creek Apartments"; })[0]; }

  // 1. Occupancy
  function occupancy() {
    var o = st.d.occupancy, s = sc(o);
    var b = card("occ", "Occupancy", s ? "Stone Creek apartments only, includes holdovers: " + s.occupied + " of " + s.total + " leased (" + pct(s.occupied, s.total) + ")" : "");
    o.forEach(function (p) {
      b.appendChild(el("h3", null, p.property));
      b.appendChild(el("div", "obig", p.occupied + " of " + p.total + " leased"));
      if (p.vacant) {
        var ul = el("ul", "olist");
        p.vacant_units.forEach(function (v) { ul.appendChild(li("Vacant: " + unit(v.building, v.unit), null, [v.floor_plan || "", v.market_rent > 0 ? "Market rent " + money(v.market_rent) : ""])); });
        b.appendChild(ul);
      } else b.appendChild(el("p", "hint", "No vacancies."));
      b.appendChild(src(p.source || "Rent roll", p.as_of));
    });
  }
  // 2. Rent and delinquency
  function rent() {
    var r = st.d.rent, s = sc(r), q = st.d.qbo_income;
    var totOwed = 0, totUnits = 0; r.forEach(function (p) { totOwed += Number(p.owed || 0); totUnits += p.owed_units || 0; });
    var b = card("rent", "Rent and late payers", s ? "Stone Creek, current tenants only: " + money(s.owed) + " owed by " + s.owed_units + " units (balances over $0)" : money(totOwed) + " owed by " + totUnits + " units");
    if (s) {
      b.appendChild(el("h3", null, "Stone Creek"));
      var ul = el("ul", "olist");
      ul.appendChild(li("Monthly rent due", money(s.scheduled), "Total lease rent on the rent roll"));
      ul.appendChild(li("Owed by tenants", money(s.owed), s.owed_units + " units with a balance over $0"));
      ul.appendChild(li("Tenant credits (prepaid)", money(s.credits)));
      ul.appendChild(li("Net balance", money(Number(s.owed || 0) + Number(s.credits || 0))));
      b.appendChild(ul); b.appendChild(el("p", "hint", "Source: PropertyBoss rent roll balances on current Stone Creek leases. Current tenants only; other properties such as Sugarmill are left out. The Delinquency page uses PropertyBoss Delinquent Rent (A511), which also counts past leases, accounts sent to collections and other properties, so it shows a larger total.")); b.appendChild(src(s.source, s.as_of));
    }
    r.filter(function (p) { return p !== s && (p.owed || p.scheduled); }).forEach(function (p) {
      b.appendChild(el("h3", null, p.property));
      var ul2 = el("ul", "olist");
      ul2.appendChild(li("Monthly rent due", money(p.scheduled)));
      ul2.appendChild(li("Owed", p.owed ? money(p.owed) : "$0.00"));
      b.appendChild(ul2); b.appendChild(src(p.source, p.as_of));
    });
    if (q.length) {
      b.appendChild(el("h3", null, "Collected (Stone Creek deposits in QuickBooks)"));
      b.appendChild(el("p", "hint", "QuickBooks book figures, not bank balances."));
      var ul3 = el("ul", "olist");
      q.slice(0, 13).forEach(function (m) {
        var mo = new Date(m.month + "T12:00:00").toLocaleString("en-US", { month: "long", year: "numeric" });
        var partial = m.month.slice(0, 7) === st.d.today.slice(0, 7);
        ul3.appendChild(li(mo + (partial ? " (month to date)" : ""), money(m.amount), m.deposits ? m.deposits + " deposits" : ""));
      });
      b.appendChild(ul3); b.appendChild(src(q[0].source, q[0].as_of));
    }
    b.appendChild(el("h3", null, "Who owes"));
    var del = st.d.delinquent, ul4 = el("ul", "olist");
    (st.showAllDel ? del : del.slice(0, 20)).forEach(function (x) {
      ul4.appendChild(li(unit(x.building, x.unit) + (x.property !== "Stone Creek Apartments" ? " (" + x.property + ")" : "") + (x.resident ? ", " + x.resident : ""), money(x.balance) + " owed", x.rent ? "Rent " + money(x.rent) + " a month" : ""));
    });
    b.appendChild(ul4);
    if (del.length > 20) {
      var more = el("button", "btn btn-ghost", st.showAllDel ? "Show top 20" : "Show all " + del.length); more.type = "button";
      more.addEventListener("click", function () { st.showAllDel = !st.showAllDel; st.open.rent = true; render(); });
      b.appendChild(more);
    }
    if (del.length) b.appendChild(src("Rent roll balances", del[0].as_of));
  }
  // 3. Maintenance and capital spending
  function maint() {
    var rows = st.d.maint;
    var years = {}, props = {}; rows.forEach(function (x) { if (x.year) years[x.year] = 1; if (x.property) props[x.property] = 1; });
    function sel(rr) { return rr.filter(function (x) { return (!st.year || String(x.year) === st.year) && (!st.mprop || x.property === st.mprop); }); }
    var cur = sel(rows), tot = 0, n = 0, qn = 0; cur.forEach(function (x) { tot += Number(x.cost || 0); n += x.n; qn += x.quotes; });
    var b = card("maint", "Maintenance and capital spending", money(tot) + (st.year ? " in " + st.year : " all years") + (st.mprop ? " at " + st.mprop.replace(" Apartments", "") : ""));
    var f = el("div", "ofilters");
    var ly = el("label", null, "Year"), sy = el("select"); S.option(sy, "", "All years");
    Object.keys(years).sort().reverse().forEach(function (y) { S.option(sy, y, y); }); sy.value = st.year; ly.appendChild(sy);
    var lp = el("label", null, "Property"), sp = el("select"); S.option(sp, "", "All properties");
    Object.keys(props).sort().forEach(function (p) { S.option(sp, p, p); }); sp.value = st.mprop; lp.appendChild(sp);
    sy.addEventListener("change", function () { st.year = sy.value; st.open.maint = true; render(); });
    sp.addEventListener("change", function () { st.mprop = sp.value; st.open.maint = true; render(); });
    f.appendChild(ly); f.appendChild(lp); b.appendChild(f);
    b.appendChild(el("div", "obig", money(tot))); b.appendChild(el("p", "hint", n + " entries" + (qn ? ", " + qn + " quotes (not counted)" : "")));
    function grouped(keyFn, labelFn, title) {
      var g = {}; cur.forEach(function (x) { var k = keyFn(x); if (!g[k]) g[k] = { c: 0, n: 0 }; g[k].c += Number(x.cost || 0); g[k].n += x.n; });
      b.appendChild(el("h3", null, title)); var ul = el("ul", "olist");
      Object.keys(g).sort(function (a, c) { return g[c].c - g[a].c; }).forEach(function (k) { ul.appendChild(li(labelFn ? labelFn(k) : k, money(g[k].c), g[k].n + " entries")); });
      if (!Object.keys(g).length) ul.appendChild(li("Nothing logged for this choice.")); b.appendChild(ul);
    }
    grouped(function (x) { return x.building; }, null, "By building");
    grouped(function (x) { return x.category || "other"; }, function (k) { return CAT[k] || k; }, "By type of work");
    b.appendChild(src("Maintenance log costs from QuickBooks bills and vendor invoices. Nothing estimated; quotes not counted. Many older QuickBooks bills don't name a building", st.d.maint_latest));
  }
  // 4. Open work orders
  function workOrders() {
    var w = st.d.work_orders, lg = st.d.open_logs, c = st.d.considering;
    var b = card("wo", "Open work orders", w.length + " open work order" + (w.length === 1 ? "" : "s") + (lg.length ? ", " + lg.length + " open log items" : ""));
    var ul = el("ul", "olist");
    w.forEach(function (x) { var r = el("span"); r.appendChild(badge(x.priority === "urgent" ? "urgent" : "open", x.status)); ul.appendChild(li("WO " + x.wo_no + ": " + x.title, null, [x.vendor ? "Vendor: " + x.vendor : "", x.unit ? "Unit " + x.unit : "", "Opened " + day(String(x.created).slice(0, 10)) + (x.priority ? ", priority " + x.priority : "")], r)); });
    if (!w.length) ul.appendChild(li("No open work orders."));
    b.appendChild(ul); b.appendChild(src("Work orders table", st.d.today));
    if (lg.length) {
      b.appendChild(el("h3", null, "Also open in the logs")); var u2 = el("ul", "olist");
      lg.forEach(function (x) { u2.appendChild(li(x.title, null, [x.kind + (x.date ? ", " + day(x.date) : "")])); }); b.appendChild(u2);
    }
    if (c.length) {
      b.appendChild(el("h3", null, "Capital ideas being considered")); var u3 = el("ul", "olist");
      c.forEach(function (x) { u3.appendChild(li(x.title, null, "No scope or price yet")); }); b.appendChild(u3);
      b.appendChild(src("Property log (Brandie's 12/3/2026 answers)"));
    }
  }
  function fileBtn(path) {
    var a = el("button", "small-btn", "Open the bill"); a.type = "button";
    a.addEventListener("click", function () {
      sb.storage.from("owner-files").createSignedUrl(path, 300).then(function (r) {
        if (r.error || !r.data) { a.textContent = "File not available"; return; }
        window.open(r.data.signedUrl, "_blank", "noopener");
      });
    });
    return a;
  }
  function itemLi(i) {
    var right = i.amount != null ? money(i.amount) + (KIND[i.amount_kind] ? " (" + KIND[i.amount_kind] + ")" : "") : "";
    var subs = [];
    if (i.due_date) { var dd = daysUntil(i.due_date); subs.push((i.section === "insurance" && i.grp !== "Deadlines" ? "Renews or ends " : "Due ") + day(i.due_date) + (dd != null ? (dd < 0 ? " (" + (-dd) + " days ago)" : dd === 0 ? " (today)" : " (in " + dd + " days)") : "")); }
    if (i.status) subs.push(i.status);
    if (i.detail) subs.push(i.detail);
    subs.push("Source: " + i.source + (i.as_of ? ". As of " + day(i.as_of) + "." : ""));
    var extra = el("span");
    if (i.is_quote) extra.appendChild(badge("quote", "QUOTE, not a bill"));
    if (i.file_path && !st.viewOnly) { extra.appendChild(document.createTextNode(" ")); extra.appendChild(fileBtn(i.file_path)); }
    return li(i.title, right, subs, extra);
  }
  // 5. Bills and due dates
  function bills() {
    var list = items("bill"), dated = list.filter(function (i) { return i.due_date && daysUntil(i.due_date) >= 0; }).sort(function (a, c) { return a.due_date < c.due_date ? -1 : 1; });
    var tax = list.filter(function (i) { return i.grp === "Property taxes" && i.due_date === "2026-12-31"; }).reduce(function (a, i) { return a + Number(i.amount || 0); }, 0);
    var b = card("bills", "Upcoming bills and due dates", tax ? "Stone Creek property taxes " + money(tax) + " due " + day("2026-12-31") : (dated[0] ? dated[0].title : ""));
    groups(list).forEach(function (g) { b.appendChild(el("h3", null, g[0])); var ul = el("ul", "olist"); g[1].forEach(function (i) { ul.appendChild(itemLi(i)); }); b.appendChild(ul); });
  }
  // 5b. QuickBooks (read-only book figures refreshed by the qb-sync runner)
  function qbo() {
    var q = st.d.qbo, run = q && q.run; if (!run) return;
    var bills = q.bills || [], scB = bills.filter(function (x) { return x.property === "Stone Creek Apartments"; }), oth = bills.filter(function (x) { return x.property !== "Stone Creek Apartments"; });
    function sum(l) { return l.reduce(function (a, x) { return a + Number(x.balance || 0); }, 0); }
    var when = S.when(run.finished_at);
    var b = card("qbo", "QuickBooks (book figures)", "Refreshed " + when + "; " + bills.length + " open bills " + money(sum(bills)));
    b.appendChild(el("p", "hint", "Copied from QuickBooks (Cypress) by a read-only refresh. QuickBooks book figures, not bank balances. Nothing is ever written back to QuickBooks."));
    var ul = el("ul", "olist");
    (q.bank || []).forEach(function (a) { ul.appendChild(li(a.name + " (account Stone Creek deposits go into)", money(a.balance), "QuickBooks book balance, not the bank balance")); });
    ul.appendChild(li("Latest deposit in QuickBooks", run.deposit_latest ? day(run.deposit_latest) : "", "Deposits are entered from the bank feed, so this lags the bank"));
    ul.appendChild(li("Tenant balances in QuickBooks", "None", run.customers_with_balance + " of " + run.customers_active + " customers have a balance; " + run.invoices_since_2025 + " invoices and " + run.payments_since_2025 + " tenant payments since 2025. Tenant balances come from PropertyBoss on the rent roll."));
    b.appendChild(ul);
    function list(title, l) {
      b.appendChild(el("h3", null, title + ": " + l.length + " bills, " + money(sum(l))));
      var u = el("ul", "olist");
      l.forEach(function (x) { u.appendChild(li(x.vendor + (x.doc ? " #" + x.doc : ""), money(x.balance), "Due " + (x.due ? day(x.due) : "not set"))); });
      if (!l.length) u.appendChild(li("None open."));
      b.appendChild(u);
    }
    list("Stone Creek open bills (accounts payable)", scB);
    list("Other open bills not tied to Stone Creek", oth);
    var ap = q.ap_balance == null ? null : Math.abs(Number(q.ap_balance));
    if (ap != null) b.appendChild(el("p", "hint", "QuickBooks accounts payable book balance is " + money(ap) + " against " + money(sum(bills)) + " of open bills; the difference is credits or entries that are not bills. Check with Donna if it matters."));
    b.appendChild(src("QuickBooks Online (Cypress) via CData SELECT, run #" + run.id, String(run.finished_at).slice(0, 10)));
  }
  // 6. Insurance
  function insurance() {
    var list = items("insurance"), q = list.filter(function (i) { return i.is_quote; }), qin = q.filter(function (i) { return i.amount != null; }).length;
    var b = card("ins", "Insurance and Marsh quotes", qin + " of " + q.length + " Marsh quotes in. Due to Hilb " + day("2026-12-17"));
    groups(list).forEach(function (g) { b.appendChild(el("h3", null, g[0])); var ul = el("ul", "olist"); g[1].forEach(function (i) { ul.appendChild(itemLi(i)); }); b.appendChild(ul); });
  }
  // 7. Leases
  function leases() {
    var e = st.d.expiring, t = st.d.today, lf = st.d.lease_files, ex = st.d.expired;
    var buckets = [["Next 30 days", t, addDays(t, 30)], ["31 to 60 days", addDays(t, 31), addDays(t, 60)], ["61 to 90 days", addDays(t, 61), addDays(t, 90)]];
    var b = card("leases", "Leases", e.length + " end in the next 90 days. " + lf.current_units + " current leases on file");
    var ul = el("ul", "olist");
    buckets.forEach(function (k) { k.push(e.filter(function (x) { return x.end_date >= k[1] && x.end_date <= k[2]; })); ul.appendChild(li("Ending " + k[0].toLowerCase(), String(k[3].length))); });
    ul.appendChild(li("Already past the end date (month-to-month or not renewed)", String(ex.n)));
    b.appendChild(ul); b.appendChild(src("Rent roll lease end dates", ex.as_of));
    buckets.forEach(function (k) {
      if (!k[3].length) return;
      b.appendChild(el("h3", null, "Ending " + k[0].toLowerCase()));
      var u = el("ul", "olist");
      k[3].forEach(function (x) { u.appendChild(li(unit(x.building, x.unit) + (x.property !== "Stone Creek Apartments" ? " (" + x.property + ")" : "") + (x.resident ? ", " + x.resident : ""), day(x.end_date), x.rent ? "Rent " + money(x.rent) : "")); });
      b.appendChild(u);
    });
    b.appendChild(el("h3", null, "Signed leases on file"));
    var u2 = el("ul", "olist");
    u2.appendChild(li("Current lease or renewal on file", lf.current_units + " of " + lf.sc_leased + " leased units"));
    u2.appendChild(li("Units with any lease file", lf.any_units + " of " + lf.sc_units, lf.files + " lease and renewal files"));
    u2.appendChild(li("Units with no lease file", String(lf.sc_units - lf.any_units)));
    b.appendChild(u2); b.appendChild(src("Lease files in private storage", lf.latest ? String(lf.latest).slice(0, 10) : null));
    groups(items("lease")).forEach(function (g) { b.appendChild(el("h3", null, g[0])); var u3 = el("ul", "olist"); g[1].forEach(function (i) { u3.appendChild(itemLi(i)); }); b.appendChild(u3); });
    if (st.d.issues.length) {
      b.appendChild(el("h3", null, "Rent roll checks still open")); var u4 = el("ul", "olist");
      st.d.issues.forEach(function (x) { u4.appendChild(li(ISSUE[x.kind] || x.kind, String(x.n))); }); b.appendChild(u4);
      b.appendChild(src("Rent roll Issues tab"));
    }
  }
  // 8. Regions loan checklist
  function loan() {
    var list = items("loan"), have = list.filter(function (i) { return i.have === true; }), miss = list.filter(function (i) { return i.have === false; }), na = list.filter(function (i) { return i.have == null; });
    var b = card("loan", "Regions loan checklist", have.length + " have, " + miss.length + " missing");
    [["Missing", miss, "missing", "Missing"], ["Have (sent or on file)", have, "have", "Have"], ["Not needed", na, "na", "Not needed"]].forEach(function (g) {
      if (!g[1].length) return; b.appendChild(el("h3", null, g[0] + " (" + g[1].length + ")"));
      var ul = el("ul", "olist");
      g[1].forEach(function (i) { var x = el("span"); x.appendChild(badge(g[2], g[3])); ul.appendChild(li(i.title, null, [i.status, "Source: " + i.source], x)); });
      b.appendChild(ul);
    });
  }
  // 9. Decisions log
  function decisions() {
    var list = st.d.decisions;
    var b = card("dec", "Decisions log", list.length + " decisions" + (list[0] ? ". Latest " + day(list[0].decided_on) : ""));
    var f = el("form", "oform"); f.noValidate = true;
    var l1 = el("label", null, "Date"), i1 = el("input"); i1.type = "date"; i1.value = st.d.today; i1.id = "dec-date"; l1.htmlFor = "dec-date";
    var l2 = el("label", null, "Decision"), i2 = el("textarea"); i2.maxLength = 500; i2.id = "dec-text"; l2.htmlFor = "dec-text";
    var l3 = el("label", null, "Notes (optional)"), i3 = el("textarea"); i3.maxLength = 3000; i3.id = "dec-notes"; l3.htmlFor = "dec-notes";
    var btn = el("button", "btn btn-primary", "Add decision"); btn.type = "submit";
    var msg = el("p", "hint"); msg.setAttribute("aria-live", "polite");
    [l1, i1, l2, i2, l3, i3, btn, msg].forEach(function (x) { f.appendChild(x); });
    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var t = i2.value.trim(); if (!t) { msg.textContent = "Type the decision first."; return; }
      btn.disabled = true; msg.textContent = "Saving...";
      sb.from("owner_decisions").insert({ decided_on: i1.value || st.d.today, decision: t, detail: i3.value.trim() || null, source: "Added by you on the owner page" }).then(function (r) {
        btn.disabled = false;
        if (r.error) { msg.textContent = "Not saved: " + r.error.message; return; }
        st.open.dec = true; load();
      });
    });
    if (!st.viewOnly) b.appendChild(f);
    var ul = el("ul", "olist");
    list.forEach(function (x) { ul.appendChild(li(x.decision, day(x.decided_on), [x.detail, x.source ? "Source: " + x.source : ""])); });
    b.appendChild(ul);
  }

  function render() {
    var d = st.d; $("okpis").textContent = ""; $("cards").textContent = "";
    var s = sc(d.occupancy), r = sc(d.rent), lst = items("loan");
    kpi("Stone Creek leased", s ? s.occupied + " of " + s.total : "", s ? "as of " + day(s.as_of) : "");
    kpi("Owed by tenants", r ? money(r.owed) : "", r ? "Stone Creek, as of " + day(r.as_of) : "");
    kpi("Open work orders", String(d.work_orders.length), "today");
    kpi("Loan items missing", String(lst.filter(function (i) { return i.have === false; }).length), "of " + lst.length);
    occupancy(); rent(); maint(); workOrders(); bills(); qbo(); insurance(); leases(); loan(); decisions();
  }
  function load() {
    return sb.rpc("owner_dashboard").then(function (r) {
      if (r.error || !r.data) { $("owner").hidden = true; $("notowner").hidden = false; return; }
      st.d = r.data; $("owner").hidden = false; $("notowner").hidden = true; render();
      $("loadedat").textContent = "Loaded " + S.when(new Date().toISOString());
    }, function (e) { $("errbox").hidden = false; $("errbox").textContent = "Could not load: " + (e && e.message || e); });
  }

  S.gate(["admin", "manager", "maintenance", "finance"]).then(function (me) {
    if (!me) return;
    return Promise.all([sb.rpc("is_owner"), sb.rpc("can_view_owner")]).then(function (z) {
      var o = z[0], v = z[1];
      st.viewOnly = !(o && o.data === true);
      if (!(v && v.data === true)) { $("notowner").hidden = false; return; }
      if (st.viewOnly) { var vn = el("p", "hint", "View only. Owner records, files and decisions can be changed only by the owner."); vn.id = "viewonly"; $("owner").insertBefore(vn, $("owner").firstChild); }
      $("refresh").addEventListener("click", load);
      return load();
    });
  });
})();
