// Move-in checklist (preview, Dec 14 2026): one checklist per applicant/unit from showing to keys.
// Reads/writes public.move_in_checklists (RLS: admin and manager only). Records only: no payments, no emails, no screening pulls.
// Lease writing / e-signing stays on /staff/leases/; this page links to it and reads the lease status back.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var TABLE = "move_in_checklists";
  var me = null, rows = [], units = [], apps = [], tours = [], leases = [], props = [], current = null;

  var STATUS = [["open", "Open"], ["approved", "Approved"], ["denied", "Denied"], ["withdrawn", "Withdrawn"], ["moved_in", "Moved in"], ["canceled", "Canceled"]];
  var NOTICE_M = [["", "(not set)"], ["paper", "Paper"], ["email", "Email"], ["online", "Online form"], ["in_person", "In person"]];
  var ID_T = [["", "(not set)"], ["la_dl", "Louisiana driver's license"], ["other_dl", "Other state driver's license"], ["state_id", "State ID card"], ["passport", "Passport"], ["military_id", "Military ID"], ["other", "Other photo ID"]];
  var RECO = [["", "(not set)"], ["accept", "Accept"], ["conditional", "Conditional"], ["decline", "Decline"], ["review", "Review"], ["not_run", "Not run"]];
  var PART = [["", "(not set)"], ["meets", "Meets criteria"], ["conditional", "Conditional"], ["does_not_meet", "Does not meet"], ["not_checked", "Not checked"]];
  var INC_M = [["", "(not set)"], ["pay_stubs", "Pay stubs"], ["employer_form", "Employment verification form"], ["tax_returns", "Tax returns (self-employed)"], ["bank_statements_seen", "Bank statements seen in office"], ["screening_income", "Income check in screening report"], ["other", "Other"]];
  var REF_R = [["", "(not set)"], ["good", "Good"], ["concerns", "Concerns"], ["no_response", "No response"], ["not_applicable", "Not applicable"]];
  var DEC = [["", "(pending)"], ["approved", "Approved"], ["approved_conditional", "Approved with conditions"], ["denied", "Denied"]];
  var AA_M = [["", "(not set)"], ["paper", "Paper"], ["email", "Email"], ["mail", "Mail"], ["in_person", "In person"]];
  var VENDORS = ["Western Reporting (ResidentIQ, via PropertyBoss)", "Checkr Tenant", "TransUnion SmartMove", "RentPrep", "Other"];
  var INSPECT = ["Entry / doors / locks", "Living room", "Kitchen / cabinets", "Stove / oven", "Refrigerator", "Dishwasher", "Bathroom(s)", "Bedroom(s)", "Floors / carpet", "Walls / paint", "Windows / blinds", "HVAC / thermostat", "Water heater", "Smoke detectors", "Lights / outlets", "Patio / balcony", "Keys / remotes"];
  var COND = [["", "(not checked)"], ["good", "Good"], ["fair", "Fair"], ["poor", "Poor / damaged"], ["na", "N/A"]];

  function lab(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === (v == null ? "" : v)) return list[i][1]; return v || ""; }
  function unitById(id) { for (var i = 0; i < units.length; i++) if (units[i].id === id) return units[i]; return null; }
  function unitText(u) { return u ? S.unitLabel(u.building, u.unit_number) + (u.floor_plan ? " " + u.floor_plan : "") + (u.status === "vacant" ? " (vacant)" : "") : ""; }
  function leaseFor(r) {
    if (r.lease_draft_id) { for (var i = 0; i < leases.length; i++) if (leases[i].id === r.lease_draft_id) return leases[i]; }
    var best = null;
    leases.forEach(function (l) {
      if (l.status === "canceled") return;
      var m = (r.application_id && l.application_id === r.application_id) || (r.unit_id && l.unit_id === r.unit_id && l.kind === "new" && (l.signer_name || "").toLowerCase() === (r.applicant_name || "").toLowerCase());
      if (m && (!best || l.created_at > best.created_at)) best = l;
    });
    return best;
  }
  function unitLabelOf(r) { var u = unitById(r.unit_id); return u ? S.unitLabel(u.building, u.unit_number) : (r.unit_label || ""); }

  // ---------- steps ----------
  function steps(r) {
    var L = leaseFor(r);
    var denied = r.decision === "denied";
    var approved = r.decision === "approved" || r.decision === "approved_conditional";
    var usedReport = r.decision_used_report !== false;
    var st = [];
    function add(key, label, done, na, detail) { st.push({ key: key, label: label, done: !!done, na: !!na, detail: detail || "" }); }
    add("showing", "1. Inquiry and showing", r.showing_on || r.inquiry_on, false, r.showing_on ? "Shown " + S.day(r.showing_on) : (r.inquiry_on ? "Inquiry " + S.day(r.inquiry_on) : ""));
    add("notice", "2. Screening-criteria notice given (LA RS 9:3258.1, before the fee)", r.criteria_notice_given_on, false, r.criteria_notice_given_on ? S.day(r.criteria_notice_given_on) + (r.criteria_notice_method ? " by " + lab(NOTICE_M, r.criteria_notice_method).toLowerCase() : "") : "");
    add("application", "3. Application and fees", r.application_on && r.app_fee_paid_on, false, [r.application_on ? "Applied " + S.day(r.application_on) : "", r.app_fee_paid_on ? "fee " + S.day(r.app_fee_paid_on) : "fee not recorded"].join(", "));
    add("id", "4. Photo ID checked", r.id_checked_on, false, r.id_checked_on ? S.day(r.id_checked_on) + (r.id_type ? ", " + lab(ID_T, r.id_type) : "") : "");
    if (SM_PREVIEW) add("screening", "5. Screening: TransUnion SmartMove (applicant pays)", r.smartmove_status === "reviewed" || (r.screening_done_on && r.screening_recommendation), false, [r.smartmove_status ? lab(SM_STATUS, r.smartmove_status) : "Not sent", r.smartmove_bundle ? lab(SM_BUNDLE, r.smartmove_bundle) : "", r.screening_report_no ? "ref " + r.screening_report_no : "", r.screening_recommendation ? lab(SM_RESULT, r.screening_recommendation) : "", r.screening_done_on ? S.day(r.screening_done_on) : ""].filter(Boolean).join(", "));
    else add("screening", "5. Screening (credit, criminal, eviction)", r.screening_done_on, false, r.screening_done_on ? S.day(r.screening_done_on) + (r.screening_recommendation ? ", " + lab(RECO, r.screening_recommendation) : "") : (r.screening_ordered_on ? "Ordered " + S.day(r.screening_ordered_on) : ""));
    add("income", "6. Income and employment verified", r.income_verified_on, false, r.income_verified_on ? S.day(r.income_verified_on) + (r.income_meets_3x === false ? ", under 3x rent" : r.income_meets_3x ? ", 3x rent met" : "") : "");
    add("refs", "7. Landlord reference", r.landlord_ref_on, r.landlord_ref_result === "not_applicable", r.landlord_ref_result ? lab(REF_R, r.landlord_ref_result) : "");
    add("decision", "8. Approval or denial decision", r.decision && r.decided_on, false, r.decision ? lab(DEC, r.decision) + (r.decided_on ? " " + S.day(r.decided_on) : "") : "");
    add("adverse", "9. Denial notice (FCRA adverse action if a report was used)", denied && r.adverse_action_on, !denied, denied ? (r.adverse_action_on ? "Sent " + S.day(r.adverse_action_on) : (usedReport ? "Adverse-action letter needed" : "Denial notice needed")) : "");
    add("holding", "10. Holding deposit (recorded)", r.holding_deposit_on, denied, r.holding_deposit_on ? S.money(r.holding_deposit_amount) + " on " + S.day(r.holding_deposit_on) : "");
    add("written", "11. Lease written", L && L.status !== "draft" || (L && L.status === "draft"), denied, L ? "Lease " + L.status : "");
    if (L && L.status === "draft") st[st.length - 1].done = true;
    add("signed", "12. Tenant signed", L && L.status === "signed", denied, L && L.signed_at ? S.when(L.signed_at) : "");
    add("counter", "13. Staff countersigned", L && L.countersigned_at, denied, L && L.countersigned_at ? S.when(L.countersigned_at) + (L.countersign_name ? " by " + L.countersign_name : "") : "");
    add("charges", "14. Security deposit and first month (recorded)", r.security_deposit_on && r.first_month_on, denied, [r.security_deposit_on ? "deposit " + S.money(r.security_deposit_amount) : "", r.first_month_on ? "first month " + S.money(r.first_month_amount) : ""].filter(Boolean).join(", "));
    add("inspect", "15. Move-in inspection and condition form", r.inspection_on, denied, r.inspection_on ? S.day(r.inspection_on) + (r.inspection_returned_on ? ", returned " + S.day(r.inspection_returned_on) : "") : "");
    add("utilities", "16. Utilities in tenant's name", r.electric_start_on || r.electric_account, denied, r.electric_start_on ? "Electric from " + S.day(r.electric_start_on) : "");
    add("insurance", "17. Renter's insurance on file", r.insurance_received_on, denied, r.insurance_received_on ? (r.insurance_company || "") + (r.insurance_expires_on ? ", expires " + S.day(r.insurance_expires_on) : "") : "");
    add("keys", "18. Keys handed over", r.keys_given_on, denied, r.keys_given_on ? S.day(r.keys_given_on) + (r.keys_count != null ? ", " + r.keys_count + " keys" : "") : "");
    return st;
  }
  function progress(r) {
    var st = steps(r), need = st.filter(function (s) { return !s.na; }), done = need.filter(function (s) { return s.done; });
    var next = need.filter(function (s) { return !s.done; })[0];
    return { done: done.length, total: need.length, next: next ? next.label : "All steps done" };
  }

  // ---------- data ----------
  function loadAll() {
    $("listmsg").textContent = "Loading...";
    return Promise.all([
      (window.SCNav ? SCNav.pvq(sb.from(TABLE).select("*")) : sb.from(TABLE).select("*")).order("created_at", { ascending: false }),
      sb.from("units").select("id,building,unit_number,floor_plan,status,property_id").order("building").order("unit_number"),
      (window.SCNav ? SCNav.pvq(sb.from("applications").select("id,application_no,full_name,phone,email,move_in_date,status,offered_unit_id,is_preview,created_at").order("created_at", { ascending: false }).limit(200)) : sb.from("applications").select("id,application_no,full_name,phone,email,move_in_date,status,offered_unit_id,is_preview,created_at").order("created_at", { ascending: false }).limit(200)),
      (window.SCNav ? SCNav.pvq(sb.from("tour_requests").select("id,ref,full_name,phone,email,slot_start,status,is_preview").order("slot_start", { ascending: false }).limit(200)) : sb.from("tour_requests").select("id,ref,full_name,phone,email,slot_start,status,is_preview").order("slot_start", { ascending: false }).limit(200)),
      sb.from("lease_drafts").select("id,unit_id,application_id,kind,signer_name,status,signed_at,countersigned_at,countersign_name,is_test,created_at").order("created_at", { ascending: false }).limit(300),
      sb.from("properties").select("id,code,name").order("sort_order")
    ]).then(function (a) {
      if (a[0].error) { $("listmsg").textContent = "Could not load checklists."; return; }
      rows = a[0].data || []; units = a[1].data || []; apps = a[2].data || []; tours = a[3].data || []; leases = a[4].data || []; props = a[5].data || [];
      var fps = $("fprop");
      if (fps && fps.options.length <= 1) props.forEach(function (p) { S.option(fps, p.id, p.name); });
      renderList();
    });
  }

  function renderList() {
    var q = ($("q").value || "").toLowerCase().trim(), f = $("fstatus").value, pf = $("fprop") ? $("fprop").value : "";
    var ul = $("list"); ul.textContent = "";
    var show = rows.filter(function (r) {
      if (pf) { var ru = unitById(r.unit_id); var rp = r.property_id || (ru && ru.property_id) || "738c2aee-0299-40fc-819f-7af72467b380"; if (rp !== pf) return false; }
      if (f === "active" && !(r.status === "open" || r.status === "approved")) return false;
      if (f === "withdrawn" && !(r.status === "withdrawn" || r.status === "canceled")) return false;
      if (["open", "approved", "moved_in", "denied"].indexOf(f) >= 0 && r.status !== f) return false;
      if (q && (r.applicant_name + " " + unitLabelOf(r)).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var uf = /(?:^|#|&)unit=([0-9a-f-]{36})/i.exec(location.hash);
    if (uf) show = show.filter(function (r) { return r.unit_id === uf[1]; });
    $("listmsg").textContent = show.length ? show.length + (show.length === 1 ? " checklist" : " checklists") + (uf ? " for unit " + unitText(unitById(uf[1])).replace(/ \(.*\)$/, "") : "") : (uf ? "No checklists for this unit yet. Use New checklist to start one." : "No checklists here yet. Use New checklist to start one.");
    var k = $("kpis"); k.textContent = "";
    [["Open", rows.filter(function (r) { return r.status === "open"; }).length], ["Approved", rows.filter(function (r) { return r.status === "approved"; }).length],
     ["Moved in", rows.filter(function (r) { return r.status === "moved_in"; }).length], ["Denied", rows.filter(function (r) { return r.status === "denied"; }).length]].forEach(function (p) {
      var d = el("div", "kpi"); d.appendChild(el("div", "kpi-n", String(p[1]))); d.appendChild(el("div", "kpi-l", p[0])); k.appendChild(d);
    });
    show.forEach(function (r) {
      var li = el("li", "item"), p = progress(r);
      var top = el("div", "top");
      var a = el("a", "name", r.applicant_name + (unitLabelOf(r) ? "  ·  Unit " + unitLabelOf(r) : "")); a.href = "#c=" + r.id;
      top.appendChild(a);
      var b = el("span", "badge", lab(STATUS, r.status)); top.appendChild(b);
      if (r.is_preview && window.SCNav) top.appendChild(SCNav.pvBadge());
      li.appendChild(top);
      li.appendChild(el("div", "mi-progress", p.done + " of " + p.total + " steps done"));
      li.appendChild(el("div", "hint", "Next: " + p.next + (r.target_move_in ? "  ·  Move-in " + S.day(r.target_move_in) : "")));
      li.addEventListener("click", function (e) { if (e.target.tagName !== "A") location.hash = "c=" + r.id; });
      ul.appendChild(li);
    });
  }

  // ---------- new checklist ----------
  function field(label, node, hint) {
    var w = el("div", "field"); var l = el("label", null, label); if (node.id) l.htmlFor = node.id; w.appendChild(l); w.appendChild(node);
    if (hint) w.appendChild(el("div", "hint", hint));
    return w;
  }
  function selectOf(id, opts, val) { var s = el("select"); if (id) s.id = id; opts.forEach(function (o) { S.option(s, o[0], o[1]); }); if (val != null) s.value = val; return s; }
  function unitSelect(id, val) {
    var s = el("select"); s.id = id; S.option(s, "", "(no unit yet)");
    units.forEach(function (u) { S.option(s, u.id, unitText(u)); });
    if (val) s.value = val; return s;
  }
  function openNew(pre) {
    pre = pre || {};
    var box = $("newbox"); box.textContent = ""; box.hidden = false;
    box.appendChild(el("h2", null, "New checklist"));
    var g = el("div", "mi-grid");
    var src = el("select"); src.id = "n-src"; S.option(src, "", "(type the name below)");
    apps.forEach(function (a) { S.option(src, "app:" + a.id, "Application #" + a.application_no + " - " + a.full_name + (a.is_preview ? " (preview)" : "")); });
    tours.forEach(function (t) { S.option(src, "tour:" + t.id, "Showing " + (t.ref || "") + " - " + t.full_name + (t.is_preview ? " (preview)" : "")); });
    var name = el("input"); name.id = "n-name"; name.maxLength = 120; name.autocomplete = "off";
    var phone = el("input"); phone.id = "n-phone"; phone.maxLength = 40; phone.autocomplete = "off";
    var email = el("input"); email.id = "n-email"; email.maxLength = 200; email.autocomplete = "off";
    var us = unitSelect("n-unit", pre.unit || "");
    var mv = el("input"); mv.type = "date"; mv.id = "n-move";
    var pr = el("select"); pr.id = "n-prop"; props.forEach(function (p) { S.option(pr, p.id, p.name); });
    g.appendChild(field("Start from", src, "Optional. Copies the name and contact from an application or showing."));
    g.appendChild(field("Applicant name", name));
    g.appendChild(field("Phone", phone));
    g.appendChild(field("Email", email));
    g.appendChild(field("Unit", us));
    g.appendChild(field("Target move-in", mv));
    g.appendChild(field("Property", pr));
    box.appendChild(g);
    src.addEventListener("change", function () {
      var v = src.value, o = null;
      if (v.indexOf("app:") === 0) o = apps.filter(function (a) { return a.id === v.slice(4); })[0];
      if (v.indexOf("tour:") === 0) o = tours.filter(function (t) { return t.id === v.slice(5); })[0];
      if (!o) return;
      name.value = o.full_name || ""; phone.value = o.phone || ""; email.value = o.email || "";
      if (o.move_in_date) mv.value = o.move_in_date;
      if (o.offered_unit_id) us.value = o.offered_unit_id;
    });
    if (pre.app) { src.value = "app:" + pre.app; src.dispatchEvent(new Event("change")); }
    if (pre.name) name.value = pre.name;
    var act = el("div", "mi-actions");
    var save = el("button", "btn btn-primary", "Create checklist"); save.type = "button"; save.id = "n-save";
    var cancel = el("button", "btn btn-ghost", "Cancel"); cancel.type = "button";
    var msg = el("span", "msg"); msg.id = "n-msg";
    act.appendChild(save); act.appendChild(cancel); act.appendChild(msg); box.appendChild(act);
    cancel.addEventListener("click", function () { box.hidden = true; });
    save.addEventListener("click", function () {
      if (name.value.trim().length < 2) { msg.className = "msg err"; msg.textContent = "Enter the applicant's name."; return; }
      var row = { applicant_name: name.value.trim(), applicant_phone: phone.value.trim() || null, applicant_email: email.value.trim() || null,
        unit_id: us.value || null, target_move_in: mv.value || null, property_id: pr.value || null, is_preview: !/(^|\.)stonecreekapartmentsslidell\.com$/.test(location.hostname) };
      var u = unitById(us.value); if (u) { row.unit_label = S.unitLabel(u.building, u.unit_number); if (u.property_id) row.property_id = u.property_id; }
      if (src.value.indexOf("app:") === 0) { row.application_id = src.value.slice(4); row.application_on = S.todayISO(); }
      if (src.value.indexOf("tour:") === 0) { row.tour_request_id = src.value.slice(5); var t = tours.filter(function (x) { return x.id === row.tour_request_id; })[0]; if (t && t.slot_start) row.showing_on = String(t.slot_start).slice(0, 10); }
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      sb.from(TABLE).insert(row).select("id").single().then(function (r) {
        save.disabled = false;
        if (r.error) { msg.className = "msg err"; msg.textContent = r.error.code === "22023" ? r.error.message : "Not saved. You may not have permission."; return; }
        box.hidden = true; loadAll().then(function () { location.hash = "c=" + r.data.id; });
      });
    });
    name.focus();
  }

  // ---------- detail ----------
  function inp(type, val, id) { var i = el("input"); i.type = type; if (id) i.id = id; if (val != null) i.value = val; return i; }
  function inputFor(f, r) {
    var v = r[f.k];
    if (f.t === "select") return selectOf("f-" + f.k, f.o, v == null ? "" : v);
    if (f.t === "textarea") { var t = el("textarea"); t.id = "f-" + f.k; t.rows = 2; t.maxLength = f.max || 500; if (v) t.value = v; return t; }
    if (f.t === "bool") return selectOf("f-" + f.k, [["", "(not set)"], ["yes", "Yes"], ["no", "No"]], v === true ? "yes" : v === false ? "no" : "");
    if (f.t === "vendor") { var d = el("input"); d.id = "f-" + f.k; d.setAttribute("list", "vendors"); d.maxLength = 80; if (v) d.value = v; return d; }
    var i = inp(f.t === "money" ? "number" : f.t === "int" ? "number" : f.t, v, "f-" + f.k);
    if (f.t === "money") { i.step = "0.01"; i.min = "0"; }
    if (f.t === "int") { i.step = "1"; i.min = "0"; }
    if (f.t === "text") { i.maxLength = f.max || 200; i.autocomplete = "off"; }
    return i;
  }
  function readVal(f) {
    var e = $("f-" + f.k); if (!e) return undefined;
    var v = e.value;
    if (f.t === "bool") return v === "" ? null : v === "yes";
    if (v === "" || v == null) return null;
    if (f.t === "money" || f.t === "int") return Number(v);
    return typeof v === "string" ? v.trim() : v;
  }

  // SmartMove applicant-pays step: PREVIEW ONLY (never on the live host).
  var SM_PREVIEW = !/(^|\.)stonecreekapartmentsslidell\.com$/.test(location.hostname);
  var SM_STATUS = [["", "(not set)"], ["not_sent", "Not sent"], ["invited", "Invited"], ["applicant_completed", "Applicant completed"], ["reviewed", "Reviewed"]];
  var SM_BUNDLE = [["", "(not set)"], ["basic", "SmartCheck Basic $25 (ResidentScore, criminal)"], ["plus_credit", "SmartCheck Plus $42 (adds credit, eviction)"], ["income_id", "Credit, eviction, income and identity $39"], ["premium", "SmartCheck Premium $49 (adds income, identity)"]];
  var SM_RESULT = [["", "(not set)"], ["accept", "Approve"], ["conditional", "Conditional"], ["decline", "Decline"], ["review", "Review"], ["not_run", "Not run"]];

  var SECTIONS = [
    { key: "showing", title: "1. Inquiry and showing", fields: [
      { k: "inquiry_on", l: "Inquiry date", t: "date" }, { k: "showing_on", l: "Showing date", t: "date" }, { k: "showing_note", l: "Showing note", t: "text", max: 500 }] },
    { key: "notice", title: "2. Screening-criteria notice (LA RS 9:3258.1)", hint: "Give this written notice BEFORE taking the application fee: the fee amount, whether credit, employment, criminal history or eviction records are considered, and that the applicant may share a statement of 200 words or less about financial hardship from a declared disaster or emergency (including COVID-19 and hurricanes).",
      fields: [{ k: "criteria_notice_given_on", l: "Notice given on", t: "date" }, { k: "criteria_notice_method", l: "How", t: "select", o: NOTICE_M }, { k: "criteria_ack_on", l: "Applicant signed acknowledgment", t: "date" }],
      buttons: [["Print screening-criteria notice", function (r) { printLetter(criteriaNotice(r), "Screening-criteria notice"); }]] },
    { key: "application", title: "3. Application and fees (recorded only)", hint: "Record what the office collected. No payment is taken on this page.", fields: [
      { k: "application_on", l: "Application received", t: "date" }, { k: "app_fee_amount", l: "Application fee $", t: "money" }, { k: "app_fee_paid_on", l: "Application fee paid", t: "date" },
      { k: "admin_fee_amount", l: "Admin fee $", t: "money" }, { k: "admin_fee_paid_on", l: "Admin fee paid", t: "date" }, { k: "fee_receipt_no", l: "Receipt no.", t: "text", max: 60 }] },
    { key: "id", title: "4. Photo ID", hint: "Check the original photo ID in person. Never type the license or ID number, date of birth or Social Security number.", fields: [
      { k: "id_checked_on", l: "ID checked on", t: "date" }, { k: "id_type", l: "ID type", t: "select", o: ID_T }, { k: "id_note", l: "Note", t: "text", max: 300 }] },
    SM_PREVIEW ? { key: "screening", title: "5. Screening: TransUnion SmartMove (applicant pays)", hint: "Send SmartMove invite (done by staff in SmartMove, not from this site): 1) Sign in to SmartMove. 2) Start a screening request with the applicant's email, pick the bundle, and choose \"applicant pays\". 3) SmartMove emails the applicant, who consents, verifies their identity and pays on TransUnion's site (they enter their SSN there, never here). 4) Open the report in SmartMove. The reports live in SmartMove; record only the status, bundle, report reference ID, result and date here. Never type an SSN or credit score details.",
      fields: [{ k: "screening_vendor", l: "Screening company", t: "vendor" }, { k: "smartmove_status", l: "SmartMove status", t: "select", o: SM_STATUS }, { k: "smartmove_bundle", l: "Bundle", t: "select", o: SM_BUNDLE },
        { k: "screening_ordered_on", l: "Invite sent", t: "date" }, { k: "screening_report_no", l: "Report reference ID", t: "text", max: 40 },
        { k: "screening_recommendation", l: "Result", t: "select", o: SM_RESULT }, { k: "screening_done_on", l: "Date (completed / reviewed)", t: "date" },
        { k: "screening_note", l: "Screening note (no SSN, no score details)", t: "textarea", max: 1000 }] } :
    { key: "screening", title: "5. Screening: credit, criminal, eviction", hint: "Screening is done on the screening company's own site (the applicant enters their SSN there, never here). Record the result and report number only. Staff make the decision; the recommendation is the vendor's.",
      fields: [{ k: "screening_vendor", l: "Screening company", t: "vendor" }, { k: "screening_ordered_on", l: "Ordered / invited", t: "date" }, { k: "screening_report_no", l: "Report no.", t: "text", max: 40 },
        { k: "screening_done_on", l: "Results received", t: "date" }, { k: "screening_recommendation", l: "Vendor recommendation", t: "select", o: RECO },
        { k: "screening_credit", l: "Credit", t: "select", o: PART }, { k: "screening_criminal", l: "Criminal", t: "select", o: PART }, { k: "screening_eviction", l: "Eviction", t: "select", o: PART },
        { k: "screening_note", l: "Screening note", t: "textarea", max: 1000 }] },
    { key: "income", title: "6. Income and employment", hint: "Admission guidelines: monthly income at least 3 times the rent. Roommates: 3 times each or 5 times combined.", fields: [
      { k: "income_verified_on", l: "Verified on", t: "date" }, { k: "income_method", l: "How verified", t: "select", o: INC_M }, { k: "income_meets_3x", l: "Income at least 3x rent", t: "bool" }, { k: "income_note", l: "Note", t: "text", max: 500 }] },
    { key: "refs", title: "7. Landlord reference", fields: [
      { k: "landlord_ref_on", l: "Reference received", t: "date" }, { k: "landlord_ref_result", l: "Result", t: "select", o: REF_R }, { k: "landlord_ref_note", l: "Note", t: "text", max: 500 }] },
    { key: "decision", title: "8. Decision and notices", hint: "If denied (or approved with worse terms, like a higher deposit) because of information in a consumer report, the FCRA requires an adverse-action notice naming the screening company.", fields: [
      { k: "decision", l: "Decision", t: "select", o: DEC }, { k: "decided_on", l: "Decided on", t: "date" }, { k: "decision_used_report", l: "Decision based on a screening report", t: "bool" },
      { k: "decision_reason", l: "Reason / conditions", t: "textarea", max: 1000 }, { k: "approval_notice_on", l: "Approval notice given", t: "date" },
      { k: "adverse_action_on", l: "Denial / adverse-action notice sent", t: "date" }, { k: "adverse_action_method", l: "How sent", t: "select", o: AA_M }],
      buttons: [["Print approval letter", function (r) { printLetter(approvalLetter(r), "Approval letter"); }], ["Print adverse-action / denial letter", function (r) { printLetter(adverseLetter(r), "Adverse action notice"); }]] },
    { key: "holding", title: "9. Holding deposit (recorded only)", hint: "Paper application: the security deposit holds the apartment once it is offered.", fields: [
      { k: "holding_deposit_amount", l: "Holding deposit $", t: "money" }, { k: "holding_deposit_on", l: "Received on", t: "date" }, { k: "holding_deposit_note", l: "Note", t: "text", max: 300 }] },
    { key: "lease", title: "10-12. Lease writing, tenant signing, staff countersigning", lease: true },
    { key: "charges", title: "13. Security deposit and first month (recorded only)", fields: [
      { k: "security_deposit_amount", l: "Security deposit $", t: "money" }, { k: "security_deposit_on", l: "Security deposit received", t: "date" },
      { k: "nonrefundable_amount", l: "Non-refundable carpet/pest fee $", t: "money" }, { k: "first_month_amount", l: "First month / prorated rent $", t: "money" },
      { k: "first_month_on", l: "First month received", t: "date" }, { k: "pet_fee_amount", l: "Pet fee $", t: "money" }, { k: "move_in_receipt_no", l: "Receipt no.", t: "text", max: 60 }] },
    { key: "inspect", title: "14. Move-in inspection and condition form", hint: "The lease says the tenant must return the completed Move-In Inventory & Condition form; otherwise the tenant cannot claim a defect existed at move-in.", inspect: true, fields: [
      { k: "inspection_on", l: "Inspection done", t: "date" }, { k: "inspection_by", l: "Done by", t: "text", max: 80 }, { k: "inspection_returned_on", l: "Signed form returned", t: "date" }, { k: "inspection_note", l: "Inspection note", t: "textarea", max: 2000 }] },
    { key: "utilities", title: "15. Utilities", fields: [
      { k: "electric_account", l: "Electric account / confirmation", t: "text", max: 60 }, { k: "electric_start_on", l: "Electric start date", t: "date" }, { k: "water_note", l: "Water / sewer", t: "text", max: 200 }, { k: "utilities_note", l: "Note", t: "text", max: 300 }] },
    { key: "insurance", title: "16. Renter's insurance", hint: "The lease requires a renter's policy that names the owner as additional interest.", fields: [
      { k: "insurance_company", l: "Insurance company", t: "text", max: 100 }, { k: "insurance_policy_no", l: "Policy no.", t: "text", max: 60 }, { k: "insurance_expires_on", l: "Expires", t: "date" },
      { k: "insurance_additional_interest", l: "Owner named as additional interest", t: "bool" }, { k: "insurance_received_on", l: "Proof received", t: "date" }] },
    { key: "keys", title: "17. Keys and other packet items", fields: [
      { k: "keys_given_on", l: "Keys handed over", t: "date" }, { k: "keys_count", l: "Door keys", t: "int" }, { k: "mailbox_keys_count", l: "Mailbox keys", t: "int" }, { k: "fobs_count", l: "Fobs / remotes", t: "int" },
      { k: "keys_note", l: "Keys note", t: "text", max: 300 }, { k: "rules_ack_on", l: "Community rules acknowledged", t: "date" }, { k: "pet_agreement_on", l: "Pet agreement signed", t: "date" }, { k: "notes", l: "General notes", t: "textarea", max: 2000 }] }
  ];
  var ALLF = []; SECTIONS.forEach(function (s) { (s.fields || []).forEach(function (f) { ALLF.push(f); }); });

  function stepState(r, key) { var st = steps(r).filter(function (s) { return s.key === key; })[0]; return st; }

  function renderDetail(r) {
    current = r;
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = "";
    var h = el("h1", null, r.applicant_name + (unitLabelOf(r) ? "  ·  Unit " + unitLabelOf(r) : "")); d.appendChild(h);
    if (r.is_preview && window.SCNav) h.appendChild(SCNav.pvBadge());
    var p = progress(r);
    d.appendChild(el("p", "mi-progress", p.done + " of " + p.total + " steps done. Next: " + p.next));

    // header card
    var hc = el("div", "card"); var hg = el("div", "mi-grid");
    var st = selectOf("h-status", STATUS, r.status);
    var us = unitSelect("h-unit", r.unit_id || "");
    var mv = inp("date", r.target_move_in, "h-move");
    hg.appendChild(field("Checklist status", st)); hg.appendChild(field("Unit", us)); hg.appendChild(field("Target move-in", mv));
    hc.appendChild(hg);
    var dl = el("dl", "facts");
    S.fact(dl, "Phone", r.applicant_phone); S.fact(dl, "Email", r.applicant_email); S.fact(dl, "Started", S.when(r.created_at));
    if (r.application_id) { var a = apps.filter(function (x) { return x.id === r.application_id; })[0]; S.fact(dl, "Application", a ? "#" + a.application_no + " (" + a.status + ")" : "linked"); }
    hc.appendChild(dl); d.appendChild(hc);

    // step overview
    var oc = el("div", "card"); oc.id = "steps"; oc.appendChild(el("h2", null, "Steps"));
    var ol = el("ul", "mi-steps");
    steps(r).forEach(function (s) {
      var li = el("li", s.na ? "mi-na" : s.done ? "mi-done" : "mi-todo");
      li.appendChild(el("span", "mi-dot", s.na ? "–" : s.done ? "✓" : "○"));
      li.appendChild(el("span", null, s.label + (s.na ? " (not needed)" : "") + (s.detail ? "  ·  " + s.detail : "")));
      ol.appendChild(li);
    });
    oc.appendChild(ol); d.appendChild(oc);

    var dl2 = el("datalist"); dl2.id = "vendors"; VENDORS.forEach(function (v) { var o = el("option"); o.value = v; dl2.appendChild(o); }); d.appendChild(dl2);
    var vo = el("details", "card mi-vendors noprint"); vo.id = "vendor-options";
    vo.appendChild(el("summary", null, "Screening companies and costs (checked Dec 14, 2026)"));
    var vt = el("table", "rr"), vh = el("thead"), vhr = el("tr");
    ["Company", "Packages and price per report", "Who pays"].forEach(function (t) { vhr.appendChild(el("th", null, t)); }); vh.appendChild(vhr); vt.appendChild(vh);
    var vb = el("tbody");
    [["Western Reporting (ResidentIQ)", "In use today through PropertyBoss; billed monthly to Cypress (last bill in the books Nov 3, 2026, $86).", "Property"],
     ["Checkr Tenant (account opened Dec 9, no orders yet)", "Starter $24.99 (criminal, watchlist, sex offender); Essential $34.99 (adds credit, eviction); Complete $44.99 (adds income verification); fraud add-on $3.95.", "Applicant or property"],
     ["TransUnion SmartMove", "Basic $25; Plus $42; Premium $49; plus tax.", "Landlord or applicant"],
     ["RentPrep", "Credit only $29; full background $29 (landlord pays); Complete $49; income add-on $10, income and employment $15.", "Landlord or tenant"],
     ["RentSpree", "Standard $39.99; comprehensive $49.99.", "Applicant or landlord (free for landlords)"]].forEach(function (row) {
      var tr = el("tr"); row.forEach(function (v) { var td = el("td", null, v); td.className = "wrapnote"; tr.appendChild(td); }); vb.appendChild(tr);
    });
    vt.appendChild(vb); var vw = el("div", "tablewrap"); vw.appendChild(vt); vo.appendChild(vw);
    vo.appendChild(el("p", "hint", "No screening is ordered from this site. Record the result here after it comes back from the screening company."));
    d.appendChild(vo);

    SECTIONS.forEach(function (s) {
      var c = el("div", "card mi-sec"); c.id = "sec-" + s.key;
      var hh = el("h2", null, s.title);
      var ss = stepState(r, s.key);
      if (ss) hh.appendChild(el("span", "badge", ss.na ? "Not needed" : ss.done ? "Done" : "To do"));
      c.appendChild(hh);
      if (s.hint) c.appendChild(el("p", "hint", s.hint));
      if (s.lease) { leaseBlock(c, r); d.appendChild(c); return; }
      var g = el("div", "mi-grid");
      (s.fields || []).forEach(function (f) { var n = inputFor(f, r); var w = field(f.l, n); if (f.t === "textarea") w.classList.add("wide2"); g.appendChild(w); });
      c.appendChild(g);
      if (s.inspect) c.appendChild(inspectBlock(r));
      if (s.buttons) {
        var ba = el("div", "mi-actions noprint");
        s.buttons.forEach(function (b) { var bt = el("button", "btn btn-ghost", b[0]); bt.type = "button"; bt.addEventListener("click", function () { b[1](current); }); ba.appendChild(bt); });
        c.appendChild(ba);
      }
      d.appendChild(c);
    });

    var saveRow = el("div", "mi-actions noprint");
    var save = el("button", "btn btn-primary", "Save checklist"); save.type = "button"; save.id = "save";
    var msg = el("span", "msg"); msg.id = "savemsg"; msg.setAttribute("aria-live", "polite");
    var pr = el("button", "btn btn-ghost", "Print checklist"); pr.type = "button"; pr.addEventListener("click", function () { window.print(); });
    saveRow.appendChild(save); saveRow.appendChild(pr); saveRow.appendChild(msg);
    if (me.role === "admin") { var del = el("button", "btn btn-ghost", "Delete checklist"); del.type = "button"; del.id = "delete";
      del.addEventListener("click", function () { if (!confirm("Delete this checklist? This cannot be undone.")) return;
        sb.from(TABLE).delete().eq("id", r.id).then(function (x) { if (x.error) { alert("Not deleted."); return; } location.hash = ""; loadAll(); }); });
      saveRow.appendChild(del); }
    var L0 = leaseFor(r);
    if (r.status !== "moved_in") {
      var mb = el("button", "btn btn-primary", "Record move-in"); mb.type = "button"; mb.id = "recordmovein";
      var ready = L0 && L0.status === "signed" && L0.countersigned_at;
      if (!ready) { mb.disabled = true; mb.title = "The lease must be signed and countersigned first."; }
      mb.addEventListener("click", function () {
        if (!confirm("Record move-in for " + r.applicant_name + "? The checklist is marked Moved in, and the unit page shows the website lease as active and the unit occupied. PropertyBoss is not changed.")) return;
        var upd = { status: "moved_in" }; if (!r.keys_given_on) upd.keys_given_on = S.todayISO();
        if (L0 && r.lease_draft_id !== L0.id) upd.lease_draft_id = L0.id;
        mb.disabled = true;
        sb.from(TABLE).update(upd).eq("id", r.id).select("id").then(function (x) { if (x.error || !x.data.length) { alert("Not saved."); mb.disabled = false; return; } reloadDetail(r.id, "Move-in recorded."); });
      });
      saveRow.appendChild(mb);
      if (!ready) saveRow.appendChild(el("span", "hint", " Record move-in unlocks after the lease is signed and countersigned."));
    } else saveRow.appendChild(el("span", "badge approved", "Moved in" + (L0 && L0.is_test ? " (TEST lease: occupancy not changed)" : "")));
    d.appendChild(saveRow);
    save.addEventListener("click", function () { saveDetail(r); });

    var hist = el("details", "mi-hist noprint"); hist.appendChild(el("summary", null, "Change history"));
    var hl = el("div", "hint", "Loading..."); hist.appendChild(hl); d.appendChild(hist);
    sb.from("move_in_checklist_events").select("at,event,changed").eq("checklist_id", r.id).order("at", { ascending: false }).limit(50).then(function (x) {
      hl.textContent = "";
      if (x.error || !x.data.length) { hl.textContent = "No history."; return; }
      x.data.forEach(function (e) { hl.appendChild(el("div", null, S.when(e.at) + " - " + (e.event === "created" ? "Created" : "Changed: " + (e.changed || "")))); });
    });
    window.scrollTo(0, 0);
  }

  function inspectBlock(r) {
    var w = el("div", "wide2"); w.appendChild(el("h3", null, "Condition by area"));
    var g = el("div", "mi-grid"); var items = r.inspection_items || {};
    INSPECT.forEach(function (name, i) {
      var it = items[name] || {};
      var box = el("div");
      var s = selectOf("insp-c-" + i, COND, it.c || ""); s.setAttribute("data-area", name);
      var n = el("input"); n.type = "text"; n.id = "insp-n-" + i; n.maxLength = 200; n.placeholder = "Note"; n.autocomplete = "off"; if (it.n) n.value = it.n;
      box.appendChild(field(name, s)); box.appendChild(n); g.appendChild(box);
    });
    w.appendChild(g); return w;
  }
  function readInspect() {
    var out = {};
    INSPECT.forEach(function (name, i) { var s = $("insp-c-" + i), n = $("insp-n-" + i); if (!s) return; if (s.value || (n && n.value.trim())) out[name] = { c: s.value || "", n: n ? n.value.trim() : "" }; });
    return out;
  }

  function leaseBlock(c, r) {
    var L = leaseFor(r);
    var st = steps(r);
    ["written", "signed", "counter"].forEach(function (k) { var s = st.filter(function (x) { return x.key === k; })[0]; c.appendChild(el("div", null, s.label + ": " + (s.na ? "not needed" : s.done ? "done" + (s.detail ? " (" + s.detail + ")" : "") : "to do"))); });
    var a = el("div", "mi-actions noprint");
    if (L) {
      var o = el("a", "btn btn-ghost", "Open lease on Lease signing"); o.href = "../leases/#audit=" + L.id; a.appendChild(o);
      if (r.lease_draft_id !== L.id) {
        var lk = el("button", "btn btn-ghost", "Link this lease to the checklist"); lk.type = "button"; lk.id = "linklease";
        lk.addEventListener("click", function () { sb.from(TABLE).update({ lease_draft_id: L.id }).eq("id", r.id).select("id").then(function (x) { if (!x.error) reloadDetail(r.id); }); });
        a.appendChild(lk);
      }
    } else {
      var w = el("a", "btn btn-primary", "Write a lease"); w.id = "writelease";
      w.href = "../leases/" + (r.unit_id ? "#write=" + r.unit_id : "");
      a.appendChild(w);
      var pick = el("select"); pick.id = "picklease"; S.option(pick, "", "(link an existing lease)");
      leases.filter(function (l) { return !r.unit_id || l.unit_id === r.unit_id; }).forEach(function (l) { S.option(pick, l.id, (l.is_test ? "TEST " : "") + l.signer_name + " - " + l.status + " - " + S.day(l.created_at)); });
      var lb = el("button", "btn btn-ghost", "Link"); lb.type = "button";
      lb.addEventListener("click", function () { if (!pick.value) return; sb.from(TABLE).update({ lease_draft_id: pick.value }).eq("id", r.id).select("id").then(function (x) { if (!x.error) reloadDetail(r.id); }); });
      a.appendChild(pick); a.appendChild(lb);
    }
    if (r.unit_id) { var u = el("a", "btn btn-ghost", "Unit page"); u.href = "../unit/?u=" + r.unit_id; a.appendChild(u); }
    c.appendChild(a);
  }

  function saveDetail(r) {
    var msg = $("savemsg"), save = $("save");
    var upd = { status: $("h-status").value, unit_id: $("h-unit").value || null, target_move_in: $("h-move").value || null };
    var u = unitById(upd.unit_id); upd.unit_label = u ? S.unitLabel(u.building, u.unit_number) : null;
    ALLF.forEach(function (f) { var v = readVal(f); if (v !== undefined) upd[f.k] = v; });
    if ($("insp-c-0")) upd.inspection_items = readInspect();
    if (upd.decision && !upd.decided_on) upd.decided_on = S.todayISO();
    if (upd.decision === "approved" || upd.decision === "approved_conditional") { if (r.status === "open" && upd.status === "open") upd.status = "approved"; }
    if (upd.decision === "denied" && (upd.status === "open" || upd.status === "approved")) upd.status = "denied";
    save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
    sb.from(TABLE).update(upd).eq("id", r.id).select("id").then(function (x) {
      save.disabled = false;
      if (x.error || !x.data || !x.data.length) { msg.className = "msg err"; msg.textContent = x.error && x.error.code === "22023" ? x.error.message : "Not saved. You may not have permission."; return; }
      reloadDetail(r.id, "Saved.");
    });
  }
  function reloadDetail(id, note) {
    return Promise.all([sb.from(TABLE).select("*").eq("id", id).maybeSingle(), sb.from("lease_drafts").select("id,unit_id,application_id,kind,signer_name,status,signed_at,countersigned_at,countersign_name,is_test,created_at").order("created_at", { ascending: false }).limit(300)]).then(function (a) {
      if (a[1].data) leases = a[1].data;
      if (!a[0].data) { location.hash = ""; return; }
      var i = rows.findIndex(function (x) { return x.id === id; }); if (i >= 0) rows[i] = a[0].data;
      renderDetail(a[0].data);
      if (note) { $("savemsg").className = "msg ok"; $("savemsg").textContent = note; }
    });
  }

  // ---------- letters (printed by staff; nothing is emailed) ----------
  function today() { return new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", year: "numeric", month: "long", day: "numeric" }); }
  var HEAD = "Stone Creek Apartments\n400 Joseph Street, Slidell, LA 70458\nOffice (985) 781-0149\n\n";
  function criteriaNotice(r) {
    return HEAD + today() + "\n\nApplicant: " + r.applicant_name + (unitLabelOf(r) ? "\nUnit: " + unitLabelOf(r) : "") + "\n\nNOTICE OF APPLICATION FEES AND SCREENING CRITERIA (La. R.S. 9:3258.1)\n\n" +
      "Before we accept an application fee, please read this notice.\n\n" +
      "1. Fees: application fee $50 per applicant and administrative fee $25 per applicant.\n\n" +
      "2. What we consider: we consider credit history, employment and income (income of at least 3 times the monthly rent), rental history and landlord references, criminal history, and eviction records when deciding whether to rent to you.\n\n" +
      "3. Disaster hardship statement: you may share with us, in good faith, a statement of 200 words or less explaining that you have experienced financial hardship resulting from a state or federally declared disaster or emergency, including the COVID-19 pandemic and hurricanes, and how that hardship affected your credit, employment or rental history.\n\n" +
      "Our Apartment Admission Guidelines are attached. Screening is done by a separate screening company, which collects any Social Security number on its own site.\n\n" +
      "Applicant signature: ______________________  Date: __________\n";
  }
  function approvalLetter(r) {
    var cond = r.decision === "approved_conditional";
    return HEAD + today() + "\n\nDear " + r.applicant_name + ",\n\nThank you for applying to Stone Creek Apartments" + (unitLabelOf(r) ? " for unit " + unitLabelOf(r) : "") + ". We are pleased to tell you that your application is approved" + (cond ? " with the conditions below" : "") + ".\n\n" +
      (cond ? "Conditions: " + (r.decision_reason || "______________________") + "\n\n" : "") +
      "To hold the apartment, please sign the lease within 24 hours of this approval. The security deposit, the non-refundable carpet cleaning and pest control fee, and the first month's rent are due at signing.\n\n" +
      "Please call the office at (985) 781-0149 with any questions.\n\nSincerely,\nStone Creek Apartments office\n";
  }
  function adverseLetter(r) {
    var vendor = r.screening_vendor || "[screening company name]";
    var used = r.decision_used_report !== false;
    var t = HEAD + today() + "\n\n" + r.applicant_name + "\n\n" + (used ? "NOTICE OF ADVERSE ACTION" : "APPLICATION DECISION") + "\n\nDear " + r.applicant_name + ",\n\n" +
      "Thank you for your application to Stone Creek Apartments. After reviewing your application, we are unable to approve it at this time" + (r.decision === "approved_conditional" ? " on the terms requested; it was approved with conditions" : "") + ".\n\n";
    if (r.decision_reason) t += "Reason: " + r.decision_reason + "\n\n";
    if (used) {
      t += "This decision was based in whole or in part on information in a consumer report from:\n\n" + vendor + "\n[screening company address]\n[screening company phone]\n\n" +
        "The screening company did not make this decision and cannot explain why it was made.\n\n" +
        "You have the right to get a free copy of your report from the screening company if you ask within 60 days of receiving this notice. You also have the right to dispute with the screening company the accuracy or completeness of any information in the report.\n\n";
    }
    t += "Sincerely,\nStone Creek Apartments office\n";
    return t;
  }
  function printLetter(text, title) {
    var box = $("letterbox");
    if (!box) { box = el("div", "card"); box.id = "letterbox"; $("detail").appendChild(box); }
    box.textContent = "";
    box.appendChild(el("h2", null, title + " (print and hand or mail it; nothing is emailed from here)"));
    var pre = el("div", "mi-letter"); pre.id = "lettertext"; pre.textContent = text; box.appendChild(pre);
    var a = el("div", "mi-actions noprint");
    var p = el("button", "btn btn-primary", "Print"); p.type = "button"; p.addEventListener("click", function () { window.print(); });
    var c = el("button", "btn btn-ghost", "Close"); c.type = "button"; c.addEventListener("click", function () { box.remove(); });
    a.appendChild(p); a.appendChild(c); box.appendChild(a);
    box.scrollIntoView();
  }

  // ---------- routing ----------
  function route() {
    var m = /(?:^|#|&)c=([0-9a-f-]{36})/i.exec(location.hash);
    if (m) { reloadDetail(m[1]); return; }
    $("detailview").hidden = true; $("listview").hidden = false;
    var n = /(?:^|#|&)new=1/.exec(location.hash);
    if (n) { var qs = new URLSearchParams(location.hash.replace(/^#/, "")); openNew({ app: qs.get("app"), unit: qs.get("unit") }); }
  }

  S.gate(["admin", "manager"]).then(function (m) {
    if (!m) return;
    me = m;
    if (window.SCNav) SCNav.applyRole(m.role);
    $("newcl").addEventListener("click", function () { openNew({}); });
    $("refresh").addEventListener("click", loadAll);
    $("q").addEventListener("input", renderList);
    $("fstatus").addEventListener("change", renderList);
    if ($("fprop")) $("fprop").addEventListener("change", renderList);
    $("back").addEventListener("click", function () { location.hash = ""; });
    window.addEventListener("hashchange", route);
    loadAll().then(route);
  });
})();
