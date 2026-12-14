// Stone Creek staff Rent collection page. Read-only. Data: rent_collection() RPC (staff only).
// Until PropertyBoss ledgers are loaded, "paid" and "late fee due" are estimated from the PropertyBoss balance.
// All text is shown with textContent only.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var ALLOWED = ["admin", "manager", "finance"];
  var state = { rows: [], view: "units", sortKey: "unit", sortDir: 1, props: [] };
  var UNIT_COLS = [
    { k: "unit", t: "Unit", type: "unit" }, { k: "primary_resident", t: "Resident", type: "str" },
    { k: "rent_due", t: "Rent due", type: "num", num: true }, { k: "paid", t: "Paid", type: "num", num: true }, { k: "unpaid", t: "Still owed this month", type: "num", num: true },
    { k: "balance", t: "Balance", type: "num", num: true }, { k: "days_late", t: "Days late", type: "num", num: true },
    { k: "late_fee_due", t: "Late fee due", type: "num", num: true }, { k: "status", t: "Status", type: "str" }
  ];
  var LATE_COLS = [
    { k: "unit", t: "Unit", type: "unit" }, { k: "primary_resident", t: "Resident", type: "str" },
    { k: "balance", t: "Balance", type: "num", num: true },
    { k: "aging_current", t: "Not yet due", type: "num", num: true }, { k: "aging_30", t: "0\u201330", type: "num", num: true }, { k: "aging_60", t: "31\u201360", type: "num", num: true },
    { k: "aging_90", t: "61\u201390", type: "num", num: true }, { k: "aging_90plus", t: "90+", type: "num", num: true },
    { k: "days_late", t: "Days late", type: "num", num: true }, { k: "late_fee_due", t: "Late fee due", type: "num", num: true }
  ];

  function n(v) { return v == null ? 0 : Number(v); }
  function unitNum(r) { var m = /^(\d+)(?:-(\d+))?/.exec(r.unit || ""); return m ? (+m[1]) * 1000 + (m[2] ? +m[2] : 0) : 0; }
  function status(r) {
    if (n(r.balance) < 0 && n(r.unpaid) === 0) return "Credit";
    if (n(r.unpaid) <= 0) return "Paid up";
    if (n(r.unpaid) >= n(r.rent_due) && n(r.rent_due) > 0) return "Unpaid";
    return "Partial";
  }
  function sortVal(r, c) {
    if (c.type === "unit") return unitNum(r);
    if (c.k === "status") return status(r);
    if (c.type === "num") return r[c.k] == null ? null : Number(r[c.k]);
    var v = r[c.k]; return v == null || v === "" ? null : String(v).toLowerCase();
  }
  function cmp(a, b, d) { if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; return (a < b ? -1 : a > b ? 1 : 0) * d; }
  function cols() { return state.view === "late" ? LATE_COLS : UNIT_COLS; }
  function late(r) { return n(r.balance) > 0; }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fstatus").value;
    return state.rows.filter(function (r) {
      if (state.view === "late" && !late(r)) return false;
      if (f === "paid" && status(r) !== "Paid up") return false;
      if (f === "late" && n(r.unpaid) <= 0) return false;
      if (f === "fee" && n(r.late_fee_due) <= 0) return false;
      if (f === "credit" && !(n(r.balance) < 0)) return false;
      if (q) { var h = (r.unit + " " + (r.primary_resident || "")).toLowerCase(), ps = q.split(/\s+/); for (var i = 0; i < ps.length; i++) if (h.indexOf(ps[i]) < 0) return false; }
      return true;
    });
  }
  function sorted(rows) {
    var c = cols().filter(function (x) { return x.k === state.sortKey; })[0] || cols()[0];
    return rows.slice().sort(function (a, b) { return cmp(sortVal(a, c), sortVal(b, c), state.sortDir) || (unitNum(a) - unitNum(b)); });
  }
  function sum(rows, k) { return rows.reduce(function (a, r) { return a + n(r[k]); }, 0); }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function renderKpis() {
    var rows = state.rows, owing = rows.filter(late), k = $("kpis"); k.textContent = "";
    var est = rows.length && rows[0].basis !== "ledger";
    k.appendChild(kpi("Occupied units", String(rows.length)));
    k.appendChild(kpi("Rent due", S.money(sum(rows, "rent_due"))));
    k.appendChild(kpi(est ? "Paid (estimate)" : "Paid", S.money(sum(rows, "paid"))));
    k.appendChild(kpi("Still owed this month", S.money(sum(rows, "unpaid"))));
    k.appendChild(kpi("Units owing", String(owing.length)));
    k.appendChild(kpi("Total owed (all months)", S.money(sum(owing, "balance"))));
    k.appendChild(kpi("Credits", S.money(sum(rows.filter(function (r) { return n(r.balance) < 0; }), "balance"))));
    k.appendChild(kpi(est ? "Late fees due (estimate)" : "Late fees due", S.money(sum(rows, "late_fee_due"))));
    $("count-late").textContent = String(owing.length);
  }
  function note(cls, text) { var d = el("div", "box " + cls); d.appendChild(el("p", null, text)); return d; }
  function renderNotes() {
    var box = $("notes"); box.textContent = "";
    var r = state.rows[0]; if (!r) return;
    var sel = $("fmonth").value, curm = S.todayISO().slice(0, 7) + "-01";
    var fee = n(r.fee_amount), ru = state.rule;
    if (ru) {
      var sysDay = (ru.rent_due_day || 1) + (ru.grace_days || 0) + 1;
      // Preview only (Dec 14, 2026): Brian kept the 5-day grace, and the revised lease charges the late fee beginning on the 6th.
      // The saved rule is not changed (live keeps its figures); on this page "System setting" asks for the fee on day 6.
      var prevDay = (ru.rent_due_day || 1) + (ru.grace_days || 0);
      box.appendChild(note(prevDay === 6 ? "hint" : "warn", "Late fee (preview): the revised lease charges the $" + fee.toFixed(0) + " late fee beginning on the 6th day of the month, after the " + (ru.grace_days || 0) + "-day grace period Brian kept. This page counts the fee from day " + prevDay + " with that grace. The saved setting is unchanged" + (sysDay !== prevDay ? " (the old calculation added one extra day and started on day " + sysDay + ")" : "") + "."));
    }
    if (state.rows.length && state.rows[0].basis !== "ledger") box.appendChild(note("hint", "Paid and late fees are estimated from each unit's PropertyBoss balance (rent roll, " + S.day(r.balance_as_of) + "). Exact paid dates and fees already charged load from the PropertyBoss ledger and receipts reports."));
    if (sel !== curm && r.basis !== "ledger") box.appendChild(note("warn", "This month has no ledger data yet, so the figures are today's balances and are not accurate for a past month."));
  }
  function renderHead() {
    var tr = $("thead"); tr.textContent = "";
    cols().forEach(function (c) {
      var th = el("th", c.num ? "num" : "", c.t); th.setAttribute("scope", "col"); th.tabIndex = 0;
      var active = state.sortKey === c.k; th.setAttribute("aria-sort", active ? (state.sortDir > 0 ? "ascending" : "descending") : "none");
      if (active) th.appendChild(el("span", "arrow", state.sortDir > 0 ? "\u25B2" : "\u25BC"));
      var go = function () { if (state.sortKey === c.k) state.sortDir = -state.sortDir; else { state.sortKey = c.k; state.sortDir = c.num && c.k !== "unit" ? -1 : 1; } renderHead(); renderBody(); };
      th.addEventListener("click", go); th.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      tr.appendChild(th);
    });
  }
  function cell(tr, text, cls) { var td = el("td", cls || "", text); tr.appendChild(td); return td; }
  function money0(v) { return v == null ? "" : S.money(v); }
  function renderBody() {
    var rows = sorted(filtered()), tb = $("tbody"), C = cols(); tb.textContent = "";
    rows.forEach(function (r) {
      var tr = el("tr");
      C.forEach(function (c) {
        if (c.k === "unit") return cell(tr, r.unit, "unitcol");
        if (c.k === "primary_resident") return cell(tr, r.primary_resident || "");
        if (c.k === "status") { var td = cell(tr, ""), st = status(r); td.appendChild(el("span", "badge st-" + st.toLowerCase().replace(/ /g, ""), st)); return; }
        if (c.k === "days_late") return cell(tr, n(r.days_late) ? String(r.days_late) : "", "num");
        if (c.k === "late_fee_due") return cell(tr, n(r.late_fee_due) ? S.money(r.late_fee_due) : "", "num");
        if (c.k.indexOf("aging_") === 0) return cell(tr, r.aging_total == null ? "\u2014" : (n(r[c.k]) ? S.money(r[c.k]) : ""), "num");
        var v = n(r[c.k]); cell(tr, money0(r[c.k]), "num" + (c.k === "balance" ? (v > 0 ? " pos" : v < 0 ? " neg" : "") : ""));
      });
      tr.tabIndex = 0; tr.title = "Open unit details";
      var open = function () { if (window.SCUnit) window.SCUnit.open({ unit_id: r.unit_id, lease_id: r.lease_id, building: r.building, unit_number: r.unit_number, status: "occupied", lease_rent: r.lease_rent, balance: r.balance, balance_as_of: r.balance_as_of, property_name: "" }); };
      tr.addEventListener("click", open); tr.addEventListener("keydown", function (e) { if (e.key === "Enter") open(); });
      tb.appendChild(tr);
    });
    var tf = $("tfoot"); tf.textContent = ""; var ft = el("tr");
    C.forEach(function (c, i) {
      if (i === 0) return cell(ft, "Shown: " + rows.length + " units");
      if (c.k === "primary_resident" || c.k === "status") return cell(ft, "");
      if (c.k === "days_late") return cell(ft, "");
      cell(ft, S.money(sum(rows, c.k)), "num");
    });
    tf.appendChild(ft);
    $("msg").textContent = rows.length === 0 ? (state.view === "late" ? "Nobody owes a balance." : "No units match.") : "";
    var ag = rows.filter(function (r) { return r.aging_total != null; });
    $("source").textContent = state.view === "late"
      ? (ag.length ? "Aging buckets come from " + (ag[0].aging_source === "aged receivables" ? "the PropertyBoss aged receivables report" : "the PropertyBoss open-items report (A578)") + " as of " + S.day(ag[0].aging_as_of) + "; " + ag.length + " of " + rows.length + " owing units have aging detail. Others show a dash until the aged receivables report is loaded." : "Aging detail is not loaded yet. It comes from the PropertyBoss aged receivables report.")
      : "Late fee due = the property's late fee when this month's rent is unpaid after the late fee day, less any late fee already charged this month (known only once the ledger is loaded).";
  }
  function csvCell(v) { var s = v == null ? "" : String(v); if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function download() {
    var C = cols(), rows = sorted(filtered()), out = [C.map(function (c) { return c.t; }).join(",")];
    rows.forEach(function (r) { out.push(C.map(function (c) { return csvCell(c.k === "status" ? status(r) : r[c.k]); }).join(",")); });
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([out.join("\r\n")], { type: "text/csv" })); a.download = "stone-creek-rent-" + state.view + "-" + $("fmonth").value.slice(0, 7) + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
  }
  function load() {
    $("msg").textContent = "Loading...";
    sb.rpc("rent_collection", { p_property: $("fprop").value, p_month: $("fmonth").value, p_fee_mode: $("ffee").value === "system" ? "lease" : $("ffee").value, p_lease_fee_day: 6 }).then(function (r) {
      if (r.error) { $("msg").textContent = "Could not load rent collection. Try Refresh, or sign in again."; return; }
      state.rows = r.data || [];
      sb.from("late_fee_rules").select("rent_due_day,grace_days,amount").eq("property_id", $("fprop").value).maybeSingle().then(function (x) {
        state.rule = x.data || null; renderNotes(); renderKpis(); renderHead(); renderBody();
      });
    });
  }
  function setView(v) {
    state.view = v; state.sortKey = v === "late" ? "balance" : "unit"; state.sortDir = v === "late" ? -1 : 1;
    $("view-units").setAttribute("aria-selected", String(v === "units")); $("view-late").setAttribute("aria-selected", String(v === "late"));
    renderHead(); renderBody();
  }
  function fill() {
    var mo = $("fmonth"), t = S.todayISO().split("-"), y = +t[0], m = +t[1], names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    for (var i = 0; i < 12; i++) { var mm = m - i, yy = y; while (mm < 1) { mm += 12; yy--; } S.option(mo, yy + "-" + (mm < 10 ? "0" : "") + mm + "-01", names[mm - 1] + " " + yy); }
    return sb.from("properties").select("id,name").eq("active", true).order("sort_order").then(function (r) {
      var ps = $("fprop"); (r.data || []).forEach(function (p) { S.option(ps, p.id, p.name); });
      var sc = (r.data || []).filter(function (p) { return /Stone Creek/i.test(p.name); })[0]; if (sc) ps.value = sc.id;
    });
  }
  S.gate(ALLOWED).then(function (me) {
    if (!me) return;
    if (window.SCUnit) window.SCUnit.init(me.role);
    fill().then(function () {
      $("q").addEventListener("input", renderBody); $("fstatus").addEventListener("change", renderBody);
      ["fmonth", "fprop", "ffee"].forEach(function (i) { $(i).addEventListener("change", load); });
      $("refresh").addEventListener("click", load); $("csv").addEventListener("click", download);
      $("view-units").addEventListener("click", function () { setView("units"); }); $("view-late").addEventListener("click", function () { setView("late"); });
      load();
    });
  });
})();
