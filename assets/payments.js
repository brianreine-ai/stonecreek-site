// Staff Payments page: make a payment link for a lease, and list/search Stripe payments.
// Security is enforced by row level security and by the create-checkout Edge Function, never by this file.
//   - finance role reads only the contact-free stripe_payments_finance view (no payer_email or contact fields).
//   - QuickBooks deposit summary export is strictly owner-only (is_owner()), pages by complete journal entry,
//     verifies SUM(Debits) == SUM(Credits) before download, and logs batches in qbo_export_batches.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el, C = S.config;
  var rows = [], leases = [], token = "", isOwner = false, isFinance = false;
  var KIND = { application_fee: "Application fee", rent: "Rent", deposit: "Deposit", other: "Other" };
  var STATUS = { pending: "Not finished", processing: "Processing", succeeded: "Paid", failed: "Failed", expired: "Expired", refunded: "Refunded", partially_refunded: "Partly refunded" };
  var BADGE = { succeeded: "done", processing: "scheduled", pending: "new", failed: "denied", expired: "cancelled", refunded: "urgent", partially_refunded: "urgent" };
  function usd(c) { return S.money(c / 100); }
  function leaseOf(r) {
    if (!r || !r.lease_id) return null;
    for (var i = 0; i < leases.length; i++) if (leases[i].lease_id === r.lease_id) return leases[i];
    return null;
  }
  // Staff links are for the lease picked on this page, which shows the primary resident.
  // Older links stored the co-tenant because create-checkout ordered residents by role name.
  function displayName(r) {
    var l = r.initiated_by === "staff" ? leaseOf(r) : null;
    if (l && l.primary_resident) return l.primary_resident;
    return r.payer_name || "";
  }
  function whoText(r) {
    var l = leaseOf(r);
    var unit = l ? S.unitLabel(l.building, l.unit_number) : "";
    var name = displayName(r);
    var who = unit && name ? unit + " · " + name : (name || unit || "");
    if (!isFinance && r.payer_email) who += (who ? " · " : "") + r.payer_email;
    return who;
  }

  function cell(v) { var s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }

  function render() {
    var q = $("q").value.trim().toLowerCase(), fs = $("fstatus").value, fk = $("fkind").value;
    var list = rows.filter(function (r) {
      if (fs && r.status !== fs) return false;
      if (fk && r.kind !== fk) return false;
      var hay = isFinance
        ? [whoText(r), r.payer_name, r.stripe_payment_intent_id, r.stripe_checkout_session_id, r.description]
        : [whoText(r), r.payer_name, r.payer_email, r.stripe_payment_intent_id, r.stripe_checkout_session_id, r.description];
      if (q && hay.join(" ").toLowerCase().indexOf(q) < 0) return false;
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
      tr.appendChild(el("td", "wrapnote", whoText(r)));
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
    var table = isFinance ? "stripe_payments_finance" : "stripe_payments";
    var cols = isFinance
      ? "id, created_at, paid_at, kind, description, amount_cents, amount_refunded_cents, processing_fee_cents, status, method, livemode, initiated_by, payer_name, lease_id, stripe_payment_intent_id, stripe_checkout_session_id, failure_message, is_preview"
      : "id, created_at, paid_at, kind, description, amount_cents, amount_refunded_cents, processing_fee_cents, status, method, livemode, initiated_by, payer_name, payer_email, lease_id, stripe_payment_intent_id, stripe_checkout_session_id, failure_message, is_preview";
    (window.SCNav ? window.SCNav.pvq : function (q) { return q; })(sb.from(table).select(cols))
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
      if (rows.length) render();
    });
  }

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

  // Page qbo_deposit_summary by complete JournalNo (never truncating mid-journal at 5,000 rows).
  function fetchAllQboJournals() {
    var PAGE = 1000;
    var out = [];
    function next(afterJournal) {
      var q = sb.from("qbo_deposit_summary").select("*").order("JournalNo", { ascending: true }).order("AccountName", { ascending: true }).limit(PAGE);
      if (afterJournal) q = q.gt("JournalNo", afterJournal);
      return q.then(function (r) {
        if (r.error) throw new Error(r.error.message || "Query failed");
        var batch = r.data || [];
        if (batch.length < PAGE) {
          out = out.concat(batch);
          return out;
        }
        var lastJ = batch[batch.length - 1].JournalNo;
        var complete = batch.filter(function (row) { return row.JournalNo !== lastJ; });
        if (complete.length > 0) {
          out = out.concat(complete);
          return next(complete[complete.length - 1].JournalNo);
        }
        // Single JournalNo had >= PAGE rows: fetch that entire JournalNo explicitly, then move past it
        return sb.from("qbo_deposit_summary").select("*").eq("JournalNo", lastJ).order("AccountName", { ascending: true }).then(function (r2) {
          if (r2.error) throw new Error(r2.error.message || "Query failed");
          out = out.concat(r2.data || []);
          return next(lastJ);
        });
      });
    }
    return next("");
  }

  function start(me) {
    token = me.token;
    sb.rpc("is_owner").then(function (ownRes) {
      isOwner = !!(ownRes && ownRes.data === true);
      isFinance = (me.role === "finance") && !isOwner;
      if (isFinance && $("q")) $("q").placeholder = "Name, Stripe id...";
      if ($("qbcsv")) $("qbcsv").hidden = !isOwner;
      if ($("qbnote")) $("qbnote").hidden = !isOwner;
      load();
      loadLeases();
    });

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
      var q = isFinance
        ? sb.from("stripe_payments_finance").select("id, paid_date, paid_at, livemode, kind, property_name, unit, payer_name, amount_cents, amount_refunded_cents, processing_fee_cents, status, method, stripe_payment_intent_id, stripe_charge_id, stripe_checkout_session_id, payout_id, payout_arrival_date, qb_sync_status, qb_ref").in("status", ["succeeded", "refunded", "partially_refunded"]).order("paid_at", { ascending: false }).limit(5000)
        : sb.from("stripe_payments_export").select("*").order("paid_at", { ascending: false }).limit(5000);
      q.then(function (r) {
        if (r.error || !r.data || !r.data.length) { $("msg").textContent = r.error ? "Could not build the CSV." : "No paid payments to export yet."; return; }
        var cols = Object.keys(r.data[0]);
        var csv = [cols.join(",")].concat(r.data.map(function (row) { return cols.map(function (c) { return cell(row[c]); }).join(","); })).join("\n");
        var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "stonecreek-stripe-payments.csv"; document.body.appendChild(a); a.click(); a.remove();
      });
    });
    $("qbcsv").addEventListener("click", function () {
      if (!isOwner) { $("msg").textContent = "Owner access required for QuickBooks deposit export."; return; }
      $("msg").textContent = "Checking reconciled payouts...";
      Promise.all([
        sb.from("qbo_export_blockers").select("payment_id, payout_id, kind, blocker_reason").limit(500),
        fetchAllQboJournals()
      ]).then(function (res) {
        var blockers = (res[0] && res[0].data) || [];
        var data = res[1] || [];
        if (!data.length) {
          var note = blockers.length ? " (" + blockers.length + " payment(s) held out: " + blockers.map(function (b) { return b.blocker_reason; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(", ") + ")" : "";
          $("msg").textContent = "No complete, reconciled live payouts ready to export yet." + note;
          return;
        }
        // Verify SUM(Debits) == SUM(Credits) per JournalNo AND overall (in integer cents)
        var byJ = {}, totalDeb = 0, totalCred = 0, payoutSet = {}, journalSet = {};
        data.forEach(function (row) {
          var j = row.JournalNo;
          var dc = Math.round(Number(row.Debits || 0) * 100);
          var cc = Math.round(Number(row.Credits || 0) * 100);
          if (!byJ[j]) byJ[j] = { d: 0, c: 0 };
          byJ[j].d += dc; byJ[j].c += cc;
          totalDeb += dc; totalCred += cc;
          if (row.PayoutId) payoutSet[row.PayoutId] = 1;
          journalSet[j] = 1;
        });
        var unbalanced = Object.keys(byJ).filter(function (j) { return byJ[j].d !== byJ[j].c; });
        if (unbalanced.length || totalDeb !== totalCred) {
          $("msg").textContent = "Export aborted: unbalanced journal entry detected (" + unbalanced.join(", ") + "). No file was downloaded.";
          return;
        }
        var payoutIds = Object.keys(payoutSet).sort();
        var journalNos = Object.keys(journalSet).sort();
        return sb.from("qbo_export_batches").insert({
          payout_count: payoutIds.length,
          line_count: data.length,
          total_debits_cents: totalDeb,
          total_credits_cents: totalCred,
          payout_ids: payoutIds,
          journal_nos: journalNos
        }).then(function (logRes) {
          if (logRes.error) {
            $("msg").textContent = "Could not record QuickBooks export batch: " + logRes.error.message;
            return;
          }
          var cols = ["JournalNo", "JournalDate", "AccountName", "Debits", "Credits", "Description", "Name", "Class"];
          var csv = [cols.join(",")].concat(data.map(function (row) { return cols.map(function (c) { return cell(row[c]); }).join(","); })).join("\r\n");
          var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "stonecreek-quickbooks-deposit-summary.csv"; document.body.appendChild(a); a.click(); a.remove();
          var warn = blockers.length ? " Note: " + blockers.length + " payment(s) excluded (" + blockers.map(function (b) { return b.blocker_reason; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(", ") + ")." : "";
          $("msg").textContent = "QuickBooks deposit summary downloaded (" + payoutIds.length + " reconciled payout(s), " + data.length + " balanced lines)." + warn;
        });
      }).catch(function (e) {
        $("msg").textContent = "Could not build the QuickBooks deposit summary: " + (e && e.message ? e.message : "unknown error");
      });
    });
  }
  S.gate(["admin", "manager", "finance"]).then(function (me) { if (me) start(me); });
})();
