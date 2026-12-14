// Staff maintenance log + equipment register (one page, two tabs: #log list and #equipment).
// Reads/writes maintenance_log / equipment_register / log_attachments (maintenance_log_id) and the private log-files bucket
// through RLS (admin/manager/maintenance write, finance read, admin delete). All text goes on the page with textContent only.
// COSTS ARE OWNER-ONLY: dollar fields live in maintenance_costs / equipment_private and invoice files under maint/ in log-files.
// RLS lets only Brian's own login (public.is_owner()) read them; for everyone else those queries return nothing.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var STATUS = [["open", "Open"], ["scheduled", "Scheduled"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["considering", "Considering"], ["done", "Done"], ["cancelled", "Cancelled"], ["info", "Record only"]];
  var CAT = [["hvac", "HVAC / air conditioning"], ["water_heater", "Water heaters"], ["appliance", "Appliances"], ["plumbing", "Plumbing"], ["electrical", "Electrical"], ["roof_gutters", "Roofs, gutters, siding"], ["fire_sprinkler", "Fire sprinklers, alarms, extinguishers"], ["pest", "Pest and termite"], ["doors_locks_windows", "Doors, locks, windows"], ["interior", "Interior (walls, paint, floors)"], ["exterior", "Exterior"], ["amenities", "Gym and amenities"], ["general", "General handyman"], ["other", "Other"]];
  var ETYPE = [["repair", "Repair"], ["replacement", "Replacement"], ["install", "New install"], ["inspection", "Inspection or test"], ["service", "Service contract or visit"], ["parts", "Parts purchase"], ["quote", "Quote or proposal (not a cost)"], ["warranty", "Warranty (no charge)"], ["other", "Other"]];
  var EQTYPE = [["condenser", "Condenser (outdoor unit)"], ["air_handler", "Air handler"], ["evaporator_coil", "Evaporator coil"], ["furnace", "Furnace"], ["package_unit", "Package unit"], ["heat_kit", "Heat kit"], ["thermostat", "Thermostat"], ["water_heater", "Water heater"], ["refrigerator", "Refrigerator"], ["range", "Range / stove"], ["dishwasher", "Dishwasher"], ["washer", "Washer"], ["dryer", "Dryer"], ["disposal", "Disposal"], ["microwave", "Microwave"], ["fire_extinguisher", "Fire extinguisher"], ["fire_alarm_panel", "Fire alarm panel"], ["sprinkler_riser", "Sprinkler riser"], ["backflow", "Backflow preventer"], ["fitness_equipment", "Fitness equipment"], ["other", "Other"]];
  var EQSTATUS = [["in_service", "In service"], ["replaced", "Replaced"], ["removed", "Removed"], ["unknown", "Unknown"]];
  var MAXFILE = 25 * 1024 * 1024, OKTYPE = ["application/pdf", "image/jpeg", "image/png", "image/webp"], PAGE = 150;
  var LCOLS = "id,property_id,building,unit_label,category,entry_type,entry_date,title,description,vendor_id,invoice_no,status,work_order_id,source,updated_at";
  var ECOLS = "id,property_id,building,unit_label,equipment_type,make,model,serial,details,installed_on,removed_on,status,vendor_id,maintenance_log_id,source,updated_at";
  var LFIELDS = [
    { k: "property_id", l: "Property", t: "property" },
    { k: "building", l: "Building", t: "text", max: 200, hint: "e.g. 412 Joseph St, Building 6, whole property" },
    { k: "unit_label", l: "Unit", t: "text", max: 200, hint: "e.g. 412-08, 723, 1021. Leave blank for building-wide work." },
    { k: "category", l: "Category", t: "select", o: CAT },
    { k: "entry_type", l: "Type", t: "select", o: ETYPE },
    { k: "entry_date", l: "Date", t: "date" },
    { k: "title", l: "What was done", t: "text", max: 200, req: true },
    { k: "description", l: "Details", t: "textarea", max: 6000 },
    { k: "vendor_id", l: "Vendor", t: "vendor" },
    { k: "invoice_no", l: "Invoice number", t: "text", max: 200 },
    { k: "status", l: "Status", t: "select", o: STATUS },
    { k: "work_order_id", l: "Related work order", t: "wo" },
    { k: "source", l: "Source of this record", t: "text", max: 500 }
  ];
  // Owner-only extras (stored in maintenance_costs; never shown to staff)
  var OFIELDS = [
    { k: "cost", l: "Cost (invoice amount only)", t: "money", hint: "Owner only. Leave blank if there is no invoice. Quote amounts go in the next box, not here." },
    { k: "cost_basis", l: "Where the cost comes from", t: "text", max: 300, hint: "Owner only. e.g. invoice, QuickBooks bill, quote amount" }
  ];
  var EFIELDS = [
    { k: "property_id", l: "Property", t: "property" },
    { k: "building", l: "Building", t: "text", max: 200 },
    { k: "unit_label", l: "Unit or location", t: "text", max: 200, hint: "e.g. 418-11, 620, Fitness center" },
    { k: "equipment_type", l: "Equipment", t: "select", o: EQTYPE },
    { k: "make", l: "Make", t: "text", max: 100 },
    { k: "model", l: "Model", t: "text", max: 120 },
    { k: "serial", l: "Serial", t: "text", max: 120 },
    { k: "installed_on", l: "Installed or replaced on", t: "date" },
    { k: "removed_on", l: "Removed or replaced later on", t: "date" },
    { k: "status", l: "Status", t: "select", o: EQSTATUS },
    { k: "details", l: "Details", t: "textarea", max: 2000, hint: "Size, refrigerant, SEER, warranty, what it replaced" },
    { k: "vendor_id", l: "Installed by", t: "vendor" },
    { k: "source", l: "Source of this record", t: "text", max: 500 }
  ];
  var st = { me: null, owner: false, costs: {}, ownerWrite: false, rows: [], eq: [], props: [], vendors: [], wos: [], counts: {}, canWrite: false, isAdmin: false, shown: PAGE, eshown: PAGE, tab: "log" };
  function costOf(x) { var c = st.costs[x.id]; return c && c.cost != null ? Number(c.cost) : null; }

  function lab(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return v || ""; }
  function propName(id) { var p = st.props.filter(function (x) { return x.id === id; })[0]; return p ? p.name : ""; }
  function vendorName(id) { var v = st.vendors.filter(function (x) { return x.id === id; })[0]; return v ? v.name : ""; }
  function woOf(id) { return st.wos.filter(function (x) { return x.id === id; })[0]; }
  function go(h) { if (location.hash.replace(/^#/, "") === h) route(); else location.hash = h; }
  function badge(cls, t) { return el("span", "badge " + cls, t); }
  function isOpen(s) { return s === "open" || s === "scheduled" || s === "in_progress" || s === "on_hold"; }
  function counted(x) { return costOf(x) != null && x.entry_type !== "quote" && x.status !== "cancelled"; }

  function pageAll(table, cols) { return pageAllBy(table, cols, "id"); }
  function pageAllBy(table, cols, key) {
    var out = [];
    function step(from) {
      return sb.from(table).select(cols).order(key).range(from, from + 999).then(function (r) {
        if (r.error) throw r.error;
        out = out.concat(r.data || []);
        return (r.data || []).length === 1000 && from < 20000 ? step(from + 1000) : out;
      });
    }
    return step(0);
  }
  function loadRefs() {
    return Promise.all([
      sb.from("properties").select("id,name,code").order("sort_order"),
      sb.from("vendors").select("id,name,trade,active").order("name"),
      sb.from("work_orders").select("id,wo_no,title").order("wo_no", { ascending: false }).limit(2000)
    ]).then(function (r) {
      st.props = r[0].data || []; st.vendors = r[1].data || []; st.wos = r[2].data || [];
      ["fprop", "efprop"].forEach(function (i) { var f = $(i); st.props.forEach(function (p) { S.option(f, p.id, p.name); }); });
      CAT.forEach(function (o) { S.option($("fcat"), o[0], o[1]); });
      ETYPE.forEach(function (o) { S.option($("ftype"), o[0], o[1]); });
      EQTYPE.forEach(function (o) { S.option($("eftype"), o[0], o[1]); });
      EQSTATUS.forEach(function (o) { S.option($("efstatus"), o[0], o[1]); });
    });
  }
  function load() {
    $("listmsg").textContent = "Loading..."; $("elistmsg").textContent = "Loading...";
    return Promise.all([
      pageAll("maintenance_log", LCOLS), pageAll("equipment_register", ECOLS),
      st.owner ? sb.from("log_attachments").select("maintenance_log_id").not("maintenance_log_id", "is", null).limit(10000) : Promise.resolve({ data: [] }),
      st.owner ? pageAllBy("maintenance_costs", "maintenance_log_id,cost", "maintenance_log_id") : Promise.resolve([])
    ]).then(function (r) {
      st.rows = r[0]; st.eq = r[1]; st.counts = {}; st.costs = {};
      (r[2].data || []).forEach(function (a) { st.counts[a.maintenance_log_id] = (st.counts[a.maintenance_log_id] || 0) + 1; });
      (r[3] || []).forEach(function (c) { st.costs[c.maintenance_log_id] = c; });
      var years = {}; st.rows.forEach(function (x) { if (x.entry_date) years[x.entry_date.slice(0, 4)] = 1; });
      var fy = $("fyear"), keep = fy.value; fy.textContent = ""; S.option(fy, "", "All");
      Object.keys(years).sort().reverse().forEach(function (y) { S.option(fy, y, y); }); fy.value = keep;
      if (st.tab === "sum") renderSummary(); else { render(); renderEq(); }
    }).catch(function () { $("listmsg").textContent = "Could not load. Try Refresh, or sign in again."; });
  }
  function hay(parts) { return parts.join(" ").toLowerCase(); }
  function matchQ(q, h) { return !q || !q.split(/\s+/).some(function (t) { return h.indexOf(t) < 0; }); }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fstatus").value, p = $("fprop").value, c = $("fcat").value, t = $("ftype").value, y = $("fyear").value;
    return st.rows.filter(function (x) {
      if (f === "attention" && !isOpen(x.status)) return false;
      if (f !== "all" && f !== "attention" && x.status !== f) return false;
      if (p && x.property_id !== p) return false;
      if (c && x.category !== c) return false;
      if (t && x.entry_type !== t) return false;
      if (y && (x.entry_date || "").slice(0, 4) !== y) return false;
      return matchQ(q, hay([x.title, x.building, x.unit_label, x.unit_label ? "unit:" + x.unit_label : "", vendorName(x.vendor_id), x.description, x.invoice_no, x.source, propName(x.property_id), lab(CAT, x.category), lab(ETYPE, x.entry_type)]));
    }).sort(function (a, b) { return (b.entry_date || "0").localeCompare(a.entry_date || "0"); });
  }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function render() {
    var rows = filtered(), ul = $("list"); ul.textContent = "";
    var k = $("kpis"); k.textContent = "";
    var units = {}; rows.forEach(function (x) { if (x.unit_label) units[x.unit_label] = 1; });
    k.appendChild(kpi("Entries shown", String(rows.length)));
    if (st.owner) k.appendChild(kpi("Invoice cost shown", S.money(rows.filter(counted).reduce(function (a, x) { return a + costOf(x); }, 0))));
    k.appendChild(kpi("Units with entries", String(Object.keys(units).length)));
    k.appendChild(kpi("Open or in progress", String(rows.filter(function (x) { return isOpen(x.status); }).length)));
    $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " entry" : " entries") + ", newest first. " + (st.owner ? "Invoice cost leaves out quotes and blank amounts. " : "") + "Search a unit like 412-08 to see its history." : "Nothing here.";
    rows.slice(0, st.shown).forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button";
      var top = el("div", "top");
      top.appendChild(el("span", "name", (x.entry_date ? S.day(x.entry_date) + "  ·  " : "") + (x.unit_label ? x.unit_label + "  ·  " : "") + x.title));
      var right = el("span"); if (x.entry_type === "quote") right.appendChild(badge("considering", "Quote")); else right.appendChild(badge(x.status, lab(STATUS, x.status))); top.appendChild(right); b.appendChild(top);
      b.appendChild(el("div", "sub", [propName(x.property_id), x.building, lab(CAT, x.category), lab(ETYPE, x.entry_type), vendorName(x.vendor_id), st.owner && costOf(x) != null ? S.money(costOf(x)) : "", x.invoice_no ? "Inv " + x.invoice_no : "", st.counts[x.id] ? st.counts[x.id] + (st.counts[x.id] === 1 ? " file" : " files") : ""].filter(Boolean).join("  ·  ")));
      b.addEventListener("click", function () { location.hash = "e=" + x.id; });
      li.appendChild(b); ul.appendChild(li);
    });
    var more = $("more"); more.hidden = rows.length <= st.shown; more.textContent = "Show more (" + (rows.length - st.shown) + " more)";
  }
  function efiltered() {
    var q = $("eq").value.trim().toLowerCase(), p = $("efprop").value, t = $("eftype").value, s = $("efstatus").value;
    return st.eq.filter(function (x) {
      if (p && x.property_id !== p) return false;
      if (t && x.equipment_type !== t) return false;
      if (s && x.status !== s) return false;
      return matchQ(q, hay([x.unit_label, x.building, x.make, x.model, x.serial, x.details, lab(EQTYPE, x.equipment_type), vendorName(x.vendor_id), propName(x.property_id)]));
    }).sort(function (a, b) { return (b.installed_on || "0").localeCompare(a.installed_on || "0"); });
  }
  function renderEq() {
    var rows = efiltered(), ul = $("elist"); ul.textContent = "";
    var k = $("ekpis"); k.textContent = "";
    k.appendChild(kpi("Equipment shown", String(rows.length)));
    k.appendChild(kpi("In service", String(rows.filter(function (x) { return x.status === "in_service"; }).length)));
    k.appendChild(kpi("With serial number", String(rows.filter(function (x) { return x.serial; }).length)));
    $("elistmsg").textContent = rows.length ? "Newest install first. Only equipment named on an invoice is listed; most units have no record yet." : "Nothing here.";
    rows.slice(0, st.eshown).forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button";
      var top = el("div", "top");
      top.appendChild(el("span", "name", (x.unit_label ? x.unit_label + "  ·  " : "") + lab(EQTYPE, x.equipment_type) + (x.make ? "  ·  " + x.make : "") + (x.model ? " " + x.model : "")));
      var right = el("span"); right.appendChild(badge(x.status === "in_service" ? "done" : "cancelled", lab(EQSTATUS, x.status))); top.appendChild(right); b.appendChild(top);
      b.appendChild(el("div", "sub", [propName(x.property_id), x.installed_on ? "Installed " + S.day(x.installed_on) : "Install date not documented", x.serial ? "S/N " + x.serial : "", x.removed_on ? "Replaced " + S.day(x.removed_on) : "", vendorName(x.vendor_id)].filter(Boolean).join("  ·  ")));
      b.addEventListener("click", function () { location.hash = "q=" + x.id; });
      li.appendChild(b); ul.appendChild(li);
    });
    var more = $("emore"); more.hidden = rows.length <= st.eshown; more.textContent = "Show more (" + (rows.length - st.eshown) + " more)";
  }

  // ---------- forms ----------
  function mk(f, v) {
    var i, val = v[f.k];
    if (f.t === "textarea") { i = el("textarea"); i.maxLength = f.max || 4000; i.value = val || ""; }
    else if (f.t === "select") { i = el("select"); f.o.forEach(function (o) { S.option(i, o[0], o[1]); }); i.value = val != null ? val : f.o[0][0]; }
    else if (f.t === "property") { i = el("select"); st.props.forEach(function (p) { S.option(i, p.id, p.name); }); i.value = val || (st.props[0] && st.props[0].id) || ""; }
    else if (f.t === "vendor") { i = el("select"); S.option(i, "", "(none)"); st.vendors.filter(function (x) { return x.active || x.id === val; }).forEach(function (x) { S.option(i, x.id, x.name + (x.trade ? " (" + x.trade + ")" : "")); }); i.value = val || ""; }
    else if (f.t === "wo") { i = el("select"); S.option(i, "", "(none)"); st.wos.forEach(function (x) { S.option(i, x.id, "WO-" + x.wo_no + "  " + String(x.title).slice(0, 70)); }); i.value = val || ""; }
    else { i = el("input"); i.type = f.t === "date" ? "date" : f.t === "money" ? "number" : "text"; if (f.t === "money") { i.min = "0"; i.step = "0.01"; } if (f.max) i.maxLength = f.max; i.value = val == null ? "" : val; }
    i.id = "f-" + f.k; if (f.req) i.required = true;
    var w = el("div", "field"), l = el("label", null, f.l); l.htmlFor = i.id; w.appendChild(l); w.appendChild(i); if (f.hint) w.appendChild(el("span", "hint", f.hint));
    return { wrap: w, input: i };
  }
  function openForm(kind, row) {
    if (kind === "log" && st.ownerWrite && row && !row._costs) {
      return sb.from("maintenance_costs").select("cost,cost_basis").eq("maintenance_log_id", row.id).maybeSingle().then(function (r) {
        var c = r.data || {}; row._costs = true; row.cost = c.cost; row.cost_basis = c.cost_basis; openForm(kind, row);
      });
    }
    var table = kind === "eq" ? "equipment_register" : "maintenance_log", fields = kind === "eq" ? EFIELDS : (st.ownerWrite ? LFIELDS.concat(OFIELDS) : LFIELDS), hk = kind === "eq" ? "q=" : "e=";
    showDetail();
    var d = $("detail"); d.textContent = ""; var v = row || { status: kind === "eq" ? "in_service" : "done", property_id: (st.props[0] && st.props[0].id) };
    d.appendChild(el("h1", null, row ? (kind === "eq" ? "Edit equipment" : "Edit entry") : (kind === "eq" ? "Add equipment" : "New maintenance entry")));
    var card = el("div", "card"), ins = {};
    fields.forEach(function (f) { var m = mk(f, v); ins[f.k] = m.input; card.appendChild(m.wrap); });
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    var save = el("button", "btn btn-primary", row ? "Save changes" : "Add"); save.type = "button"; save.id = "f-save";
    var cancel = el("button", "btn btn-ghost", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", function () { go(row ? hk + row.id : (kind === "eq" ? "equipment" : "")); });
    save.addEventListener("click", function () {
      var out = {}, bad = "";
      fields.forEach(function (f) {
        var x = ins[f.k].value, t = f.t;
        if (f.req && !String(x).trim()) bad = f.l + " is needed.";
        if (t === "money") out[f.k] = x === "" ? null : Number(x);
        else if (t === "date" || t === "vendor" || t === "wo") out[f.k] = x === "" ? null : x;
        else if (t === "select" || t === "property") out[f.k] = x;
        else out[f.k] = String(x).trim() === "" && !f.req ? null : String(x).trim();
      });
      if (kind === "log" && st.ownerWrite && out.entry_type === "quote" && out.cost != null) bad = "Quotes are not costs. Leave Cost blank and put the quote amount in 'Where the cost comes from'.";
      if (bad) { msg.className = "msg err"; msg.textContent = bad; return; }
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      var priv = null;
      if (kind === "log" && st.ownerWrite) { priv = { cost: out.cost, cost_basis: out.cost_basis }; delete out.cost; delete out.cost_basis; }
      var p = row ? sb.from(table).update(out).eq("id", row.id).select("id") : sb.from(table).insert(out).select("id");
      p.then(function (r) {
        if (r.error || !r.data || !r.data.length) { save.disabled = false; msg.className = "msg err"; msg.textContent = r.error && r.error.code === "22023" ? (/Dollar/.test(r.error.message || "") ? "Dollar amounts are not allowed in these fields." : "That looks like an SSN or card number. Remove it.") : "Not saved. You may not have permission."; return; }
        var id = r.data[0].id;
        var after = priv && (priv.cost != null || priv.cost_basis != null || row) ? sb.from("maintenance_costs").upsert({ maintenance_log_id: id, cost: priv.cost, cost_basis: priv.cost_basis }).select("maintenance_log_id") : Promise.resolve({});
        after.then(function (c) {
          save.disabled = false;
          if (c && c.error) { msg.className = "msg err"; msg.textContent = "Saved, but the cost was not saved."; return; }
          load().then(function () { go(hk + id); });
        });
      });
    });
    card.appendChild(msg); card.appendChild(save); card.appendChild(document.createTextNode(" ")); card.appendChild(cancel);
    d.appendChild(card); window.scrollTo(0, 0);
  }

  // ---------- attachments ----------
  function safeName(n) { return String(n).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file"; }
  function renderFiles(card, entry) {
    var holder = el("div"); card.appendChild(holder);
    if (!st.owner) { holder.appendChild(el("p", "hint", "Invoice and bill files are kept private by the owner.")); return; }
    if (!st.ownerWrite) {
      holder.appendChild(el("p", "hint", "Loading files..."));
      sb.from("log_attachments").select("id,file_name,size_bytes,created_at").eq("maintenance_log_id", entry.id).order("created_at").then(function (r) {
        holder.textContent = "";
        var list = r.data || [];
        if (!list.length) holder.appendChild(el("p", "hint", "No invoice or photo attached."));
        var ul = el("ul", "history");
        list.forEach(function (a) { var li = el("li", null, a.file_name + (a.size_bytes ? "  " + Math.max(1, Math.round(a.size_bytes / 1024)) + " KB" : "")); ul.appendChild(li); });
        holder.appendChild(ul);
        holder.appendChild(el("p", "hint", "View only. Invoice files can be opened or downloaded only by the owner."));
      });
      return;
    }
    holder.appendChild(el("p", "hint", "Loading files..."));
    sb.from("log_attachments").select("id,storage_path,file_name,content_type,size_bytes,kind,created_at").eq("maintenance_log_id", entry.id).order("created_at").then(function (r) {
      holder.textContent = "";
      var list = r.data || [];
      if (!list.length) holder.appendChild(el("p", "hint", "No invoice or photo attached."));
      var ul = el("ul", "history");
      list.forEach(function (a) {
        var li = el("li"), link = el("a", null, a.file_name); link.rel = "noopener"; link.target = "_blank"; link.href = "#";
        sb.storage.from("log-files").createSignedUrl(a.storage_path, 3600).then(function (u) {
          if (u.data && u.data.signedUrl) {
            link.href = u.data.signedUrl;
            if (a.kind === "photo") { var img = el("img"); img.src = u.data.signedUrl; img.alt = a.file_name; img.style.maxWidth = "min(100%, 360px)"; img.style.display = "block"; img.style.marginTop = "6px"; img.style.borderRadius = "8px"; li.appendChild(img); }
          }
        });
        li.appendChild(link); li.appendChild(document.createTextNode("  " + (a.size_bytes ? Math.max(1, Math.round(a.size_bytes / 1024)) + " KB" : "")));
        if (st.canWrite) {
          var rm = el("button", "small-btn", "Remove"); rm.type = "button";
          rm.addEventListener("click", function () {
            if (!window.confirm("Remove " + a.file_name + "?")) return;
            sb.storage.from("log-files").remove([a.storage_path]).then(function () { return sb.from("log_attachments").delete().eq("id", a.id); }).then(function () { openDetail(entry.id); load(); });
          });
          li.appendChild(document.createTextNode(" ")); li.appendChild(rm);
        }
        ul.appendChild(li);
      });
      holder.appendChild(ul);
      if (st.canWrite) {
        var f = el("div", "field"), inp = el("input"); inp.type = "file"; inp.id = "d-file"; inp.accept = "image/jpeg,image/png,image/webp,application/pdf"; inp.multiple = true; inp.setAttribute("aria-label", "Add invoices or photos");
        var m = el("div", "msg"); m.setAttribute("aria-live", "polite");
        f.appendChild(inp); f.appendChild(el("span", "hint", "JPG, PNG, WebP or PDF, up to 25 MB each. Do not upload files with Social Security, bank or card numbers."));
        holder.appendChild(f); holder.appendChild(m);
        inp.addEventListener("change", function () {
          var files = [].slice.call(inp.files || []); if (!files.length) return;
          var bad = files.filter(function (x) { return OKTYPE.indexOf(x.type) < 0 || x.size > MAXFILE; });
          if (bad.length) { m.className = "msg err"; m.textContent = "Not allowed: " + bad.map(function (x) { return x.name; }).join(", ") + ". Use JPG, PNG, WebP or PDF under 25 MB."; inp.value = ""; return; }
          m.className = "msg"; m.textContent = "Uploading...";
          var chain = Promise.resolve(), fails = 0;
          files.forEach(function (file) {
            chain = chain.then(function () {
              var path = "maint/" + entry.id + "/" + Date.now() + "-" + safeName(file.name);
              return sb.storage.from("log-files").upload(path, file, { contentType: file.type, upsert: false }).then(function (u) {
                if (u.error) { fails++; return; }
                var row = { maintenance_log_id: entry.id, storage_path: path, file_name: file.name.slice(0, 200), content_type: file.type, size_bytes: file.size, kind: file.type.indexOf("image/") === 0 ? "photo" : "document" };
                return sb.from("log_attachments").insert(row).then(function (x) { if (x.error) { fails++; sb.storage.from("log-files").remove([path]); } });
              });
            });
          });
          chain.then(function () { if (fails) { m.className = "msg err"; m.textContent = fails + " file(s) did not upload."; } else openDetail(entry.id); load(); });
        });
      }
    });
  }

  // ---------- detail ----------
  function showDetail() { $("listview").hidden = true; $("eqview").hidden = true; $("sumview").hidden = true; $("tabs").hidden = true; $("detailview").hidden = false; }
  function adminBar(d, table, x, kind, statuses) {
    var bar = el("div", "statusbox card");
    var sel = el("select"); statuses.forEach(function (s) { S.option(sel, s[0], s[1]); }); sel.value = x.status; sel.id = "d-status"; sel.setAttribute("aria-label", "Status");
    var sv = el("button", "btn btn-primary", "Save status"); sv.type = "button"; sv.id = "d-save";
    var ed = el("button", "btn btn-ghost", "Edit everything"); ed.type = "button"; ed.id = "d-edit";
    var m = el("div", "msg");
    sv.addEventListener("click", function () { sv.disabled = true; sb.from(table).update({ status: sel.value }).eq("id", x.id).select("id").then(function (q) { sv.disabled = false; if (q.error || !q.data.length) { m.className = "msg err"; m.textContent = "Not saved."; return; } load(); route(); }); });
    ed.addEventListener("click", function () { openForm(kind, x); });
    bar.appendChild(sel); bar.appendChild(sv); bar.appendChild(ed);
    if (st.isAdmin) {
      var del = el("button", "btn btn-ghost", "Delete"); del.type = "button"; del.id = "d-delete";
      del.addEventListener("click", function () {
        if (!window.confirm("Delete this record" + (kind === "log" ? " and its files" : "") + "? This cannot be undone.")) return;
        var pre = kind === "log" ? sb.from("log_attachments").select("storage_path").eq("maintenance_log_id", x.id).then(function (a) {
          var paths = (a.data || []).map(function (z) { return z.storage_path; });
          return paths.length ? sb.storage.from("log-files").remove(paths) : null;
        }) : Promise.resolve();
        pre.then(function () { return sb.from(table).delete().eq("id", x.id).select("id"); })
          .then(function (q) { if (q && q.error) { m.className = "msg err"; m.textContent = "Not deleted."; return; } load().then(function () { go(kind === "eq" ? "equipment" : ""); }); });
      });
      bar.appendChild(del);
    }
    bar.appendChild(m); d.appendChild(bar);
  }
  function unitLink(dl, x) {
    if (!x.unit_label) return;
    dl.appendChild(el("dt", null, "Unit history")); var dd = el("dd"), a = el("button", "small-btn", "Show everything for " + x.unit_label); a.type = "button";
    a.addEventListener("click", function () { $("q").value = "unit:" + x.unit_label; $("fprop").value = ""; $("fcat").value = ""; $("ftype").value = ""; $("fyear").value = ""; $("fstatus").value = "all"; go(""); });
    dd.appendChild(a); dl.appendChild(dd);
  }
  function openDetail(id) {
    showDetail();
    var d = $("detail"); d.textContent = ""; d.appendChild(el("p", "hint", "Loading..."));
    sb.from("maintenance_log").select("*").eq("id", id).maybeSingle().then(function (r) {
      var x = r.data; d.textContent = "";
      if (!x) { d.appendChild(el("div", "err", "Could not open this entry.")); return; }
      d.appendChild(el("h1", null, x.title));
      var line = el("p", "lead"); line.appendChild(x.entry_type === "quote" ? badge("considering", "Quote, not a cost") : badge(x.status, lab(STATUS, x.status))); line.appendChild(document.createTextNode("  " + [propName(x.property_id), x.building, x.unit_label ? "Unit " + x.unit_label : ""].filter(Boolean).join("  ·  "))); d.appendChild(line);
      if (st.canWrite) adminBar(d, "maintenance_log", x, "log", STATUS);
      var c = el("div", "card"), dl = el("dl", "facts");
      S.fact(dl, "Property", propName(x.property_id));
      LFIELDS.forEach(function (f) {
        if (["property_id", "status", "vendor_id", "work_order_id", "title"].indexOf(f.k) >= 0) return;
        var v = x[f.k]; if (f.t === "date") v = S.day(v); else if (f.t === "select") v = lab(f.o, v);
        S.fact(dl, f.l, v);
      });
      S.fact(dl, "Vendor", vendorName(x.vendor_id));
      var ownerBox = null;
      if (st.owner) { ownerBox = el("div", "card"); ownerBox.appendChild(el("h2", null, "Owner only: cost and original text")); }
      var wo = x.work_order_id ? woOf(x.work_order_id) : null;
      if (wo) { dl.appendChild(el("dt", null, "Related work order")); var dd = el("dd"), a = el("a", null, "WO-" + wo.wo_no + "  " + wo.title); a.href = "../work-orders/#wo=" + wo.id; dd.appendChild(a); dl.appendChild(dd); }
      unitLink(dl, x);
      S.fact(dl, "Last updated", S.when(x.updated_at));
      c.appendChild(dl); d.appendChild(c);
      if (ownerBox) {
        d.appendChild(ownerBox);
        sb.from("maintenance_costs").select("cost,cost_basis,full_title,full_description,full_source").eq("maintenance_log_id", x.id).maybeSingle().then(function (q) {
          var o = q.data || {}, odl = el("dl", "facts");
          S.fact(odl, "Cost", o.cost != null ? S.money(o.cost) : "Not documented");
          S.fact(odl, "Where the cost comes from", o.cost_basis); S.fact(odl, "Original title", o.full_title); S.fact(odl, "Original details", o.full_description); S.fact(odl, "Original source", o.full_source);
          ownerBox.appendChild(odl);
        });
      }
      var eqs = st.eq.filter(function (e) { return e.maintenance_log_id === x.id; });
      if (eqs.length) {
        var ec = el("div", "card"); ec.appendChild(el("h2", null, "Equipment on this invoice")); var ul = el("ul", "history");
        eqs.forEach(function (e) { var li = el("li"), a2 = el("a", null, lab(EQTYPE, e.equipment_type) + "  " + [e.make, e.model, e.serial ? "S/N " + e.serial : ""].filter(Boolean).join(" ")); a2.href = "#q=" + e.id; li.appendChild(a2); ul.appendChild(li); });
        ec.appendChild(ul); d.appendChild(ec);
      }
      var fc = el("div", "card"); fc.appendChild(el("h2", null, "Invoice and files")); d.appendChild(fc); renderFiles(fc, x);
      window.scrollTo(0, 0);
    });
  }
  function openEq(id) {
    showDetail();
    var d = $("detail"); d.textContent = ""; d.appendChild(el("p", "hint", "Loading..."));
    sb.from("equipment_register").select("*").eq("id", id).maybeSingle().then(function (r) {
      var x = r.data; d.textContent = "";
      if (!x) { d.appendChild(el("div", "err", "Could not open this record.")); return; }
      d.appendChild(el("h1", null, (x.unit_label ? x.unit_label + "  ·  " : "") + lab(EQTYPE, x.equipment_type)));
      var line = el("p", "lead"); line.appendChild(badge(x.status === "in_service" ? "done" : "cancelled", lab(EQSTATUS, x.status))); line.appendChild(document.createTextNode("  " + [propName(x.property_id), x.building].filter(Boolean).join("  ·  "))); d.appendChild(line);
      if (st.canWrite) adminBar(d, "equipment_register", x, "eq", EQSTATUS);
      var c = el("div", "card"), dl = el("dl", "facts");
      S.fact(dl, "Property", propName(x.property_id));
      EFIELDS.forEach(function (f) {
        if (["property_id", "status", "vendor_id"].indexOf(f.k) >= 0) return;
        var v = x[f.k]; if (f.t === "date") v = S.day(v); else if (f.t === "select") v = lab(f.o, v);
        S.fact(dl, f.l, v);
      });
      S.fact(dl, "Installed by", vendorName(x.vendor_id));
      if (x.maintenance_log_id) { dl.appendChild(el("dt", null, "Invoice entry")); var dd = el("dd"), a = el("a", null, "Open the maintenance log entry"); a.href = "#e=" + x.maintenance_log_id; dd.appendChild(a); dl.appendChild(dd); }
      unitLink(dl, x);
      S.fact(dl, "Last updated", S.when(x.updated_at));
      c.appendChild(dl); d.appendChild(c); window.scrollTo(0, 0);
    });
  }

  function sumTable(title, keyFn, labelFn, sortFn) {
    var g = {}, tot = 0, n = 0;
    st.rows.forEach(function (x) {
      var k = keyFn(x) || "(not set)"; g[k] = g[k] || { n: 0, c: 0, q: 0 }; g[k].n++;
      if (x.entry_type === "quote") g[k].q++; else if (counted(x)) { g[k].c += costOf(x); tot += costOf(x); }
      n++;
    });
    var card = el("div", "card"); card.appendChild(el("h2", null, title));
    var t = el("table", "rr"), hd = el("tr");
    ["", "Entries", "Quotes (not costs)", "Documented cost"].forEach(function (h) { hd.appendChild(el("th", null, h)); }); t.appendChild(hd);
    Object.keys(g).sort(sortFn || function (a, b) { return g[b].c - g[a].c; }).forEach(function (k) {
      var tr = el("tr"); tr.appendChild(el("td", null, labelFn ? labelFn(k) : k)); tr.appendChild(el("td", null, String(g[k].n))); tr.appendChild(el("td", null, String(g[k].q))); tr.appendChild(el("td", null, S.money(g[k].c))); t.appendChild(tr);
    });
    var tr2 = el("tr"); tr2.appendChild(el("th", null, "Total")); tr2.appendChild(el("th", null, String(n))); tr2.appendChild(el("th", null, "")); tr2.appendChild(el("th", null, S.money(tot))); t.appendChild(tr2);
    var wrap = el("div", "tablewrap"); wrap.appendChild(t); card.appendChild(wrap); return card;
  }
  function renderSummary() {
    var h = $("sumbody"); h.textContent = "";
    h.appendChild(el("p", "hint", "Owner only. Documented invoice and bill amounts from QuickBooks and vendor invoices. Quotes and entries with no amount add nothing."));
    h.appendChild(sumTable("By category", function (x) { return x.category; }, function (k) { return lab(CAT, k); }));
    h.appendChild(sumTable("By property", function (x) { return propName(x.property_id); }));
    h.appendChild(sumTable("By year", function (x) { return (x.entry_date || "").slice(0, 4); }, null, function (a, b) { return b.localeCompare(a); }));
  }
  function setTab(t) {
    if (t === "sum" && !st.owner) t = "log";
    st.tab = t; $("detailview").hidden = true; $("tabs").hidden = false;
    $("listview").hidden = t !== "log"; $("eqview").hidden = t !== "eq"; $("sumview").hidden = t !== "sum";
    $("tab-log").setAttribute("aria-selected", t === "log" ? "true" : "false"); $("tab-eq").setAttribute("aria-selected", t === "eq" ? "true" : "false");
    $("tab-log").className = "btn " + (t === "log" ? "btn-primary" : "btn-ghost"); $("tab-eq").className = "btn " + (t === "eq" ? "btn-primary" : "btn-ghost"); $("tab-sum").className = "btn " + (t === "sum" ? "btn-primary" : "btn-ghost");
    if (t === "log") render(); else if (t === "eq") renderEq(); else renderSummary();
  }
  function route() {
    var h = location.hash.replace(/^#/, "");
    if (h.indexOf("e=") === 0) return openDetail(h.slice(2));
    if (h.indexOf("q=") === 0) return openEq(h.slice(2));
    if (h === "new") return st.canWrite ? openForm("log", null) : (location.hash = "");
    if (h === "newequipment") return st.canWrite ? openForm("eq", null) : (location.hash = "equipment");
    setTab(h === "equipment" ? "eq" : h === "summary" ? "sum" : "log");
  }

  S.gate(["admin", "manager", "maintenance", "finance"]).then(function (me) {
    if (!me) return;
    return Promise.all([sb.rpc("is_owner"), sb.rpc("can_view_owner")]).then(function (z) { st.ownerWrite = z[0] && z[0].data === true; st.owner = z[1] && z[1].data === true; return me; });
  }).then(function (me) {
    if (!me) return;
    st.me = me;
    $("tab-sum").hidden = !st.owner;
    $("tab-sum").addEventListener("click", function () { go("summary"); }); st.canWrite = ["admin", "manager", "maintenance"].indexOf(me.role) >= 0; st.isAdmin = me.role === "admin";
    $("newentry").hidden = !st.canWrite; $("neweq").hidden = !st.canWrite;
    $("newentry").addEventListener("click", function () { location.hash = "new"; });
    $("neweq").addEventListener("click", function () { location.hash = "newequipment"; });
    $("tab-log").addEventListener("click", function () { go(""); });
    $("tab-eq").addEventListener("click", function () { go("equipment"); });
    $("back").addEventListener("click", function () { history.length > 1 ? history.back() : go(""); });
    $("refresh").addEventListener("click", load); $("erefresh").addEventListener("click", load);
    $("more").addEventListener("click", function () { st.shown += PAGE; render(); });
    $("emore").addEventListener("click", function () { st.eshown += PAGE; renderEq(); });
    ["q", "fstatus", "fprop", "fcat", "ftype", "fyear"].forEach(function (i) { $(i).addEventListener(i === "q" ? "input" : "change", function () { st.shown = PAGE; render(); }); });
    ["eq", "efprop", "eftype", "efstatus"].forEach(function (i) { $(i).addEventListener(i === "eq" ? "input" : "change", function () { st.eshown = PAGE; renderEq(); }); });
    window.addEventListener("hashchange", route);
    loadRefs().then(load).then(route);
  });
})();
