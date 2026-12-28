// PropertyBoss replacement pages: one engine, page config by <body data-page>.
// Reads pb_reports / pb_report_rows / pb_report_lines and the older pb_* tables. Row level security decides what comes back:
// staff pages = admin/manager/finance; owner pages = public.is_owner() only (never the admin role).
(function () {
  "use strict";
  var SC = window.SC, $ = SC.$, el = SC.el;
  var SCP = "738c2aee-0299-40fc-819f-7af72467b380"; // Stone Creek property id
  var PAGE = document.body.getAttribute("data-page");
  var WAIT = "Waiting on PropertyBoss export";

  // ---------- data ----------
  function fetchAll(make) {
    var out = [];
    function step(i) {
      return make(i, i + 999).then(function (r) {
        if (r.error) throw r.error;
        out = out.concat(r.data || []);
        return (r.data || []).length === 1000 && out.length < 20000 ? step(i + 1000) : out;
      });
    }
    return step(0);
  }
  var latestCache = {};
  function latest(kind) {
    if (latestCache[kind]) return latestCache[kind];
    latestCache[kind] = SC.sb.from("pb_latest_reports").select("*").eq("kind", kind).then(function (r) {
      if (r.error) throw r.error;
      var d = r.data || [];
      return d.filter(function (x) { return x.property_id === SCP; })[0] || d[0] || null;
    });
    return latestCache[kind];
  }
  var COLS_R = "row_no,kind,unit_id,unit_key,unit_text,resident,txn_date,amount,data,report_id";
  function rowsOf(rep, kind) {
    return fetchAll(function (a, b) {
      var q = SC.sb.from("pb_report_rows").select(COLS_R).eq("report_id", rep.id);
      if (kind) q = q.eq("kind", kind);
      return q.order("row_no").range(a, b);
    });
  }
  function rowsKind(kind) {
    return fetchAll(function (a, b) {
      return SC.sb.from("pb_report_rows").select(COLS_R).eq("kind", kind).order("txn_date", { ascending: false, nullsFirst: false }).order("id").range(a, b);
    });
  }
  function table(name, cols, order) {
    return fetchAll(function (a, b) { var q = SC.sb.from(name).select(cols || "*"); if (order) q = q.order(order, { ascending: false }); return q.range(a, b); });
  }
  // newest report among several kinds (e.g. the Dec 13 A140 "lease_expirations" beats the older "expirations")
  function latestAny(kinds) {
    return Promise.all(kinds.map(latest)).then(function (reps) {
      return reps.filter(Boolean).sort(function (a, b) { return String(b.as_of).localeCompare(String(a.as_of)) || String(b.file_name).localeCompare(String(a.file_name)); })[0] || null;
    });
  }
  function fromAny(kinds, cols, filter, xform) {
    return function () {
      return latestAny(kinds).then(function (rep) {
        if (!rep) return { rows: [], cols: cols, rep: null };
        return rowsOf(rep, rep.kind).then(function (rows) { if (xform) rows = rows.map(xform); return { rows: filter ? rows.filter(filter) : rows, cols: cols, rep: rep }; });
      });
    };
  }
  // every saved report of a kind (e.g. the one-day and the since-2025 Activity Consolidation), newest period first
  function fromAllReports(kind, cols, xform) {
    return function () {
      return SC.sb.from("pb_reports").select("*").eq("kind", kind).eq("status", "parsed").order("period_start", { ascending: false }).then(function (r) {
        if (r.error) throw r.error;
        var reps = r.data || [];
        if (!reps.length) return { rows: [], cols: cols, rep: null };
        return Promise.all(reps.map(function (rep) { return rowsOf(rep, kind).then(function (rows) { return rows.map(function (x) { return xform(x, rep); }); }); })).then(function (all) {
          return { rows: [].concat.apply([], all), cols: cols, rep: reps[0] };
        });
      });
    };
  }
  // a tab that shows the latest report of a kind
  function fromLatest(kind, cols, filter, rowKind) {
    return function () {
      return latest(kind).then(function (rep) {
        if (!rep) return { rows: [], cols: cols, rep: null };
        return rowsOf(rep, rowKind || kind).then(function (rows) { return { rows: filter ? rows.filter(filter) : rows, cols: cols, rep: rep }; });
      });
    };
  }
  function fromKind(kind, cols) {
    return function () { return rowsKind(kind).then(function (rows) { return { rows: rows, cols: cols || auto(rows), rep: null, many: true }; }); };
  }

  // ---------- columns ----------
  function C(k, l, t) { return { k: k, l: l, t: t || "text" }; }
  var UNIT = C("unit", "Unit", "unit");
  function val(r, k) {
    if (k.indexOf("|") > 0) { var alts = k.split("|"); for (var i = 0; i < alts.length; i++) { var v1 = val(r, alts[i]); if (v1 != null && v1 !== "") return v1; } return null; }
    if (k === "unit") return r.unit_key || (r.data && r.data.unit_text) || r.unit_text || "";
    if (k.indexOf("data.") === 0) { var v = r.data; k.slice(5).split(".").forEach(function (p) { v = v == null ? null : v[p]; }); return v; }
    return r[k];
  }
  function fmt(v, t) {
    if (v == null || v === "") return "";
    if (t === "money") return isNaN(Number(v)) ? String(v) : SC.money(Number(v));
    if (t === "date") return SC.day(v);
    if (t === "bool") return v === true ? "Yes" : v === false ? "" : String(v);
    if (t === "names") return (v || []).map(function (x) { return x && x.name ? x.name : x; }).join("; ");
    if (Array.isArray(v)) return v.filter(function (x) { return x != null; }).join(", ");
    if (typeof v === "object") return Object.keys(v).map(function (k) { return k + ": " + v[k]; }).join("; ");
    return String(v);
  }
  var MONEYK = /amount|total|debit|credit|balance|rent|actual|budget|variance|paid|due|deposit|net|cost|price|charge/i;
  function auto(rows) {
    var keys = [], seen = {};
    rows.slice(0, 200).forEach(function (r) { Object.keys(r.data || {}).forEach(function (k) { if (!seen[k]) { seen[k] = 1; keys.push(k); } }); });
    var cols = [];
    if (rows.some(function (r) { return r.unit_key; })) cols.push(UNIT);
    keys.forEach(function (k) {
      if (/^(unit_key|unit_text|bld|unit)$/.test(k) && cols[0] === UNIT) return;
      var sample = rows.map(function (r) { return r.data && r.data[k]; }).filter(function (v) { return v != null && v !== ""; }).slice(0, 20);
      var t = "text";
      if (sample.length && sample.every(function (v) { return typeof v === "number"; })) t = MONEYK.test(k) ? "money" : "num";
      else if (sample.length && sample.every(function (v) { return /^\d{4}-\d{2}-\d{2}/.test(String(v)); })) t = "date";
      cols.push(C("data." + k, k.replace(/_/g, " "), t));
    });
    return cols;
  }

  // ---------- render ----------
  var state = { tab: null, rows: [], cols: [], sort: null, dir: 1, q: "" };
  // Property filter on the Occupancy page (Dec 22 2026). Rows are tagged with their unit's property;
  // PropertyBoss rows that belong to no other property are Stone Creek apartments.
  var unitProp = null, propNames = {};
  function loadUnitProps() {
    if (PAGE !== "occupancy") return Promise.resolve();
    return SC.sb.from("units").select("id,property_id").limit(2000).then(function (u) {
      unitProp = {}; (u.data || []).forEach(function (x) { unitProp[x.id] = x.property_id; });
      return SC.sb.from("properties").select("id,name,sort_order").order("sort_order").then(function (p) {
        var s = $("fprop"); if (!s) return;
        (p.data || []).forEach(function (x) { propNames[x.id] = x.name; if (s.options.length < 99 && ![].some.call(s.options, function (o) { return o.value === x.id; })) SC.option(s, x.id, x.name); });
      });
    }, function () { unitProp = {}; });
  }
  function rowProp(r) {
    if (r._prop_id) return r._prop_id;
    if (r.unit_id && unitProp && unitProp[r.unit_id]) return unitProp[r.unit_id];
    var t = String(r.unit_key || r.unit_text || (r.data && (r.data.unit_text || r.data.property || r.data.unit)) || "");
    var ids = Object.keys(propNames);
    for (var i = 0; i < ids.length; i++) { var n = propNames[ids[i]]; if (ids[i] !== SCP && n && t.toLowerCase().indexOf(n.toLowerCase().replace(/ rd$/, "")) === 0) return ids[i]; }
    return SCP;
  }
  function propRows(rows) {
    var s = PAGE === "occupancy" ? $("fprop") : null, pf = s ? s.value : "";
    return pf ? rows.filter(function (r) { return rowProp(r) === pf; }) : rows;
  }
  function source(res, tab) {
    var s = $("source"); s.textContent = "";
    if (res.rep) {
      var r = res.rep, ck = r.checks || [], bad = ck.filter(function (c) { return !c[1]; }).length;
      s.appendChild(document.createTextNode("PropertyBoss " + (r.code || "") + " " + (r.title || r.kind) + ", as of " + SC.day(r.as_of) +
        (r.period_start ? " (period " + SC.day(r.period_start) + " to " + SC.day(r.period_end) + ")" : "") + ". File: " + r.file_name + ". "));
      if (ck.length) { var b = el("span", "badge " + (bad ? "denied" : "done"), bad ? bad + " total check(s) off" : "Totals match the report (" + ck.length + " checks)"); s.appendChild(b); }
    } else if (res.many) s.textContent = "All PropertyBoss exports of this kind, newest first; the same line in two exports is kept once.";
    if (tab.note) { var n = el("p", "hint", tab.note); s.appendChild(n); }
  }
  function draw() {
    var cols = state.cols, th = $("thead"), tb = $("tbody"), tf = $("tfoot");
    th.textContent = ""; tb.textContent = ""; tf.textContent = "";
    cols.forEach(function (c, i) {
      var h = el("th", c.t === "money" || c.t === "num" ? "num" : null, c.l);
      h.tabIndex = 0;
      if (state.sort === i) h.appendChild(el("span", "arrow", state.dir > 0 ? "\u25B2" : "\u25BC"));
      var go = function () { state.dir = state.sort === i ? -state.dir : 1; state.sort = i; draw(); };
      h.addEventListener("click", go); h.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
      th.appendChild(h);
    });
    var q = state.q.toLowerCase();
    var rows = propRows(state.rows).filter(function (r) {
      if (!q) return true;
      return cols.some(function (c) { return fmt(val(r, c.k), c.t).toLowerCase().indexOf(q) >= 0; });
    });
    if (state.sort != null) {
      var c = cols[state.sort];
      rows = rows.slice().sort(function (a, b) {
        var x = val(a, c.k), y = val(b, c.k);
        if (c.t === "money" || c.t === "num") { x = Number(x) || 0; y = Number(y) || 0; return (x - y) * state.dir; }
        return String(x == null ? "" : x).localeCompare(String(y == null ? "" : y), undefined, { numeric: true }) * state.dir;
      });
    }
    var sums = cols.map(function () { return 0; });
    rows.forEach(function (r) {
      var tr = el("tr");
      cols.forEach(function (c, i) {
        var v = val(r, c.k), td = el("td", c.t === "money" || c.t === "num" ? "num" : (c.t === "unit" ? "unitcol" : (c.t === "wrap" ? "wrapnote" : null)));
        if (c.t === "unit" && r.unit_id) { var a = el("a", null, String(v)); a.href = "../unit/?u=" + encodeURIComponent(r.unit_id); td.appendChild(a); }
        else td.textContent = fmt(v, c.t);
        if (c.t === "money" && v != null && !isNaN(Number(v))) sums[i] += Number(v);
        tr.appendChild(td);
      });
      if (state.tab && state.tab.onRow) { tr.tabIndex = 0; tr.classList.add("clickable"); tr.addEventListener("click", function () { state.tab.onRow(r); }); tr.addEventListener("keydown", function (e) { if (e.key === "Enter") state.tab.onRow(r); }); }
      tb.appendChild(tr);
    });
    if (rows.length && cols.some(function (c) { return c.t === "money"; })) {
      var fr = el("tr");
      cols.forEach(function (c, i) { fr.appendChild(el("td", c.t === "money" ? "num" : null, i === 0 ? "Total (" + rows.length + ")" : c.t === "money" ? SC.money(Math.round(sums[i] * 100) / 100) : "")); });
      tf.appendChild(fr);
    }
    $("count").textContent = rows.length + (rows.length === 1 ? " row" : " rows") + (q ? " match" : "");
  }
  function empty(tab, err) {
    var e = $("empty"); e.textContent = ""; e.hidden = false; $("tablebox").hidden = true;
    var b = el("div", "box " + (err ? "warn" : "info"));
    if (err) b.textContent = "Could not load: " + (err.message || err);
    else { b.appendChild(el("strong", null, (tab.loadedEmpty ? "Report loaded, no lines" : WAIT) + ". ")); b.appendChild(document.createTextNode(tab.empty || "This section fills in when the matching PropertyBoss report is imported.")); }
    e.appendChild(b);
  }
  function openTab(tab) {
    state.tab = tab; state.sort = null; state.q = ""; $("q").value = "";
    [].slice.call(document.querySelectorAll("#pbtabs .tab")).forEach(function (t) { t.setAttribute("aria-selected", String(t.getAttribute("data-id") === tab.id)); });
    $("source").textContent = ""; $("count").textContent = "Loading..."; $("raw").hidden = true;
    if (history.replaceState) history.replaceState(null, "", "#" + tab.id);
    tab.load().then(function (res) {
      if (state.tab !== tab) return;
      state.rows = res.rows || []; state.cols = res.cols && res.cols.length ? res.cols : auto(state.rows);
      if (tab.kpis) tab.kpis(res); else $("kpis").textContent = "";
      source(res, tab);
      if (!state.rows.length) { $("count").textContent = ""; empty(tab); return; }
      $("empty").hidden = true; $("tablebox").hidden = false; draw();
    }).catch(function (e) { $("count").textContent = ""; empty(tab, e); });
  }
  function kpis(list) {
    var k = $("kpis"); k.textContent = "";
    list.forEach(function (x) { var d = el("div", "kpi"); d.appendChild(el("div", "k", x[0])); d.appendChild(el("div", "v", x[1])); k.appendChild(d); });
  }
  function csv() {
    var cols = state.cols, lines = [cols.map(function (c) { return c.l; })];
    propRows(state.rows).forEach(function (r) { lines.push(cols.map(function (c) { return fmt(val(r, c.k), c.t === "money" ? "num" : c.t); })); });
    var text = lines.map(function (l) { return l.map(function (x) { x = String(x == null ? "" : x); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(","); }).join("\n");
    var a = el("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = (PAGE + "-" + (state.tab && state.tab.id) + "-" + SC.todayISO() + ".csv"); document.body.appendChild(a); a.click(); a.remove();
  }
  function showRaw(rep) {
    var box = $("raw"); box.hidden = false; box.textContent = "";
    box.appendChild(el("h2", null, (rep.code || "") + " " + (rep.title || rep.kind) + " (" + rep.file_name + ")"));
    var pre = el("pre", "raw", "Loading..."); box.appendChild(pre);
    fetchAll(function (a, b) { return SC.sb.from("pb_report_lines").select("line_no,text").eq("report_id", rep.id).order("line_no").range(a, b); }).then(function (ls) {
      pre.textContent = ls.length ? ls.map(function (l) { return l.text; }).join("\n") : "(no text stored)";
      box.scrollIntoView({ behavior: "smooth" });
    }).catch(function (e) { pre.textContent = "Could not load: " + e.message; });
  }
  function library(audience) {
    return {
      id: audience === "owner" ? "owner-library" : "library", label: audience === "owner" ? "Owner report library" : "Report library",
      note: "Every PropertyBoss export imported so far. Tap a report to read its text (phone numbers, emails and long ID numbers are masked).",
      empty: "No reports imported yet.",
      load: function () {
        return table("pb_reports", "id,code,kind,title,file_name,as_of,period_start,period_end,audience,status,row_count,checks,loaded_at", "as_of").then(function (rs) {
          rs = rs.filter(function (r) { return r.audience === audience && r.status === "parsed"; });   // ignored/blank prints (status raw) are not listed
          var rows = rs.map(function (r) {
            var ck = r.checks || [], bad = ck.filter(function (c) { return !c[1]; }).length;
            return { data: { code: r.code, kind: r.kind, title: r.title, file: r.file_name, as_of: r.as_of, rows: r.row_count, status: r.status,
                             checks: ck.length ? (bad ? bad + " off of " + ck.length : "all " + ck.length + " OK") : "" }, rep: r };
          });
          return { rows: rows, cols: [C("data.code", "Code"), C("data.kind", "Kind"), C("data.title", "Title", "wrap"), C("data.as_of", "As of", "date"), C("data.rows", "Rows", "num"),
                                      C("data.checks", "Totals check"), C("data.status", "Status"), C("data.file", "File", "wrap")], rep: null };
        });
      },
      onRow: function (r) { showRaw(r.rep); }
    };
  }

  // ---------- pages ----------
  var RR = [UNIT, C("data.unit_type", "Type"), C("resident", "Resident"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"),
            C("data.market_rent", "Market rent", "money"), C("data.lease_rent", "Lease rent", "money"), C("data.deposits_held", "Deposits held", "money"), C("data.balance", "Balance", "money")];
  var EXP = [C("data.month|data.group_month", "Report month"), UNIT, C("resident", "Resident"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"),
             C("data.move_out_planned|data.planned_move_out", "Planned move-out", "date"), C("data.move_out_date", "Move-out", "date"), C("data.renewal_date", "Renewal", "date"),
             C("data.lease_rent", "Lease rent", "money"), C("data.market_rent", "Market rent", "money"), C("data.loss_to_lease", "Loss to lease", "money"),
             C("data.prev_change_date|data.prior_change_date", "Last change", "date"), C("data.prev_amount|data.prior_amount", "Previous rent", "money")];
  var EXPK = ["lease_expirations", "expirations"];
  function leaseKey(r) { return [r.unit_key || r.unit_id || "", r.resident || "", r.data.lease_start || "", r.data.lease_end || ""].join("|"); }
  function planned(r) { return r.data.move_out_planned || r.data.planned_move_out || r.data.move_out_date; }
  function daysBetween(a, b) { return Math.round((new Date(b) - new Date(a)) / 864e5); }
  // Dec 13 batch: delinquency, aging, account status, tenant lists, lease activity
  function sum(rows, k) { var t = 0; rows.forEach(function (r) { t += Number(val(r, k)) || 0; }); return Math.round(t * 100) / 100; }
  var DELQ = [UNIT, C("resident", "Tenant"), C("data.status", "Status"), C("data.b30", "0-30", "money"), C("data.b60", "31-60", "money"), C("data.b90", "61-90", "money"),
              C("data.b90plus", "Over 90", "money"), C("data.total", "Total owed", "money"), C("data.comment", "Comment", "wrap")];
  var DELQP = [UNIT, C("resident", "Tenant"), C("data.status", "Status"), C("data.b30", "0-30", "money"), C("data.b60", "31-60", "money"), C("data.b90", "61-90", "money"),
               C("data.b90plus", "Over 90", "money"), C("data.prepaid", "Prepaid", "money"), C("data.total", "Net balance", "money"), C("data.comment", "Comment", "wrap")];
  var AGE = [UNIT, C("resident", "Tenant"), C("data.account_type", "Account"), C("data.date", "Charge date", "date"), C("data.transaction", "Charge"), C("data.amount", "Charge amount", "money"),
             C("data.paid_on_item", "Paid on it", "money"), C("data.unpaid", "Still owed", "money"), C("data.bucket_label", "Age")];
  var BUCKET = { b0_30: "0-30 days", b31_60: "31-60 days", b61_90: "61-90 days", b90plus: "Over 90 days" };
  function ageX(r) { var d = Object.assign({}, r.data); d.bucket_label = BUCKET[d.bucket] || d.bucket; return Object.assign({}, r, { data: d }); }
  var ACCT = [UNIT, C("resident", "Tenant"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"), C("data.starting_balance", "Starting balance", "money"),
              C("data.charges", "Charges", "money"), C("data.payments", "Payments", "money"), C("data.ending_balance", "Ending balance", "money"), C("data.rent_due", "Rent due lines", "money")];
  var RRC = [UNIT, C("data.unit_type", "Type"), C("data.primary_resident", "Resident"), C("data.market_rent", "Market rent", "money"), C("data.rent_due", "Rent due", "money"),
             C("data.credits_total", "Credits", "money"), C("data.lease_rent", "Net monthly rent", "money"), C("data.balance", "Balance", "money")];
  function actX(r) { var d = Object.assign({}, r.data), a = d.dates || [], m = d.amounts || []; d.d1 = a[0]; d.d2 = a[1]; d.d3 = a[2]; d.market = m[0]; d.lease = m[1]; return Object.assign({}, r, { data: d }); }
  function act(sections) { return function (r) { return sections.indexOf(r.data.section) >= 0; }; }
  var ACT_IN = [UNIT, C("resident", "Tenant"), C("data.d1", "Starts", "date"), C("data.d2", "Ends", "date"), C("data.market", "Market", "money"), C("data.lease", "Lease rent", "money"), C("data.deposits_held", "Deposits held", "money"), C("data.balance", "Balance", "money")];
  var ACT_OUT = [UNIT, C("resident", "Tenant"), C("data.section", "Type"), C("data.d1", "Notice given", "date"), C("data.d2", "Move-out", "date"), C("data.lease", "Lease rent", "money"), C("data.deposits_held", "Deposits held", "money"), C("data.balance", "Balance", "money")];
  var ACT_TR = [UNIT, C("resident", "Tenant"), C("data.d1", "Starts", "date"), C("data.d2", "Ends", "date"), C("data.lease", "Lease rent", "money"), C("data.deposits_held", "Deposits held", "money"), C("data.balance", "Balance", "money")];
  var ACT_RN = [UNIT, C("resident", "Tenant"), C("data.d1", "Lease start", "date"), C("data.d2", "Prior end", "date"), C("data.d3", "New end", "date"), C("data.deposits_held", "Deposits held", "money"), C("data.balance", "Balance", "money")];
  var PAGES = {
    receipts: { owner: false, tabs: [
      { id: "receipts", label: "Receipts by unit", note: "Needs a PropertyBoss receipts list by unit (payment register). The loaded B525 deposit batches and B320 receipts by charge are totals per deposit or per charge, with no unit on each line, so they cannot fill this list; see the Deposit batches and Receipts by charge tabs.", empty: "Not loaded yet: needs a PropertyBoss receipts list by unit (payment register). Deposit batches (B525) and receipts by charge (B320) are loaded on the other tabs, but they have no unit on each line.",
        load: function () {
          return table("pb_receipts", "unit_id,unit_text,received_date,method,charge_applied,deposit_number,amount", "received_date").then(function (rows) {
            rows = rows.map(function (r) { return { unit_id: r.unit_id, unit_key: r.unit_text, data: r }; });
            return { rows: rows, many: true, cols: [UNIT, C("data.received_date", "Received", "date"), C("data.method", "Method"), C("data.charge_applied", "Applied to"), C("data.deposit_number", "Deposit #"), C("data.amount", "Amount", "money")] };
          });
        } },
      { id: "batches", label: "Deposit batches", empty: "Needs the PropertyBoss Transactions For Deposit (B525) export.",
        load: fromKind("deposit_batches", [C("data.section", "Type"), C("data.deposit_number", "Deposit #"), C("data.date_opened", "Opened", "date"), C("data.date_closed", "Closed", "date"), C("data.total", "Total", "money"), C("data.is_cash", "Cash", "bool"), C("data.comment", "Comment", "wrap")]),
        kpis: function (res) { var t = 0, c = 0; res.rows.forEach(function (r) { t += Number(r.data.total) || 0; if (r.data.is_cash) c += Number(r.data.total) || 0; }); kpis([["Batches", String(res.rows.length)], ["Total", SC.money(t)], ["Cash", SC.money(c)]]); } },
      { id: "bycharge", label: "Receipts by charge", empty: "Needs the PropertyBoss Deposit Summary (B320) export.",
        load: fromLatest("receipts_by_charge", [C("data.community", "Community"), C("data.txn_name", "Charge"), C("data.building", "Building"), C("data.applied_at_close", "Applied at close", "money"), C("data.applied_as_of", "Applied as of", "money")]) }
    ] },
    moves: { owner: false, tabs: [
      { id: "movein", label: "Move-ins", note: "PropertyBoss Lease Activity (A110): move-ins 1/1/2025 to the report date.", empty: "Needs the PropertyBoss Lease Activity (A110) export.",
        load: fromAny(["lease_activity"], ACT_IN, act(["Move-Ins"]), actX), kpis: function (res) { kpis([["Move-ins", String(res.rows.length)], ["Deposits held", SC.money(sum(res.rows, "data.deposits_held"))]]); } },
      { id: "moveout", label: "Move-outs", note: "A110: move-outs, evictions and skips, with the deposit held and balance at move-out.", empty: "Needs the PropertyBoss Lease Activity (A110) export.",
        load: fromAny(["lease_activity"], ACT_OUT, act(["Move-Outs", "Evicted", "Skipped"]), actX), kpis: function (res) { kpis([["Move-outs", String(res.rows.length)], ["Balance owed at move-out", SC.money(sum(res.rows, "data.balance"))]]); } },
      { id: "moveoutreasons", label: "Move-out reasons (A186)", note: "PropertyBoss Move Out Comments (A186), 1/1/2025 to 12/13/2026: one line per reason given (a move-out can give more than one reason). The report has reason codes only, no free-text comments.",
        empty: "Needs the PropertyBoss Move Out Comments (A186) export.",
        load: fromAny(["move_out_reasons"], [UNIT, C("data.reason", "Reason"), C("data.lease_contact", "Tenant(s)", "wrap"), C("data.lease_start", "Lease start", "date"), C("data.cancel_date", "Moved out", "date")]),
        kpis: function (res) { var k = {}, by = {}; res.rows.forEach(function (r) { k[(r.data.unit_key || "") + "|" + r.data.lease_start + "|" + r.data.cancel_date] = 1; by[r.data.reason] = (by[r.data.reason] || 0) + 1; });
          var top = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; })[0]; kpis([["Reasons given", String(res.rows.length)], ["Move-outs", String(Object.keys(k).length)], ["Top reason", top ? top + " (" + by[top] + ")" : "-"]]); } },
      { id: "transfers", label: "Transfers", empty: "Needs the PropertyBoss Lease Activity (A110) export.", load: fromAny(["lease_activity"], ACT_TR, act(["Transfers"]), actX) },
      { id: "renewed", label: "Renewals done", empty: "Needs the PropertyBoss Lease Activity (A110) export.", load: fromAny(["lease_activity"], ACT_RN, act(["Renewals"]), actX) },
      { id: "notices2", label: "Notices given", empty: "Needs the PropertyBoss Lease Activity (A110) export.", load: fromAny(["lease_activity"], ACT_OUT, act(["Notices Given in Period"]), actX) },
      { id: "affordable", label: "Affordable moves (C232)", empty: "No affordable-housing move-ins or move-outs from 1/1/2025 to 12/13/2026 (the PropertyBoss report C232 is empty).",
        load: fromAny(["affordable_moves"], [UNIT, C("data.section", "Type")]) },
      { id: "moves", label: "Other move report", empty: "Needs the PropertyBoss move-in / move-out report.", load: fromKind("moves") },
      { id: "planned", label: "Planned move-outs", note: "From the latest lease expiration list (A140): units with a planned or actual move-out date.",
        empty: "Needs the PropertyBoss lease expiration (A140) export.",
        load: fromAny(EXPK, EXP, planned) },
      { id: "recent", label: "Recent move-ins", note: "From the latest rent roll: leases that started in the 90 days before the report date.", empty: "Needs the PropertyBoss rent roll (A410) export.",
        load: function () { return fromLatest("rent_roll", RR)().then(function (res) { if (res.rep) res.rows = res.rows.filter(function (r) { var d = r.data.lease_start; return d && daysBetween(d, res.rep.as_of) >= 0 && daysBetween(d, res.rep.as_of) <= 90; }); return res; }); } }
    ] },
    leases: { owner: false, tabs: [
      { id: "expirations", label: "Lease expirations", empty: "Needs the PropertyBoss lease expiration (A140) export.", load: fromAny(EXPK, EXP),
        kpis: function (res) { var soon = 0, rep = res.rep; var one = {}, ren = {}; res.rows.forEach(function (r) { var k = leaseKey(r); if (!one[k]) { one[k] = 1; if (rep && r.data.lease_end && daysBetween(rep.as_of, r.data.lease_end) <= 60) soon++; } if (r.data.renewal_date) ren[k] = 1; });
          var nl = Object.keys(one).length; kpis([["Leases on list", String(nl) + (nl !== res.rows.length ? " (" + res.rows.length + " report lines; a lease is listed under each month group it falls in)" : "")], ["End within 60 days of report", String(soon)], ["With a renewal date", String(Object.keys(ren).length)]]); } },
      { id: "renewals", label: "Renewals", note: "Leases on the expiration list that have a renewal date.", empty: "Needs the PropertyBoss lease expiration (A140) export.",
        load: fromAny(EXPK, EXP, function (r) { return r.data.renewal_date; }) },
      { id: "notices", label: "Notices", empty: "Needs the PropertyBoss notices / renewal letters report.", load: fromKind("notices") },
      { id: "listing", label: "Current lease listing", empty: "Needs the PropertyBoss Current Lease Listing (A158) export.",
        note: "Names only here; phones and emails are on Tenants and the unit page for the office manager and admins.",
        load: fromLatest("lease_listing", [UNIT, C("data.status", "Status"), C("data.residents", "Residents", "names"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"), C("data.lease_rent", "Rent", "money"), C("data.days", "Days", "num"), C("data.specs", "Unit specs", "wrap")]) },
      { id: "rentchg", label: "Rent changes (A154)", note: "PropertyBoss Lease Rent Changes History for current leases, as of 12/13/2026: every recorded rent change per lease.", empty: "Needs the PropertyBoss Lease Rent Changes History (A154) export.",
        load: fromAny(["lease_rent_changes"], [UNIT, C("resident", "Tenant"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"), C("data.market_rent", "Market rent", "money"), C("data.current_rent", "Current rent", "money"), C("data.repeating", "Repeating", "money"), C("data.n_changes", "Changes", "num"), C("data.history", "Change history", "wrap")], null,
          function (r) { r.data.history = (r.data.changes || []).map(function (c) { return SC.day(c.effective) + ": " + (c.previous == null ? "--" : SC.money(c.previous)) + " to " + (c["new"] == null ? "--" : SC.money(c["new"])); }).join("; "); return r; }),
        kpis: function (res) { kpis([["Leases", String(res.rows.length)], ["Current rent", SC.money(sum(res.rows, "data.current_rent"))], ["Rent changes", String(sum(res.rows, "data.n_changes"))]]); } },
      { id: "renewoffers", label: "Renewal offers (A156)", note: "PropertyBoss Renewal Report on its default settings: due-by dates run 2017 to 2024, so these are old renewal offers, not upcoming ones. PropertyBoss can't rerun this report with dates; for upcoming renewals use the Lease expirations tab (A140).", empty: "Needs the PropertyBoss Renewal Report (A156) export.",
        load: fromAny(["renewals"], [UNIT, C("resident", "Tenant"), C("data.total", "Current total", "money"), C("data.new_rent", "New rent", "money"), C("data.increase", "Increase", "money"), C("data.additional_deposit", "Extra deposit", "money"), C("data.due_by", "Due by", "date")]) },
      { id: "unitrentchg", label: "Rent by month (A155)", note: "PropertyBoss Unit Rent Changes, 1/1/2025 to 12/13/2026 (the rerun with dates; it replaces the ignored print). One line per lease per month with the rent PropertyBoss charged. It printed no previous-rent or subsidy figures, so this is a rent history, not a list of increases.", empty: "Needs the PropertyBoss Unit Rent Changes (A155) export.",
        load: fromAny(["unit_rent_changes"], [UNIT, C("resident", "Tenant"), C("data.lease_start", "Lease start", "date"), C("data.market_rent", "Market rent", "money"), C("data.txn_date", "Month", "date"), C("data.amount", "Rent", "money"), C("data.additional", "Total", "money")]),
        kpis: function (res) { var L = {}, U = {}; res.rows.forEach(function (r) { L[(r.data.unit_text || "") + "|" + (r.data.lease_start || "")] = 1; U[r.data.unit_key || r.data.unit_text] = 1; }); kpis([["Month lines", String(res.rows.length)], ["Leases", String(Object.keys(L).length)], ["Units", String(Object.keys(U).length)]]); } },
      { id: "unitrentalt", label: "Rent by month, 2nd print (A155)", note: "A second PropertyBoss Unit Rent Changes print with the same dates (1/1/2025 to 12/13/2026), printed about an hour after the first. It lists a different set of leases (229 here vs 250 on the first print; 3,518 lines match), so it is kept beside the first print, not in place of it.", empty: "Needs the second PropertyBoss Unit Rent Changes (A155) print.",
        load: fromAny(["unit_rent_changes_alt"], [UNIT, C("resident", "Tenant"), C("data.lease_start", "Lease start", "date"), C("data.market_rent", "Market rent", "money"), C("data.txn_date", "Month", "date"), C("data.amount", "Rent", "money"), C("data.additional", "Total", "money")]),
        kpis: function (res) { var L = {}, U = {}; res.rows.forEach(function (r) { L[(r.data.unit_text || "") + "|" + (r.data.lease_start || "")] = 1; U[r.data.unit_key || r.data.unit_text] = 1; }); kpis([["Month lines", String(res.rows.length)], ["Leases", String(Object.keys(L).length)], ["Units", String(Object.keys(U).length)]]); } },
      { id: "leaseoptions", loadedEmpty: true, label: "Lease options (A241)", empty: "PropertyBoss printed Lease Options Expiration (A241) for 1/1/2025 to 12/31/2027 on 12/13/2026 with headings only: no lease options on file.",
        load: fromAny(["lease_options"], [UNIT]) },
      { id: "history", label: "Lease history", empty: "Needs the PropertyBoss lease history (past leases) export.", load: fromKind("lease_history") }
    ] },
    occupancy: { owner: false, tabs: [
      { id: "occupancy", label: "Occupancy", note: "The totals above the table cover all PropertyBoss records (Stone Creek apartments plus Sugarmill, 606 Cold Water Creek, Frank Pichon and Sawmill Rd). Holdovers (lease past its end date, tenant still living there and billed) count as occupied, the same way PropertyBoss's rent roll, Tenants, Rent roll and Owner view count them; 'Unexpired leases only' is the A310 'not vacant' count. Tenants, Rent roll and Owner view default to Stone Creek apartments only, which leaves out the 4 other records. PropertyBoss Suite Occupancy (A310), newest print. Here 'vacant' means no unexpired lease, so holdover leases past their end date count as vacant. On the 12/13/2026 print, 194 rows (190 Stone Creek plus Sugarmill, 606 Cold Water Creek, Frank Pichon and Sawmill Rd); 44 show vacant: 37 Stone Creek holdovers still living there, 5 Stone Creek units with no one living there, and Frank Pichon and Sawmill Rd.", empty: "Needs the PropertyBoss Suite Occupancy (A310) export.",
        load: function () { return fromLatest("occupancy", [UNIT, C("data.vacant", "Vacant", "bool"), C("resident", "Resident"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"), C("data.held_for", "Held for")])().then(function (res) {
          // Tag each row with the unit's property and current rent-roll status, so holdovers (A310 'vacant' = no unexpired lease) can be told from truly vacant units.
          return SC.sb.from("units").select("id,status,property_id,properties(name)").then(function (u) {
            var m = {}; (u.data || []).forEach(function (x) { m[x.id] = x; });
            res.rows.forEach(function (r) { var x = m[r.unit_id]; r._status = x ? x.status : null; r._prop = x && x.properties ? x.properties.name : null; });
            return res;
          });
        }); },
        kpis: function (res) {
          var all = res.rows, n = all.length;
          var occAll = all.filter(function (r) { return !r.data.vacant || r._status === "occupied"; }).length;
          var unexp = all.filter(function (r) { return !r.data.vacant; }).length;
          var holdAll = all.filter(function (r) { return r.data.vacant && r._status === "occupied"; }).length;
          var sc = all.filter(function (r) { return r._prop === "Stone Creek Apartments"; });
          var occSc = sc.filter(function (r) { return !r.data.vacant || r._status === "occupied"; }).length;
          var pct = function (a, b) { return b ? Math.round(a * 1000 / b) / 10 + "%" : ""; };
          kpis([["All PropertyBoss records", String(n)], ["Occupied, includes holdovers", occAll + " (" + pct(occAll, n) + ")"], ["Vacant", String(n - occAll)],
                ["Holdovers counted as occupied", String(holdAll)], ["Unexpired leases only", String(unexp)],
                ["Stone Creek apartments only", sc.length ? occSc + " of " + sc.length + " occupied (" + pct(occSc, sc.length) + ")" : ""]]); } },
      { id: "vacant", label: "Vacant units", empty: "Needs the PropertyBoss Community Vacancy (A135) export.",
        load: fromLatest("vacancy", [UNIT, C("data.ready_status", "Ready?"), C("data.available_date", "Available", "date"), C("data.monthly_rate", "Rent", "money"), C("data.security_deposit", "Security deposit", "money"), C("data.attrs", "Unit", "wrap")]) },
      { id: "avail", label: "Available and on notice (A130)", note: "PropertyBoss Unit Availability and Pre-Leased, as of 12/13/2026. Date is the vacant-since date, or the move-out date for units on notice.", empty: "Needs the PropertyBoss Unit Availability (A130) export.",
        load: fromAny(["unit_availability"], [C("data.section", "Status"), UNIT, C("data.unit_type", "Type"), C("data.market_rent", "Market rent", "money"), C("data.date", "Vacant since / move-out", "date"), C("data.days_vacant", "Days", "num"), C("data.make_ready_open_count", "Make-ready steps open", "num"), C("data.comments", "Comments", "wrap")]),
        kpis: function (res) { var v = res.rows.filter(function (r) { return /Vacant/.test(r.data.section); }).length; kpis([["Vacant", String(v)], ["On notice", String(res.rows.length - v)], ["Market rent", SC.money(sum(res.rows, "data.market_rent"))]]); } },
      { id: "unitstatus", label: "Unit status by size (A168)", note: "PropertyBoss Unit Status Report, as of 12/13/2026, summarized by square footage. The report has no unit numbers. A blank size means units with no square footage on file.", empty: "Needs the PropertyBoss Unit Status (A168) export.",
        load: fromAny(["unit_status"], [C("data.sq_ft_type", "Sq ft"), C("data.units", "Units", "num"), C("data.occupied", "Occupied", "num"), C("data.vacant", "Vacant", "num"), C("data.on_notice", "On notice", "num"), C("data.avg_market", "Avg market", "money"), C("data.avg_actual", "Avg rent", "money"), C("data.occupied_pct", "Occupied %", "num")], function (r) { return r.data.row_type === "summary"; }),
        kpis: function (res) { kpis([["Units", String(sum(res.rows, "data.units"))], ["Occupied", String(sum(res.rows, "data.occupied"))], ["Vacant", String(sum(res.rows, "data.vacant"))], ["On notice", String(sum(res.rows, "data.on_notice"))]]); } },
      { id: "readysum", label: "Ready units (A136)", note: "PropertyBoss Property Vacancy Summary, as of 12/13/2026, status Ready only.", empty: "Needs the PropertyBoss Property Vacancy Summary (A136) export.",
        load: fromAny(["vacancy_summary"], [UNIT, C("data.rent", "Rent", "money"), C("data.available", "Available", "date"), C("data.statuses", "Statuses")]) },
      { id: "unittypes", label: "Units by type (A311)", note: "PropertyBoss Units Reserved / Held by Unit Type, as of 12/13/2026. 'With current lease' counts unexpired leases only, as in A310. Nothing is held or reserved by unit type.", empty: "Needs the PropertyBoss Units Reserved / Held by Unit Type (A311) export.",
        load: fromAny(["units_held_by_type"], [C("data.property", "Building"), C("data.unit_type", "Unit type"), C("data.count", "Units", "num"), C("data.total", "With current lease", "num")]),
        kpis: function (res) { kpis([["Units", String(sum(res.rows, "data.count"))], ["With current lease", String(sum(res.rows, "data.total"))], ["Unit types", String(res.rows.length)]]); } },
      { id: "snapshot", label: "Occupancy snapshot (A312)", note: "PropertyBoss Suite Occupancy Snapshot, as of 12/13/2026: one line per unit slot, by building. The grid has no unit numbers, PropertyBoss failed to load its summary section, and 2 slots that wrap on the print are not counted. Same lease basis as A310.", empty: "Needs the PropertyBoss Suite Occupancy Snapshot (A312) export.",
        load: fromAny(["suite_snapshot"], [C("data.property", "Building"), C("data.status", "Status"), C("resident", "Tenant")]),
        kpis: function (res) { var o = res.rows.filter(function (r) { return r.data.status === "occupied"; }).length; kpis([["Slots", String(res.rows.length)], ["With current lease", String(o)], ["No current lease", String(res.rows.length - o)]]); } },
      { id: "status", label: "Community status", empty: "Needs the PropertyBoss Community Status Summary (A450) export.",
        load: fromLatest("community_status", [C("data.section", "Section"), C("data.metric", "Measure"), C("data.value", "Value"), C("data.pct", "Percent / note"), C("data.detail", "Detail", "wrap")]) }
    ] },
    delinquency: { owner: false, tabs: [
      { id: "delinq", label: "Delinquent rent (A511)", note: "Source: PropertyBoss Delinquent Rent (A511), 12/13/2026. All accounts with rent past due, including past leases, accounts sent to collections and other properties, so it includes former tenants and accounts sent to collections. It is larger than the Owner view and Tenants figures. Owner view and Tenants use current Stone Creek lease balances on the rent roll: Owner view adds only balances over $0 (58 units), Tenants nets prepaid credits against what is owed.", empty: "Needs the PropertyBoss Delinquent Rent (A511) export.",
        load: fromAny(["delinquents"], DELQ), kpis: function (res) { kpis([["Accounts", String(res.rows.length)], ["Rent owed", SC.money(sum(res.rows, "data.total"))], ["0-30", SC.money(sum(res.rows, "data.b30"))], ["31-60", SC.money(sum(res.rows, "data.b60"))], ["61-90", SC.money(sum(res.rows, "data.b90"))], ["Over 90", SC.money(sum(res.rows, "data.b90plus"))]]); } },
      { id: "delinqpre", label: "Delinquents and prepaids (A510)", note: "Everyone who owes money (current, past, collections) and everyone who has paid ahead.", empty: "Needs the PropertyBoss Delinquents and Prepaids (A510) export.",
        load: fromAny(["delinquents_prepaids"], DELQP), kpis: function (res) { var owed = 0, pre = 0; res.rows.forEach(function (r) { var t = Number(r.data.b30 || 0) + Number(r.data.b60 || 0) + Number(r.data.b90 || 0) + Number(r.data.b90plus || 0); owed += t; pre += Number(r.data.prepaid) || 0; }); kpis([["Accounts", String(res.rows.length)], ["Owed", SC.money(owed)], ["Prepaid", SC.money(pre)], ["Net", SC.money(owed + pre)]]); } },
      { id: "lateaging", label: "Late payment aging (A180)", note: "Every unpaid charge, with its age. Totals tie to the delinquents report.", empty: "Needs the PropertyBoss Late Payment Aging (A180) export.",
        load: fromAny(["aging_items"], AGE, null, ageX), kpis: function (res) { var b = {}; res.rows.forEach(function (r) { b[r.data.bucket] = (b[r.data.bucket] || 0) + (Number(r.data.unpaid) || 0); }); kpis([["0-30 days", SC.money(b.b0_30 || 0)], ["31-60", SC.money(b.b31_60 || 0)], ["61-90", SC.money(b.b61_90 || 0)], ["Over 90", SC.money(b.b90plus || 0)], ["Total owed", SC.money(sum(res.rows, "data.unpaid"))]]); } },
      { id: "bytrans", label: "By charge (A512)", note: "Each tenant's unpaid charges, one line per charge, with the age of each. Totals tie to A510, A511 and A180.", empty: "Needs the PropertyBoss Delinquency by Transaction (A512) export.",
        load: fromAny(["delinquency_by_transaction"], [UNIT, C("resident", "Account"), C("data.status", "Status"), C("data.transaction", "Charge"), C("data.b30", "0-30", "money"), C("data.b60", "31-60", "money"), C("data.b90", "61-90", "money"), C("data.b90plus", "Over 90", "money"), C("data.total", "Total", "money")]),
        kpis: function (res) { var by = {}; res.rows.forEach(function (r) { by[r.data.transaction] = (by[r.data.transaction] || 0) + (Number(r.data.total) || 0); }); var rent = by["Rent Due"] || 0, lf = by["Late Fee"] || 0, dep = 0; res.rows.forEach(function (r) { if (r.data.account_type === "prospect") dep += Number(r.data.total) || 0; });
          kpis([["Charges", String(res.rows.length)], ["Total owed", SC.money(sum(res.rows, "data.total"))], ["Rent", SC.money(rent)], ["Late fees", SC.money(lf)], ["Prospects", SC.money(dep)], ["Over 90", SC.money(sum(res.rows, "data.b90plus"))]]); } },
      { id: "latepay", label: "Late payments (A190)", note: "PropertyBoss Late Payment (A190): current leases whose rent is paid only through a date before the report date, with the last payment. Lease terms: rent due on the 1st, $50 late fee from the 4th day after.",
        empty: "Needs the PropertyBoss Late Payment (A190) export.",
        load: fromAny(["late_payments"], [UNIT, C("resident", "Tenant"), C("data.tenant_count", "People", "num"), C("data.lease_end", "Lease ends", "date"), C("data.balance", "Balance", "money"), C("data.last_payment", "Last payment", "date"), C("data.paid_thru", "Paid through", "date"), C("data.days_behind", "Days behind", "num")]),
        kpis: function (res) { var old = res.rows.filter(function (r) { return Number(r.data.days_behind) > 31; }); kpis([["Leases late", String(res.rows.length)], ["Balance", SC.money(sum(res.rows, "data.balance"))], ["Only December unpaid", String(res.rows.length - old.length)], ["More than a month behind", String(old.length)], ["Owed by those", SC.money(sum(old, "data.balance"))]]); } },
    ] },
    more: { owner: false, tabs: [
      { id: "opentx", label: "Open transactions (A574)", empty: "Needs the PropertyBoss Open Transactions (A574) export.",
        load: fromAny(["open_transactions"], [C("data.date", "Date", "date"), UNIT, C("data.primary", "Account", "wrap"), C("data.account_type", "Type"), C("data.transaction", "Item"), C("data.open_charge", "Open charge", "money"), C("data.open_payment", "Open payment", "money")]),
        kpis: function (res) { kpis([["Open charges", SC.money(sum(res.rows, "data.open_charge"))], ["Open payments", SC.money(sum(res.rows, "data.open_payment"))], ["Net", SC.money(sum(res.rows, "data.open_charge") + sum(res.rows, "data.open_payment"))]]); } },
      { id: "openchg", label: "Open charges (A576)", note: "PropertyBoss Open Charges Detail, 1/1/2025 to 12/13/2026: one line per charge with money still owed, grouped by kind of charge, with any payments applied to it.", empty: "Needs the PropertyBoss Open Charges Detail (A576) export.",
        load: fromAny(["open_charges"], [UNIT, C("data.txn_date", "Charge date", "date"), C("data.charge", "Charge"), C("data.account", "Account", "wrap"), C("data.charge_amount", "Charged", "money"), C("data.paid", "Paid", "money"), C("data.unpaid", "Still owed", "money"), C("data.payment_count", "Payments", "num")]),
        kpis: function (res) { kpis([["Open charges", String(res.rows.length)], ["Charged", SC.money(sum(res.rows, "data.charge_amount"))], ["Paid", SC.money(sum(res.rows, "data.paid"))], ["Still owed", SC.money(sum(res.rows, "data.unpaid"))]]); } },
      { id: "repeating", label: "Repeating charges (A440)", note: "PropertyBoss Repeating Charges, printed 12/14/2026: the monthly discounts and fees set to post on their own (senior, military and employee discounts, pet fees). Discounts are shown as positive amounts, as PropertyBoss prints them.", empty: "Needs the PropertyBoss Repeating Charges (A440) export.",
        load: fromAny(["repeating_charges"], [UNIT, C("resident", "Tenant"), C("data.transaction", "Charge"), C("data.amount", "Amount", "money"), C("data.last_postdate", "Last posted", "date"), C("data.next_postdate", "Next", "date")]),
        kpis: function (res) { var d = res.rows.filter(function (r) { return /Discount/.test(r.data.transaction); }); kpis([["Lines", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.amount"))], ["Discounts", String(d.length)], ["Discount total", SC.money(sum(d, "data.amount"))]]); } },
      { id: "prospects", label: "Prospects (P110)", note: "PropertyBoss Prospect Activity, 1/1/2025 to 12/13/2026. Names, status, source and dates only; addresses, phones and emails stay in PropertyBoss.", empty: "Needs the PropertyBoss Prospect Activity (P110) export.",
        load: fromAny(["prospect_activity"], [C("resident", "Prospect"), C("data.status", "Status"), C("data.source", "Source"), C("data.agent", "Agent"), C("data.entered", "Entered", "date"), C("data.visited", "Visited", "date"), C("data.activity_count", "Activities", "num"), C("data.last_activity", "Last activity", "date")]),
        kpis: function (res) { var n = function (st) { return String(res.rows.filter(function (r) { return r.data.status === st; }).length); }; kpis([["Prospects", String(res.rows.length)], ["Became residents", n("Resident")], ["Still prospects", n("Prospect")], ["Closed", n("Closed")]]); } },
      { id: "prosources", label: "Prospect sources (P120)", note: "PropertyBoss Prospect Source Analysis, 1/1/2025 to 12/13/2026. No source costs are set up in PropertyBoss.", empty: "Needs the PropertyBoss Prospect Source Analysis (P120) export.",
        load: fromAny(["prospect_sources"], [C("data.source", "Source"), C("data.prospects", "Prospects", "num"), C("data.resident", "Residents", "num"), C("data.prospect", "Still prospects", "num"), C("data.applicant", "Applicants", "num"), C("data.closed", "Closed", "num"), C("data.denied", "Denied", "num")]),
        kpis: function (res) { kpis([["Prospects", String(sum(res.rows, "data.prospects"))], ["Residents", String(sum(res.rows, "data.resident"))]]); } },
      { id: "proactivity", label: "Completed activity (P130)", note: "PropertyBoss Completed Activity Summary: prospect activities from 1/1/2025 to 12/13/2026, with the prior-year columns PropertyBoss prints.", empty: "Needs the PropertyBoss Completed Activity Summary (P130) export.",
        load: fromAny(["prospect_activity_summary"], [C("data.activity", "Activity"), C("data.period", "1/1/2025-12/13/2026", "num"), C("data.pct_of_ytd", "% of YTD"), C("data.prior_year", "2025", "num"), C("data.pct_of_last_year", "% of last year"), C("data.year_before", "2024", "num")]) },
      { id: "acctstatus", label: "Account status this month (A152)", note: "Charges and payments per lease for the month so far.", empty: "Needs the PropertyBoss Lease Account Status (A152) export.",
        load: fromAny(["lease_account_status"], ACCT), kpis: function (res) { kpis([["Accounts", String(res.rows.length)], ["Charges", SC.money(sum(res.rows, "data.charges"))], ["Payments", SC.money(sum(res.rows, "data.payments"))], ["Ending balances", SC.money(sum(res.rows, "data.ending_balance"))]]); } },
      { id: "rrcharges", label: "Rent roll charges and credits (A412)", empty: "Needs the PropertyBoss Rent Roll Charges and Credits (A412) export.",
        load: fromAny(["rent_roll_charges"], RRC), kpis: function (res) { kpis([["Units", String(res.rows.length)], ["Net monthly rent", SC.money(sum(res.rows, "data.lease_rent"))], ["Balances", SC.money(sum(res.rows, "data.balance"))]]); } },
      { id: "tenantlist", label: "Tenant list (A490)", note: "Names, lease start and monthly total only. Phones, employers and comments stay in PropertyBoss.", empty: "Needs the PropertyBoss Tenant List (A490) export.",
        load: fromAny(["tenant_list", "resident_list"], [UNIT, C("resident", "Name"), C("data.co_occupant", "Other occupant", "bool"), C("data.lease_start", "Lease start", "date"), C("data.total_charges", "Monthly total", "money"), C("data.move_in_amount", "Move-in amount", "money")]) },
      { id: "reschg", label: "Charges per resident (A492)", empty: "Needs the PropertyBoss Resident List With Charges (A492) export.",
        load: fromAny(["resident_charges"], [UNIT, C("resident", "Name"), C("data.lease_start", "Lease start", "date"), C("data.charges", "Charges", "names"), C("data.total", "Total", "money")]) },
      { id: "rentroll", label: "Rent roll", empty: "Needs the PropertyBoss rent roll (A410) export.", load: fromLatest("rent_roll", RR) },
      { id: "rrrec", label: "Rent roll with repeating charges", empty: "Needs the PropertyBoss A411 export.",
        load: fromLatest("rent_roll_recurring", [UNIT, C("data.unit_type", "Type"), C("resident", "Resident"), C("data.sqft", "Sq ft", "num"), C("data.market_rent", "Market rent", "money"), C("data.lease_rent", "Lease rent", "money"), C("data.other_recurring", "Other repeating", "money"), C("data.total_rent", "Total", "money"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date")]) },
      { id: "recurring", label: "Recurring charges", empty: "Needs the PropertyBoss A411 export or a recurring charges export.",
        load: function () {
          return Promise.all([fromLatest("rent_roll_recurring", [UNIT, C("data.charge_name", "Charge"), C("data.amount", "Amount", "money")], null, "recurring")(), table("pb_recurring_charges", "unit_id,unit_text,charge_name,amount,start_date,end_date,as_of", "as_of")]).then(function (x) {
            var rows = x[0].rows.concat(x[1].map(function (r) { return { unit_id: r.unit_id, unit_key: r.unit_text, data: r }; }));
            return { rows: rows, rep: x[0].rep, cols: [UNIT, C("data.charge_name", "Charge"), C("data.amount", "Amount", "money"), C("data.start_date", "Start", "date"), C("data.end_date", "End", "date")] };
          });
        } },
      { id: "deposits", label: "Deposits held", empty: "Needs the PropertyBoss rent roll (A410) or a deposits export.",
        load: function () {
          return Promise.all([fromLatest("rent_roll", [UNIT, C("resident", "Resident"), C("data.deposits_held", "Deposits held", "money")], function (r) { return Number(r.data.deposits_held) > 0; })(), table("pb_deposit_detail", "unit_id,unit_text,kind,amount,as_of", "as_of")]).then(function (x) {
            var rows = x[0].rows.concat(x[1].map(function (r) { return { unit_id: r.unit_id, unit_key: r.unit_text, data: { deposits_held: r.amount, kind: r.kind } }; }));
            return { rows: rows, rep: x[0].rep, cols: [UNIT, C("resident", "Resident"), C("data.kind", "Kind"), C("data.deposits_held", "Deposit held", "money")] };
          });
        } },
      { id: "openitems", label: "Open items (A/R)", empty: "Needs the PropertyBoss Accounts Receivable (A578) export.",
        load: fromLatest("open_items", [C("data.txn_date", "Date", "date"), UNIT, C("data.account_label", "Account", "wrap"), C("data.account_type", "Type"), C("data.txn_name", "Item"), C("data.lease_start", "Lease start", "date"), C("data.amount_due", "Amount due", "money"), C("data.comments", "Comments", "wrap")]) },
      { id: "aging", label: "Aged receivables", empty: "Needs the PropertyBoss aged receivables / delinquency export.",
        load: function () { return table("pb_aging", "unit_id,unit_text,as_of,bucket_current,bucket_30,bucket_60,bucket_90,bucket_90plus,total,former_resident", "as_of").then(function (rows) { return { many: true, rows: rows.map(function (r) { return { unit_id: r.unit_id, unit_key: r.unit_text, data: r }; }), cols: [UNIT, C("data.as_of", "As of", "date"), C("data.bucket_current", "Current", "money"), C("data.bucket_30", "30", "money"), C("data.bucket_60", "60", "money"), C("data.bucket_90", "90", "money"), C("data.bucket_90plus", "90+", "money"), C("data.total", "Total", "money"), C("data.former_resident", "Former", "bool")] }; }); } },
      { id: "ledgers", label: "Tenant ledgers", empty: "Needs the PropertyBoss tenant ledger export.",
        load: function () { return table("pb_ledger_items", "unit_id,unit_text,txn_date,txn_type,charge_code,description,amount,balance_after", "txn_date").then(function (rows) { return { many: true, rows: rows.map(function (r) { return { unit_id: r.unit_id, unit_key: r.unit_text, data: r }; }), cols: [UNIT, C("data.txn_date", "Date", "date"), C("data.txn_type", "Type"), C("data.charge_code", "Code"), C("data.description", "Description", "wrap"), C("data.amount", "Amount", "money"), C("data.balance_after", "Balance", "money")] }; }); } },
      { id: "fees", label: "Late fees and settings", empty: "Needs the PropertyBoss late fee / settings export.",
        load: function () { return Promise.all([table("late_fee_rules"), table("pb_settings", "key,value,as_of")]).then(function (x) { var rows = x[0].map(function (r) { return { data: { setting: "Late fee rule", value: Object.keys(r).filter(function (k) { return !/^(id|property_id|created_at|updated_at)$/.test(k); }).map(function (k) { return k + ": " + r[k]; }).join("; ") } }; }).concat(x[1].map(function (r) { return { data: { setting: r.key, value: r.value, as_of: r.as_of } }; })); return { rows: rows, cols: [C("data.setting", "Setting"), C("data.value", "Value", "wrap"), C("data.as_of", "As of", "date")] }; }); } },
      { id: "schedchg", label: "Scheduled charges Nov vs Dec (A420)", note: "PropertyBoss Scheduled Charges Comparison, printed 12/13/2026: contractual (scheduled) monthly charges per lease, November vs December. Scheduled amounts, not what was posted.", empty: "Needs the PropertyBoss Scheduled Charges Comparison (A420) export.",
        load: fromAny(["scheduled_charges_compare"], [UNIT, C("resident", "Tenant"), C("data.lease_start", "Lease start", "date"), C("data.lease_end", "Lease end", "date"), C("data.transaction", "Charge"), C("data.prev_amount", "November", "money"), C("data.cur_amount", "December", "money"), C("data.variance", "Change", "money")]),
        kpis: function (res) { var rent = res.rows.filter(function (r) { return r.data.transaction === "Rent Due"; }); kpis([["Charge lines", String(res.rows.length)], ["November", SC.money(sum(res.rows, "data.prev_amount"))], ["December", SC.money(sum(res.rows, "data.cur_amount"))], ["Change", SC.money(sum(res.rows, "data.variance"))], ["December rent", SC.money(sum(rent, "data.cur_amount"))]]); } },
      { id: "postedchg", loadedEmpty: true, label: "Posted charges comparison (A421)", empty: "PropertyBoss printed Posted Charges Comparison (A421) for 1/1/2025 to 12/13/2026 on 12/13/2026 as 16 blank pages: no charge lines, so it can't show whether December late fees were posted.",
        load: fromAny(["posted_charges_compare"], [UNIT]) },
      { id: "finaid", loadedEmpty: true, label: "Financial aid expected (A260)", empty: "PropertyBoss printed Financial Aid Expected (A260) for 1/1/2025 to 12/13/2026 with headings only: no financial aid or subsidy lines.",
        load: fromAny(["financial_aid"], [UNIT]) },
      { id: "workorders", label: "Work orders (A120)", note: "PropertyBoss Work Order Status, 1/1/2025 to 12/13/2026. Read-only list; maintenance requests are still paused. The report has no cost columns.", empty: "Needs the PropertyBoss Work Order Status (A120) export.",
        load: fromAny(["work_order_status"], [C("data.section", "Type"), C("data.work_order", "Work order"), C("data.entered", "Entered", "date"), C("data.scheduled", "Scheduled", "date"), UNIT, C("data.description", "Task", "wrap"), C("data.checklist", "Checklist"), C("data.assigned_to", "Assigned to"), C("data.status", "Status"), C("data.completed", "Completed", "date"), C("data.hours", "Hours", "num")]),
        kpis: function (res) { var done = res.rows.filter(function (r) { return /^Complet/.test(r.data.status || ""); }).length; kpis([["Work orders", String(res.rows.length)], ["Inspections", String(res.rows.filter(function (r) { return r.data.section === "Inspections"; }).length)], ["Open / pending", String(res.rows.length - done)], ["Completed", String(done)]]); } },
      { id: "wocomplete", label: "Work order completion (A125)", note: "PropertyBoss Work Order Completion summary, 1/1/2025 to 12/13/2026. Counts only; the report has no cost columns. PropertyBoss's own ending backlog (1,583) is 1 less than starting + new - completed (1,584).", empty: "Needs the PropertyBoss Work Order Completion (A125) export.",
        load: fromAny(["work_order_completion"], [C("data.category", "Category"), C("data.starting_backlog", "Starting backlog", "num"), C("data.new", "New", "num"), C("data.completed", "Completed", "num"), C("data.ending_backlog", "Ending backlog", "num"), C("data.manhours_completed", "Manhours", "num"), C("data.within_24h", "<= 24 h", "num"), C("data.within_48h", "<= 48 h", "num"), C("data.within_7d", "<= 7 days", "num"), C("data.over_7d", "> 7 days", "num")]) },
      library("staff")
    ] },
    books: { owner: true, tabs: [
      { id: "gl", label: "General ledger", view: "acct_gl", empty: "Needs the PropertyBoss general ledger export." },
      { id: "tb", label: "Trial balance", view: "acct_trial_balance", empty: "Needs the PropertyBoss trial balance export." },
      { id: "bills", label: "Bills (A/P)", view: "acct_bills", empty: "Needs the PropertyBoss accounts payable / bills export." },
      { id: "vendors", label: "Vendors", view: "acct_vendors", empty: "Needs the PropertyBoss vendor list export." },
      { id: "checks", label: "Check register", view: "acct_checks", empty: "Needs the PropertyBoss check register export." },
      { id: "bank", label: "Bank deposits", view: "acct_bank_deposits", empty: "Needs the PropertyBoss bank deposit / reconciliation export." },
      { id: "is", label: "Income statement", view: "acct_income_statement", empty: "Needs the PropertyBoss income statement export." },
      { id: "budget", label: "Budget vs actual", view: "acct_budget", empty: "Needs the PropertyBoss budget vs actual export." },
      { id: "collections", label: "Collections (A530)", note: "Owner only. Year-to-date rent charged, collected and owed per tenant, plus security deposits.", empty: "Needs the PropertyBoss Collections and Deposits Activity (A530) export.",
        load: fromAny(["collections_activity"], [UNIT, C("resident", "Tenant"), C("data.account_type", "Type"), C("data.prior_due", "Owed at start", "money"), C("data.rent_charges", "Rent charged", "money"), C("data.other_charges", "Other charges", "money"),
          C("data.payments", "Payments", "money"), C("data.other_credits", "Other credits", "money"), C("data.balance_due", "Owed now", "money"), C("data.prepaid", "Prepaid", "money"), C("data.sd_ending", "Deposits held", "money")]),
        kpis: function (res) { kpis([["Rent charged", SC.money(sum(res.rows, "data.rent_charges"))], ["Payments", SC.money(sum(res.rows, "data.payments"))], ["Owed now", SC.money(sum(res.rows, "data.balance_due"))], ["Prepaid", SC.money(sum(res.rows, "data.prepaid"))], ["Deposits held", SC.money(sum(res.rows, "data.sd_ending"))]]); } },
      { id: "rr1214", label: "Rent roll 12/14 (A410)", note: "Owner only. PropertyBoss Rent Roll as of 12/14/2026, loaded as an owner-only copy; the staff rent roll pages still show the 12/13/2026 print. PropertyBoss prints $0.00 market rent on 87 units and 0 sq ft on 150, so its summary Total rent ($106,925.00, the Market Rent column) and Occupied rent ($176,470.10, the Lease Rent column) are different columns and don't reconcile.", empty: "Needs the 12/14/2026 PropertyBoss Rent Roll (A410) owner copy.",
        load: fromAny(["rent_roll_owner"], RR),
        kpis: function (res) { var v = res.rows.filter(function (r) { return r.data.vacant; }).length; kpis([["Units", String(res.rows.length)], ["Occupied", String(res.rows.length - v)], ["Lease rent", SC.money(sum(res.rows, "data.lease_rent"))], ["Market rent column", SC.money(sum(res.rows, "data.market_rent"))], ["Deposits held", SC.money(sum(res.rows, "data.deposits_held"))], ["Balance", SC.money(sum(res.rows, "data.balance"))]]); } },
      { id: "b320own", label: "Receipts by charge (B320, Nov 2026)", note: "Owner only. PropertyBoss Deposit Summary by Charges Paid, owner-only copies from 12/14/2026: 11/1/2025 to 11/30/2026 and November 2026 alone. The staff 'Receipts by charge' tab is unchanged.", empty: "Needs the 12/14/2026 PropertyBoss Deposit Summary by Charges Paid (B320) owner copies.",
        load: fromAllReports("receipts_by_charge_owner", [C("data.period", "Period"), C("data.community", "Community"), C("data.txn_name", "Charge"), C("data.building", "Building"), C("data.applied_at_close", "Applied at close", "money"), C("data.applied_as_of", "Applied as of", "money")],
          function (x, rep) { x.data = Object.assign({}, x.data, { period: (rep.period_start || "") + " to " + (rep.period_end || "") }); return x; }),
        kpis: function (res) { var nov = res.rows.filter(function (r) { return /^2026-11-01/.test(r.data.period); }), yr = res.rows.filter(function (r) { return /^2025-11-01/.test(r.data.period); });
          kpis([["Nov 2025-Nov 2026 at close", SC.money(sum(yr, "data.applied_at_close"))], ["Nov 2025-Nov 2026 as of", SC.money(sum(yr, "data.applied_as_of"))], ["Nov 2026 at close", SC.money(sum(nov, "data.applied_at_close"))], ["Nov 2026 as of", SC.money(sum(nov, "data.applied_as_of"))]]); } },
      { id: "pl2026", label: "P&L 2026 (A220)", note: "Owner only. PropertyBoss Community P&L (Summary), 1/1/2026 to 12/31/2026, printed 12/13/2026 (December is month to date). The Property Manager Profit/Loss Statement printed the same figures.", empty: "Needs the PropertyBoss Community P&L Summary (A220) export.",
        load: fromAny(["pl_summary"], [C("data.transaction", "Transaction"), C("data.jan", "Jan", "money"), C("data.feb", "Feb", "money"), C("data.mar", "Mar", "money"), C("data.apr", "Apr", "money"), C("data.may", "May", "money"), C("data.jun", "Jun", "money"), C("data.jul", "Jul", "money"), C("data.aug", "Aug", "money"), C("data.sep", "Sep", "money"), C("data.oct", "Oct", "money"), C("data.nov", "Nov", "money"), C("data.dec", "Dec", "money"), C("data.total", "2026 total", "money")]),
        kpis: function (res) { kpis([["2026 total", SC.money(sum(res.rows, "data.total"))], ["Rent", SC.money((res.rows.filter(function (r) { return r.data.transaction === "Rent Due"; })[0] || { data: { total: 0 } }).data.total)], ["Lines", String(res.rows.length)]]); } },
      { id: "plprop", label: "P&L 2026 by building (A222)", note: "Owner only. PropertyBoss Community P&L (by Property), 1/1/2026 to 12/31/2026, printed 12/13/2026.", empty: "Needs the PropertyBoss Community P&L by Property (A222) export.",
        load: fromAny(["pl_by_property"], [C("data.property", "Building"), C("data.transaction", "Transaction"), C("data.jan", "Jan", "money"), C("data.feb", "Feb", "money"), C("data.mar", "Mar", "money"), C("data.apr", "Apr", "money"), C("data.may", "May", "money"), C("data.jun", "Jun", "money"), C("data.jul", "Jul", "money"), C("data.aug", "Aug", "money"), C("data.sep", "Sep", "money"), C("data.oct", "Oct", "money"), C("data.nov", "Nov", "money"), C("data.dec", "Dec", "money"), C("data.total", "2026 total", "money")]),
        kpis: function (res) { var b = {}; res.rows.forEach(function (r) { b[r.data.property] = 1; }); kpis([["Buildings", String(Object.keys(b).length)], ["2026 total", SC.money(sum(res.rows, "data.total"))]]); } },
      { id: "plcharge", label: "P&L by charge (A175)", note: "Owner only. PropertyBoss Community P&L (Detail): payments applied to each kind of charge, 1/1/2025 to 12/13/2026. Printed totals are checked against the lines.", empty: "Needs the PropertyBoss Community P&L Detail (A175) export.",
        load: function () {
          return SC.sb.from("pb_reports").select("id,code,kind,title,file_name,as_of,period_start,period_end,audience,status,row_count,checks,parsed,printed").eq("kind", "pl_detail").eq("status", "parsed").order("as_of", { ascending: false }).limit(1).then(function (r) {
            if (r.error) throw r.error; var rep = (r.data || [])[0]; var cols = [C("data.charge", "Charge"), C("data.pl", "Profit / loss", "money"), C("data.printed", "Printed total", "money")];
            if (!rep) return { rows: [], cols: cols, rep: null };
            var by = (rep.parsed && rep.parsed.by_charge) || {}, pr = (rep.printed && rep.printed.by_charge) || {};
            return { rows: Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).map(function (k) { return { data: { charge: k, pl: by[k], printed: pr[k] } }; }), cols: cols, rep: rep };
          });
        },
        kpis: function (res) { kpis([["Charges", String(res.rows.length)], ["Report total", SC.money(sum(res.rows, "data.pl"))], ["Rent", SC.money((res.rows.filter(function (r) { return r.data.charge === "Rent Due"; })[0] || { data: { pl: 0 } }).data.pl)]]); } },
      { id: "plmonth", label: "P&L by month (A175)", note: "Owner only. A175 lines added up by the month the payment was dated.", empty: "Needs the PropertyBoss Community P&L Detail (A175) export.",
        load: function () {
          return fromAny(["pl_detail"], [])().then(function (res) {
            var m = {}; res.rows.forEach(function (r) { var k = String(r.data.payment_date || "").slice(0, 7); var o = m[k] = m[k] || { month: k, rent: 0, other: 0, total: 0, lines: 0 }; var v = Number(r.data.pl) || 0; if (r.data.charge === "Rent Due") o.rent += v; else o.other += v; o.total += v; o.lines++; });
            return { rows: Object.keys(m).sort().reverse().map(function (k) { return { data: m[k] }; }), rep: res.rep,
                     cols: [C("data.month", "Month"), C("data.rent", "Rent", "money"), C("data.other", "Other charges", "money"), C("data.total", "Total", "money"), C("data.lines", "Lines", "num")] };
          });
        },
        kpis: function (res) { kpis([["Months", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.total"))]]); } },
      { id: "pldetail", label: "P&L detail (A175)", note: "Owner only. Every A175 line (about 15,500); slow on a phone.", empty: "Needs the PropertyBoss Community P&L Detail (A175) export.",
        load: fromAny(["pl_detail"], [C("data.charge_date", "Charge date", "date"), C("data.charge", "Charge"), C("data.charge_amount", "Charge amt", "money"), C("data.payment_date", "Paid", "date"), C("data.payment", "Payment"), C("data.applied", "Applied", "money"), C("data.pl", "Profit / loss", "money"), C("data.account", "Account", "wrap")]),
        kpis: function (res) { kpis([["Lines", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.pl"))]]); } },
      { id: "revenue", label: "Revenue by unit (A166)", note: "Owner only. PropertyBoss Community Revenue: monthly rent per unit (market rent for vacant units).", empty: "Needs the PropertyBoss Community Revenue (A166) export.",
        load: fromAny(["community_revenue"], [UNIT, C("data.resident", "Primary"), C("data.amount", "Amount", "money"), C("data.total", "Total", "money"), C("data.ends", "Status")]),
        kpis: function (res) { var v = res.rows.filter(function (r) { return r.data.vacant; }); kpis([["Units", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.total"))], ["Occupied", SC.money(sum(res.rows, "data.total") - sum(v, "data.total"))], ["Vacant", SC.money(sum(v, "data.total"))]]); } },
      { id: "is304", label: "Income statement 2026 (L304)", note: "Owner only. PropertyBoss Income Statement for Year by Transaction and Property, 2026, by building and month. PropertyBoss lists only rent-side income here; its \"Expenses\" are discounts and concessions, not operating costs. Net income matches the General Ledger balance sheet (L311).", empty: "Needs the PropertyBoss Income Statement (L304) export.",
        load: fromAny(["income_statement_pb"], [C("data.section", "Section"), C("data.transaction", "Transaction"), C("data.building", "Building"), C("data.values.Jan 2026", "Jan", "money"), C("data.values.Feb 2026", "Feb", "money"), C("data.values.Mar 2026", "Mar", "money"), C("data.values.Apr 2026", "Apr", "money"), C("data.values.May 2026", "May", "money"), C("data.values.Jun 2026", "Jun", "money"), C("data.values.Jul 2026", "Jul", "money"), C("data.values.Aug 2026", "Aug", "money"), C("data.values.Sep 2026", "Sep", "money"), C("data.values.Oct 2026", "Oct", "money"), C("data.values.Nov 2026", "Nov", "money"), C("data.values.Dec 2026", "Dec", "money"), C("data.total", "Total", "money")]),
        kpis: function (res) { var inc = 0, exp = 0; res.rows.forEach(function (r) { var t = Number(r.data.total) || 0; if (r.data.section === "Income") inc += t; else exp += t; }); kpis([["Income", SC.money(inc)], ["Discounts", SC.money(exp)], ["Net", SC.money(inc - exp)]]); } },
      { id: "eft101", label: "EFT payments (E101)", note: "Owner only. PropertyBoss EFT Reconciliation, 1/1/2025 to 12/13/2026: every automatic tenant payment and its status (approved, declined, cancelled, not sent), with NSF returns. Payments show as negative amounts, as PropertyBoss prints them.", empty: "Needs the PropertyBoss EFT Reconciliation (E101) export.",
        load: fromAny(["eft_reconciliation"], [C("data.status", "Status"), UNIT, C("resident", "Tenant"), C("data.txn_date", "Date", "date"), C("data.settlement_date", "Settled", "date"), C("data.transaction", "Transaction"), C("data.pay_type", "Paid by"), C("data.amount", "Amount", "money"), C("data.deposit", "Deposit #")]),
        kpis: function (res) { var c = {}; res.rows.forEach(function (r) { c[r.data.status] = (c[r.data.status] || 0) + 1; }); kpis([["EFT lines", String(res.rows.length)], ["Approved", String(c.Approved || 0)], ["Declined", String(c.Declined || 0)], ["Cancelled", String(c.Cancelled || 0)], ["Total", SC.money(sum(res.rows, "data.amount"))]]); } },
      { id: "dep525o", label: "Deposits 2025-2026 (B525)", note: "Owner only. PropertyBoss Deposit Summary Balancing, 1/1/2025 to 12/13/2026: every deposit batch (regular, EFT checking, EFT card). The detail and summary prints hold the same batches; the detail print is kept.", empty: "Needs the PropertyBoss Deposit Summary Balancing (B525) export.",
        load: fromAny(["deposit_batches_owner"], [C("data.section", "Type"), C("data.deposit_number", "Deposit #"), C("data.date_opened", "Opened", "date"), C("data.date_closed", "Closed", "date"), C("data.total", "Total", "money"), C("data.is_cash", "Cash", "bool"), C("data.comment", "Comment", "wrap")]),
        kpis: function (res) { kpis([["Deposits", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.total"))]]); } },
      { id: "ie12", label: "Income/expense 12 months (A165)", note: "Owner only. PropertyBoss Income/Expense 12 Month, rerun 12/14/2026 for Property: 400 Joseph Street only (one building), so it is not a community P&L. Each line shows the month and, under it, the 12 months to that month. The first print (12/13/2026) had headings only.", empty: "PropertyBoss printed the Income/Expense 12 Month report (A165) on 12/13/2026 with headings only: no income or expense lines.",
        load: fromAny(["income_expense_12mo"], [C("data.group", "Group"), C("data.line", "Line"), C("data.basis", "Basis"), C("data.values.Jan 2026", "Jan", "money"), C("data.values.Feb 2026", "Feb", "money"), C("data.values.Mar 2026", "Mar", "money"), C("data.values.Apr 2026", "Apr", "money"), C("data.values.May 2026", "May", "money"), C("data.values.Jun 2026", "Jun", "money"), C("data.values.Jul 2026", "Jul", "money"), C("data.values.Aug 2026", "Aug", "money"), C("data.values.Sep 2026", "Sep", "money"), C("data.values.Oct 2026", "Oct", "money"), C("data.values.Nov 2026", "Nov", "money"), C("data.values.Dec 2026", "Dec", "money"), C("data.values.Dec 2025", "Dec 25", "money")]),
        kpis: function (res) { var t = res.rows.filter(function (r) { return r.data.line === "Total Income"; }); var m = t.filter(function (r) { return r.data.basis === "month"; })[0], y = t.filter(function (r) { return r.data.basis !== "month"; })[0];
          kpis([["Dec 2026 income", m ? SC.money(m.data.values["Dec 2026"]) : "-"], ["12 months to Dec 2026", y ? SC.money(y.data.values["Dec 2026"]) : "-"]]); } },
      { id: "bs311", label: "Balance sheet (L311)", note: "Owner only. PropertyBoss Balance Sheet as of 12/13/2026, accrual and cash basis. These are PropertyBoss book figures, not bank balances: its Checking Account shows $106.5 million against -$63.3 million of Undeposited Funds, and neither print balances (assets are $7,400 short of liabilities and equity).", empty: "Needs the PropertyBoss Balance Sheet (L311) export.",
        load: fromAllReports("balance_sheet", [C("data.basis", "Basis"), C("data.group", "Group"), C("data.line", "Line"), C("data.amt_txt", "Amount")],
          function (x, rep) { var a = x.data.amount; x.data = Object.assign({}, x.data, { basis: (rep.parsed && rep.parsed.basis) || "", amt_txt: typeof a === "number" ? SC.money(a) : String(a || "") }); return x; }) },
      { id: "chk380", label: "Check register (L380)", note: "Owner only. PropertyBoss Check Register, Operations / Checking Account, 1/1/2025 to 12/13/2026: 612 deposits and no checks, none reconciled. The running balance starts at $186.6 million, a PropertyBoss book figure, not the bank.", empty: "Needs the PropertyBoss Check Register (L380) export.",
        load: fromAny(["check_register"], [C("data.txn_date", "Date", "date"), C("data.reference", "Reference"), C("data.activity", "Activity"), C("data.debit", "Debit", "money"), C("data.credit", "Credit", "money"), C("data.reconciled", "R/U"), C("data.bal_txt", "Balance")], null,
          function (x) { var b = x.data.balance; x.data = Object.assign({}, x.data, { bal_txt: typeof b === "number" ? SC.money(b) : String(b || "") }); return x; }),
        kpis: function (res) { kpis([["Deposits", String(res.rows.length)], ["Debits", SC.money(sum(res.rows, "data.debit"))], ["Credits", SC.money(sum(res.rows, "data.credit"))], ["Unreconciled", String(res.rows.filter(function (r) { return r.data.reconciled === "U"; }).length)]]); } },
      { id: "gl390", label: "General ledger lines (L390)", note: "Owner only. PropertyBoss General Ledger asked for 1/1/2025 to 12/13/2026, but both prints stop at 6/11/2026 and carry only tenant-side postings (rent due, prepayments, late fees, deposits); no bank, payable or expense accounts, account headings or balances. The fuller second print is shown.", empty: "Needs the PropertyBoss General Ledger (L390) export.",
        load: fromAny(["gl_detail"], [C("data.txn_date", "Date", "date"), C("data.type", "Type"), C("resident", "Name"), C("data.description", "Description", "wrap"), C("data.journal", "Journal"), C("data.offset", "Offset"), C("data.amount", "Amount", "money"), C("data.memo", "Memo", "wrap")]),
        kpis: function (res) { var d = res.rows.filter(function (r) { return r.data.amount > 0; }), c = res.rows.filter(function (r) { return r.data.amount < 0; }); kpis([["Lines", String(res.rows.length)], ["Debits", SC.money(sum(d, "data.amount"))], ["Credits", SC.money(-sum(c, "data.amount"))]]); } },
      { id: "sub535", label: "Charges and receipts by lease (A535)", note: "Owner only. PropertyBoss Subsidy Activity, 1/1/2025 to 12/13/2026: per lease, starting balance, charges, receipts and ending balance. Every subsidy column is $0.00. Ending balances leave out late fees, as PropertyBoss prints them.", empty: "Needs the PropertyBoss Subsidy Activity (A535) export.",
        load: fromAny(["subsidy_activity"], [UNIT, C("resident", "Tenant"), C("data.scheduled", "Scheduled", "money"), C("data.starting_tenant", "Starting", "money"), C("data.charges_tenant", "Charges", "money"), C("data.late_fees", "Late fees", "money"), C("data.payments_tenant", "Receipts", "money"), C("data.ending_tenant", "Ending", "money")]),
        kpis: function (res) { kpis([["Leases", String(res.rows.length)], ["Charges", SC.money(sum(res.rows, "data.charges_tenant"))], ["Late fees", SC.money(sum(res.rows, "data.late_fees"))], ["Receipts", SC.money(sum(res.rows, "data.payments_tenant"))], ["Ending", SC.money(sum(res.rows, "data.ending_tenant"))]]); } },
      { id: "recap540", label: "Collections recap (A540)", note: "Owner only. PropertyBoss Collections Recap, 1/1/2025 to 12/13/2026: potential rent, other charges, losses and credits, change in balances, and collections, followed by the billing-errors detail by lease.", empty: "Needs the PropertyBoss Collections Recap (A540) export.",
        load: fromAny(["collections_recap"], [C("data.section", "Section"), C("data.line", "Line", "wrap"), C("data.amount", "Amount", "money")]),
        kpis: function (res) { var g = function (k) { var r = res.rows.filter(function (x) { return x.data.line === k; })[0]; return r ? SC.money(r.data.amount) : "-"; }; kpis([["Gross potential rent", g("Gross Potential Rent")], ["Possible collections", g("Total Possible Collections")], ["Losses / credits", g("Total Losses on Collections / Credits")], ["Period collections", g("Total Period Collections")], ["Billing errors", g("Billing Errors")]]); } },
      { id: "je541", label: "Recap journal (A541)", note: "Owner only. PropertyBoss Recap Journal Entries, 1/1/2025 to 12/13/2026. PropertyBoss's own totals don't balance: debits are $5,280.00 less than credits.", empty: "Needs the PropertyBoss Recap Journal Entries (A541) export.",
        load: fromAny(["recap_journal"], [C("data.account", "Account"), C("data.debit", "Debit", "money"), C("data.credit", "Credit", "money")]),
        kpis: function (res) { var d = sum(res.rows, "data.debit"), c = sum(res.rows, "data.credit"); kpis([["Debits", SC.money(d)], ["Credits", SC.money(c)], ["Difference", SC.money(Math.round((d - c) * 100) / 100)]]); } },
      { id: "consol", label: "Activity check (A590)", note: "Owner only. PropertyBoss compares its own reports against each other. A difference other than $0.00 means two of its reports disagree.", empty: "Needs the PropertyBoss Activity Consolidation (A590) export.",
        load: fromAllReports("activity_consolidation", [C("data.period", "Period"), C("data.name", "Measure", "wrap"), C("data.a530_value", "Collections report", "money"), C("data.comparative_name", "Compared with", "wrap"), C("data.comparative_value", "Value", "money"), C("data.difference", "Difference", "money")],
          function (x, rep) { var d = Object.assign({}, x.data); d.period = rep.period_start === rep.period_end ? SC.day(rep.period_start) : SC.day(rep.period_start) + " to " + SC.day(rep.period_end); return Object.assign({}, x, { data: d }); }),
        kpis: function (res) { var nz = res.rows.filter(function (r) { return Math.abs(Number(r.data.difference) || 0) > 0.005; }); kpis([["Lines", String(res.rows.length)], ["Not matching", String(nz.length)], ["Largest difference", SC.money(nz.reduce(function (m, r) { return Math.max(m, Math.abs(Number(r.data.difference) || 0)); }, 0))]]); } },
      { id: "depact", label: "Deposit activity (A170)", note: "Owner only. Security deposits paid in and returned.", empty: "Needs the PropertyBoss Monthly Security Deposit Activity (A170) export.",
        load: fromAny(["deposit_activity"], [C("data.section", "Type"), C("data.paid_date", "Date", "date"), UNIT, C("data.tenant", "Tenant"), C("data.deposit_type", "Deposit"), C("data.amount", "Amount", "money"), C("data.txn_name", "How"), C("data.batch", "Batch")]),
        kpis: function (res) { var p = 0, r = 0; res.rows.forEach(function (x) { var a = Number(x.data.amount) || 0; if (x.data.section === "return") r += a; else p += a; }); kpis([["Paid in", SC.money(p)], ["Returned", SC.money(r)], ["Net held change", SC.money(p + r)]]); } },
      { id: "autopost", label: "Autopost log (A111)", note: "Owner only. What PropertyBoss posted automatically in the last 60 days (rent charges, payments, discounts, fees).", empty: "Needs the PropertyBoss Autopost Transaction Log (A111) export.",
        load: fromAny(["autopost_log"], [C("data.changed", "Posted", "date"), C("data.transaction", "Transaction"), C("data.level", "Level"), UNIT, C("data.txn_date", "Transaction date", "date"), C("data.amount", "Amount", "money")]) },
      { id: "eft", label: "EFT drafts (E102)", note: "Owner only. Scheduled bank drafts and expiring cards on file (names only; no card numbers are kept).", empty: "Needs the PropertyBoss EFT Report (E102) export.",
        load: fromAny(["eft_drafts"], [C("unit", "Unit", "unit"), C("data.tenant", "Tenant"), C("data.lease_end", "Lease ended", "date"), C("data.draft_amount", "Draft", "money"), C("data.next_draft", "Next draft", "date"), C("data.draft_ends", "Draft ends", "date"), C("data.card_type", "Card"), C("data.card_expiration", "Card expires")]),
        kpis: function (res) { kpis([["Drafts listed", String(res.rows.length)], ["Draft total", SC.money(sum(res.rows, "data.draft_amount"))]]); } },
      { id: "b310", label: "Deposit batches (B310)", note: "Owner only. Every deposit closed in the period, by property.", empty: "Needs the PropertyBoss Deposit Summary (B310) export.",
        load: fromAny(["deposit_summary"], [C("data.property", "Property"), C("data.date_closed", "Closed", "date"), C("data.deposit_number", "Deposit"), C("data.deposit_type", "Type"), C("data.description", "Description", "wrap"), C("data.security", "Security deposits", "money"), C("data.other", "Other", "money"), C("data.total", "Total", "money")],
          function (r) { return !!r.data.deposit_number; }),
        kpis: function (res) { kpis([["Deposits", String(res.rows.length)], ["Security deposits", SC.money(sum(res.rows, "data.security"))], ["Other", SC.money(sum(res.rows, "data.other"))], ["Total (incl. corrections and NSF)", SC.money(sum(res.rows, "data.total"))]]); } },
      { id: "b310unb", label: "Payments not in a batch (B310)", note: "Owner only. Payments posted but not put in a deposit batch.", empty: "Needs the PropertyBoss Deposit Summary (B310) export.",
        load: fromAny(["deposit_summary"], [C("data.date", "Date", "date"), UNIT, C("data.lease", "Account", "wrap"), C("data.transaction", "Payment"), C("data.amount", "Amount", "money"), C("data.open_amount", "Still open", "money"), C("data.section", "Kind")],
          function (r) { return r.data.section === "unbatched" || r.data.section === "reversed"; }),
        kpis: function (res) { kpis([["Payments", String(res.rows.length)], ["Amount", SC.money(sum(res.rows, "data.amount"))]]); } },
      { id: "b310nsf", label: "Bounced payments (B310)", note: "Owner only. NSF returns, repayments, and returns still unpaid.", empty: "Needs the PropertyBoss Deposit Summary (B310) export.",
        load: fromAny(["deposit_summary"], [C("data.section", "Kind"), C("data.date", "Date", "date"), UNIT, C("data.payee", "Payee"), C("data.deposit", "Deposit"), C("data.transaction", "Transaction", "wrap"), C("data.amount", "Amount", "money"), C("data.other_date", "Other date", "date")],
          function (r) { return String(r.data.section || "").indexOf("nsf_") === 0; }),
        kpis: function (res) { var by = {}; res.rows.forEach(function (r) { by[r.data.section] = (by[r.data.section] || 0) + (Number(r.data.amount) || 0); }); kpis([["Returned", SC.money(by.nsf_reversal || 0)], ["Repaid", SC.money(by.nsf_repayment || 0)], ["Still unpaid", SC.money(by.nsf_unpaid || 0)]]); } },
      { id: "b311", label: "PayLease deposits (B311)", note: "Owner only. Deposits through PayLease for the report month.", empty: "Needs the PropertyBoss PayLease Deposit Summary (B311) export.",
        load: fromAny(["deposit_summary_paylease"], [C("data.date_closed", "Closed", "date"), C("data.deposit_number", "Deposit"), C("data.deposit_type", "Type"), C("data.description", "Description", "wrap"), C("data.total", "Total", "money")]),
        kpis: function (res) { kpis([["Deposits", String(res.rows.length)], ["Total", SC.money(sum(res.rows, "data.total"))]]); } },
      { id: "b312", label: "ProPay deposits (B312)", note: "Owner only.", empty: "No ProPay deposits were closed from 1/1/2025 to 12/13/2026 (the PropertyBoss B312 report is empty).",
        load: fromAny(["deposit_summary_propay"], [C("data.date_closed", "Closed", "date"), C("data.deposit_number", "Deposit"), C("data.total", "Total", "money")]) },
      library("owner")
    ] }
  };
  PAGES.books.tabs.forEach(function (t) {
    if (!t.view) return;
    t.load = function () {
      return fetchAll(function (a, b) { return SC.sb.from(t.view).select("report_id,row_no,txn_date,amount,data,as_of,file_name").order("as_of", { ascending: false }).order("row_no").range(a, b); })
        .then(function (rows) { return { rows: rows, cols: null, rep: null, many: true }; });
    };
  });

  // ---------- start ----------
  var cfg = PAGES[PAGE];
  SC.gate(cfg.owner ? ["admin"] : ["admin", "manager", "finance"]).then(function (me) {
    if (!me) return;
    var go = cfg.owner ? SC.sb.rpc("can_view_owner").then(function (r) { return r && r.data === true; }) : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) { SC.$("app").hidden = true; SC.$("nostaff").hidden = false; var w = SC.$("nostaff").querySelector(".box"); if (w) w.textContent = "This page is for the owner only."; return; }
      var bar = $("pbtabs");
      cfg.tabs.forEach(function (t) {
        var b = el("button", "tab", t.label); b.type = "button"; b.setAttribute("data-id", t.id); b.setAttribute("role", "tab");
        b.addEventListener("click", function () { openTab(t); }); bar.appendChild(b);
      });
      $("q").addEventListener("input", function () { state.q = $("q").value; draw(); });
      $("csv").addEventListener("click", csv);
      // Owner books: staff_owner_view can read but not export.
      if (cfg.owner) SC.sb.rpc("is_owner").then(function (o) { if (!(o && o.data === true)) $("csv").hidden = true; });
      $("refresh").addEventListener("click", function () { latestCache = {}; openTab(state.tab); });
      if ($("fprop")) $("fprop").addEventListener("change", function () { if (state.rows.length) draw(); });
      var want = location.hash.slice(1), first = cfg.tabs.filter(function (t) { return t.id === want; })[0] || cfg.tabs[0];
      loadUnitProps().then(function () { openTab(first); }, function () { openTab(first); });
    });
  });
})();
