// Staff Accounting snapshot: QuickBooks book figures (read-only copy, owner-only) next to the rent roll and PropertyBoss deposits.
// Security is enforced by row level security in Postgres (is_owner() only for QuickBooks financials/balances); this file mirrors that gate.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var d = { isOwner: false };
  function mname(m) { var p = String(m).slice(0, 7).split("-"); return new Date(Date.UTC(+p[0], +p[1] - 1, 15)).toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }); }
  function kpi(k, v) { var x = el("div", "kpi"); x.appendChild(el("div", "k", k)); x.appendChild(el("div", "v", v)); return x; }
  function td(tr, t, cls) { tr.appendChild(el("td", cls || "", t)); }
  function mini(heads, rows) {
    var t = el("table", "mini"), h = el("tr"); heads.forEach(function (x) { h.appendChild(el("th", x.num ? "num" : "", x.t || x)); }); var th = el("thead"); th.appendChild(h); t.appendChild(th);
    var tb = el("tbody"); rows.forEach(function (r) { var tr = el("tr"); r.forEach(function (v, i) { tr.appendChild(el("td", heads[i].num ? "num" : "", v == null ? "" : String(v))); }); tb.appendChild(tr); }); t.appendChild(tb); return t;
  }
  function render() {
    var p = $("fprop").value, today = S.todayISO();
    var occ = d.rr.filter(function (r) { return r.property_id === p && r.status === "occupied"; });
    var sched = occ.reduce(function (a, r) { return a + Number(r.lease_rent || 0); }, 0);
    var k = $("kpis"); k.textContent = "";
    k.appendChild(kpi("Rent roll scheduled / month", S.money(sched)));
    if (!d.isOwner) {
      $("cmpnote").textContent = "QuickBooks monthly income, account balances, and owner financial reports are restricted to the owner.";
      $("mbody").textContent = ""; $("mfoot").textContent = ""; $("other").textContent = "";
      return;
    }
    var q = d.qbo.filter(function (r) { return r.property_id === p && r.qbo_account === "Rental Income"; }), pb = d.pb.filter(function (r) { return r.property_id === p; });
    var months = {}; q.forEach(function (r) { months[r.month] = 1; }); pb.forEach(function (r) { months[r.month] = 1; });
    var keys = Object.keys(months).sort();
    var tb = $("mbody"); tb.textContent = "";
    var y = today.slice(0, 4), ytdQ = 0, full = [];
    keys.forEach(function (m) {
      var qr = q.filter(function (r) { return r.month === m; }), qa = qr.reduce(function (a, r) { return a + Number(r.amount); }, 0), qd = qr.reduce(function (a, r) { return a + (r.deposit_count || 0); }, 0);
      var pr = pb.filter(function (r) { return r.month === m; })[0];
      var partial = m.slice(0, 7) === today.slice(0, 7);
      if (m.slice(0, 4) === y) ytdQ += qa;
      if (!partial && m.slice(0, 4) === y && qr.length) full.push(qa);
      var tr = el("tr"); td(tr, mname(m) + (partial ? " (partial)" : "")); td(tr, qr.length ? S.money(qa) : "", "num"); td(tr, qr.length ? String(qd) : "", "num");
      td(tr, pr ? S.money(pr.total) + " (" + pr.deposit_count + ")" : "", "num"); td(tr, S.money(sched), "num");
      var diff = qa - sched; td(tr, qr.length && !partial ? S.money(diff) : "", "num" + (diff < 0 ? " pos" : "")); tb.appendChild(tr);
    });
    var avg = full.length ? full.reduce(function (a, b) { return a + b; }, 0) / full.length : 0;
    k.appendChild(kpi("QB rental income " + y + " YTD (book)", S.money(ytdQ)));
    k.appendChild(kpi("QB average, full months " + y, S.money(Math.round(avg * 100) / 100)));
    k.appendChild(kpi("Average gap vs scheduled", S.money(Math.round((avg - sched) * 100) / 100)));
    var src = d.src.filter(function (s) { return s.report_code === "QBO_DEP"; })[0];
    $("cmpnote").textContent = "QuickBooks: Rental Income account, class Stonecreek Apartments" + (d.run ? ", refreshed " + S.when(d.run.finished_at) + ", latest deposit in QuickBooks " + (d.run.deposit_latest ? S.day(d.run.deposit_latest) : "n/a") : (src ? ", pulled " + S.day(src.as_of) : "")) + ". Rent roll scheduled is today's occupied lease rent (" + occ.length + " units) shown against every month for comparison. PropertyBoss deposits come only from the Sep-Oct 2026 deposit reports we have.";
    var other = d.qbo.filter(function (r) { return r.property_id === p && r.qbo_account !== "Rental Income"; }), oa = {};
    other.forEach(function (r) { var o = oa[r.qbo_account] || (oa[r.qbo_account] = { t: 0, a: r.month, z: r.month }); o.t += Number(r.amount); if (r.month < o.a) o.a = r.month; if (r.month > o.z) o.z = r.month; });
    $("other").textContent = Object.keys(oa).length ? "Also posted to the Stonecreek Apartments class (not rental income, left out above): " + Object.keys(oa).map(function (k) { return k + " " + S.money(oa[k].t) + " (" + mname(oa[k].a) + (oa[k].a === oa[k].z ? "" : " to " + mname(oa[k].z)) + ")"; }).join("; ") + "." : "";
    var f = $("mfoot"); f.textContent = ""; var ft = el("tr"); td(ft, y + " YTD"); td(ft, S.money(ytdQ), "num"); td(ft, ""); td(ft, ""); td(ft, ""); td(ft, ""); f.appendChild(ft);
  }
  function start() {
    sb.rpc("is_owner").then(function (ownRes) {
      d.isOwner = !!(ownRes && ownRes.data === true);
      var reqs = [
        sb.from("properties").select("id,name").order("sort_order"),
        sb.from("rent_roll").select("property_id,status,lease_rent").limit(3000),
        sb.from("charge_types").select("property_id,code,name,default_amount,amount_rule,needs_confirmation,qbo_account,active").order("code"),
        sb.from("late_fee_rules").select("property_id,amount,rent_due_day,grace_days,auto_assess,needs_confirmation,notes"),
        sb.from("data_sources").select("id,name,report_code,as_of,period_start,period_end,row_count,printed_total,notes").order("loaded_at")
      ];
      if (d.isOwner) {
        reqs.push(
          sb.from("qbo_monthly_income").select("property_id,month,qbo_account,qbo_class,amount,line_count,deposit_count,source_id").order("month"),
          sb.from("pb_deposits_monthly").select("property_id,month,deposit_count,total,cash_total,eft_total"),
          sb.from("qbo_account_balances").select("acct_num,name,account_type,balance,note,source_id"),
          sb.from("qbo_sync_runs").select("id,finished_at,deposit_latest,deposit_lines,income_rows,accounts,classes,open_bills,customers_active,customers_with_balance,invoices_since_2025,payments_since_2025").eq("status", "ok").order("id", { ascending: false }).limit(1),
          sb.from("qbo_classes").select("qbo_id,name,property_id,active").order("name"),
          sb.from("qbo_property_map").select("property_id,pattern,note").order("id"),
          sb.from("qbo_charge_map").select("code,charge_name,mapped_to,fqn,found_in_quickbooks").order("code")
        );
      }
      return Promise.all(reqs);
    }).then(function (z) {
      d.props = z[0].data || []; d.rr = z[1].data || []; d.ctypes = z[2].data || []; d.lfees = z[3].data || []; d.src = z[4].data || [];
      d.qbo = d.isOwner ? (z[5].data || []) : [];
      d.pb = d.isOwner ? (z[6].data || []) : [];
      d.bal = d.isOwner ? (z[7].data || []) : [];
      d.run = d.isOwner ? ((z[8].data || [])[0] || null) : null;
      d.cls = d.isOwner ? (z[9].data || []) : [];
      d.pmap = d.isOwner ? (z[10].data || []) : [];
      d.cmap = d.isOwner ? (z[11].data || []) : [];
      var fp = $("fprop"); d.props.forEach(function (p) { S.option(fp, p.id, p.name); });
      var sc = d.props.filter(function (p) { return /Stone Creek/i.test(p.name); })[0]; if (sc) fp.value = sc.id;
      fp.addEventListener("change", function () { render(); side(); });
      function side() {
        var p = fp.value;
        $("bal").textContent = "";
        if (d.isOwner) {
          $("bal").appendChild(mini(["Account", "Type", { t: "Book balance", num: true }], d.bal.map(function (b) { return [(b.acct_num ? b.acct_num + " " : "") + b.name, b.account_type, S.money(b.balance)]; })));
          $("bal").appendChild(el("p", "hint", "Company-wide QuickBooks balances (all Cypress properties), not bank balances."));
        } else {
          $("bal").appendChild(el("p", "hint", "Owner access required to view QuickBooks account balances."));
        }
        $("ctypes").textContent = "";
        $("ctypes").appendChild(mini(["Charge", { t: "Amount", num: true }, "QuickBooks account", "Status"], (function () { var all = d.ctypes, own = {}; all.forEach(function (c) { if (c.property_id === p) own[c.code] = 1; }); return all.filter(function (c) { return c.property_id === p || (!c.property_id && !own[c.code]); }); })().map(function (c) { return [c.name, c.default_amount ? S.money(c.default_amount) : (c.amount_rule || ""), c.qbo_account || "", c.needs_confirmation ? "Confirm with office" : "Confirmed"]; })));
        var sy = $("qbsync"); sy.textContent = "";
        if (!d.isOwner) {
          sy.appendChild(el("p", "hint", "Owner access required to view QuickBooks sync details and mapping."));
          $("cmap").textContent = "";
          $("cmap").appendChild(el("p", "hint", "Owner access required."));
        } else {
          if (d.run) {
            var mc = d.cls.filter(function (c) { return c.property_id === p; }), pat = d.pmap.filter(function (m) { return m.property_id === p; });
            sy.appendChild(el("p", null, "Last refresh: " + S.when(d.run.finished_at) + " (run #" + d.run.id + "). QuickBooks book figures. Latest deposit in QuickBooks: " + (d.run.deposit_latest ? S.day(d.run.deposit_latest) : "n/a") + ". " + d.run.deposit_lines + " deposit lines read, " + d.run.accounts + " accounts, " + d.run.classes + " classes."));
            sy.appendChild(el("p", null, "QuickBooks class for this property: " + (mc.length ? mc.map(function (c) { return c.name; }).join(", ") : "none (this property has no QuickBooks class, so no rental income can be matched to it)") + "."));
            if (pat.length) sy.appendChild(el("p", "hint", "Bills are matched to this property by account name containing: " + pat.map(function (m) { return m.pattern.replace(/%/g, ""); }).join(", ") + "."));
            sy.appendChild(el("p", "hint", "Tenant balances: QuickBooks has none (" + d.run.customers_with_balance + " of " + d.run.customers_active + " customers have a balance; " + d.run.invoices_since_2025 + " invoices and " + d.run.payments_since_2025 + " tenant payments since 2025). Tenant balances on this site come from the PropertyBoss rent roll."));
          } else sy.appendChild(el("p", "hint", "No QuickBooks refresh on record."));
          $("cmap").textContent = "";
          $("cmap").appendChild(mini(["Charge", "Mapped to", "Found in QuickBooks"], d.cmap.map(function (c) { return [c.charge_name, c.mapped_to || "not mapped yet", c.found_in_quickbooks ? "Yes" : "No"]; })));
        }
        var lf = d.lfees.filter(function (r) { return r.property_id === p; })[0]; $("latefee").textContent = "";
        if (lf) $("latefee").appendChild(el("p", null, "Late fee: " + S.money(lf.amount) + ", rent due day " + lf.rent_due_day + ", grace " + lf.grace_days + " days" + (lf.needs_confirmation ? " (due day and grace still to confirm)" : "") + ". Automatic late fees: " + (lf.auto_assess ? "on" : "off") + "."));
      }
      $("sources").textContent = "";
      $("sources").appendChild(mini(["Source", "Code", "As of / period", { t: "Rows", num: true }, { t: "Printed total", num: true }], d.src.map(function (s) {
        return [s.name, s.report_code || "", s.period_start ? S.day(s.period_start) + " to " + S.day(s.period_end) : S.day(s.as_of), s.row_count == null ? "" : s.row_count, s.printed_total == null ? "" : S.money(s.printed_total)]; })));
      render(); side();
    });
  }
  S.gate(["admin", "manager", "finance"]).then(function (me) { if (me) start(); });
})();
