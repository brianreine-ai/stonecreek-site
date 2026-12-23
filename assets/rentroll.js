// Stone Creek staff Rent Roll. Read-only. Reads the rent_roll view with the signed-in staff session;
// row level security on the database decides who sees anything. All text is shown with textContent only.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var sb = window.SC ? window.SC.sb : window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  var ALLOWED = ["admin", "manager", "finance"];

  var COLS = [
    { k: "building", t: "Building", type: "bld" },
    { k: "owner", t: "Owner", type: "str" },
    { k: "unit_number", t: "Unit", type: "unit" },
    { k: "floor_plan", t: "Floor plan", type: "str" },
    { k: "sq_ft", t: "Sq ft", type: "num", num: true },
    { k: "beds", t: "Bd / Ba", type: "beds" },
    { k: "status", t: "Status", type: "str" },
    { k: "primary_resident", t: "Primary resident", type: "str" },
    { k: "co_tenant", t: "Co-tenant", type: "str" },
    { k: "start_date", t: "Lease start", type: "str", date: true },
    { k: "end_date", t: "Lease end", type: "str", date: true },
    { k: "lease_rent", t: "Lease rent", type: "num", num: true, money: true },
    { k: "market_rent", t: "Market rent", type: "num", num: true, money: true },
    { k: "deposit_held", t: "Deposit held", type: "num", num: true, money: true },
    { k: "balance", t: "Balance", type: "num", num: true, money: true },
    { k: "notes", t: "Notes", type: "str", note: true }
  ];
  var state = { rows: [], sortKey: "building", sortDir: 1 };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function show(id) { ["loading", "needsignin", "nostaff", "app"].forEach(function (s) { $(s).hidden = (s !== id); }); }
  function money(n) {
    if (n == null || n === "") return "";
    var v = Number(n), s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? "-$" : "$") + s;
  }
  function day(d) {
    if (!d) return "";
    var p = String(d).split("-");
    return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : d;
  }
  function todayISO() {
    var p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    return p; // yyyy-mm-dd
  }
  function plusDays(iso, n) {
    var p = iso.split("-"), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return d.toISOString().slice(0, 10);
  }
  function bldNum(b) {
    var m = /^(\d+)/.exec(b || ""); if (m) return +m[1];
    m = /(\d+)/.exec(b || ""); return m ? 1000 : 0; // "Building 10" holds units 1000-1025
  }
  function unitNum(u) { var n = parseInt(u, 10); return isNaN(n) ? 0 : n; }
  function sortVal(r, c) {
    if (c.type === "bld") return bldNum(r.building);
    if (c.type === "unit") return unitNum(r.unit_number);
    if (c.type === "beds") return (r.bedrooms == null ? -1 : r.bedrooms) * 10 + (r.bathrooms == null ? 0 : Number(r.bathrooms));
    if (c.type === "num") return r[c.k] == null ? null : Number(r[c.k]);
    var v = r[c.k]; return v == null ? null : String(v).toLowerCase();
  }
  function cmp(a, b, dir) {
    if (a == null && b == null) return 0;
    if (a == null) return 1;   // blanks always last
    if (b == null) return -1;
    return (a < b ? -1 : a > b ? 1 : 0) * dir;
  }
  function sorted(rows) {
    var c = COLS.filter(function (x) { return x.k === state.sortKey; })[0];
    return rows.slice().sort(function (a, b) {
      var r = cmp(sortVal(a, c), sortVal(b, c), state.sortDir);
      if (r) return r;
      r = cmp(bldNum(a.building), bldNum(b.building), 1);
      return r || cmp(unitNum(a.unit_number), unitNum(b.unit_number), 1) || cmp(a.unit_number, b.unit_number, 1);
    });
  }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fstatus").value, b = $("fbuilding").value, pp = $("fprop") ? $("fprop").value : "";
    var today = todayISO(), soon = plusDays(today, 60);
    return state.rows.filter(function (r) {
      if (pp && r.property_id !== pp) return false;
      if (b && r.building !== b) return false;
      if (f === "occupied" && r.status !== "occupied") return false;
      if (f === "vacant" && r.status !== "vacant") return false;
      if (f === "owing" && !(Number(r.balance) > 0)) return false;
      if (f === "credit" && !(Number(r.balance) < 0)) return false;
      if (f === "ended" && !(r.status === "occupied" && r.end_date && r.end_date < today)) return false;
      if (f === "soon" && !(r.status === "occupied" && r.end_date && r.end_date >= today && r.end_date <= soon)) return false;
      if (q) {
        var hay = [r.building, r.owner, r.unit_number, r.building + " " + r.unit_number, r.floor_plan, r.primary_resident, r.co_tenant, r.status, r.notes, r.floor_level].join(" ").toLowerCase();
        var parts = q.split(/\s+/);
        for (var i = 0; i < parts.length; i++) if (hay.indexOf(parts[i]) < 0) return false;
      }
      return true;
    });
  }

  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function sum(rows, k) { return rows.reduce(function (a, r) { return a + (r[k] == null ? 0 : Number(r[k])); }, 0); }
  function renderKpis() {
    var pp = $("fprop") ? $("fprop").value : "";
    var rows = state.rows.filter(function (r) { return !pp || r.property_id === pp; }), occ = rows.filter(function (r) { return r.status === "occupied"; });
    var vac = rows.filter(function (r) { return r.status === "vacant"; });
    var k = $("kpis"); k.textContent = "";
    k.appendChild(kpi("Units", String(rows.length)));
    k.appendChild(kpi("Occupied", String(occ.length)));
    k.appendChild(kpi("Vacant", String(vac.length)));
    k.appendChild(kpi("Lease rent / month", money(sum(occ, "lease_rent"))));
    k.appendChild(kpi("Deposits held", money(sum(occ, "deposit_held"))));
    k.appendChild(kpi("Net balance", money(sum(occ, "balance"))));
    k.appendChild(kpi("Vacant market rent", money(sum(vac, "market_rent"))));
    var ppn = $("fprop") && $("fprop").value ? (($("fprop").selectedOptions[0] || {}).textContent || "") : "";
    k.appendChild(kpi("Scope", /Stone Creek/i.test(ppn) ? "Stone Creek apartments only, includes holdovers (4 other PropertyBoss records left out)" : "Includes holdovers as occupied"));
  }

  function renderHead() {
    var tr = $("rrhead"); tr.textContent = "";
    COLS.forEach(function (c) {
      var th = el("th", c.num ? "num" : "", c.t);
      th.setAttribute("scope", "col");
      th.tabIndex = 0;
      var active = state.sortKey === c.k;
      th.setAttribute("aria-sort", active ? (state.sortDir > 0 ? "ascending" : "descending") : "none");
      if (active) th.appendChild(el("span", "arrow", state.sortDir > 0 ? "\u25B2" : "\u25BC"));
      var go = function () {
        if (state.sortKey === c.k) state.sortDir = -state.sortDir; else { state.sortKey = c.k; state.sortDir = 1; }
        renderHead(); renderBody();
      };
      th.addEventListener("click", go);
      th.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      tr.appendChild(th);
    });
  }

  function cell(tr, text, cls) { var td = el("td", cls || "", text); tr.appendChild(td); return td; }
  function renderBody() {
    var rows = sorted(filtered()), tb = $("rrbody"); tb.textContent = "";
    var today = todayISO(), soon = plusDays(today, 60);
    rows.forEach(function (r) {
      var tr = el("tr");
      cell(tr, r.building); cell(tr, r.owner || ""); cell(tr, r.unit_number); cell(tr, r.floor_plan || "");
      cell(tr, r.sq_ft != null ? Number(r.sq_ft).toLocaleString("en-US") : "", "num");
      cell(tr, (r.bedrooms != null ? r.bedrooms : "?") + " / " + (r.bathrooms != null ? r.bathrooms : "?"));
      var st = cell(tr, ""); st.appendChild(el("span", "badge " + r.status, r.status === "vacant" ? "Vacant" : "Occupied"));
      cell(tr, r.primary_resident || ""); cell(tr, r.co_tenant || "");
      cell(tr, day(r.start_date));
      var ed = cell(tr, day(r.end_date));
      if (r.status === "occupied" && r.end_date) {
        if (r.end_date < today) { ed.appendChild(document.createTextNode(" ")); ed.appendChild(el("span", "badge ended", "Passed")); }
        else if (r.end_date <= soon) { ed.appendChild(document.createTextNode(" ")); ed.appendChild(el("span", "badge soon", "Soon")); }
      }
      cell(tr, money(r.lease_rent), "num"); cell(tr, money(r.market_rent), "num"); cell(tr, money(r.deposit_held), "num");
      var bal = Number(r.balance);
      cell(tr, r.balance == null ? "" : money(r.balance), "num" + (bal > 0 ? " pos" : bal < 0 ? " neg" : ""));
      cell(tr, r.notes || "", "wrapnote");
      tr.tabIndex = 0; tr.title = "Open unit details";
      tr.addEventListener("click", function () { if (window.SCUnit) window.SCUnit.open(r); });
      tr.addEventListener("keydown", function (e) { if (e.key === "Enter" && window.SCUnit) window.SCUnit.open(r); });
      tb.appendChild(tr);
    });
    var occ = rows.filter(function (r) { return r.status === "occupied"; });
    var tf = $("rrfoot"); tf.textContent = "";
    var ft = el("tr");
    cell(ft, "Shown: " + rows.length + " units (" + occ.length + " occupied)");
    for (var i = 1; i < 11; i++) cell(ft, "");
    cell(ft, money(sum(occ, "lease_rent")), "num");
    cell(ft, money(sum(rows, "market_rent")), "num");
    cell(ft, money(sum(occ, "deposit_held")), "num");
    cell(ft, money(sum(occ, "balance")), "num");
    cell(ft, "");
    tf.appendChild(ft);
    $("rrmsg").textContent = rows.length === 0 ? "No units match." : "";
  }

  function load() {
    $("rrmsg").textContent = "Loading...";
    Promise.all([sb.from("rent_roll").select("*").limit(1000), sb.from("properties").select("id,owning_entity")]).then(function (a) {
      var r = a[0], owners = {};
      ((a[1] && a[1].data) || []).forEach(function (p) { owners[p.id] = p.owning_entity || ""; });
      (r.data || []).forEach(function (x) { x.owner = owners[x.property_id] || ""; });
      if (r.error) { $("rrmsg").textContent = "Could not load the rent roll. Try Refresh, or sign in again."; return; }
      state.rows = r.data || [];
      var ps = $("fprop");
      if (ps && ps.options.length <= 1) {
        var seen = {}; state.rows.forEach(function (x) { if (!seen[x.property_id]) { seen[x.property_id] = x.property_name; } });
        ps.textContent = ""; var a0 = el("option", null, "All properties"); a0.value = ""; ps.appendChild(a0);
        Object.keys(seen).forEach(function (id) { var o = el("option", null, seen[id]); o.value = id; ps.appendChild(o); });
        var sc = Object.keys(seen).filter(function (id) { return /Stone Creek/i.test(seen[id]); })[0]; if (sc) ps.value = sc;
      }
      var bs = {}; state.rows.forEach(function (x) { bs[x.building] = 1; });
      var sel = $("fbuilding"), cur = sel.value; sel.textContent = "";
      var all = el("option", null, "All"); all.value = ""; sel.appendChild(all);
      Object.keys(bs).sort(function (a, b) { return bldNum(a) - bldNum(b); }).forEach(function (b) { var o = el("option", null, b); o.value = b; sel.appendChild(o); });
      sel.value = cur;
      var src = state.rows.filter(function (x) { return x.source_name; })[0];
      $("source").textContent = src ? "Source: " + src.source_name + ", as of " + day(src.source_as_of) + ". Balances as of " + day((state.rows.filter(function (x) { return x.balance_as_of; })[0] || {}).balance_as_of) + "; positive means the resident owes, negative is a credit. Co-tenants, bedrooms and baths come from the Nov 18 lease listing." : "";
      renderKpis(); renderHead(); renderBody();
    });
  }

  function start() {
    sb.auth.getSession().then(function (r) {
      var sess = r.data && r.data.session;
      if (!sess) { show("needsignin"); return; }
      return sb.rpc("staff_role").then(function (rr) {
        var role = rr.error ? null : rr.data;
        if (!role || ALLOWED.indexOf(role) < 0) { show("nostaff"); return; }
        return sb.from("staff_roles").select("display_name").eq("user_id", sess.user.id).maybeSingle().then(function (n) {
          $("whoname").textContent = (n.data && n.data.display_name) || "";
          $("who").hidden = false;
          show("app");
          if (window.SCNav) window.SCNav.applyRole(role);
          $("q").addEventListener("input", renderBody);
          $("fstatus").addEventListener("change", renderBody);
          $("fbuilding").addEventListener("change", renderBody);
          if ($("fprop")) $("fprop").addEventListener("change", function () { renderKpis(); renderBody(); });
          if (window.SCUnit) window.SCUnit.init(role);
          $("refresh").addEventListener("click", load);
          load();
        });
      });
    });
  }
  // sign out after 60 minutes with no clicks or typing
  var idle;
  function bump() { clearTimeout(idle); idle = setTimeout(function () { sb.auth.signOut().then(function () { location.reload(); }); }, 60 * 60 * 1000); }
  ["click", "keydown", "touchstart"].forEach(function (e) { document.addEventListener(e, bump, { passive: true }); });
  bump();
  start();
})();
