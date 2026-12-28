// Staff usage (preview, Dec 15 2026). Owner only; the staff_owner_view bots can view it read only.
// Everything comes from public.usage_dashboard(), which refuses any login that is not the owner (is_owner())
// or a staff_owner_view bot (can_view_owner()). Admin and manager logins get nothing. Counts only.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var FEATURES = [["leases", "Leases"], ["checklist", "Checklist"], ["tenant_records", "Tenant records"], ["bills", "Bills"],
                  ["work_orders", "Work orders"], ["rent_receipts", "Rent / receipts"], ["applications_showings", "Applications / showings"],
                  ["property_logs", "Property logs"], ["other", "Other"]];
  var d = null;

  function when(iso) { return iso ? S.when(iso) : "Never"; }
  function n(v) { return v == null ? "" : String(v); }
  function md(iso) { var p = String(iso).slice(0, 10).split("-"); return p[1] + "/" + p[2]; }
  function addDays(iso, k) { var x = new Date(iso + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); }
  function label(p) { return p.is_bot ? p.display_name.replace(/\s*\(preview test\)\s*/, "") + " (bot)" : p.display_name; }

  function table(head) {
    var t = el("table", "utable"), thead = el("thead"), tr = el("tr");
    head.forEach(function (h) { var th = el("th", null, h); th.scope = "col"; tr.appendChild(th); });
    thead.appendChild(tr); t.appendChild(thead); t.appendChild(el("tbody")); return t;
  }
  function row(tb, cells, cls) {
    var tr = el("tr"); if (cls) tr.className = cls;
    cells.forEach(function (c, i) { var td = el(i === 0 ? "th" : "td", null, c); if (i === 0) td.scope = "row"; tr.appendChild(td); });
    tb.querySelector("tbody").appendChild(tr);
  }
  function card(title, hint) {
    var s = el("section", "ocard"); s.style.display = "block"; s.style.padding = "12px";
    s.appendChild(el("h2", null, title)); if (hint) s.appendChild(el("p", "hint", hint));
    $("cards").appendChild(s); return s;
  }

  function people() {
    var c = card("Staff and bots", "Brandie's bot is listed separately from Brandie. Test logins are left out.");
    var t = table(["Who", "Last sign-in", "Last active", "Sign-ins", "Days with page views", "Page views"].concat(FEATURES.map(function (f) { return f[1]; })));
    var staff = d.people.filter(function (p) { return !p.is_bot; }), bots = d.people.filter(function (p) { return p.is_bot; });
    function add(p) {
      row(t, [label(p), when(p.last_sign_in_at), when(p.last_active), n(p.sign_ins), n(p.active_days), n(p.page_views)]
        .concat(FEATURES.map(function (f) { return n((p.actions && p.actions[f[0]]) || 0); })));
    }
    staff.forEach(add);
    if (bots.length) { var tr = el("tr"), th = el("th", null, "Bots (separate logins, not the person)"); th.colSpan = 6 + FEATURES.length; tr.appendChild(th); t.querySelector("tbody").appendChild(tr); }
    bots.forEach(add);
    var w = el("div", "uscroll"); w.appendChild(t); c.appendChild(w);
    c.appendChild(el("p", "src", "Actions = records added, changed or deleted while signed in. Action counts start when tracking was turned on (Dec 15, 2026). Sign-in history starts from each login's last known sign-in."));
  }

  function signins() {
    var c = card("Sign-ins per day", "Last 14 days of the period.");
    var days = [], k, span = Math.min(d.days, 14);
    for (k = span - 1; k >= 0; k--) days.push(addDays(d.today, -k));
    var t = table(["Who"].concat(days.map(md)).concat(["Total in period"]));
    d.people.forEach(function (p) {
      row(t, [label(p)].concat(days.map(function (x) { return n((p.sign_ins_by_day && p.sign_ins_by_day[x]) || 0); })).concat([n(p.sign_ins)]));
    });
    var w = el("div", "uscroll"); w.appendChild(t); c.appendChild(w);
  }

  function pages() {
    var any = d.people.some(function (p) { return p.page_views > 0; });
    var c = card("Pages opened", "Preview staff pages only. One count per page per 2 minutes.");
    if (!any) { c.appendChild(el("p", null, "No page views recorded yet.")); return; }
    var t = table(["Who", "Page", "Views"]);
    d.people.forEach(function (p) {
      Object.keys(p.pages || {}).sort().forEach(function (pg) { row(t, [label(p), pg, n(p.pages[pg])]); });
    });
    c.appendChild(t);
  }

  function compare() {
    var c = card("Site vs PropertyBoss", "PropertyBoss stays the system of record through at least Jan 1, 2027. PropertyBoss counts come from the daily report pulls.");
    var s = d.site || {};
    var t = table(["Feature", "On the site (period)", "In PropertyBoss (daily pulls)"]);
    var pb = {};
    (d.pb || []).forEach(function (x) { if (x.n != null) pb[x.metric] = (pb[x.metric] || 0) + x.n; });
    function pbv(keys) { var got = keys.some(function (k) { return pb[k] != null; }); return got ? keys.reduce(function (a, k) { return a + (pb[k] || 0); }, 0) : "No pull yet"; }
    row(t, ["Leases (drafts written on the site / new leases + move-ins in PB)", n(s.lease_drafts), pbv(["new_leases", "move_ins"])]);
    row(t, ["Lease actions on the site", n(s.lease_actions), ""]);
    row(t, ["Checklist actions on the site", n(s.checklist_actions), ""]);
    row(t, ["Tenant record changes on the site", n(s.tenant_record_actions), ""]);
    row(t, ["Receipts entered on the site / deposit batches closed in PB", n(s.receipts_entered), pbv(["deposits"])]);
    row(t, ["Receipt lines in PB deposits", "", pbv(["receipt_lines"])]);
    row(t, ["Bills entered on the site", n(s.bills), ""]);
    row(t, ["Work order actions on the site / work orders entered in PB", n(s.work_order_actions), pbv(["work_orders"])]);
    c.appendChild(t);
    if ((d.pb || []).length) {
      c.appendChild(el("h3", null, "PropertyBoss daily pulls"));
      var pulls = {};
      d.pb.forEach(function (x) { (pulls[x.pull_date] = pulls[x.pull_date] || {})[x.metric] = x; });
      var t2 = table(["Pull date", "Report period", "New leases (A110)", "Move-ins (C232)", "Move-outs", "Deposits (B310)", "Receipt lines (B320)", "Work orders (A120)"]);
      Object.keys(pulls).sort().reverse().forEach(function (pd) {
        var p = pulls[pd], per = p.new_leases || p.work_orders || p.deposits || {};
        function g(m) { return p[m] && p[m].n != null ? n(p[m].n) : ""; }
        row(t2, [md(pd), per.period_start ? md(per.period_start) + " to " + md(per.period_end) : "", g("new_leases"), g("move_ins"), g("move_outs"), g("deposits"), g("receipt_lines"), g("work_orders")]);
      });
      c.appendChild(t2);
      c.appendChild(el("p", "src", "Each daily pull covers a few days (for example 12/13 to 12/15), so pulls overlap. Use one pull per day, not a sum, when comparing single days."));
    }
  }

  function render() { $("cards").textContent = ""; people(); signins(); pages(); compare(); }
  function load() {
    var days = parseInt($("days").value, 10) || 30;
    return sb.rpc("usage_dashboard", { p_days: days }).then(function (r) {
      if (r.error || !r.data) { $("owner").hidden = true; $("notowner").hidden = false; return; }
      d = r.data; d.days = days; $("owner").hidden = false; $("notowner").hidden = true; render();
      $("loadedat").textContent = "Loaded " + S.when(new Date().toISOString()) + ". Period: last " + days + " days.";
    }, function (e) { $("errbox").hidden = false; $("errbox").textContent = "Could not load: " + (e && e.message || e); });
  }
  S.gate(["admin", "manager", "maintenance", "finance"]).then(function (me) {
    if (!me) return;
    return sb.rpc("can_view_owner").then(function (v) {
      if (!(v && v.data === true)) { $("notowner").hidden = false; return; }
      $("refresh").addEventListener("click", load);
      $("days").addEventListener("change", load);
      return load();
    });
  });
})();
