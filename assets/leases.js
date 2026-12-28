// Staff "Lease signing" page (Dec 14, 2026): write a lease on the Stone Creek lease form, preview the PDF, send it for
// signature (email only to test addresses, or a link staff hands over), follow it to signed, countersign, and open the
// signed copy with its audit trail. All writes go through the lease-office Edge Function (admin/manager only).
// The older SignWell sample leases (Dec 8-9) are still listed at the bottom, read only.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el, C = S.config;
  var st = { apps: [], units: [], res: [], editing: null, me: null, props: [], drafts: null };
  // Property filters (Dec 22 2026): houses tracked alongside the apartments.
  function propName(id) { var p = st.props.filter(function (x) { return x.id === id; })[0]; return p ? p.name : ""; }
  function unitProp(unitId) { var u = unitById(unitId); return u ? u.property_id : null; }
  function fillProps() {
    ["fprop-unit", "fprop"].forEach(function (id) {
      var s = $(id); if (!s) return; var cur = s.value; s.textContent = ""; S.option(s, "", "All properties");
      st.props.forEach(function (p) { S.option(s, p.id, p.name + (p.owning_entity ? "  (" + p.owning_entity + ")" : "")); });
      s.value = cur;
    });
  }
  function fillUnits() {
    var us = $("unit"), cur = us.value, pf = $("fprop-unit") ? $("fprop-unit").value : "";
    us.textContent = "";
    var keep = unitById(cur);
    st.units.filter(function (u) { return !pf || u.property_id === pf || u.id === cur; }).forEach(function (u) {
      var pn = propName(u.property_id);
      S.option(us, u.id, (pn && pn !== "Stone Creek Apartments" ? pn + "  ·  " : "") + unitText(u));
    });
    if (keep) us.value = cur;
  }
  var LABEL = { draft: "Draft", sent: "Sent, not opened", viewed: "Opened by signer", signed: "Signed", declined: "Declined", canceled: "Canceled" };
  var EVENT = { draft_created: "Draft created", draft_edited: "Draft edited", pdf_opened_by_staff: "PDF opened by staff", sent_by_email: "Signing link emailed", resent_by_email: "Signing link emailed again",
    sent_by_link: "Signing link created (no email)", new_signing_link: "New signing link created", email_failed: "Email failed", opened_by_signer: "Opened by signer", lease_read_by_signer: "Lease PDF read by signer",
    signed: "Signed by resident", signed_copy_stored: "Signed copy stored", signed_copy_opened_by_signer: "Signed copy opened by signer", countersigned: "Countersigned by office", canceled: "Canceled", declined: "Declined by signer" };

  function msg(id, text, cls) { var m = $(id); m.className = "msg" + (cls ? " " + cls : ""); m.textContent = text || ""; }
  function call(body) {
    return sb.auth.getSession().then(function (r) {
      var t = r.data && r.data.session && r.data.session.access_token;
      return fetch(C.FUNCTIONS_URL + "/lease-office", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + t, apikey: C.SUPABASE_PUBLISHABLE_KEY }, body: JSON.stringify(body) })
        .then(function (res) { return res.json().catch(function () { return {}; }).then(function (j) { j._http = res.status; return j; }); });
    });
  }
  function openPdf(id, which, o) {
    var w = window.open("", "_blank");
    return call({ action: "pdf", id: id, which: which }).then(function (j) {
      if (j.ok && j.url) { if (w) { w.opener = null; w.location = j.url; } else location.href = j.url; if (o) o.textContent = ""; }
      else { if (w) w.close(); if (o) o.textContent = j.error || "Could not open the PDF."; }
    });
  }
  // PDF links: fetch a short-lived link, then show it as a normal link the staff member clicks (pop-ups are often blocked).
  function pdfBtn(act, id, which, text) {
    var b = el("button", "btn btn-ghost", text); b.type = "button";
    b.addEventListener("click", function () {
      b.disabled = true;
      call({ action: "pdf", id: id, which: which }).then(function (j) {
        b.disabled = false;
        if (j.ok && j.url) {
          var a = el("a", "btn btn-ghost", "Open " + text.replace(/ \(PDF\)$/, "") + " (new tab)"); a.href = j.url; a.target = "_blank"; a.rel = "noopener";
          if (b.nextSibling) act.insertBefore(a, b.nextSibling); else act.appendChild(a);
          b.hidden = true;
        } else { b.textContent = j.error || "Could not open the PDF."; }
      }, function () { b.disabled = false; });
    });
    act.appendChild(b);
  }
  function unitText(u) { return S.unitLabel(u.building, u.unit_number) + " " + (u.floor_plan || "") + (u.status === "vacant" ? " (vacant)" : ""); }
  function unitById(id) { return st.units.filter(function (x) { return x.id === id; })[0]; }
  function plusYear(d) { var x = new Date(d + "T12:00:00"); x.setFullYear(x.getFullYear() + 1); x.setDate(x.getDate() - 1); return x.toISOString().slice(0, 10); }
  function fillUnit(unitId, rent) {
    if (unitId) $("unit").value = unitId;
    var u = unitById($("unit").value);
    if (rent != null && rent !== "") $("rent").value = rent; else if (u && Number(u.market_rent) > 0 && !$("rent").value) $("rent").value = u.market_rent;
    if (!$("deposit").value && $("rent").value) $("deposit").value = $("rent").value;
  }
  function onApp() {
    var a = st.apps.filter(function (x) { return x.id === $("app-pick").value; })[0];
    if (!a) return;
    $("signer").value = a.full_name || ""; $("email").value = a.email || ""; $("kind").value = "new";
    if (a.move_in_date) { $("start").value = a.move_in_date; $("end").value = plusYear(a.move_in_date); }
    if (a.offered_unit_id) { $("rent").value = ""; fillUnit(a.offered_unit_id, null); }
  }
  function onRes() {
    var r = st.res.filter(function (x) { return x.resident_id === $("res-pick").value; })[0];
    if (!r) return;
    $("signer").value = r.name; $("kind").value = "renewal";
    if (r.email) $("email").value = r.email;
    fillUnit(r.unit_id, r.rent);
    if (r.deposit != null) $("deposit").value = r.deposit;
    if (r.end_date) { var d = new Date(r.end_date + "T12:00:00"); d.setDate(d.getDate() + 1); $("start").value = d.toISOString().slice(0, 10); $("end").value = plusYear($("start").value); }
  }
  function drawRes() {
    var q = $("res-q").value.trim().toLowerCase(), sel = $("res-pick");
    sel.textContent = "";
    var shown = st.res.filter(function (r) { return !q || r.name.toLowerCase().indexOf(q) >= 0; }).slice(0, 80);
    if (!shown.length) S.option(sel, "", "No match");
    shown.forEach(function (r) { S.option(sel, r.resident_id, r.name + " - " + r.label); });
    onRes();
  }
  function toggleKind() {
    var k = $("who-kind").value;
    $("app-wrap").hidden = k !== "app"; $("res-wrap").hidden = k !== "res";
    if (k === "app") onApp(); else if (k === "res") drawRes();
  }
  function loadForm() {
    return call({ action: "options" }).then(function (j) {
      if (!j.ok) { msg("formmsg", j.error || "Could not load units.", "err"); return; }
      st.apps = j.applications || [];
      st.units = (j.units || []).sort(function (a, b) { return (a.status === b.status ? 0 : a.status === "vacant" ? -1 : 1); });
      var sel = $("app-pick"); sel.textContent = "";
      if (!st.apps.length) S.option(sel, "", "No applications yet");
      st.apps.forEach(function (a) { S.option(sel, a.id, "A-" + a.application_no + "  " + a.full_name + " (" + a.status.replace("_", " ") + ")"); });
      fillUnits();
      if (!st.props.length) sb.from("properties").select("id,name,owning_entity,sort_order").order("sort_order").then(function (p) { st.props = p.data || []; fillProps(); fillUnits(); drawList(); });
      st.res = (j.residents || []).map(function (x) {
        var u = unitById(x.unit_id);
        return Object.assign({}, x, { label: u ? S.unitLabel(u.building, u.unit_number) : "" });
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      $("ldate").value = S.todayISO();
      fromHash();
    });
  }
  function fromHash() {
    var h = location.hash || "";
    var m = /write=([0-9a-f-]{36})/.exec(h);
    if (m) {
      $("unit").value = m[1]; $("rent").value = ""; fillUnit(null, null);
      if (/renewal=1/.test(h)) {
        var r = st.res.filter(function (x) { return x.unit_id === m[1]; })[0];
        if (r) { $("who-kind").value = "res"; $("res-wrap").hidden = false; $("res-q").value = r.name; drawRes(); $("res-pick").value = r.resident_id; onRes(); }
      }
      $("signer").focus();
    }
    var a = /audit=([0-9a-f-]{36})/.exec(h);
    if (a) showAudit(a[1]);
  }
  function occupantsFromText() {
    return $("occupants").value.split(/\n/).map(function (ln) { var p = ln.split(","); return { name: (p[0] || "").trim(), relationship: (p.slice(1).join(",") || "").trim() }; }).filter(function (o) { return o.name; });
  }
  function save(e) {
    e.preventDefault();
    var kind = $("who-kind").value;
    var body = { action: "save", id: st.editing, unit_id: $("unit").value, signer_name: $("signer").value.trim(), signer_email: $("email").value.trim(),
      start_date: $("start").value, end_date: $("end").value, lease_date: $("ldate").value, monthly_rent: $("rent").value, security_deposit: $("deposit").value,
      nonrefundable_deposit: $("nrdep").value, prorate_amount: $("prorate").value, termination_fee: $("termfee").value, kind: $("kind").value, occupants: occupantsFromText() };
    if (kind === "app") body.application_id = $("app-pick").value;
    if (kind === "res") body.resident_id = $("res-pick").value;
    if (!body.signer_name || !body.signer_email) { msg("formmsg", "Type the resident's name and email.", "err"); return; }
    if (!body.unit_id || !body.monthly_rent || !body.start_date || !body.end_date) { msg("formmsg", "Fill in the apartment, rent and dates.", "err"); return; }
    $("save").disabled = true; msg("formmsg", "Saving the draft and building the lease PDF...");
    call(body).then(function (j) {
      $("save").disabled = false;
      if (!j.ok) { msg("formmsg", j.error || "Could not save the draft.", "err"); return; }
      st.editing = j.id;
      msg("formmsg", "Draft saved. Check the preview, then send it for signature.", "ok");
      $("draftbox").hidden = false; $("clearf").hidden = false; $("linkbox").hidden = true; msg("sendmsg", "");
      $("save").textContent = "Save changes and preview";
      loadList();
    }).catch(function () { $("save").disabled = false; msg("formmsg", "Could not reach the server.", "err"); });
  }
  function clearForm() {
    st.editing = null; $("f").reset(); $("draftbox").hidden = true; $("clearf").hidden = true; $("save").textContent = "Save draft and preview";
    msg("formmsg", ""); $("ldate").value = S.todayISO(); toggleKind();
  }
  function showLink(url) { $("linkbox").hidden = false; $("linktext").textContent = url; $("linkopen").href = url; }
  function send(delivery) {
    if (!st.editing) return;
    msg("sendmsg", delivery === "email" ? "Emailing the signing link..." : "Making the signing link...");
    call({ action: "send", id: st.editing, delivery: delivery }).then(function (j) {
      if (j.signing_url) showLink(j.signing_url);
      if (!j.ok) { msg("sendmsg", j.error || "Could not send.", "err"); return; }
      msg("sendmsg", delivery === "email" ? "Signing link emailed to " + j.emailed + "." : "Signing link ready. No email was sent.", "ok");
      msg("formmsg", "Sent for signature. The lease is no longer a draft; its status is in the list below.", "ok");
      loadList();
    });
  }

  function badge(s) { return el("span", "badge " + (s === "signed" ? "approved" : s === "declined" || s === "canceled" ? "denied" : s === "viewed" ? "in_review" : "new"), LABEL[s] || s); }
  function loadList() {
    msg("listmsg", "Loading...");
    return sb.from("lease_drafts").select("property_id, id, unit_id, application_id, resident_id, kind, unit_label, signer_name, signer_email, lease_date, start_date, end_date, monthly_rent, security_deposit, nonrefundable_deposit, prorate_amount, termination_fee, occupants, status, is_test, token_expires_at, draft_pdf_path, signed_pdf_path, signature_kind, signature_name, sent_at, viewed_at, signed_at, signer_ip, declined_at, decline_reason, countersigned_at, countersign_name, created_at").order("created_at", { ascending: false }).limit(100).then(function (r) {
      var ul = $("list"); ul.textContent = "";
      if (r.error) { msg("listmsg", "Could not load the list.", "err"); return; }
      st.drafts = r.data; drawList();
    });
  }
  function drawList() {
    if (!st.drafts) return;
    {
      var r = { data: st.drafts };
      var ul = $("list"); ul.textContent = "";
      var f = $("lfilter").value, pf = $("fprop") ? $("fprop").value : "";
      var rows = r.data.filter(function (x) { return (!pf || (x.property_id || unitProp(x.unit_id)) === pf) && (f === "all" || (f === "out" ? (x.status === "sent" || x.status === "viewed") : x.status === f)); });
      msg("listmsg", rows.length ? rows.length + (rows.length === 1 ? " lease" : " leases") : "No leases here yet.");
      rows.forEach(function (s) { ul.appendChild(card(s)); });
    }
  }
  function card(s) {
    var li = el("li", "item");
    var top = el("div", "top"); top.appendChild(el("span", "name", (s.is_test && !/^TEST\b/i.test(s.signer_name || "") ? "TEST  " : "") + s.signer_name + "  -  " + s.unit_label + (s.kind === "renewal" ? "  (renewal)" : ""))); top.appendChild(badge(s.status));
    if (s.status === "signed" && s.countersigned_at) top.appendChild(el("span", "badge approved", "Countersigned"));
    li.appendChild(top);
    li.appendChild(el("div", "sub", S.money(s.monthly_rent) + " rent, " + S.money(s.security_deposit) + " deposit, " + S.day(s.start_date) + " to " + S.day(s.end_date) + ". Signer email: " + s.signer_email));
    var t = ["Created " + S.when(s.created_at)];
    if (s.sent_at) t.push("Sent " + S.when(s.sent_at));
    if (s.viewed_at) t.push("Opened " + S.when(s.viewed_at));
    if (s.signed_at) t.push("Signed " + S.when(s.signed_at) + (s.signature_kind ? " (" + s.signature_kind + ")" : "") + (s.signer_ip ? " from IP " + s.signer_ip : ""));
    if (s.countersigned_at) t.push("Countersigned " + S.when(s.countersigned_at) + " by " + (s.countersign_name || ""));
    if (s.declined_at) t.push("Declined " + S.when(s.declined_at) + (s.decline_reason ? ": " + s.decline_reason : ""));
    li.appendChild(el("div", "sub", t.join("  |  ")));
    var act = el("div", "actions"), out = el("div", "hint");
    function btn(text, fn) { var b = el("button", "btn btn-ghost", text); b.type = "button"; b.addEventListener("click", function () { b.disabled = true; Promise.resolve(fn(out)).then(function () { b.disabled = false; }, function () { b.disabled = false; }); }); act.appendChild(b); }
    if (s.status === "signed") pdfBtn(act, s.id, "signed", "Signed copy (PDF)");
    else pdfBtn(act, s.id, "draft", "Draft PDF");
    btn("Audit trail", function () { showAudit(s.id, s); });
    if (s.status === "draft") {
      btn("Edit draft", function () { editDraft(s); });
      btn("Delete draft", function (o) { if (!window.confirm("Delete this draft?")) return; return call({ action: "delete", id: s.id }).then(function (j) { if (j.ok) loadList(); else o.textContent = j.error || "Could not delete."; }); });
    }
    if (s.status === "draft" || s.status === "sent" || s.status === "viewed") {
      btn(s.status === "draft" ? "Get signing link" : "New signing link", function (o) {
        return call({ action: "send", id: s.id, delivery: "link" }).then(function (j) { if (j.signing_url) { showLink(j.signing_url); $("linkbox").scrollIntoView({ block: "center" }); loadList(); } else o.textContent = j.error || "Could not make the link."; });
      });
      btn("Cancel", function (o) { if (!window.confirm("Cancel this lease? Its signing link will stop working.")) return; return call({ action: "cancel", id: s.id }).then(function (j) { if (j.ok) loadList(); else o.textContent = j.error || "Could not cancel."; }); });
    }
    if (s.status === "signed" && !s.countersigned_at) btn("Countersign for the office", function (o) {
      var name = window.prompt("Office signer name", (st.me && st.me.name) || "");
      if (!name) return;
      return call({ action: "countersign", id: s.id, name: name }).then(function (j) { if (j.ok) loadList(); else o.textContent = j.error || "Could not countersign."; });
    });
    li.appendChild(act); li.appendChild(out);
    return li;
  }
  function editDraft(s) {
    st.editing = s.id;
    $("who-kind").value = "new"; toggleKind();
    $("signer").value = s.signer_name; $("email").value = s.signer_email; $("unit").value = s.unit_id; $("kind").value = s.kind;
    $("rent").value = s.monthly_rent; $("deposit").value = s.security_deposit; $("nrdep").value = s.nonrefundable_deposit; $("prorate").value = s.prorate_amount; $("termfee").value = s.termination_fee;
    $("start").value = s.start_date; $("end").value = s.end_date; $("ldate").value = s.lease_date;
    $("occupants").value = (s.occupants || []).map(function (o) { return o.name + (o.relationship ? ", " + o.relationship : ""); }).join("\n");
    $("draftbox").hidden = false; $("clearf").hidden = false; $("save").textContent = "Save changes and preview";
    msg("formmsg", "Editing the draft for " + s.signer_name + ".");
    $("write-h").scrollIntoView();
  }
  function showAudit(id, s) {
    call({ action: "audit", id: id }).then(function (j) {
      var box = $("auditbox"), tb = $("audittbl").querySelector("tbody"); tb.textContent = "";
      box.hidden = false;
      $("audith").textContent = "Audit trail" + (s ? ": " + s.signer_name + " - " + s.unit_label : "");
      if (!j.ok) { var tr = el("tr"); var td = el("td", null, j.error || "Could not load."); td.colSpan = 5; tr.appendChild(td); tb.appendChild(tr); return; }
      j.events.forEach(function (e) {
        var tr = el("tr");
        [S.when(e.at), EVENT[e.event] || e.event, e.actor === "signer" ? "Signer" : e.actor === "staff" ? "Staff" : "System", e.ip || "", e.detail || ""].forEach(function (v) { tr.appendChild(el("td", null, v)); });
        tb.appendChild(tr);
      });
      box.scrollIntoView({ block: "start" });
    });
  }

  // older SignWell sample leases, read only
  function loadSw() {
    return sb.from("lease_signings").select("*").order("created_at", { ascending: false }).limit(20).then(function (r) {
      var ul = $("list-sw"); ul.textContent = "";
      if (r.error || !r.data.length) { $("listmsg-sw").textContent = r.error ? "" : "None."; return; }
      r.data.forEach(function (s) {
        var li = el("li", "item");
        li.appendChild(el("div", "name", s.signer_name + " - " + s.unit_label + " - " + s.status));
        li.appendChild(el("div", "sub", "SignWell test, " + S.when(s.created_at) + (s.signed_pdf_status === "stored" ? ", signed PDF saved" : "")));
        ul.appendChild(li);
      });
    });
  }

  S.gate(["admin", "manager"]).then(function (g) {
    if (!g) return;
    st.me = g;
    $("who-kind").addEventListener("change", toggleKind);
    $("app-pick").addEventListener("change", onApp);
    $("res-pick").addEventListener("change", onRes);
    $("res-q").addEventListener("input", drawRes);
    $("unit").addEventListener("change", function () { $("rent").value = ""; $("deposit").value = ""; fillUnit(null, null); });
    $("rent").addEventListener("change", function () { if (!$("deposit").value) $("deposit").value = $("rent").value; });
    $("f").addEventListener("submit", save);
    $("clearf").addEventListener("click", clearForm);
    $("preview").addEventListener("click", function () {
      if (!st.editing) return;
      var b = $("preview"); b.disabled = true;
      call({ action: "pdf", id: st.editing, which: "draft" }).then(function (j) {
        b.disabled = false;
        var old = $("previewlink"); if (old) old.remove();
        if (j.ok && j.url) { var a = el("a", "btn btn-ghost", "Open draft PDF (new tab)"); a.id = "previewlink"; a.href = j.url; a.target = "_blank"; a.rel = "noopener"; b.parentNode.appendChild(document.createTextNode(" ")); b.parentNode.appendChild(a); b.hidden = true; }
        else msg("formmsg", j.error || "Could not open the PDF.", "err");
      });
    });
    $("sendemail").addEventListener("click", function () { send("email"); });
    $("sendlink").addEventListener("click", function () { send("link"); });
    $("linkcopy").addEventListener("click", function () { if (navigator.clipboard) navigator.clipboard.writeText($("linktext").textContent).then(function () { msg("sendmsg", "Link copied.", "ok"); }); });
    $("refresh").addEventListener("click", loadList);
    $("lfilter").addEventListener("change", loadList);
    if ($("fprop")) $("fprop").addEventListener("change", drawList);
    if ($("fprop-unit")) $("fprop-unit").addEventListener("change", function () { fillUnits(); fillUnit(null, null); });
    loadForm().then(loadList);
    loadSw();
  });
})();
