// Staff Payments page: make a payment link for a lease, and list/search Stripe payments (test mode for now).
// Security is enforced by row level security and by the create-checkout Edge Function, never by this file.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el, C = S.config;
  var rows = [], leases = [], token = "";
  var KIND = { application_fee: "Application fee", rent: "Rent", deposit: "Deposit", other: "Other" };
  var STATUS = { pending: "Not finished", processing: "Processing", succeeded: "Paid", failed: "Failed", expired: "Expired", refunded: "Refunded", partially_refunded: "Partly refunded" };
  var BADGE = { succeeded: "done", processing: "scheduled", pending: "new", failed: "denied", expired: "cancelled", refunded: "urgent", partially_refunded: "urgent" };
  function usd(c) { return S.money(c / 100); }

  function render() {
    var q = $("q").value.trim().toLowerCase(), fs = $("fstatus").value, fk = $("fkind").value;
    var list = rows.filter(function (r) {
      if (fs && r.status !== fs) return false;
      if (fk && r.kind !== fk) return false;
      if (q && [r.payer_name, r.payer_email, r.stripe_payment_intent_id, r.stripe_checkout_session_id, r.description].join(" ").toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var paid = rows.filter(function (r) { return r.status === "succeeded" || r.status === "partially_refunded"; });
    var k = $("kpis"); k.textContent = "";
    function kpi(a, b) { var x = el("div", "kpi"); x.appendChild(el("div", "k", a)); x.appendChild(el("div", "v", b)); k.appendChild(x); }
    kpi("Paid (count)", String(paid.length));
    kpi("Paid (total)", usd(paid.reduce(function (a, r) { return a + r.amount_cents - r.amount_refunded_cents; }, 0)));
    kpi("Processing", String(rows.filter(function (r) { return r.status === "processing"; }).length));
    kpi("Not finished", String(rows.filter(function (r) { return r.status === "pending"; }).length));
    var h = $("payhead"); h.textContent = "";
    ["Date (CT)", "Who", "Type", "Amount", "Proc. fee", "Status", "Method", "Stripe payment id", "Mode"].forEach(function (t, i) { h.appendChild(el("th", i === 3 ? "num" : "", t)); });
    var tb = $("paybody"); tb.textContent = "";
    list.forEach(function (r) {
      var tr = el("tr");
      tr.appendChild(el("td", "", S.when(r.paid_at || r.created_at)));
      var who = el("td", "wrapnote", (r.payer_name || "") + (r.payer_email ? " · " + r.payer_email : "")); tr.appendChild(who);
      tr.appendChild(el("td", "", (KIND[r.kind] || r.kind) + (r.initiated_by === "staff" ? " (staff link)" : "")));
      tr.appendChild(el("td", "num", usd(r.amount_cents) + (r.amount_refunded_cents ? " (refunded " + usd(r.amount_refunded_cents) + ")" : "")));
      tr.appendChild(el("td", "num", r.processing_fee_cents ? usd(r.processing_fee_cents) : ""));
      var st = el("td"); st.appendChild(el("span", "badge " + (BADGE[r.status] || ""), STATUS[r.status] || r.status)); if (r.failure_message) st.appendChild(el("div", "hint", r.failure_message)); tr.appendChild(st);
      tr.appendChild(el("td", "", r.method === "us_bank_account" ? "Bank (ACH)" : r.method === "card" ? "Card" : ""));
      tr.appendChild(el("td", "", r.stripe_payment_intent_id || ""));
      var md = el("td", "", r.livemode ? "LIVE" : "Test"); if (r.is_preview && window.SCNav) { md.appendChild(document.createTextNode(" ")); md.appendChild(window.SCNav.pvBadge()); } tr.appendChild(md);
      tb.appendChild(tr);
    });
    $("msg").textContent = list.length + " of " + rows.length + " shown";
  }

  function load() {
    (window.SCNav ? window.SCNav.pvq : function (q) { return q; })(sb.from("stripe_payments").select("id, created_at, paid_at, kind, description, amount_cents, amount_refunded_cents, processing_fee_cents, status, method, livemode, initiated_by, payer_name, payer_email, stripe_payment_intent_id, stripe_checkout_session_id, failure_message, is_preview"))
      .order("created_at", { ascending: false }).limit(1000).then(function (r) {
        if (r.error) { $("msg").textContent = "Could not load payments."; return; }
        rows = r.data || []; render();
      });
  }

  function loadLeases() {
    sb.from("rent_roll").select("lease_id, property_id, building, unit_number, primary_resident, lease_rent, deposit_held, property_name").not("lease_id", "is", null).order("building").order("unit_number").limit(1000).then(function (r) {
      leases = (r.data || []).filter(function (x) { return x.primary_resident; });
      leases.sort(function (a, b) { return S.unitLabel(a.building, a.unit_number).localeCompare(S.unitLabel(b.building, b.unit_number), undefined, { numeric: true }); });
      var ps = $("pprop");
      if (ps && ps.options.length <= 1) {
        var seen = {}; leases.forEach(function (x) { if (x.property_id && !seen[x.property_id]) { seen[x.property_id] = x.property_name; S.option(ps, x.property_id, x.property_name); } });
        ps.addEventListener("change", fillPicker);
      }
      fillPicker();
    });
  }
  // Property filter on the lease picker (Dec 22 2026): pick a property to narrow the units / houses listed.
  function fillPicker() {
      var sel = $("please"), pf = $("pprop") ? $("pprop").value : "", cur = sel.value;
      sel.textContent = ""; S.option(sel, "", "Choose a unit...");
      leases.filter(function (x) { return !pf || x.property_id === pf; }).forEach(function (x) {
        var house = x.property_name && x.property_name !== "Stone Creek Apartments";
        S.option(sel, x.lease_id, (house ? x.property_name + "  ·  " : "") + S.unitLabel(x.building, x.unit_number) + "  ·  " + x.primary_resident);
      });
      sel.value = cur;
      if (sel.value !== cur) sel.value = "";
  }
  function suggest() {
    var l = leases.filter(function (x) { return x.lease_id === $("please").value; })[0], k = $("pkind").value;
    if (!l) return;
    var v = k === "rent" ? l.lease_rent : k === "deposit" ? l.deposit_held : null;
    $("pamt").value = v != null && Number(v) > 0 ? Number(v).toFixed(2) : "";
  }
  function showErr(m) { $("perr").textContent = m || ""; $("perr").hidden = !m; }

  function start(me) {
    token = me.token;
    $("please").addEventListener("change", suggest); $("pkind").addEventListener("change", suggest);
    $("pmake").addEventListener("click", function () {
      showErr(""); $("presult").hidden = true;
      var lease = $("please").value, amt = Number($("pamt").value.replace(/[$,\s]/g, ""));
      if (!lease) return showErr("Choose a unit.");
      if (!isFinite(amt) || amt < 1 || amt > 20000) return showErr("Type an amount between $1 and $20,000.");
      $("pmake").disabled = true;
      sb.auth.getSession().then(function (r) {
        var t = (r.data && r.data.session && r.data.session.access_token) || token;
        return fetch(C.FUNCTIONS_URL.replace(/\/$/, "") + "/create-checkout", {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + t, apikey: C.SUPABASE_PUBLISHABLE_KEY },
          body: JSON.stringify({ kind: $("pkind").value, lease_id: lease, amount: amt, description: $("pnote").value.trim() })
        });
      }).then(function (x) { return x.json().catch(function () { return {}; }).then(function (d) { return { ok: x.ok, d: d }; }); })
        .then(function (x) {
          $("pmake").disabled = false;
          if (!x.ok || !x.d.url) return showErr(x.d.error || "Could not make the link.");
          $("plink").textContent = x.d.url; $("popen").href = x.d.url; $("presult").hidden = false; load();
        }).catch(function () { $("pmake").disabled = false; showErr("Could not make the link."); });
    });
    $("pcopy").addEventListener("click", function () {
      var t = $("plink").textContent;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { $("pcopy").textContent = "Copied"; setTimeout(function () { $("pcopy").textContent = "Copy link"; }, 1500); }).catch(function () { $("pcopy").textContent = "Select the link and copy it"; });
    });
    ["q", "fstatus", "fkind"].forEach(function (id) { $(id).addEventListener(id === "q" ? "input" : "change", render); });
    $("refresh").addEventListener("click", load);
    $("csv").addEventListener("click", function () {
      sb.from("stripe_payments_export").select("*").order("paid_at", { ascending: false }).limit(5000).then(function (r) {
        if (r.error || !r.data || !r.data.length) { $("msg").textContent = r.error ? "Could not build the CSV." : "No paid payments to export yet."; return; }
        var cols = Object.keys(r.data[0]);
        function cell(v) { var s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }
        var csv = [cols.join(",")].concat(r.data.map(function (row) { return cols.map(function (c) { return cell(row[c]); }).join(","); })).join("\n");
        var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "stonecreek-stripe-payments.csv"; document.body.appendChild(a); a.click(); a.remove();
      });
    });
    $("qbcsv").addEventListener("click", function () {
      sb.from("qbo_deposit_summary").select("*").limit(5000).then(function (r) {
        if (r.error || !r.data || !r.data.length) { $("msg").textContent = r.error ? "Could not build the QuickBooks deposit summary." : "No live paid deposits to export yet."; return; }
        var cols = ["JournalNo", "JournalDate", "AccountName", "Debits", "Credits", "Description", "Name", "Class"];
        function cell(v) { var s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }
        var csv = [cols.join(",")].concat(r.data.map(function (row) { return cols.map(function (c) { return cell(row[c]); }).join(","); })).join("\r\n");
        var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "stonecreek-quickbooks-deposit-summary.csv"; document.body.appendChild(a); a.click(); a.remove();
        $("msg").textContent = "QuickBooks deposit summary downloaded (" + r.data.length + " lines).";
      });
    });
    load(); loadLeases();
  }
  S.gate(["admin", "manager", "finance"]).then(function (me) { if (me) start(me); });
})();
