// Stone Creek staff Tenants page. Read-only. Data: tenant_directory() RPC (staff only; phones/emails admin+manager only).
// All text is shown with textContent only. Row level security and the RPC checks protect the data, not this file.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var ALLOWED = ["admin", "manager", "finance"];
  var GAP_LABEL = { "resident name": "Name", phone: "Phone", email: "Email", "lease dates": "Lease dates", rent: "Rent", deposit: "Deposit", "lease file": "Lease file" };
  var COLS = [
    { k: "unit", t: "Unit", type: "unit" },
    { k: "primary_resident", t: "Residents", type: "str" },
    { k: "phones", t: "Phone", type: "str" },
    { k: "emails", t: "Email", type: "str" },
    { k: "start_date", t: "Lease start", type: "str" },
    { k: "end_date", t: "Lease end", type: "str" },
    { k: "lease_rent", t: "Rent", type: "num", num: true },
    { k: "deposit_held", t: "Deposit", type: "num", num: true },
    { k: "balance", t: "Balance", type: "num", num: true },
    { k: "status", t: "Status", type: "str" },
    { k: "gaps", t: "Missing", type: "gaps" }
  ];
  var state = { rows: [], sortKey: "unit", sortDir: 1, role: null, canContact: false };

  function unitNum(r) { var m = /^(\d+)(?:-(\d+))?/.exec(r.unit || ""); return m ? (+m[1]) * 1000 + (m[2] ? +m[2] : 0) : 0; }
  function sortVal(r, c) {
    if (c.type === "unit") return unitNum(r);
    if (c.type === "num") return r[c.k] == null ? null : Number(r[c.k]);
    if (c.type === "gaps") return (r.gaps || []).length;
    var v = r[c.k]; return v == null || v === "" ? null : String(v).toLowerCase();
  }
  function cmp(a, b, d) { if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; return (a < b ? -1 : a > b ? 1 : 0) * d; }
  function sorted(rows) {
    var c = COLS.filter(function (x) { return x.k === state.sortKey; })[0];
    return rows.slice().sort(function (a, b) { return cmp(sortVal(a, c), sortVal(b, c), state.sortDir) || (unitNum(a) - unitNum(b)); });
  }
  function names(r) {
    var rs = r.residents || [];
    return rs.map(function (x) { return x.name + (x.role === "primary" || rs.length === 1 ? "" : (x.role === "co_tenant" ? " (co-tenant)" : x.role ? " (" + x.role + ")" : "")); });
  }
  function hay(r) {
    var rs = r.residents || [], parts = [r.unit, r.building, r.unit_number, r.status, r.floor_plan, r.notes];
    rs.forEach(function (x) { parts.push(x.name); (x.phones || []).forEach(function (p) { parts.push(p, String(p).replace(/\D/g, "")); }); (x.emails || []).forEach(function (e) { parts.push(e); }); });
    return parts.join(" ").toLowerCase();
  }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fshow").value, pp = $("fprop").value, today = S.todayISO();
    var d = new Date(today + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 60); var soon = d.toISOString().slice(0, 10);
    return state.rows.filter(function (r) {
      if (pp && r.property_id !== pp) return false;
      var g = r.gaps || [], occ = r.status === "occupied" && r.lease_id;
      if (f === "occupied" && !occ) return false;
      if (f === "vacant" && r.status !== "vacant") return false;
      if (f === "gaps" && !g.length) return false;
      if (f === "phone" && g.indexOf("phone") < 0) return false;
      if (f === "email" && g.indexOf("email") < 0) return false;
      if (f === "deposit" && g.indexOf("deposit") < 0) return false;
      if (f === "file" && g.indexOf("lease file") < 0) return false;
      if (f === "owing" && !(Number(r.balance) > 0)) return false;
      if (f === "ended" && !(occ && r.end_date && r.end_date < today)) return false;
      if (f === "soon" && !(occ && r.end_date && r.end_date >= today && r.end_date <= soon)) return false;
      if (q) { var h = hay(r), parts = q.split(/\s+/); for (var i = 0; i < parts.length; i++) if (h.indexOf(parts[i]) < 0) return false; }
      return true;
    });
  }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function sum(rows, k) { return rows.reduce(function (a, r) { return a + (r[k] == null ? 0 : Number(r[k])); }, 0); }
  function scope() { var pp = $("fprop").value; return state.rows.filter(function (r) { return !pp || r.property_id === pp; }); }
  function renderKpis() {
    var rows = scope(), occ = rows.filter(function (r) { return r.status === "occupied" && r.lease_id; });
    var done = occ.filter(function (r) { return !(r.gaps || []).length; }).length;
    var nocore = occ.filter(function (r) { return (r.gaps || []).some(function (g) { return g !== "lease file"; }); }).length;
    var k = $("kpis"); k.textContent = "";
    k.appendChild(kpi("Units", String(rows.length)));
    k.appendChild(kpi("Occupied", String(occ.length)));
    k.appendChild(kpi("Vacant", String(rows.length - occ.length)));
    k.appendChild(kpi("Rent / month", S.money(sum(occ, "lease_rent"))));
    k.appendChild(kpi("Deposits held", S.money(sum(occ, "deposit_held"))));
    k.appendChild(kpi("Net balance", S.money(sum(occ, "balance"))));
    var scOnly = $("fprop").value && /Stone Creek/i.test(($("fprop").selectedOptions[0] || {}).textContent || "");
    k.appendChild(kpi("Scope", scOnly ? "Stone Creek apartments only (other properties left out)" : "Selected properties"));
    k.appendChild(kpi("Complete records", (occ.length - nocore) + " of " + occ.length));
    k.appendChild(kpi("With lease file", (occ.length - occ.filter(function (r) { return (r.gaps || []).indexOf("lease file") >= 0; }).length) + " of " + occ.length));
  }
  function renderHead() {
    var tr = $("thead"); tr.textContent = "";
    COLS.forEach(function (c) {
      var th = el("th", c.num ? "num" : "", c.t); th.setAttribute("scope", "col"); th.tabIndex = 0;
      var active = state.sortKey === c.k;
      th.setAttribute("aria-sort", active ? (state.sortDir > 0 ? "ascending" : "descending") : "none");
      if (active) th.appendChild(el("span", "arrow", state.sortDir > 0 ? "\u25B2" : "\u25BC"));
      var go = function () { if (state.sortKey === c.k) state.sortDir = -state.sortDir; else { state.sortKey = c.k; state.sortDir = 1; } renderHead(); renderBody(); };
      th.addEventListener("click", go);
      th.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      tr.appendChild(th);
    });
  }
  function cell(tr, text, cls) { var td = el("td", cls || "", text); tr.appendChild(td); return td; }
  function lines(td, arr) { arr.forEach(function (t, i) { if (i) td.appendChild(el("br")); td.appendChild(document.createTextNode(t)); }); }
  function renderBody() {
    var rows = sorted(filtered()), tb = $("tbody"), today = S.todayISO(); tb.textContent = "";
    rows.forEach(function (r) {
      var tr = el("tr"), occ = r.status === "occupied" && r.lease_id;
      cell(tr, r.unit, "unitcol");
      var rn = cell(tr, ""); if (occ) lines(rn, names(r)); else rn.appendChild(el("span", "hint", "Vacant"));
      var ph = cell(tr, ""), em = cell(tr, "");
      if (occ) {
        lines(ph, (r.residents || []).reduce(function (a, x) { return a.concat(x.phones || []); }, []));
        lines(em, (r.residents || []).reduce(function (a, x) { return a.concat(x.emails || []); }, []));
        if (!state.canContact) { ph.textContent = "office manager / admin only"; ph.className = "hint"; em.textContent = ""; }
      }
      cell(tr, occ ? S.day(r.start_date) : "");
      var ed = cell(tr, occ ? S.day(r.end_date) : "");
      if (occ && r.end_date && r.end_date < today) { ed.appendChild(document.createTextNode(" ")); ed.appendChild(el("span", "badge ended", "Passed")); }
      cell(tr, occ ? S.money(r.lease_rent) : S.money(r.market_rent), "num");
      cell(tr, occ ? S.money(r.deposit_held) : "", "num");
      var bal = Number(r.balance);
      cell(tr, occ && r.balance != null ? S.money(r.balance) : "", "num" + (bal > 0 ? " pos" : bal < 0 ? " neg" : ""));
      var st = cell(tr, ""); st.appendChild(el("span", "badge " + r.status, r.status === "vacant" ? "Vacant" : "Occupied"));
      var gp = cell(tr, "", "gapcol");
      (r.gaps || []).forEach(function (g) { gp.appendChild(el("span", "gap", GAP_LABEL[g] || g)); });
      tr.tabIndex = 0; tr.title = "Open unit details";
      var open = function () { if (window.SCUnit) window.SCUnit.open(r); };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", function (e) { if (e.key === "Enter") open(); });
      tb.appendChild(tr);
    });
    var occR = rows.filter(function (r) { return r.status === "occupied" && r.lease_id; });
    var tf = $("tfoot"); tf.textContent = ""; var ft = el("tr");
    cell(ft, "Shown: " + rows.length + " units (" + occR.length + " occupied)"); for (var i = 1; i < 6; i++) cell(ft, "");
    cell(ft, S.money(sum(occR, "lease_rent")), "num"); cell(ft, S.money(sum(occR, "deposit_held")), "num"); cell(ft, S.money(sum(occR, "balance")), "num"); cell(ft, ""); cell(ft, "");
    tf.appendChild(ft);
    $("msg").textContent = rows.length === 0 ? "No units match." : "";
  }
  function csvCell(v) { var s = v == null ? "" : String(v); if (/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function download() {
    var rows = sorted(filtered()), out = [["Unit", "Residents", "Phones", "Emails", "Lease start", "Lease end", "Rent", "Deposit", "Balance", "Status", "Missing"].join(",")];
    rows.forEach(function (r) {
      var rs = r.residents || [], ph = [], em = [];
      rs.forEach(function (x) { ph = ph.concat(x.phones || []); em = em.concat(x.emails || []); });
      out.push([r.unit, names(r).join("; "), ph.join("; "), em.join("; "), r.start_date || "", r.end_date || "", r.lease_rent == null ? "" : r.lease_rent, r.deposit_held == null ? "" : r.deposit_held, r.balance == null ? "" : r.balance, r.status, (r.gaps || []).join("; ")].map(csvCell).join(","));
    });
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([out.join("\r\n")], { type: "text/csv" })); a.download = "stone-creek-tenants-" + S.todayISO() + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
  }
  function load() {
    $("msg").textContent = "Loading...";
    sb.rpc("tenant_directory", { p_property: null }).then(function (r) {
      if (r.error) { $("msg").textContent = "Could not load tenants. Try Refresh, or sign in again."; return; }
      state.rows = r.data || [];
      var ps = $("fprop");
      if (ps.options.length <= 1) {
        var seen = {}; state.rows.forEach(function (x) { seen[x.property_id] = x.property_name; });
        Object.keys(seen).forEach(function (id) { S.option(ps, id, seen[id]); });
        var sc = Object.keys(seen).filter(function (id) { return /Stone Creek/i.test(seen[id]); })[0]; if (sc) ps.value = sc;
      }
      var src = state.rows.filter(function (x) { return x.balance_as_of; })[0];
      $("source").textContent = (src ? "Balances as of " + S.day(src.balance_as_of) + " (PropertyBoss rent roll). " : "") + "Net balance adds current lease balances, so prepaid credits reduce it. Current tenants only, net of prepaid credits. The rent roll for all properties is $2,600.00 higher because Sugarmill is left out here. Owner view adds only balances over $0 (current tenants only). Delinquency uses PropertyBoss Delinquent Rent (A511), which also counts past leases, collections and other properties.";
      renderKpis(); renderHead(); renderBody();
    });
  }
  S.gate(ALLOWED).then(function (me) {
    if (!me) return;
    state.role = me.role; state.canContact = me.role === "admin" || me.role === "manager";
    if (window.SCUnit) window.SCUnit.init(me.role);
    ["q"].forEach(function (i) { $(i).addEventListener("input", renderBody); });
    $("fshow").addEventListener("change", renderBody);
    $("fprop").addEventListener("change", function () { renderKpis(); renderBody(); });
    $("refresh").addEventListener("click", load);
    $("csv").addEventListener("click", download);
    load();
  });
})();
