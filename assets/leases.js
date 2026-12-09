// Staff "Lease signing" page. Staff pick an approved applicant or a current resident, set the terms, and the
// send-lease Edge Function creates a SignWell TEST-MODE sample lease. Reads lease_signings through row level
// security (admin/manager). Status comes from the SignWell webhook; "Check status" asks SignWell directly.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el, C = S.config;
  var st = { apps: [], units: [], res: [], user: null };
  var LABEL = { creating: "Creating", sent: "Sent, not opened", viewed: "Opened", completed: "Signed", declined: "Declined", canceled: "Canceled", expired: "Expired", error: "Problem" };
  var PDFLABEL = { none: "", pending: "Signed PDF pending", stored: "Signed PDF saved", failed: "Signed PDF failed" };

  function msg(id, text, cls) { var m = $(id); m.className = "msg" + (cls ? " " + cls : ""); m.textContent = text || ""; }
  function call(fn, body) {
    return sb.auth.getSession().then(function (r) {
      var t = r.data && r.data.session && r.data.session.access_token;
      return fetch(C.FUNCTIONS_URL + "/" + fn, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + t, apikey: C.SUPABASE_PUBLISHABLE_KEY },
        body: JSON.stringify(body)
      }).then(function (res) { return res.json().catch(function () { return {}; }).then(function (j) { j._http = res.status; return j; }); });
    });
  }
  function unitText(u) { return S.unitLabel(u.building, u.unit_number) + " " + (u.floor_plan || "") + (u.status === "vacant" ? " (vacant)" : ""); }

  function fillUnit(unitId, rent) {
    if (unitId) $("unit").value = unitId;
    var u = st.units.filter(function (x) { return x.id === $("unit").value; })[0];
    if (rent != null && rent !== "") $("rent").value = rent; else if (u && u.market_rent && !$("rent").value) $("rent").value = u.market_rent;
  }
  function onApp() {
    var a = st.apps.filter(function (x) { return x.id === $("app-pick").value; })[0];
    if (!a) { $("app-hint").textContent = "No approved applications yet. Approve one on the staff page, then come back."; return; }
    $("app-hint").textContent = "";
    $("email").value = a.email || "";
    if (a.move_in_date) { $("start").value = a.move_in_date; var d = new Date(a.move_in_date + "T12:00:00"); d.setFullYear(d.getFullYear() + 1); d.setDate(d.getDate() - 1); $("end").value = d.toISOString().slice(0, 10); }
    if (a.offered_unit_id) fillUnit(a.offered_unit_id, null);
  }
  function onRes() {
    var r = st.res.filter(function (x) { return x.resident_id === $("res-pick").value; })[0];
    if (!r) return;
    $("email").value = r.email || "";
    fillUnit(r.unit_id, r.rent);
    if (r.deposit != null) $("deposit").value = r.deposit;
    if (r.end_date) { var d = new Date(r.end_date + "T12:00:00"); d.setDate(d.getDate() + 1); $("start").value = d.toISOString().slice(0, 10); d.setFullYear(d.getFullYear() + 1); d.setDate(d.getDate() - 1); $("end").value = d.toISOString().slice(0, 10); }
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
    var app = $("who-kind").value === "app";
    $("app-wrap").hidden = !app; $("res-wrap").hidden = app;
    if (app) onApp(); else drawRes();
  }

  function loadForm() {
    return Promise.all([
      sb.from("applications").select("id, application_no, full_name, email, move_in_date, offered_unit_id, decided_at").eq("status", "approved").order("decided_at", { ascending: false }).limit(100),
      sb.from("units").select("id, building, unit_number, floor_plan, market_rent, status").order("building").order("unit_number").limit(400),
      sb.from("lease_residents").select("resident_id, role, residents(full_name), leases!inner(id, unit_id, lease_rent, deposit_held, end_date, is_current, units(building, unit_number))").eq("leases.is_current", true).eq("role", "primary").limit(500)
    ]).then(function (r) {
      st.apps = r[0].data || [];
      st.units = (r[1].data || []).sort(function (a, b) { return (a.status === b.status ? 0 : a.status === "vacant" ? -1 : 1); });
      var sel = $("app-pick"); sel.textContent = "";
      if (!st.apps.length) S.option(sel, "", "No approved applicants");
      st.apps.forEach(function (a) { S.option(sel, a.id, "A-" + a.application_no + "  " + a.full_name); });
      var us = $("unit"); us.textContent = "";
      st.units.forEach(function (u) { S.option(us, u.id, unitText(u)); });
      st.res = (r[2].data || []).map(function (x) {
        var u = x.leases && x.leases.units, lbl = u ? S.unitLabel(u.building, u.unit_number) : "";
        return { resident_id: x.resident_id, name: (x.residents && x.residents.full_name) || "", label: lbl, unit_id: x.leases && x.leases.unit_id, rent: x.leases && x.leases.lease_rent, deposit: x.leases && x.leases.deposit_held, end_date: x.leases && x.leases.end_date, lease_id: x.leases && x.leases.id, email: "" };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      toggleKind();
    });
  }

  function badge(s) { return el("span", "badge " + (s === "completed" ? "approved" : s === "error" || s === "declined" ? "denied" : s === "viewed" ? "in_review" : "new"), LABEL[s] || s); }

  function loadList() {
    msg("listmsg", "Loading...");
    return sb.from("lease_signings").select("*").order("created_at", { ascending: false }).limit(50).then(function (r) {
      var ul = $("list"); ul.textContent = "";
      if (r.error) { msg("listmsg", "Could not load the list.", "err"); return; }
      msg("listmsg", r.data.length ? "" : "No leases sent yet.");
      r.data.forEach(function (s) { ul.appendChild(card(s)); });
    });
  }
  function card(s) {
    var li = el("li", "item");
    var top = el("div", "top"); top.appendChild(el("span", "name", s.signer_name + "  -  " + s.unit_label)); top.appendChild(badge(s.status)); li.appendChild(top);
    li.appendChild(el("div", "sub", S.money(s.monthly_rent) + " rent, " + S.money(s.security_deposit) + " deposit, " + S.day(s.start_date) + " to " + S.day(s.end_date) + ". " + (s.delivery === "email" ? "SignWell emailed " + s.signer_email : "Link, no email") + ". TEST sample lease."));
    var t = [];
    if (s.sent_at) t.push("Sent " + S.when(s.sent_at));
    if (s.viewed_at) t.push("Opened " + S.when(s.viewed_at));
    if (s.completed_at) t.push("Signed " + S.when(s.completed_at));
    if (s.declined_at) t.push("Declined " + S.when(s.declined_at));
    if (PDFLABEL[s.signed_pdf_status]) t.push(PDFLABEL[s.signed_pdf_status]);
    if (t.length) li.appendChild(el("div", "sub", t.join("  |  ")));
    if (s.error_message) li.appendChild(el("div", "sub err", s.error_message));
    var act = el("div", "actions"), out = el("div", "hint");
    function btn(text, fn) { var b = el("button", "btn btn-ghost", text); b.type = "button"; b.addEventListener("click", function () { b.disabled = true; fn(out).then(function () { b.disabled = false; }); }); act.appendChild(b); }
    btn("Check status", function (o) {
      o.textContent = "Checking with SignWell..."; 
      return call("lease-signing", { id: s.id, action: "refresh" }).then(function (j) { if (j.ok) loadList(); else o.textContent = j.error || "Could not check."; });
    });
    if (s.delivery === "embedded" && ["sent", "viewed"].indexOf(s.status) >= 0) btn("Get signing link", function (o) {
      return call("lease-signing", { id: s.id, action: "link" }).then(function (j) { if (j.ok && j.signing_url) showLink(j.signing_url); else o.textContent = j.error || "No link."; });
    });
    if (s.status === "completed") btn("Signed PDF", function (o) {
      return call("lease-signing", { id: s.id, action: "pdf" }).then(function (j) {
        if (j.ok && j.url) { window.open(j.url, "_blank", "noopener"); loadList(); } else o.textContent = j.pdf === "pending" ? "SignWell is still preparing the PDF. Try again in a minute." : (j.error || "Not available.");
      });
    });
    if (["sent", "viewed"].indexOf(s.status) >= 0) btn("Cancel lease", function (o) {
      if (!window.confirm("Cancel this lease? The signer will no longer be able to sign it.")) return Promise.resolve();
      return call("lease-signing", { id: s.id, action: "cancel" }).then(function (j) { if (j.ok) loadList(); else o.textContent = j.error || "Could not cancel."; });
    });
    li.appendChild(act); li.appendChild(out);
    return li;
  }
  function showLink(url) {
    $("linkbox").hidden = false; $("linktext").textContent = url; $("linkopen").href = url; $("linkbox").scrollIntoView({ block: "center" });
  }

  function submit(e) {
    e.preventDefault();
    var kind = $("who-kind").value, body = {
      unit_id: $("unit").value, signer_email: $("email").value.trim(), monthly_rent: $("rent").value, security_deposit: $("deposit").value,
      start_date: $("start").value, end_date: $("end").value, delivery: $("delivery").value
    };
    if (kind === "app") body.application_id = $("app-pick").value; else body.resident_id = $("res-pick").value;
    if (!(kind === "app" ? body.application_id : body.resident_id) || !body.unit_id) { msg("formmsg", "Pick the person and the apartment.", "err"); return; }
    if (!body.signer_email || !body.monthly_rent || body.security_deposit === "" || !body.start_date || !body.end_date) { msg("formmsg", "Fill in every box.", "err"); return; }
    $("send").disabled = true; $("linkbox").hidden = true; msg("formmsg", "Creating the sample lease in SignWell (test mode)...");
    call("send-lease", body).then(function (j) {
      $("send").disabled = false;
      if (j.ok) {
        msg("formmsg", j.delivery === "email" ? "Sent in test mode. SignWell emailed the signing link to " + body.signer_email + "." : "Created in test mode. No email was sent. Use the link below.", "ok");
        if (j.signing_url) showLink(j.signing_url);
        loadList();
      } else msg("formmsg", j.error || "Something went wrong. Nothing was sent.", "err");
    }).catch(function () { $("send").disabled = false; msg("formmsg", "Could not reach the server. Nothing was sent.", "err"); });
  }

  S.gate(["admin", "manager"]).then(function (g) {
    if (!g) return;
    st.user = g;
    $("who-kind").addEventListener("change", toggleKind);
    $("app-pick").addEventListener("change", onApp);
    $("res-pick").addEventListener("change", onRes);
    $("res-q").addEventListener("input", drawRes);
    $("unit").addEventListener("change", function () { $("rent").value = ""; fillUnit(null, null); });
    $("f").addEventListener("submit", submit);
    $("refresh").addEventListener("click", loadList);
    loadForm().then(loadList);
  });
})();
