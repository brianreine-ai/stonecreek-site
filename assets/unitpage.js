// One unit, everything in one page: residents + contacts (office manager/admins), lease history, ledger, receipts,
// open items, deposits, repeating charges and each PropertyBoss report line for this unit. Data: rpc unit_detail(p_unit).
(function () {
  "use strict";
  var SC = window.SC, $ = SC.$, el = SC.el;
  var WAIT = "Waiting on PropertyBoss export";
  function leaseStatusText(x) {
    var L = { draft: "Draft", sent: "Sent, not opened", viewed: "Opened by signer", signed: "Signed", declined: "Declined", canceled: "Canceled" };
    if (x.status === "signed" && x.countersigned_at) return "Signed and countersigned";
    return L[x.status] || x.status;
  }
  function card(title, id) { var c = el("section", "card ud"); if (id) c.id = id; c.appendChild(el("h2", null, title)); $("udbody").appendChild(c); return c; }
  function waitBox(c, what) { var b = el("div", "box info"); b.appendChild(el("strong", null, WAIT + ". ")); b.appendChild(document.createTextNode(what)); c.appendChild(b); }
  function tbl(c, cols, rows, sumKey) {
    var w = el("div", "tablewrap short"), t = el("table", "rr"), th = el("thead"), hr = el("tr"), tb = el("tbody");
    cols.forEach(function (x) { hr.appendChild(el("th", x[2] === "money" ? "num" : null, x[1])); });
    th.appendChild(hr); t.appendChild(th);
    var sum = 0;
    rows.forEach(function (r) {
      var tr = el("tr");
      cols.forEach(function (x) {
        var v = typeof x[0] === "function" ? x[0](r) : r[x[0]];
        var td = el("td", x[2] === "money" ? "num" : (x[2] === "wrap" ? "wrapnote" : null));
        td.textContent = v == null || v === "" ? "" : x[2] === "money" ? SC.money(Number(v)) : x[2] === "date" ? SC.day(v) : String(v);
        if (x[0] === sumKey && v != null) sum += Number(v) || 0;
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    if (sumKey && rows.length) { var tf = el("tfoot"), fr = el("tr"); cols.forEach(function (x, i) { fr.appendChild(el("td", x[0] === sumKey ? "num" : null, i === 0 ? "Total" : x[0] === sumKey ? SC.money(Math.round(sum * 100) / 100) : "")); }); tf.appendChild(fr); t.appendChild(tf); }
    w.appendChild(t); c.appendChild(w);
  }
  function facts(c, list) { var dl = el("dl", "facts"); list.forEach(function (x) { SC.fact(dl, x[0], x[1]); }); c.appendChild(dl); }
  var KIND = { rent_roll: "Rent roll (A410)", rent_roll_recurring: "Rent roll with repeating charges (A411)", lease_listing: "Current lease listing (A158)",
               expirations: "Lease expiration list (A140)", occupancy: "Suite occupancy (A310)", vacancy: "Vacancy (A135)", moves: "Move-in / move-out",
               notices: "Notices", lease_history: "Lease history", recurring: "Repeating charge (A411)",
               lease_expirations: "Lease expirations (A140)", rent_roll_charges: "Rent roll charges and credits (A412)", rent_roll_future: "Rent roll with future leases (A410)", delinquency_by_transaction: "Delinquency by charge (A512)", lease_rent_changes: "Rent changes (A154)", renewals: "Renewal offers (A156)" };
  // One row per report and lease. PropertyBoss's A140 (Dec 13, 1/2025 to 12/2027) prints the same lease once under each
  // expiration month group, and the Nov 18 A158 was saved from two files with the same lines. Repeated lines are merged here;
  // the report months are listed in the Note. Data is not changed. Dec 16 2026.
  function mergeHist(list) {
    var out = [], seen = {};
    list.forEach(function (h) {
      var dd = h.data || {};
      var k = [h.kind, h.as_of, h.resident, dd.lease_start, dd.lease_end, dd.lease_rent, dd.balance, dd.deposits_held].join("|");
      var m = dd.month || dd.group_month;
      var e = seen[k];
      if (!e) { e = seen[k] = { kind: h.kind, code: h.code, as_of: h.as_of, resident: h.resident, data: dd, months: [], extra: [], n: 0 }; out.push(e); }
      e.n++;
      if (m && e.months.indexOf(m) < 0) e.months.push(m);
      var x = dd.renewal_date ? "renewal " + SC.day(dd.renewal_date) : (dd.planned_move_out || dd.move_out_planned) ? "planned move-out " + SC.day(dd.planned_move_out || dd.move_out_planned) : (dd.vacant ? "vacant" : "");
      if (x && e.extra.indexOf(x) < 0) e.extra.push(x);
    });
    return out;
  }
  function histNote(h) {
    var p = [];
    var ms = h.months.slice().sort(function (a, b) { return (Date.parse("1 " + a.replace(",", "")) || 0) - (Date.parse("1 " + b.replace(",", "")) || 0); });
    if (ms.length && /expirations/.test(h.kind)) p.push((ms.length > 1 ? "listed " + ms.length + " times, report months " : "report month ") + ms.join("; "));
    if (h.extra.length) p.push(h.extra.join("; "));
    if (h.n > 1 && !(h.months.length > 1)) p.push("same line appears " + h.n + " times for this date");
    return p.join(", ");
  }
  function newest(hist, kind) { var l = hist.filter(function (h) { return h.kind === kind; }); l.sort(function (a, b) { return String(b.as_of).localeCompare(String(a.as_of)); }); return l[0] || null; }
  function render(d) {
    var u = d.unit || {};
    $("title").textContent = "Unit " + (u.label || "") + (u.property && u.property !== "Stone Creek Apartments" ? " (" + u.property + ")" : "");
    document.title = "Unit " + (u.label || "") + " | Stone Creek Apartments staff";
    var cur = (d.leases || []).filter(function (l) { return l.is_current; })[0];
    var top = card("Summary");
    facts(top, [["Status", u.status], ["Floor plan", u.floor_plan], ["Bedrooms", u.bedrooms], ["Baths", u.bathrooms], ["Square feet", u.sq_ft],
                ["Market rent", u.market_rent != null ? SC.money(u.market_rent) : ""], ["Lease", cur ? SC.day(cur.start_date) + " to " + SC.day(cur.end_date) : "No current lease"],
                ["Lease rent", cur && cur.lease_rent != null ? SC.money(cur.lease_rent) : ""], ["Deposit held", cur && cur.deposit_held != null ? SC.money(cur.deposit_held) : ""],
                ["Owner", u._owner || ""],
                ["Balance", cur && cur.balance != null ? SC.money(cur.balance) + (Number(cur.balance) < 0 ? " (prepaid credit)" : "") + (cur.balance_as_of ? " (as of " + SC.day(cur.balance_as_of) + ")" : "") : ""], ["Notes", u.notes]]);
    // Website leases: countersigned lease, and move-in recorded on the move-in checklist. Shown here; PropertyBoss data is not changed.
    if (["admin", "manager"].indexOf(role) >= 0) {
      var wp = el("p"); var wb = el("a", "btn btn-primary", u.status === "vacant" ? "Write a lease for this unit" : "Write a renewal for this unit");
      wb.id = "writelease-top"; wb.href = "../leases/#write=" + u.id + (u.status === "vacant" ? "" : "&renewal=1"); wp.appendChild(wb); top.appendChild(wp);
      var ws = el("div", "hint", ""); ws.id = "website-lease"; top.appendChild(ws);
      Promise.all([
        SC.sb.from("lease_drafts").select("id,signer_name,status,start_date,end_date,monthly_rent,security_deposit,countersigned_at,is_test,kind").eq("unit_id", u.id).eq("status", "signed").not("countersigned_at", "is", null).order("countersigned_at", { ascending: false }),
        (window.SCNav ? SCNav.pvq(SC.sb.from("move_in_checklists").select("id,ref,applicant_name,status,lease_draft_id,keys_given_on,target_move_in")) : SC.sb.from("move_in_checklists").select("id,ref,applicant_name,status,lease_draft_id,keys_given_on,target_move_in")).eq("unit_id", u.id)
      ]).then(function (a) {
        var ls = (a[0].data || []), cs = (a[1].data || []);
        if (!ls.length && !cs.length) { ws.remove(); return; }
        ls.forEach(function (L) {
          var mi = cs.filter(function (c) { return c.status === "moved_in" && (!c.lease_draft_id || c.lease_draft_id === L.id); })[0];
          var line = (L.is_test ? "TEST lease (does not change occupancy): " : "Website lease: ") + L.signer_name + ", " + SC.day(L.start_date) + " to " + SC.day(L.end_date) + ", signed and countersigned " + SC.when(L.countersigned_at) + ". ";
          line += L.is_test ? "" : mi ? "Move-in recorded on checklist M-" + mi.ref + ": lease active, unit occupied on the website (PropertyBoss updates on its next rent roll)." : "Move-in not recorded yet. Record it on the move-in checklist to activate the lease and occupancy on the website.";
          ws.appendChild(el("p", null, line));
        });
        if (!ls.length && cs.length) ws.appendChild(el("p", null, cs.length + " move-in checklist(s) for this unit; no countersigned website lease yet."));
        var ml = el("a", null, "Open move-in checklist"); ml.href = "../move-in/#unit=" + u.id; ws.appendChild(ml);
      });
    }
    // residents
    var rc = card("Residents and contacts");
    if (!d.can_contact) rc.appendChild(el("p", "hint", "Phones and emails are shown to the office manager and admins."));
    var anyRes = false;
    (d.leases || []).forEach(function (l) {
      if (!l.residents || !l.residents.length) return;
      anyRes = true;
      rc.appendChild(el("h3", null, (l.is_current ? "Current lease" : "Past lease") + ": " + SC.day(l.start_date) + " to " + SC.day(l.end_date)));
      tbl(rc, [["name", "Name"], ["role", "Role"], [function (r) { return (r.phones || []).join(", "); }, "Phones"], [function (r) { return (r.emails || []).join(", "); }, "Emails"]], l.residents);
      // PropertyBoss's Current Lease Listing (A158) sometimes prints the names in the other order, so the lease email landed on the co-tenant row.
      var prim = l.residents.filter(function (r) { return r.role === "primary"; })[0];
      var coMail = l.residents.filter(function (r) { return r.role !== "primary" && (r.emails || []).length; });
      if (d.can_contact && prim && !(prim.emails || []).length && coMail.length) rc.appendChild(el("p", "hint", "The email above is on the " + coMail[0].role.replace("_", "-") + " row because PropertyBoss's Current Lease Listing (A158) lists the names in a different order from the rent roll. Check A158 before using it."));
    });
    if (!anyRes) waitBox(rc, "No residents on file for this unit yet.");
    // lease history
    var lh = card("Lease history");
    if ((d.leases || []).length) tbl(lh, [["start_date", "Start", "date"], ["end_date", "End", "date"], ["lease_rent", "Rent", "money"], ["deposit_held", "Deposit", "money"], [function (r) { return r.is_current ? "Current" : "Past"; }, "Status"], ["notes", "Notes", "wrap"]], d.leases);
    var hist = mergeHist((d.history || []).filter(function (h) { return /rent_roll|lease_listing|expirations|lease_history|occupancy/.test(h.kind); }));
    if (hist.length) {
      lh.appendChild(el("h3", null, "What each PropertyBoss report said"));
      tbl(lh, [[function (h) { return KIND[h.kind] || h.kind; }, "Report"], ["as_of", "As of", "date"], ["resident", "Resident"], [function (h) { return h.data.lease_start; }, "Lease start", "date"],
               [function (h) { return h.data.lease_end; }, "Lease end", "date"], [function (h) { return h.data.lease_rent; }, "Rent", "money"], [function (h) { return h.data.balance; }, "Balance", "money"],
               [function (h) { return h.data.deposits_held; }, "Deposits", "money"], [histNote, "Note"]], hist);
    } else if (!(d.leases || []).length) waitBox(lh, "Needs the PropertyBoss lease history export.");
    var exp = (d.history || []).filter(function (h) { return /expirations/.test(h.kind) && h.resident; });
    if (u.status === "vacant" && exp.length) lh.appendChild(el("p", "hint", "This unit is vacant now (rent roll and current lease listing). The Lease expirations (A140) rows above list the lease that was scheduled to end later; PropertyBoss still prints the former lease there. It is not a current lease."));
    // this month's account (A152) and what is owed (A510 / A180)
    var acc = newest(d.history || [], "lease_account_status");
    var dq = newest(d.history || [], "delinquents_prepaids");
    var ac = card("This month's account");
    if (acc) {
      ac.appendChild(el("p", "hint", "From the PropertyBoss Lease Account Status report (A152) as of " + SC.day(acc.as_of) + "."));
      facts(ac, [["Starting balance", SC.money(acc.data.starting_balance)], ["Charges", SC.money(acc.data.charges)], ["Payments", SC.money(acc.data.payments)], ["Ending balance", SC.money(acc.data.ending_balance)], ["Rent due lines", SC.money(acc.data.rent_due)]]);
      if ((acc.data.charge_lines || []).length) tbl(ac, [["name", "Charge", "wrap"], ["prior", "Before this month", "money"], ["due", "Due date", "date"], ["current", "This month", "money"]], acc.data.charge_lines);
    } else ac.appendChild(el("p", "hint", "No account status for this unit on the latest report."));
    var dqc = card("Owed and prepaid");
    if (dq) {
      var q2 = dq.data;
      dqc.appendChild(el("p", "hint", "From the PropertyBoss Delinquents and Prepaids report (A510) as of " + SC.day(dq.as_of) + "."));
      facts(dqc, [["Status", q2.status], ["0-30 days", SC.money(q2.b30)], ["31-60 days", SC.money(q2.b60)], ["61-90 days", SC.money(q2.b90)], ["Over 90 days", SC.money(q2.b90plus)], ["Prepaid", SC.money(q2.prepaid)], ["Net", SC.money(q2.total)], ["Comment", q2.comment]]);
    } else dqc.appendChild(el("p", "hint", "Nothing owed or prepaid on the latest report."));
    var a512 = (d.history || []).filter(function (h) { return h.kind === "delinquency_by_transaction"; });
    if (a512.length) {
      var mx = a512.map(function (h) { return String(h.as_of); }).sort().pop();
      var cur512 = a512.filter(function (h) { return String(h.as_of) === mx; });
      var bc = card("Owed, charge by charge");
      bc.appendChild(el("p", "hint", "From the PropertyBoss Delinquency by Transaction report (A512) as of " + SC.day(mx) + "."));
      tbl(bc, [[function (h) { return h.data.transaction; }, "Charge"], [function (h) { return h.data.b30; }, "0-30", "money"], [function (h) { return h.data.b60; }, "31-60", "money"], [function (h) { return h.data.b90; }, "61-90", "money"], [function (h) { return h.data.b90plus; }, "Over 90", "money"], [function (h) { return h.data.total; }, "Total", "money"]], cur512, null);
    }
    // rent changes (A154) and renewal offers (A156)
    var rc = newest(d.history || [], "lease_rent_changes");
    if (rc) {
      var rcc = card("Rent changes");
      rcc.appendChild(el("p", "hint", "From the PropertyBoss Lease Rent Changes History (A154) as of " + SC.day(rc.as_of) + ". Current rent " + SC.money(rc.data.current_rent) + "."));
      if ((rc.data.changes || []).length) tbl(rcc, [["effective", "Effective", "date"], ["previous", "Previous", "money"], ["new", "New", "money"], ["change", "Change", "money"]], rc.data.changes);
      else rcc.appendChild(el("p", "hint", "No rent changes recorded for this lease."));
      var ln = el("a", null, "All leases' rent changes"); ln.href = "../lease-expirations/#rentchg"; rcc.appendChild(ln);
    }
    var ro = newest(d.history || [], "renewals");
    if (ro) {
      var roc = card("Renewal offer (A156)");
      roc.appendChild(el("p", "hint", "Old PropertyBoss renewal offer (default report settings)."));
      facts(roc, [["New rent", SC.money(ro.data.new_rent)], ["Increase", SC.money(ro.data.increase)], ["Due by", SC.day(ro.data.due_by)]]);
      var ln2 = el("a", null, "All renewal offers"); ln2.href = "../lease-expirations/#renewoffers"; roc.appendChild(ln2);
    }
    // late payment (A190) and move-out reasons (A186)
    var lp = newest(d.history || [], "late_payments");
    if (lp) {
      var lpc = card("Late payment (A190)");
      lpc.appendChild(el("p", "hint", "From the PropertyBoss Late Payment report (A190) as of " + SC.day(lp.as_of) + "."));
      facts(lpc, [["Balance", SC.money(lp.data.balance)], ["Paid through", SC.day(lp.data.paid_thru)], ["Last payment", SC.day(lp.data.last_payment)], ["Days behind", lp.data.days_behind == null ? "" : String(lp.data.days_behind)]]);
      var ln3 = el("a", null, "All late payments"); ln3.href = "../delinquency/#latepay"; lpc.appendChild(ln3);
    }
    var mo = (d.history || []).filter(function (h) { return h.kind === "move_out_reasons"; });
    if (mo.length) {
      var mx2 = mo.map(function (h) { return String(h.as_of); }).sort().pop();
      var mo2 = mo.filter(function (h) { return String(h.as_of) === mx2; });
      var moc = card("Move-out reasons (A186)");
      moc.appendChild(el("p", "hint", "Past move-outs from this unit and the reasons given, from the PropertyBoss Move Out Comments report (A186) as of " + SC.day(mx2) + "."));
      tbl(moc, [[function (h) { return h.data.cancel_date; }, "Moved out", "date"], [function (h) { return h.data.reason; }, "Reason"], [function (h) { return h.data.lease_contact; }, "Tenant(s)", "wrap"], [function (h) { return h.data.lease_start; }, "Lease start", "date"]], mo2, null);
      var ln4 = el("a", null, "All move-out reasons"); ln4.href = "../moves/#moveoutreasons"; moc.appendChild(ln4);
    }
    // ledger
    var lg = card("Ledger");
    if ((d.ledger || []).length) tbl(lg, [["date", "Date", "date"], ["type", "Type"], ["code", "Code"], ["description", "Description", "wrap"], ["amount", "Amount", "money"], ["balance_after", "Balance", "money"]], d.ledger, "amount");
    else waitBox(lg, "Needs the PropertyBoss tenant ledger export. Until then see Open items and Balance.");
    // receipts
    var rp = card("Receipts");
    if ((d.receipts || []).length) tbl(rp, [["date", "Received", "date"], ["method", "Method"], ["applied_to", "Applied to"], ["deposit_number", "Deposit #"], ["amount", "Amount", "money"]], d.receipts, "amount");
    else waitBox(rp, "Needs the PropertyBoss receipts export.");
    // open items
    var oi = card("Open items (unpaid charges)");
    if ((d.open_items || []).length) {
      // PropertyBoss lists open items for every lease this unit ever had; split the current lease from earlier leases so the total is not misread.
      var curStart = null; (d.leases || []).forEach(function (l) { if (l.is_current && l.start_date) curStart = String(l.start_date).slice(0, 10); });
      var cur = [], old = [];
      d.open_items.forEach(function (x) { var ls = x.lease_start ? String(x.lease_start).slice(0, 10) : null; (curStart && ls && ls !== curStart ? old : cur).push(x); });
      var sumOf = function (a) { var t = 0; a.forEach(function (x) { t += Number(x.amount_due) || 0; }); return Math.round(t * 100) / 100; };
      oi.appendChild(el("p", "hint", "From the PropertyBoss " + (d.open_items[0].source || "Accounts Receivable report") + " as of " + SC.day(d.open_items[0].as_of) + "."));
      if (old.length) {
        oi.appendChild(el("p", "hint", "Current lease (started " + SC.day(curStart) + "): " + cur.length + " item" + (cur.length === 1 ? "" : "s") + ", " + SC.money(sumOf(cur)) + ". Earlier leases of this unit: " + old.length + " item" + (old.length === 1 ? "" : "s") + ", " + SC.money(sumOf(old)) + "."));
        if (cur.length) { oi.appendChild(el("h3", null, "Current lease")); tbl(oi, [["date", "Date", "date"], ["item", "Item"], ["type", "Type"], ["lease_start", "Lease start", "date"], ["amount_due", "Amount due", "money"], ["comments", "Comments", "wrap"]], cur, "amount_due"); }
        oi.appendChild(el("h3", null, "Earlier leases")); tbl(oi, [["date", "Date", "date"], ["item", "Item"], ["type", "Type"], ["lease_start", "Lease start", "date"], ["amount_due", "Amount due", "money"], ["comments", "Comments", "wrap"]], old, "amount_due");
      } else tbl(oi, [["date", "Date", "date"], ["item", "Item"], ["type", "Type"], ["lease_start", "Lease start", "date"], ["amount_due", "Amount due", "money"], ["comments", "Comments", "wrap"]], d.open_items, "amount_due");
    }
    else oi.appendChild(el("p", "hint", "None on the latest open transactions report."));
    // deposits + recurring
    var dp = card("Deposits held");
    var rr = hist.filter(function (h) { return h.kind === "rent_roll"; })[0];
    if ((d.deposits || []).length) tbl(dp, [["kind", "Kind"], ["amount", "Amount", "money"], ["as_of", "As of", "date"]], d.deposits, "amount");
    else if (rr && rr.data.deposits_held != null) facts(dp, [["Deposits held (rent roll " + SC.day(rr.as_of) + ")", SC.money(rr.data.deposits_held)]]);
    else waitBox(dp, "Needs the PropertyBoss deposits held export.");
    var rcg = card("Repeating charges");
    var a411 = (d.history || []).filter(function (h) { return h.kind === "recurring"; });
    if ((d.recurring || []).length) tbl(rcg, [["charge", "Charge"], ["amount", "Amount", "money"], ["start", "Start", "date"], ["end", "End", "date"]], d.recurring, "amount");
    else if (a411.length) tbl(rcg, [[function (h) { return h.data.charge_name; }, "Charge"], [function (h) { return h.data.amount; }, "Amount", "money"], ["as_of", "Report as of", "date"]], a411);
    else rcg.appendChild(el("p", "hint", "Rent only (no other repeating charges on the latest report)."));
    if (d.aging) { var ag = card("Aging"); facts(ag, [["As of", SC.day(d.aging.as_of)], ["Current", SC.money(d.aging.bucket_current)], ["30", SC.money(d.aging.bucket_30)], ["60", SC.money(d.aging.bucket_60)], ["90", SC.money(d.aging.bucket_90)], ["90+", SC.money(d.aging.bucket_90plus)], ["Total", SC.money(d.aging.total)]]); }
    if (["admin", "manager"].indexOf(role) >= 0 && d.unit) {
      var wc = card("Leases written on the website");
      var wa = el("p"); var wl = el("a", "btn btn-ghost", d.unit.status === "vacant" ? "Write a lease for this unit" : "Write a renewal for this unit");
      wl.href = "../leases/#write=" + d.unit.id + (d.unit.status === "vacant" ? "" : "&renewal=1"); wa.appendChild(wl); wc.appendChild(wa);
      var wl2 = el("div", "hint", "Loading..."); wc.appendChild(wl2);
      SC.sb.from("lease_drafts").select("id, kind, signer_name, status, start_date, end_date, monthly_rent, signed_pdf_path, draft_pdf_path, is_test, created_at, countersigned_at").eq("unit_id", d.unit.id).order("created_at", { ascending: false }).then(function (q) {
        wl2.textContent = "";
        if (q.error) { wl2.textContent = "Could not load written leases."; return; }
        if (!q.data.length) { wl2.textContent = "None yet."; return; }
        q.data.forEach(function (x) {
          var row = el("p");
          row.appendChild(document.createTextNode((x.is_test && !/^TEST\b/i.test(x.signer_name || "") ? "TEST " : "") + (x.kind === "renewal" ? "Renewal" : "New lease") + " - " + x.signer_name + " - " + SC.day(x.start_date) + " to " + SC.day(x.end_date) + " - " + leaseStatusText(x) + "  "));
          var ptxt = x.signed_pdf_path ? "Open signed copy" : "Open draft PDF";
          var ob = el("button", "btn btn-ghost", ptxt); ob.type = "button";
          ob.addEventListener("click", function () {
            ob.disabled = true;
            SC.sb.auth.getSession().then(function (ss) {
              return fetch(SC.config.FUNCTIONS_URL + "/lease-office", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + ss.data.session.access_token, apikey: SC.config.SUPABASE_PUBLISHABLE_KEY }, body: JSON.stringify({ action: "pdf", id: x.id, which: x.signed_pdf_path ? "signed" : "draft" }) }).then(function (rr) { return rr.json(); });
            }).then(function (j) {
              ob.disabled = false;
              if (j.url) { var a = el("a", null, ptxt + " (new tab)"); a.href = j.url; a.target = "_blank"; a.rel = "noopener"; row.replaceChild(a, ob); } else ob.textContent = j.error || "Could not open the PDF.";
            }, function () { ob.disabled = false; });
          });
          row.appendChild(ob);
          var al = el("a", null, " Audit trail"); al.href = "../leases/#audit=" + x.id; row.appendChild(al);
          wl2.appendChild(row);
        });
      });
      var mp = el("p"); var ma = el("a", "btn btn-ghost", "Move-in checklists for this unit"); ma.href = "../move-in/#unit=" + d.unit.id; mp.appendChild(ma); wc.appendChild(mp);
    }
    if (d.documents) { var dc = card("Lease files"); if (d.documents.length) tbl(dc, [["kind", "Kind"], ["file_name", "File", "wrap"], ["uploaded_at", "Added", "date"]], d.documents); else dc.appendChild(el("p", "hint", "No signed lease file on record yet.")); }
  }
  var role = null;
  var uid0 = new URLSearchParams(location.search).get("u");
  // Started alongside the sign-in check instead of after it (Dec 16 2026). unit_detail itself refuses non-staff.
  var pre = uid0 && /^[0-9a-f-]{36}$/i.test(uid0) ? SC.sb.rpc("unit_detail", { p_unit: uid0 }).then(function (r) { return r; }) : null; // .then starts the request now
  SC.gate(["admin", "manager", "finance"]).then(function (me) {
    if (!me) return;
    role = me.role;
    var id = uid0;
    if (!pre) { $("udbody").appendChild(el("div", "box warn", "Open a unit from Tenants or Rent collection.")); return; }
    pre.then(function (r) {
      if (r.error || !r.data || !r.data.unit) { $("udbody").appendChild(el("div", "box warn", "Could not load this unit.")); return; }
      var d = r.data, pid = d.unit.property_id;
      if (!pid) { render(d); return; }
      // Owner of the property (Cypress Developers LLC / Colette Reine). Name only, never bank details.
      SC.sb.from("properties").select("owning_entity").eq("id", pid).maybeSingle().then(function (o) {
        d.unit._owner = (o.data && o.data.owning_entity) || ""; render(d);
      }, function () { render(d); });
    });
  });
})();
