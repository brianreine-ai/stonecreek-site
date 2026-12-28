// Unit detail panel + "Issues to verify" view on the staff rent roll. RLS decides what each role can read or change.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var role = null;
  var KIND = { duplicate_resident: "Same person on two units", lease_note: "PropertyBoss note to check", past_end: "Lease end date passed", no_floor_plan: "Unit has no floor plan",
    no_primary: "Lease has no primary resident", vacant_with_lease: "Vacant unit has a lease", manual: "Added by staff" };
  var METHOD = [["check", "Check"], ["money_order", "Money order"], ["cash", "Cash"], ["other", "Other"]];
  function card(title) { var c = el("div", "card"); if (title) c.appendChild(el("h2", null, title)); return c; }
  function table(heads, rows) {
    var t = el("table", "mini"), th = el("thead"), tr = el("tr");
    heads.forEach(function (h) { var x = el("th", h.num ? "num" : "", h.t || h); tr.appendChild(x); }); th.appendChild(tr); t.appendChild(th);
    var tb = el("tbody"); rows.forEach(function (r) { var row = el("tr"); r.forEach(function (v, i) { row.appendChild(el("td", heads[i].num ? "num" : "", v == null ? "" : String(v))); }); tb.appendChild(row); }); t.appendChild(tb);
    return t;
  }
  function field(label, inp) { var f = el("div", "field"); var l = el("label", null, label); l.htmlFor = inp.id; f.appendChild(l); f.appendChild(inp); return f; }
  function close() { $("unitpanel").hidden = true; $("up-body").textContent = ""; }

  function open(r) {
    var p = $("unitpanel"), b = $("up-body"); b.textContent = ""; p.hidden = false;
    var label = S.unitLabel(r.building, r.unit_number);
    var h = el("h1", null, "Unit " + label); h.id = "up-title"; b.appendChild(h);
    var lead = el("p", "lead", [r.property_name, r.building, r.floor_plan, r.sq_ft ? Number(r.sq_ft).toLocaleString("en-US") + " sq ft" : "", (r.bedrooms != null ? r.bedrooms + " bd / " + r.bathrooms + " ba" : ""), r.status === "vacant" ? "Vacant" : "Occupied"].filter(Boolean).join("  ·  "));
    b.appendChild(lead);
    if (r.property_id) sb.from("properties").select("owning_entity").eq("id", r.property_id).maybeSingle().then(function (o) {
      var oe = o.data && o.data.owning_entity; if (!oe || !b.contains(lead)) return;
      lead.textContent = lead.textContent + "  ·  Owner: " + oe;
    });
    var uid = r.unit_id || r.id;
    if (uid && /^[0-9a-f-]{36}$/i.test(uid)) {
      var full = el("a", "btn btn-ghost", "Full unit page: ledger, receipts, deposits, lease history");
      full.href = (/\/staff\/(index\.html)?$/.test(location.pathname) ? "unit/" : "../unit/") + "?u=" + encodeURIComponent(uid);
      b.appendChild(full);
    }
    var lc = card("Lease"), dl = el("dl", "facts");
    if (r.lease_id) {
      S.fact(dl, "Start", S.day(r.start_date)); S.fact(dl, "End", S.day(r.end_date)); S.fact(dl, "Lease rent", S.money(r.lease_rent));
      S.fact(dl, "Market rent", S.money(r.market_rent)); S.fact(dl, "Deposit held", S.money(r.deposit_held));
      S.fact(dl, "PropertyBoss balance", r.balance == null ? "" : S.money(r.balance) + (r.balance_as_of ? " (as of " + S.day(r.balance_as_of) + ")" : ""));
      S.fact(dl, "Notes", r.notes);
    } else { S.fact(dl, "Lease", "No current lease"); S.fact(dl, "Market rent", S.money(r.market_rent)); }
    lc.appendChild(dl); b.appendChild(lc);
    var holders = {};
    function section(t) { var c = card(t); c.appendChild(el("p", "hint", "Loading...")); b.appendChild(c); holders[t] = c; return c; }
    function fill(t, nodes) { var c = holders[t]; while (c.childNodes.length > 1) c.removeChild(c.lastChild); nodes.forEach(function (n) { c.appendChild(n); }); }
    if (r.lease_id) section("Residents");
    section("Issues to verify");
    section("Repairs and work orders");
    if (r.lease_id) { section("PropertyBoss open charges"); section("Ledger (new system)"); }
    if (role === "admin" || role === "manager") section("Documents");

    if (r.lease_id) {
      sb.from("lease_residents").select("role,resident_id,residents(id,full_name)").eq("lease_id", r.lease_id).then(function (x) {
        var res = (x.data || []).map(function (y) { return { id: y.resident_id, role: y.role, name: y.residents && y.residents.full_name }; });
        var ids = res.map(function (y) { return y.id; });
        Promise.all([
          ids.length ? sb.from("resident_contacts").select("resident_id,kind,label,value").in("resident_id", ids) : Promise.resolve({ data: [] }),
          ids.length ? sb.from("tenant_invites").select("resident_id,email,status,expires_at,accepted_at,created_at").in("resident_id", ids).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
          sb.from("resident_emergency_contacts").select("name,relationship,phone,phone_label,alt_phone,alt_phone_label").eq("lease_id", r.lease_id).order("id")
        ]).then(function (z) {
          var cons = z[0].data || [], invs = z[1].data || [], emer = (z[2] && !z[2].error && z[2].data) || [], nodes = [];
          var LBL = { c: "Cell", h: "Home", w: "Work", cell: "Cell", home: "Home", work: "Work" };
          var tel = function (v) { return "tel:" + String(v).replace(/[^0-9+]/g, ""); };
          res.forEach(function (y) {
            var d = el("div", "note"); d.appendChild(el("div", "meta", y.role === "primary" ? "Primary" : (y.role || "Resident")));
            d.appendChild(el("p", null, y.name));
            cons.filter(function (c) { return c.resident_id === y.id; }).forEach(function (c) {
              var lab = c.kind === "email" ? "Email" : (LBL[c.label] || c.label || "Phone");
              var a = el("a", null, lab + ": " + c.value); a.href = c.kind === "email" ? "mailto:" + c.value : tel(c.value); d.appendChild(a); d.appendChild(el("br"));
            });
            var iv = invs.filter(function (i) { return i.resident_id === y.id; })[0];
            if (iv) d.appendChild(el("div", "hint", "Portal invite: " + iv.status + (iv.status === "pending" ? " (expires " + S.when(iv.expires_at) + ")" : iv.accepted_at ? " " + S.when(iv.accepted_at) : "")));
            nodes.push(d);
          });
          if (!res.length) nodes.push(el("p", "hint", "No residents on this lease."));
          if (res.length && (cons.length || emer.length)) {
            var ed = el("div", "note"); ed.appendChild(el("div", "meta", "Emergency contact"));
            if (!emer.length) ed.appendChild(el("p", "hint", "None on file."));
            emer.forEach(function (e) {
              ed.appendChild(el("p", null, e.name + (e.relationship ? " (" + e.relationship + ")" : "")));
              [[e.phone, e.phone_label], [e.alt_phone, e.alt_phone_label]].forEach(function (pp) {
                if (!pp[0]) return; var a = el("a", null, (LBL[pp[1]] || "Phone") + ": " + pp[0]); a.href = tel(pp[0]); ed.appendChild(a); ed.appendChild(el("br"));
              });
            });
            nodes.push(ed);
          }
          if ((role === "admin" || role === "manager") && res.length) nodes.push(inviteBox(r, res));
          fill("Residents", nodes);
        });
      });
      Promise.all([
        sb.from("pb_ar_items").select("txn_date,txn_name,account_label,amount_due,comments").eq("unit_id", r.unit_id).order("txn_date"),
        sb.from("pb_lease_expirations").select("lease_end,planned_move_out,renewal_date,loss_to_lease,note").eq("lease_id", r.lease_id).limit(1)
      ]).then(function (z) {
        var rows = z[0].data || [], tot = rows.reduce(function (a, x) { return a + Number(x.amount_due || 0); }, 0), nodes = [];
        nodes.push(el("p", "hint", "From PropertyBoss Accounts Receivable (A578), as of 11/18/2026. Read-only copy."));
        if (rows.length) nodes.push(table(["Date", "Name", "Charge", { t: "Amount", num: true }], rows.map(function (x) { return [S.day(x.txn_date), x.txn_name, x.account_label, S.money(x.amount_due)]; })));
        nodes.push(el("p", null, rows.length ? rows.length + " lines, total " + S.money(tot) : "No open lines."));
        var e = (z[1].data || [])[0];
        if (e) { var d2 = el("dl", "facts"); S.fact(d2, "Planned move-out", S.day(e.planned_move_out)); S.fact(d2, "Renewal date", S.day(e.renewal_date)); S.fact(d2, "Loss to lease", S.money(e.loss_to_lease)); S.fact(d2, "Expiration note", e.note); nodes.push(d2); }
        fill("PropertyBoss open charges", nodes);
      });
      loadLedger(r);
    }
    sb.from("data_issues").select("kind,summary,status,resolution_note").eq("unit_id", r.unit_id).then(function (x) {
      var rows = x.data || [];
      fill("Issues to verify", rows.length ? rows.map(function (i) { var d = el("div", "note"); d.appendChild(el("div", "meta", (KIND[i.kind] || i.kind) + "  ·  " + i.status)); d.appendChild(el("p", null, i.summary)); if (i.resolution_note) d.appendChild(el("p", "hint", i.resolution_note)); return d; }) : [el("p", "hint", "None.")]);
    });
    Promise.all([
      sb.from("maintenance_requests").select("ticket_no,created_at,category,status,description").eq("unit_id", r.unit_id).order("created_at", { ascending: false }).limit(20),
      sb.from("work_orders").select("id,wo_no,title,status,assignee_name,total_cost,created_at").eq("unit_id", r.unit_id).order("created_at", { ascending: false }).limit(20)
    ]).then(function (z) {
      var nodes = [];
      (z[1].data || []).forEach(function (w) { var a = el("a", null, "WO-" + w.wo_no + "  " + w.title + "  ·  " + w.status.replace("_", " ") + (w.total_cost > 0 ? "  ·  " + S.money(w.total_cost) : "")); a.href = "../work-orders/#wo=" + w.id; var li = el("p"); li.appendChild(a); nodes.push(li); });
      (z[0].data || []).forEach(function (m) { nodes.push(el("p", null, "Request #" + m.ticket_no + "  ·  " + S.when(m.created_at) + "  ·  " + m.status + "  ·  " + (m.description || "").slice(0, 80))); });
      if (!nodes.length) nodes.push(el("p", "hint", z[0].error && z[1].error ? "Not available for this login." : "None yet."));
      fill("Repairs and work orders", nodes);
    });
    if (role === "admin" || role === "manager") {
      sb.from("lease_documents").select("id,kind,file_name,size_bytes,storage_path,uploaded_at").eq("unit_id", r.unit_id).order("uploaded_at", { ascending: false }).then(function (x) {
        var rows = x.data || [], nodes = [];
        rows.forEach(function (d) {
          var line = el("p"), btn = el("button", "small-btn", "View " + (d.kind || "document").replace("_", " ") + " (" + (d.file_name || "") + ", " + Math.round((d.size_bytes || 0) / 1048576 * 10) / 10 + " MB)");
          btn.type = "button"; btn.className = "small-btn doc-view";
          btn.addEventListener("click", function () {
            var w = window.open("", "_blank");
            sb.storage.from("lease-docs").createSignedUrl(d.storage_path, 300).then(function (s) { if (s.error || !s.data) { if (w) w.close(); alert("Could not open the file."); return; } if (w) { w.opener = null; w.location = s.data.signedUrl; } else location.href = s.data.signedUrl; });
          });
          line.appendChild(btn); nodes.push(line);
        });
        if (!rows.length) nodes.push(el("p", "hint", "No documents uploaded for this unit."));
        nodes.push(el("p", "hint", "Links open for 5 minutes only. Files are private."));
        fill("Documents", nodes);
      });
    }
    window.scrollTo(0, 0); $("up-close").focus();

    function loadLedger(r) {
      Promise.all([
        sb.from("charges").select("id,charge_date,description,amount,voided_at,charge_types(name)").eq("lease_id", r.lease_id).order("charge_date"),
        sb.from("payments").select("id,received_at,amount,method,reference,status").eq("lease_id", r.lease_id).order("received_at"),
        sb.from("lease_ledger_balance").select("charges_total,payments_total,balance").eq("lease_id", r.lease_id).maybeSingle(),
        sb.from("charge_types").select("id,property_id,code,name,default_amount,amount_rule,needs_confirmation,active").or("property_id.is.null,property_id.eq." + r.property_id).eq("active", true).order("name")
      ]).then(function (z) {
        var nodes = [el("p", "hint", "Charges and payments entered here (not PropertyBoss). Online card payments are not turned on.")];
        var lines = [];
        (z[0].data || []).forEach(function (c) { lines.push([c.charge_date, (c.charge_types && c.charge_types.name) + (c.description ? ": " + c.description : "") + (c.voided_at ? " (VOID)" : ""), c.voided_at ? "" : S.money(c.amount), ""]); });
        (z[1].data || []).forEach(function (p) { lines.push([String(p.received_at).slice(0, 10), "Payment, " + p.method.replace("_", " ") + (p.reference ? " #" + p.reference : "") + (p.status !== "succeeded" ? " (" + p.status + ")" : ""), "", S.money(p.amount)]); });
        lines.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
        if (lines.length) nodes.push(table(["Date", "What", { t: "Charge", num: true }, { t: "Paid", num: true }], lines.map(function (l) { return [S.day(l[0]), l[1], l[2], l[3]]; })));
        var bal = z[2].data; nodes.push(el("p", null, bal ? "Balance in new system: " + S.money(bal.balance) : "Nothing entered yet."));
        // a property's own charge type replaces the all-properties one with the same code
        var all = z[3].data || [], own = {}; all.forEach(function (t) { if (t.property_id) own[t.code] = 1; });
        var types = all.filter(function (t) { return t.property_id || !own[t.code]; });
        if (role === "admin" || role === "finance") nodes.push(types.length ? ledgerForms(r, types) : el("p", "hint", "No charge types set up yet."));
        fill("Ledger (new system)", nodes);
      });
    }
    function ledgerForms(r, types) {
      var wrap = el("div");
      var t = el("select"); t.id = "lg-type"; types.forEach(function (x) { S.option(t, x.id, x.name + (x.default_amount ? " ($" + x.default_amount + ")" : "") + (x.needs_confirmation ? " *" : "")); });
      var amt = el("input"); amt.type = "number"; amt.id = "lg-amt"; amt.min = "0.01"; amt.step = "0.01";
      var dt = el("input"); dt.type = "date"; dt.id = "lg-date"; dt.value = S.todayISO();
      var desc = el("input"); desc.type = "text"; desc.id = "lg-desc"; desc.maxLength = 200;
      function syncAmt() { var x = types.filter(function (y) { return y.id === t.value; })[0]; amt.value = x && x.default_amount ? x.default_amount : (x && x.code === "RENT" ? r.lease_rent || "" : (x && x.code === "DEPOSIT" ? r.lease_rent || "" : "")); }
      t.addEventListener("change", syncAmt); syncAmt();
      var add = el("button", "btn btn-primary", "Add charge"); add.type = "button"; add.id = "lg-add"; var m = el("div", "msg");
      add.addEventListener("click", function () {
        if (!(Number(amt.value) > 0)) { m.className = "msg err"; m.textContent = "Type an amount."; return; }
        add.disabled = true;
        sb.from("charges").insert({ lease_id: r.lease_id, charge_type_id: t.value, amount: Number(amt.value), charge_date: dt.value, description: desc.value.trim() || null, source: "manual" }).then(function (x) {
          add.disabled = false; if (x.error) { m.className = "msg err"; m.textContent = x.error.code === "22023" ? "That looks like an SSN or card number." : "Not saved."; return; } loadLedger(r);
        });
      });
      wrap.appendChild(el("h2", null, "Add a charge")); wrap.appendChild(el("p", "hint", "* = amount still to be confirmed by the office."));
      [field("Charge type", t), field("Amount", amt), field("Date", dt), field("Note", desc)].forEach(function (f) { wrap.appendChild(f); }); wrap.appendChild(add); wrap.appendChild(m);
      var pa = el("input"); pa.type = "number"; pa.id = "pm-amt"; pa.min = "0.01"; pa.step = "0.01";
      var pm = el("select"); pm.id = "pm-method"; METHOD.forEach(function (x) { S.option(pm, x[0], x[1]); });
      var pr = el("input"); pr.type = "text"; pr.id = "pm-ref"; pr.maxLength = 40;
      var pd = el("input"); pd.type = "date"; pd.id = "pm-date"; pd.value = S.todayISO();
      var pb = el("button", "btn btn-primary", "Record payment"); pb.type = "button"; pb.id = "pm-add"; var pmm = el("div", "msg");
      pb.addEventListener("click", function () {
        if (!(Number(pa.value) > 0)) { pmm.className = "msg err"; pmm.textContent = "Type an amount."; return; }
        pb.disabled = true;
        sb.from("payments").insert({ lease_id: r.lease_id, amount: Number(pa.value), method: pm.value, reference: pr.value.trim() || null, received_at: new Date(pd.value + "T12:00:00-06:00").toISOString() }).then(function (x) {
          pb.disabled = false; if (x.error) { pmm.className = "msg err"; pmm.textContent = x.error.code === "22023" || x.error.code === "23514" ? "Check number only, please. No card or bank numbers." : "Not saved."; return; } loadLedger(r);
        });
      });
      wrap.appendChild(el("h2", null, "Record a payment received at the office"));
      [field("Amount", pa), field("How paid", pm), field("Check or money order number", pr), field("Date received", pd)].forEach(function (f) { wrap.appendChild(f); }); wrap.appendChild(pb); wrap.appendChild(pmm);
      return wrap;
    }
  }

  function inviteBox(r, res) {
    var w = el("div", "card");
    w.appendChild(el("h2", null, "Invite to the tenant portal"));
    w.appendChild(el("p", "hint", "Nothing is sent. This makes a one-time link (good for 7 days) that you give the resident yourself."));
    var who = el("select"); who.id = "inv-who"; res.forEach(function (y) { S.option(who, y.id, y.name); });
    var em = el("input"); em.type = "email"; em.id = "inv-email"; em.maxLength = 200; em.autocomplete = "off";
    var go = el("button", "btn btn-primary", "Make invite link"); go.type = "button"; go.id = "inv-go";
    var m = el("div", "msg"); m.setAttribute("aria-live", "polite"); var out = el("div");
    go.addEventListener("click", function () {
      m.className = "msg"; m.textContent = "Working..."; out.textContent = ""; go.disabled = true;
      sb.auth.getSession().then(function (s) {
        var tok = s.data && s.data.session && s.data.session.access_token;
        return fetch(S.config.SUPABASE_URL + "/functions/v1/invite-tenant", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + tok, apikey: S.config.SUPABASE_PUBLISHABLE_KEY },
          body: JSON.stringify({ resident_id: who.value, lease_id: r.lease_id, email: em.value.trim() }) }).then(function (x) { return x.json().then(function (j) { return { ok: x.ok, j: j }; }); });
      }).then(function (x) {
        go.disabled = false;
        if (!x.ok || !x.j.link) { m.className = "msg err"; m.textContent = (x.j && x.j.error) || "Could not make the link."; return; }
        m.className = "msg ok"; m.textContent = x.j.resent ? "New sign-in link made (they had not signed in yet)." : "Invite link made. Expires " + S.when(x.j.expires_at) + ".";
        var box = el("div", "linkbox", x.j.link); box.id = "inv-link"; out.appendChild(box);
        var cp = el("button", "btn btn-ghost", "Copy link"); cp.type = "button";
        cp.addEventListener("click", function () { if (navigator.clipboard) navigator.clipboard.writeText(x.j.link).then(function () { cp.textContent = "Copied"; }); });
        out.appendChild(cp);
      }).catch(function () { go.disabled = false; m.className = "msg err"; m.textContent = "Could not reach the server."; });
    });
    [field("Resident", who), field("Their email (becomes their login)", em)].forEach(function (f) { w.appendChild(f); });
    w.appendChild(go); w.appendChild(m); w.appendChild(out);
    return w;
  }

  // ---------- Issues view ----------
  var issues = [], units = {};
  function propId() { return $("fprop") ? $("fprop").value : ""; }
  function loadIssues() {
    $("imsg").textContent = "Loading...";
    return Promise.all([
      sb.from("data_issues").select("id,property_id,unit_id,kind,summary,status,resolution_note,auto,last_seen_at,resolved_at").order("kind").limit(1000),
      sb.from("rent_roll").select("*").limit(2000)
    ]).then(function (z) {
      if (z[0].error) { $("imsg").textContent = "Could not load issues."; return; }
      issues = z[0].data || []; (z[1].data || []).forEach(function (u) { units[u.unit_id] = u; });
      var ks = $("ikind"); if (ks.options.length <= 1) Object.keys(KIND).forEach(function (k) { S.option(ks, k, KIND[k]); });
      $("count-issues").textContent = String(issues.filter(function (i) { return i.status === "open"; }).length);
      renderIssues();
    });
  }
  function renderIssues() {
    var k = $("ikind").value, s = $("istatus").value, p = propId(), ul = $("ilist"); ul.textContent = "";
    var rows = issues.filter(function (i) { return (!k || i.kind === k) && (!s || i.status === s) && (!p || i.property_id === p); });
    rows.sort(function (a, b) { var ua = units[a.unit_id] || {}, ub = units[b.unit_id] || {}; return (a.kind + (ua.building || "") + (ua.unit_number || "")).localeCompare(b.kind + (ub.building || "") + (ub.unit_number || ""), "en", { numeric: true }); });
    $("imsg").textContent = rows.length + (rows.length === 1 ? " item" : " items");
    rows.forEach(function (i) {
      var u = units[i.unit_id], li = el("li"), box = el("div", "item");
      var top = el("div", "top"); top.appendChild(el("span", "name", (u ? "Unit " + S.unitLabel(u.building, u.unit_number) + "  ·  " : "") + (KIND[i.kind] || i.kind))); top.appendChild(el("span", "badge " + i.status, i.status));
      box.appendChild(top); box.appendChild(el("div", "sub", i.summary));
      if (role !== "maintenance") {
        var row = el("div", "statusbox");
        var sel = el("select"); sel.setAttribute("aria-label", "Status"); [["open", "Open"], ["verified", "Verified (it is right)"], ["fixed", "Fixed"], ["dismissed", "Dismissed"]].forEach(function (o) { S.option(sel, o[0], o[1]); }); sel.value = i.status;
        var note = el("input"); note.type = "text"; note.maxLength = 500; note.placeholder = "Short note"; note.value = i.resolution_note || ""; note.setAttribute("aria-label", "Note");
        var sv = el("button", "btn btn-ghost", "Save"); sv.type = "button"; var m = el("span", "hint");
        sv.addEventListener("click", function () { sv.disabled = true; sb.from("data_issues").update({ status: sel.value, resolution_note: note.value.trim() || null }).eq("id", i.id).select("id").then(function (x) { sv.disabled = false; if (x.error || !x.data.length) { m.textContent = " Not saved."; return; } i.status = sel.value; i.resolution_note = note.value.trim(); m.textContent = " Saved."; $("count-issues").textContent = String(issues.filter(function (q) { return q.status === "open"; }).length); }); });
        row.appendChild(sel); row.appendChild(note); row.appendChild(sv); row.appendChild(m); box.appendChild(row);
      }
      if (u) { var ob = el("button", "small-btn", "Open unit"); ob.type = "button"; ob.addEventListener("click", function () { open(u); }); box.appendChild(ob); }
      li.appendChild(box); ul.appendChild(li);
    });
  }
  function setView(v) {
    $("unitsview").hidden = v !== "units"; $("issuesview").hidden = v !== "issues";
    $("view-units").setAttribute("aria-selected", v === "units"); $("view-issues").setAttribute("aria-selected", v === "issues");
    if (v === "issues") loadIssues();
  }
  function init(r) {
    role = r;
    // The unit panel is shared by pages that have no Issues view (Tenants, Rent collection): bind only what exists.
    function on(id, ev, fn) { var e = $(id); if (e) e.addEventListener(ev, fn); }
    on("up-close", "click", close);
    on("unitpanel", "click", function (e) { if (e.target === $("unitpanel")) close(); });
    document.addEventListener("keydown", function (e) { if ($("unitpanel") && !$("unitpanel").hidden && e.key === "Escape") close(); });
    if (!$("view-issues")) return;
    on("view-units", "click", function () { setView("units"); });
    on("view-issues", "click", function () { setView("issues"); });
    on("ikind", "change", renderIssues); on("istatus", "change", renderIssues);
    if ($("fprop")) $("fprop").addEventListener("change", function () { if (!$("issuesview").hidden) renderIssues(); });
    on("irecheck", "click", function () {
      var p = propId(), ids = p ? [p] : Array.prototype.map.call($("fprop").options, function (o) { return o.value; }).filter(Boolean);
      $("imsg").textContent = "Checking...";
      Promise.all(ids.map(function (id) { return sb.rpc("refresh_data_issues", { p_property: id }); })).then(function (xs) {
        if (xs.some(function (x) { return x.error; })) { $("imsg").textContent = "Could not re-check (manager or admin only)."; return; } loadIssues(); });
    });
    sb.from("data_issues").select("id", { count: "exact", head: true }).eq("status", "open").then(function (x) { if (x.count != null) $("count-issues").textContent = String(x.count); });
    if (location.hash === "#issues") setView("issues");
  }
  window.SCUnit = { open: open, init: init };
})();
