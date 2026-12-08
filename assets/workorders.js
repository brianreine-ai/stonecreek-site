// Staff work orders. Reads/writes work_orders, vendors, staff_notes through RLS (admin/manager/maintenance write; finance read).
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var STATUS = [["open", "Not assigned"], ["assigned", "Assigned"], ["scheduled", "Scheduled"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["done", "Done"], ["cancelled", "Cancelled"]];
  var CAT = { plumbing: "Plumbing", electrical: "Electrical", heating_cooling: "Heating or A/C", appliance: "Appliance", washer_dryer: "Washer or dryer",
    doors_locks_windows: "Doors, locks or windows", pests: "Pests", walls_floors_ceilings: "Walls, floors or ceiling", smoke_detector: "Smoke detector",
    make_ready: "Make-ready (turnover)", grounds: "Grounds", other: "Other" };
  var PRI = { routine: "Routine", urgent: "Urgent", emergency: "Emergency" };
  var st = { me: null, rows: [], vendors: [], staff: [], props: [], units: [], canWrite: false };
  function go(h) { if (location.hash.replace(/^#/, "") === h) route(); else location.hash = h; }
  function slabel(s) { for (var i = 0; i < STATUS.length; i++) if (STATUS[i][0] === s) return STATUS[i][1]; return s; }
  function badge(cls, t) { return el("span", "badge " + cls, t); }
  function isOpen(s) { return s !== "done" && s !== "cancelled"; }

  function loadRefs() {
    return Promise.all([
      sb.from("vendors").select("id,name,trade,phone,active").eq("active", true).order("name"),
      sb.rpc("staff_directory"),
      sb.from("properties").select("id,name,code").order("sort_order"),
      sb.from("units").select("id,property_id,building,unit_number").limit(2000)
    ]).then(function (r) {
      st.vendors = r[0].data || []; st.staff = r[1].data || []; st.props = r[2].data || []; st.units = r[3].data || [];
      var fp = $("fprop"); st.props.forEach(function (p) { S.option(fp, p.id, p.name); });
      var fw = $("fwho"); st.vendors.forEach(function (v) { S.option(fw, "v:" + v.id, v.name + " (vendor)"); });
      st.staff.forEach(function (s) { S.option(fw, "s:" + s.user_id, s.display_name); });
    });
  }
  function unitName(id) { var u = st.units.filter(function (x) { return x.id === id; })[0]; return u ? S.unitLabel(u.building, u.unit_number) : ""; }

  function load() {
    $("listmsg").textContent = "Loading...";
    return sb.from("work_orders").select("id,wo_no,property_id,unit_id,unit_label,request_id,title,category,priority,status,assignee_name,vendor_id,assigned_staff,scheduled_for,completed_at,total_cost,created_at")
      .order("created_at", { ascending: false }).limit(1000).then(function (r) {
        if (r.error) { $("listmsg").textContent = "Could not load work orders. Try Refresh, or sign in again."; return; }
        st.rows = r.data || []; render();
      });
  }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fstatus").value, w = $("fwho").value, p = $("fprop").value;
    return st.rows.filter(function (x) {
      if (f === "open" && !isOpen(x.status)) return false;
      if (f === "open_only" && x.status !== "open") return false;
      if (["assigned", "scheduled", "in_progress", "on_hold", "done", "cancelled"].indexOf(f) >= 0 && x.status !== f) return false;
      if (p && x.property_id !== p) return false;
      if (w && !((w.indexOf("v:") === 0 && x.vendor_id === w.slice(2)) || (w.indexOf("s:") === 0 && x.assigned_staff === w.slice(2)))) return false;
      if (q) { var hay = [x.wo_no, x.unit_label, x.title, x.assignee_name, CAT[x.category]].join(" ").toLowerCase(); if (q.split(/\s+/).some(function (t) { return hay.indexOf(t) < 0; })) return false; }
      return true;
    });
  }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function render() {
    var rows = filtered(), ul = $("list"); ul.textContent = "";
    var all = st.rows, k = $("kpis"); k.textContent = "";
    k.appendChild(kpi("Open", String(all.filter(function (x) { return isOpen(x.status); }).length)));
    k.appendChild(kpi("Emergency / urgent open", String(all.filter(function (x) { return isOpen(x.status) && x.priority !== "routine"; }).length)));
    k.appendChild(kpi("Not assigned", String(all.filter(function (x) { return x.status === "open"; }).length)));
    k.appendChild(kpi("Done (30 days)", String(all.filter(function (x) { return x.status === "done" && x.completed_at && (Date.now() - new Date(x.completed_at)) < 30 * 864e5; }).length)));
    k.appendChild(kpi("Cost (done, 30 days)", S.money(all.filter(function (x) { return x.status === "done" && x.completed_at && (Date.now() - new Date(x.completed_at)) < 30 * 864e5; }).reduce(function (a, x) { return a + Number(x.total_cost || 0); }, 0))));
    $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " work order" : " work orders") + ", newest first" : "No work orders here.";
    rows.forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button";
      var top = el("div", "top");
      top.appendChild(el("span", "name", "WO-" + x.wo_no + "  " + (x.unit_label ? "Unit " + x.unit_label + "  ·  " : "") + x.title));
      var right = el("span"); right.appendChild(badge(x.priority, PRI[x.priority])); right.appendChild(document.createTextNode(" ")); right.appendChild(badge(x.status, slabel(x.status)));
      top.appendChild(right); b.appendChild(top);
      b.appendChild(el("div", "sub", [CAT[x.category], x.assignee_name ? "Assigned: " + x.assignee_name : "Not assigned", x.scheduled_for ? "Scheduled " + S.when(x.scheduled_for) : "", x.completed_at ? "Done " + S.when(x.completed_at) : "", x.total_cost > 0 ? "Cost " + S.money(x.total_cost) : ""].filter(Boolean).join("  ·  ")));
      b.addEventListener("click", function () { location.hash = "wo=" + x.id; });
      li.appendChild(b); ul.appendChild(li);
    });
  }

  // ---------- form (new + edit) ----------
  function field(label, input, hint) { var f = el("div", "field"); var l = el("label", null, label); l.htmlFor = input.id; f.appendChild(l); f.appendChild(input); if (hint) f.appendChild(el("span", "hint", hint)); return f; }
  function input(id, type, val) { var i = el("input"); i.id = id; i.type = type; if (val != null) i.value = val; return i; }
  function select(id, opts, val) { var s = el("select"); s.id = id; opts.forEach(function (o) { S.option(s, o[0], o[1]); }); if (val != null) s.value = val; return s; }
  function localDT(iso) { if (!iso) return ""; var d = new Date(iso); var p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d); var g = {}; p.forEach(function (x) { g[x.type] = x.value; }); return g.year + "-" + g.month + "-" + g.day + "T" + (g.hour === "24" ? "00" : g.hour) + ":" + g.minute; }
  function toISO(local) { if (!local) return null; // treat typed time as Central
    var guess = new Date(local + ":00Z"); var off = new Date(guess.toLocaleString("en-US", { timeZone: "America/Chicago" })) - new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
    return new Date(guess.getTime() - off).toISOString(); }

  function openForm(wo, req) {
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = "";
    var card = el("div", "card");
    d.appendChild(el("h1", null, wo ? "Edit WO-" + wo.wo_no : "New work order"));
    if (req) d.appendChild(el("p", "lead", "From repair request #" + req.ticket_no + " (" + (req.reporter_name || "") + ", unit " + req.unit + ")"));
    var v = wo || {};
    if (req && !wo) v = { property_id: req.property_id, unit_id: req.unit_id, unit_label: req.unit_id ? null : req.unit, title: (CAT[req.category] || "Repair") + ": " + (req.description || "").slice(0, 90), description: req.description, category: CAT[req.category] ? req.category : "other", priority: req.urgency, request_id: req.id };
    var props = select("f-prop", st.props.map(function (p) { return [p.id, p.name]; }), v.property_id || (st.props[0] && st.props[0].id));
    var unitSel = el("select"); unitSel.id = "f-unit";
    function fillUnits() { unitSel.textContent = ""; S.option(unitSel, "", "No unit / grounds"); st.units.filter(function (u) { return u.property_id === props.value; }).sort(function (a, b) { return (a.building + a.unit_number).localeCompare(b.building + b.unit_number, "en", { numeric: true }); }).forEach(function (u) { S.option(unitSel, u.id, S.unitLabel(u.building, u.unit_number) + "  (" + u.building + ")"); }); unitSel.value = v.unit_id || ""; }
    props.addEventListener("change", fillUnits); fillUnits();
    var ulabel = input("f-ulabel", "text", v.unit_label && !v.unit_id ? v.unit_label : ""); ulabel.maxLength = 40;
    var title = input("f-title", "text", v.title || ""); title.maxLength = 140; title.required = true;
    var desc = el("textarea"); desc.id = "f-desc"; desc.maxLength = 4000; desc.value = v.description || "";
    var cat = select("f-cat", Object.keys(CAT).map(function (k) { return [k, CAT[k]]; }), v.category || "other");
    var pri = select("f-pri", [["routine", "Routine"], ["urgent", "Urgent"], ["emergency", "Emergency"]], v.priority || "routine");
    var who = el("select"); who.id = "f-who"; S.option(who, "", "Not assigned yet");
    st.vendors.forEach(function (x) { S.option(who, "v:" + x.id, x.name + (x.trade ? " (" + x.trade + ")" : "")); });
    st.staff.forEach(function (x) { S.option(who, "s:" + x.user_id, x.display_name + " (staff)"); });
    who.value = v.vendor_id ? "v:" + v.vendor_id : v.assigned_staff ? "s:" + v.assigned_staff : "";
    var sched = input("f-sched", "datetime-local", localDT(v.scheduled_for));
    var status = select("f-status", STATUS, v.status || "open");
    var labor = input("f-labor", "number", v.labor_cost); labor.min = "0"; labor.step = "0.01";
    var parts = input("f-parts", "number", v.parts_cost); parts.min = "0"; parts.step = "0.01";
    var bill = el("input"); bill.type = "checkbox"; bill.id = "f-bill"; bill.checked = !!v.bill_to_tenant;
    var cnotes = el("textarea"); cnotes.id = "f-cnotes"; cnotes.maxLength = 4000; cnotes.value = v.completion_notes || "";
    [field("Property", props), field("Unit", unitSel), field("Or type a place (if no unit)", ulabel, "e.g. Grounds, Office, Building 600 stairs"),
     field("Title", title), field("Details", desc), field("Type", cat), field("Priority", pri), field("Assign to", who, "Vendors like Glenn Dowell, or a staff login"),
     field("Scheduled for (Central time)", sched), field("Status", status), field("Labor cost", labor), field("Parts cost", parts)].forEach(function (f) { card.appendChild(f); });
    var bl = el("label", "check"); bl.appendChild(bill); bl.appendChild(document.createTextNode(" Bill this to the tenant (adds to their ledger later)")); card.appendChild(bl);
    card.appendChild(field("What was done (completion notes)", cnotes));
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    var save = el("button", "btn btn-primary", wo ? "Save changes" : "Create work order"); save.type = "button"; save.id = "f-save";
    var cancel = el("button", "btn btn-ghost", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", function () { go(wo ? "wo=" + wo.id : ""); });
    save.addEventListener("click", function () {
      if (title.value.trim().length < 3) { msg.className = "msg err"; msg.textContent = "Give it a short title."; return; }
      var w = who.value, row = {
        unit_id: unitSel.value || null, unit_label: unitSel.value ? null : (ulabel.value.trim() || null), title: title.value.trim(), description: desc.value.trim() || null,
        category: cat.value, priority: pri.value, status: status.value, vendor_id: w.indexOf("v:") === 0 ? w.slice(2) : null, assigned_staff: w.indexOf("s:") === 0 ? w.slice(2) : null,
        assignee_name: null, scheduled_for: toISO(sched.value), labor_cost: labor.value === "" ? null : Number(labor.value), parts_cost: parts.value === "" ? null : Number(parts.value),
        bill_to_tenant: bill.checked, completion_notes: cnotes.value.trim() || null };
      if (w) delete row.assignee_name; // the database fills in the vendor or staff name
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      var p;
      if (wo) p = sb.from("work_orders").update(row).eq("id", wo.id).select("id");
      else { row.property_id = props.value; row.request_id = v.request_id || null; p = sb.from("work_orders").insert(row).select("id"); }
      p.then(function (r) {
        save.disabled = false;
        if (r.error || !r.data || !r.data.length) { msg.className = "msg err"; msg.textContent = r.error && r.error.code === "22023" ? "That looks like an SSN or card number. Remove it." : "Not saved. You may not have permission."; return; }
        load(); go("wo=" + r.data[0].id);
      });
    });
    card.appendChild(msg); card.appendChild(save); card.appendChild(document.createTextNode(" ")); card.appendChild(cancel);
    d.appendChild(card); window.scrollTo(0, 0);
  }

  // ---------- detail ----------
  function openDetail(id) {
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = ""; d.appendChild(el("p", "hint", "Loading..."));
    Promise.all([
      sb.from("work_orders").select("*").eq("id", id).maybeSingle(),
      sb.from("staff_notes").select("id,created_at,author_name,body").eq("entity", "work_order").eq("entity_id", id).order("created_at", { ascending: false }),
      sb.from("activity_log").select("at,action,detail").eq("entity", "work_order").eq("entity_id", id).order("at", { ascending: false }).limit(30)
    ]).then(function (r) {
      var wo = r[0].data; d.textContent = "";
      if (!wo) { d.appendChild(el("div", "err", "Could not open this work order.")); return; }
      var req = null;
      (wo.request_id ? sb.from("maintenance_requests").select("id,ticket_no,reporter_name,phone,permission_to_enter,pets_in_unit,status").eq("id", wo.request_id).maybeSingle() : Promise.resolve({ data: null })).then(function (rq) {
        req = rq.data;
        d.appendChild(el("h1", null, "WO-" + wo.wo_no + "  " + wo.title));
        var line = el("p", "lead"); line.appendChild(badge(wo.priority, PRI[wo.priority])); line.appendChild(document.createTextNode(" ")); line.appendChild(badge(wo.status, slabel(wo.status)));
        line.appendChild(document.createTextNode("  Created " + S.when(wo.created_at))); d.appendChild(line);
        if (st.canWrite) {
          var bar = el("div", "statusbox card");
          var sel = el("select"); STATUS.forEach(function (s) { S.option(sel, s[0], s[1]); }); sel.value = wo.status; sel.setAttribute("aria-label", "Status"); sel.id = "d-status";
          var sv = el("button", "btn btn-primary", "Save status"); sv.type = "button"; sv.id = "d-save";
          var ed = el("button", "btn btn-ghost", "Edit everything"); ed.type = "button"; ed.id = "d-edit";
          var m = el("div", "msg");
          sv.addEventListener("click", function () { sv.disabled = true; sb.from("work_orders").update({ status: sel.value }).eq("id", wo.id).select("id").then(function (x) { sv.disabled = false; if (x.error || !x.data.length) { m.className = "msg err"; m.textContent = "Not saved."; return; } load(); openDetail(wo.id); }); });
          ed.addEventListener("click", function () { openForm(wo, null); });
          bar.appendChild(sel); bar.appendChild(sv); bar.appendChild(ed); bar.appendChild(m); d.appendChild(bar);
        }
        var c = el("div", "card"), dl = el("dl", "facts");
        S.fact(dl, "Property", (st.props.filter(function (p) { return p.id === wo.property_id; })[0] || {}).name);
        S.fact(dl, "Unit / place", wo.unit_label); S.fact(dl, "Type", CAT[wo.category]); S.fact(dl, "Assigned to", wo.assignee_name || "Not assigned");
        S.fact(dl, "Scheduled", S.when(wo.scheduled_for)); S.fact(dl, "Started", S.when(wo.started_at)); S.fact(dl, "Completed", S.when(wo.completed_at));
        S.fact(dl, "Labor", S.money(wo.labor_cost)); S.fact(dl, "Parts", S.money(wo.parts_cost)); S.fact(dl, "Total cost", S.money(wo.total_cost));
        S.fact(dl, "Bill to tenant", wo.bill_to_tenant ? "Yes" : "No"); S.fact(dl, "Details", wo.description); S.fact(dl, "What was done", wo.completion_notes);
        if (req) {
          S.fact(dl, "Repair request", "#" + req.ticket_no + " (" + req.status + ")"); S.fact(dl, "Tenant", req.reporter_name); S.fact(dl, "Tenant phone", req.phone);
          S.fact(dl, "May we enter?", req.permission_to_enter === "yes" ? "Yes, if no one is home" : "Call first"); S.fact(dl, "Pets in unit", req.pets_in_unit ? "Yes" : "No");
        }
        c.appendChild(dl); d.appendChild(c);
        // notes
        var nc = el("div", "card"); nc.appendChild(el("h2", null, "Notes"));
        if (st.canWrite) {
          var ta = el("textarea"); ta.id = "d-note"; ta.maxLength = 2000; ta.setAttribute("aria-label", "New note");
          var add = el("button", "btn btn-primary", "Add note"); add.type = "button"; add.id = "d-addnote"; var nm = el("div", "msg");
          add.addEventListener("click", function () { var b = ta.value.trim(); if (!b) return; add.disabled = true; sb.from("staff_notes").insert({ entity: "work_order", entity_id: wo.id, body: b }).then(function (x) { add.disabled = false; if (x.error) { nm.className = "msg err"; nm.textContent = x.error.code === "22023" ? "That looks like an SSN or card number." : "Note not saved."; return; } openDetail(wo.id); }); });
          var f = el("div", "field"); f.appendChild(ta); nc.appendChild(f); nc.appendChild(add); nc.appendChild(nm);
        }
        (r[1].data || []).forEach(function (n) { var b = el("div", "note"); b.appendChild(el("div", "meta", (n.author_name || "Staff") + "  ·  " + S.when(n.created_at))); b.appendChild(el("p", null, n.body)); nc.appendChild(b); });
        if (!(r[1].data || []).length) nc.appendChild(el("p", "hint", "No notes yet."));
        d.appendChild(nc);
        var hc = el("div", "card"); hc.appendChild(el("h2", null, "History")); var ul = el("ul", "history");
        (r[2].data || []).forEach(function (a) { ul.appendChild(el("li", null, S.when(a.at) + "  ·  " + (a.action === "status_changed" ? "Status: " + slabel(a.detail.from) + " to " + slabel(a.detail.to) : a.action === "created" ? "Created" : "Note added"))); });
        hc.appendChild(ul); d.appendChild(hc);
      });
    });
  }

  function route() {
    var h = location.hash.replace(/^#/, "");
    if (h.indexOf("wo=") === 0) return openDetail(h.slice(3));
    if (h.indexOf("new=") === 0) {
      if (!st.canWrite) { location.hash = ""; return; }
      return sb.from("maintenance_requests").select("id,ticket_no,property_id,unit_id,unit,category,urgency,description,reporter_name").eq("id", h.slice(4)).maybeSingle().then(function (r) { openForm(null, r.data); });
    }
    if (h === "new") return st.canWrite ? openForm(null, null) : (location.hash = "");
    $("detailview").hidden = true; $("listview").hidden = false; render();
  }

  S.gate(["admin", "manager", "maintenance", "finance"]).then(function (me) {
    if (!me) return;
    st.me = me; st.canWrite = ["admin", "manager", "maintenance"].indexOf(me.role) >= 0;
    $("newwo").hidden = !st.canWrite;
    $("newwo").addEventListener("click", function () { location.hash = "new"; });
    $("back").addEventListener("click", function () { location.hash = ""; });
    $("refresh").addEventListener("click", load);
    ["q", "fstatus", "fwho", "fprop"].forEach(function (i) { $(i).addEventListener(i === "q" ? "input" : "change", render); });
    window.addEventListener("hashchange", route);
    loadRefs().then(load).then(route);
  });
})();
