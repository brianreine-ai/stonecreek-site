// Staff plant log and property log (one script, two pages; the page sets data-log="plant" or "property" on <body>).
// Reads/writes plant_log / property_log / log_attachments and the private log-files bucket through RLS
// (admin/manager/maintenance write, finance read, admin delete). All text goes on the page with textContent only.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var KIND = document.body.getAttribute("data-log") === "plant" ? "plant" : "property";
  var STATUS = [["open", "Open"], ["scheduled", "Scheduled"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["considering", "Considering"], ["done", "Done"], ["cancelled", "Cancelled"], ["info", "Record only"]];
  var PLANT_KIND = [["tree", "Tree"], ["shrub", "Shrub"], ["flower_bed", "Flower bed"], ["lawn", "Lawn"], ["other", "Other"]];
  var SERVICE = [["", "(not set)"], ["planting", "Planting"], ["trimming", "Trimming"], ["pruning", "Pruning"], ["treatment", "Treatment or spray"], ["mowing", "Mowing"], ["removal", "Removal"], ["cleanup", "Cleanup"], ["other", "Other"]];
  var CAT = [["sidewalks_paving", "Sidewalks, concrete, paving"], ["fire_safety", "Fire sprinklers and alarms"], ["roof", "Roofs"], ["water_backflow", "Backflow and water"], ["pest", "Pest and termite"], ["gutters_drainage", "Gutters and drainage"], ["fence", "Fences"], ["hvac", "HVAC"], ["amenities", "Gyms and amenities"], ["inspection", "Inspections"], ["other", "Other"]];
  var ETYPE = [["repair", "Repair"], ["inspection", "Inspection"], ["upkeep", "Upkeep"], ["quote", "Quote or proposal"], ["notice", "Notice or letter"], ["planned", "Planned or possible"], ["other", "Other"]];
  var MAXFILE = 25 * 1024 * 1024, OKTYPE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  var CFG = KIND === "plant" ? {
    table: "plant_log", noun: "entry", plural: "entries", attachCol: "plant_log_id", prefix: "plant", hashKey: "e", dateCol: "service_date", dateLabel: "Service date",
    cols: "id,property_id,area,plant_kind,plant_type,quantity,date_planted,service_date,service_type,notes,vendor_id,cost,cost_basis,status,work_order_id,source,created_at,updated_at",
    titleOf: function (x) { return x.plant_type; },
    typeOf: function (x) { return lab(SERVICE, x.service_type); },
    placeOf: function (x) { return x.area; },
    fields: [
      { k: "property_id", l: "Property", t: "property" },
      { k: "area", l: "Location or area", t: "text", max: 200, hint: "e.g. Back property line, around the office" },
      { k: "plant_kind", l: "Kind", t: "select", o: PLANT_KIND },
      { k: "plant_type", l: "Plant or tree type", t: "text", max: 200, req: true, hint: "e.g. Crape myrtles, live oak, boxwood hedge" },
      { k: "quantity", l: "How many", t: "int" },
      { k: "date_planted", l: "Date planted", t: "date" },
      { k: "service_date", l: "Service date", t: "date" },
      { k: "service_type", l: "Service", t: "select", o: SERVICE },
      { k: "notes", l: "Care or service notes", t: "textarea", max: 4000, hint: "Trimming, treatment, removal, what the vendor did" },
      { k: "vendor_id", l: "Vendor", t: "vendor" },
      { k: "cost", l: "Cost", t: "money" },
      { k: "cost_basis", l: "Where the cost comes from", t: "text", max: 300, hint: "e.g. invoice number; say if shared with another property" },
      { k: "status", l: "Status", t: "select", o: STATUS },
      { k: "work_order_id", l: "Related work order", t: "wo" },
      { k: "source", l: "Source of this record", t: "text", max: 500 }
    ],
    filterLabel: "Kind", filterKey: "plant_kind", filterOpts: PLANT_KIND,
    searchHint: "Plant, area, vendor, notes..."
  } : {
    table: "property_log", noun: "entry", plural: "entries", attachCol: "property_log_id", prefix: "property", hashKey: "e", dateCol: "entry_date", dateLabel: "Date",
    cols: "id,property_id,building,category,entry_type,entry_date,title,description,vendor_id,cost,cost_basis,status,work_order_id,source,created_at,updated_at",
    titleOf: function (x) { return x.title; },
    typeOf: function (x) { return lab(ETYPE, x.entry_type); },
    placeOf: function (x) { return x.building; },
    fields: [
      { k: "property_id", l: "Property", t: "property" },
      { k: "building", l: "Building or area", t: "text", max: 200, hint: "e.g. 402 Joseph St, Building 6, parking lots" },
      { k: "category", l: "Category", t: "select", o: CAT },
      { k: "entry_type", l: "Type of entry", t: "select", o: ETYPE },
      { k: "entry_date", l: "Date", t: "date" },
      { k: "title", l: "Title", t: "text", max: 200, req: true },
      { k: "description", l: "Details", t: "textarea", max: 6000 },
      { k: "vendor_id", l: "Vendor", t: "vendor" },
      { k: "cost", l: "Cost", t: "money" },
      { k: "cost_basis", l: "Where the cost comes from", t: "text", max: 300, hint: "Invoice, quote or estimate" },
      { k: "status", l: "Status", t: "select", o: STATUS },
      { k: "work_order_id", l: "Related work order", t: "wo" },
      { k: "source", l: "Source of this record", t: "text", max: 500 }
    ],
    filterLabel: "Category", filterKey: "category", filterOpts: CAT,
    searchHint: "Title, building, vendor, details..."
  };
  var st = { me: null, rows: [], props: [], vendors: [], wos: [], counts: {}, canWrite: false, isAdmin: false };

  function lab(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return v || ""; }
  function propName(id) { var p = st.props.filter(function (x) { return x.id === id; })[0]; return p ? p.name : ""; }
  function vendorName(id) { var v = st.vendors.filter(function (x) { return x.id === id; })[0]; return v ? v.name : ""; }
  function woOf(id) { return st.wos.filter(function (x) { return x.id === id; })[0]; }
  function go(h) { if (location.hash.replace(/^#/, "") === h) route(); else location.hash = h; }
  function badge(cls, t) { return el("span", "badge " + cls, t); }
  function isOpen(s) { return s === "open" || s === "scheduled" || s === "in_progress" || s === "on_hold"; }

  function loadRefs() {
    return Promise.all([
      sb.from("properties").select("id,name,code").order("sort_order"),
      sb.from("vendors").select("id,name,trade,active").eq("active", true).order("name"),
      sb.from("work_orders").select("id,wo_no,title").order("wo_no", { ascending: false }).limit(1000)
    ]).then(function (r) {
      st.props = r[0].data || []; st.vendors = r[1].data || []; st.wos = r[2].data || [];
      var fp = $("fprop"); st.props.forEach(function (p) { S.option(fp, p.id, p.name); });
      var fc = $("fcat"); $("fcatlab").textContent = CFG.filterLabel; CFG.filterOpts.forEach(function (o) { S.option(fc, o[0], o[1]); });
    });
  }
  function load() {
    $("listmsg").textContent = "Loading...";
    return Promise.all([
      sb.from(CFG.table).select(CFG.cols).limit(2000),
      sb.from("log_attachments").select("plant_log_id,property_log_id").limit(5000)
    ]).then(function (r) {
      if (r[0].error) { $("listmsg").textContent = "Could not load. Try Refresh, or sign in again."; return; }
      st.rows = r[0].data || []; st.counts = {};
      (r[1].data || []).forEach(function (a) { var id = a[CFG.attachCol]; if (id) st.counts[id] = (st.counts[id] || 0) + 1; });
      render();
    });
  }
  function sortKey(x) { return x[CFG.dateCol] || "0000-00-00"; }
  function filtered() {
    var q = $("q").value.trim().toLowerCase(), f = $("fstatus").value, p = $("fprop").value, c = $("fcat").value;
    return st.rows.filter(function (x) {
      if (f === "attention" && !isOpen(x.status)) return false;
      if (f !== "all" && f !== "attention" && x.status !== f) return false;
      if (p && x.property_id !== p) return false;
      if (c && x[CFG.filterKey] !== c) return false;
      if (q) {
        var hay = [CFG.titleOf(x), CFG.placeOf(x), vendorName(x.vendor_id), x.notes, x.description, x.source, propName(x.property_id), CFG.typeOf(x)].join(" ").toLowerCase();
        if (q.split(/\s+/).some(function (t) { return hay.indexOf(t) < 0; })) return false;
      }
      return true;
    }).sort(function (a, b) { return sortKey(b).localeCompare(sortKey(a)); });
  }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function render() {
    var rows = filtered(), ul = $("list"); ul.textContent = "";
    var all = st.rows, k = $("kpis"); k.textContent = "";
    k.appendChild(kpi("Entries", String(all.length)));
    k.appendChild(kpi("Open or in progress", String(all.filter(function (x) { return isOpen(x.status); }).length)));
    k.appendChild(kpi("Possible / considering", String(all.filter(function (x) { return x.status === "considering"; }).length)));
    k.appendChild(kpi("Cost of finished work", S.money(all.filter(function (x) { return x.status === "done"; }).reduce(function (a, x) { return a + Number(x.cost || 0); }, 0))));
    $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " entry" : " entries") + ", newest first. Costs mix invoices, quotes and estimates; check each entry. Shared invoices appear on more than one entry only where noted." : "Nothing here.";
    rows.forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button";
      var top = el("div", "top");
      top.appendChild(el("span", "name", (x[CFG.dateCol] ? S.day(x[CFG.dateCol]) + "  ·  " : "") + CFG.titleOf(x)));
      var right = el("span"); right.appendChild(badge(x.status, lab(STATUS, x.status))); top.appendChild(right); b.appendChild(top);
      b.appendChild(el("div", "sub", [propName(x.property_id), CFG.placeOf(x), CFG.typeOf(x), vendorName(x.vendor_id), x.cost != null ? S.money(x.cost) : "", st.counts[x.id] ? st.counts[x.id] + (st.counts[x.id] === 1 ? " file" : " files") : ""].filter(Boolean).join("  ·  ")));
      b.addEventListener("click", function () { location.hash = CFG.hashKey + "=" + x.id; });
      li.appendChild(b); ul.appendChild(li);
    });
  }

  // ---------- form ----------
  function mk(f, v) {
    var i, val = v[f.k];
    if (f.t === "textarea") { i = el("textarea"); i.maxLength = f.max || 4000; i.value = val || ""; }
    else if (f.t === "select") { i = el("select"); f.o.forEach(function (o) { S.option(i, o[0], o[1]); }); i.value = val != null ? val : f.o[0][0]; }
    else if (f.t === "property") { i = el("select"); st.props.forEach(function (p) { S.option(i, p.id, p.name); }); i.value = val || (st.props[0] && st.props[0].id) || ""; }
    else if (f.t === "vendor") { i = el("select"); S.option(i, "", "(none)"); st.vendors.forEach(function (x) { S.option(i, x.id, x.name + (x.trade ? " (" + x.trade + ")" : "")); }); i.value = val || ""; }
    else if (f.t === "wo") { i = el("select"); S.option(i, "", "(none)"); st.wos.forEach(function (x) { S.option(i, x.id, "WO-" + x.wo_no + "  " + String(x.title).slice(0, 70)); }); i.value = val || ""; }
    else { i = el("input"); i.type = f.t === "date" ? "date" : (f.t === "money" || f.t === "int") ? "number" : "text"; if (f.t === "money") { i.min = "0"; i.step = "0.01"; } if (f.t === "int") { i.min = "0"; i.step = "1"; } if (f.max) i.maxLength = f.max; i.value = val == null ? "" : val; }
    i.id = "f-" + f.k; if (f.req) i.required = true;
    var w = el("div", "field"), l = el("label", null, f.l); l.htmlFor = i.id; w.appendChild(l); w.appendChild(i); if (f.hint) w.appendChild(el("span", "hint", f.hint));
    return { wrap: w, input: i };
  }
  function openForm(row) {
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = ""; var v = row || { status: "open", property_id: (st.props[0] && st.props[0].id) };
    if (!row && KIND === "plant") v.status = "done";
    d.appendChild(el("h1", null, row ? "Edit entry" : "New " + (KIND === "plant" ? "plant log entry" : "property log entry")));
    var card = el("div", "card"), ins = {};
    CFG.fields.forEach(function (f) { var m = mk(f, v); ins[f.k] = m.input; card.appendChild(m.wrap); });
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    var save = el("button", "btn btn-primary", row ? "Save changes" : "Add entry"); save.type = "button"; save.id = "f-save";
    var cancel = el("button", "btn btn-ghost", "Cancel"); cancel.type = "button";
    cancel.addEventListener("click", function () { go(row ? CFG.hashKey + "=" + row.id : ""); });
    save.addEventListener("click", function () {
      var out = {}, bad = "";
      CFG.fields.forEach(function (f) {
        var x = ins[f.k].value, t = f.t;
        if (f.req && !String(x).trim()) bad = f.l + " is needed.";
        if (t === "money" || t === "int") out[f.k] = x === "" ? null : Number(x);
        else if (t === "date" || t === "vendor" || t === "wo" || (t === "select" && x === "")) out[f.k] = x === "" ? null : x;
        else out[f.k] = String(x).trim() === "" && !f.req && t !== "select" && t !== "property" ? null : (t === "select" || t === "property" ? x : String(x).trim());
      });
      if (bad) { msg.className = "msg err"; msg.textContent = bad; return; }
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      var p = row ? sb.from(CFG.table).update(out).eq("id", row.id).select("id") : sb.from(CFG.table).insert(out).select("id");
      p.then(function (r) {
        save.disabled = false;
        if (r.error || !r.data || !r.data.length) { msg.className = "msg err"; msg.textContent = r.error && r.error.code === "22023" ? "That looks like an SSN or card number. Remove it." : "Not saved. You may not have permission."; return; }
        load().then(function () { go(CFG.hashKey + "=" + r.data[0].id); });
      });
    });
    card.appendChild(msg); card.appendChild(save); card.appendChild(document.createTextNode(" ")); card.appendChild(cancel);
    d.appendChild(card); window.scrollTo(0, 0);
  }

  // ---------- attachments ----------
  function safeName(n) { return String(n).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file"; }
  function renderFiles(card, entry) {
    var holder = el("div"); card.appendChild(holder);
    holder.appendChild(el("p", "hint", "Loading files..."));
    sb.from("log_attachments").select("id,storage_path,file_name,content_type,size_bytes,kind,created_at").eq(CFG.attachCol, entry.id).order("created_at").then(function (r) {
      holder.textContent = "";
      var list = r.data || [];
      if (!list.length) holder.appendChild(el("p", "hint", "No photos or files yet."));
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
            sb.storage.from("log-files").remove([a.storage_path]).then(function () { return sb.from("log_attachments").delete().eq("id", a.id); }).then(function () { openDetail(entry.id); });
          });
          li.appendChild(document.createTextNode(" ")); li.appendChild(rm);
        }
        ul.appendChild(li);
      });
      holder.appendChild(ul);
      if (st.canWrite) {
        var f = el("div", "field"), inp = el("input"); inp.type = "file"; inp.id = "d-file"; inp.accept = "image/jpeg,image/png,image/webp,application/pdf"; inp.multiple = true; inp.setAttribute("aria-label", "Add photos or PDFs");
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
              var path = CFG.prefix + "/" + entry.id + "/" + Date.now() + "-" + safeName(file.name);
              return sb.storage.from("log-files").upload(path, file, { contentType: file.type, upsert: false }).then(function (u) {
                if (u.error) { fails++; return; }
                var row = { storage_path: path, file_name: file.name.slice(0, 200), content_type: file.type, size_bytes: file.size, kind: file.type.indexOf("image/") === 0 ? "photo" : "document" };
                row[CFG.attachCol] = entry.id;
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
  function openDetail(id) {
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = ""; d.appendChild(el("p", "hint", "Loading..."));
    sb.from(CFG.table).select("*").eq("id", id).maybeSingle().then(function (r) {
      var x = r.data; d.textContent = "";
      if (!x) { d.appendChild(el("div", "err", "Could not open this entry.")); return; }
      d.appendChild(el("h1", null, CFG.titleOf(x)));
      var line = el("p", "lead"); line.appendChild(badge(x.status, lab(STATUS, x.status))); line.appendChild(document.createTextNode("  " + [propName(x.property_id), CFG.placeOf(x)].filter(Boolean).join("  ·  "))); d.appendChild(line);
      if (st.canWrite) {
        var bar = el("div", "statusbox card");
        var sel = el("select"); STATUS.forEach(function (s) { S.option(sel, s[0], s[1]); }); sel.value = x.status; sel.id = "d-status"; sel.setAttribute("aria-label", "Status");
        var sv = el("button", "btn btn-primary", "Save status"); sv.type = "button"; sv.id = "d-save";
        var ed = el("button", "btn btn-ghost", "Edit everything"); ed.type = "button"; ed.id = "d-edit";
        var m = el("div", "msg");
        sv.addEventListener("click", function () { sv.disabled = true; sb.from(CFG.table).update({ status: sel.value }).eq("id", x.id).select("id").then(function (q) { sv.disabled = false; if (q.error || !q.data.length) { m.className = "msg err"; m.textContent = "Not saved."; return; } load(); openDetail(x.id); }); });
        ed.addEventListener("click", function () { openForm(x); });
        bar.appendChild(sel); bar.appendChild(sv); bar.appendChild(ed);
        if (st.isAdmin) {
          var del = el("button", "btn btn-ghost", "Delete entry"); del.type = "button"; del.id = "d-delete";
          del.addEventListener("click", function () {
            if (!window.confirm("Delete this entry and its files? This cannot be undone.")) return;
            sb.from("log_attachments").select("storage_path").eq(CFG.attachCol, x.id).then(function (a) {
              var paths = (a.data || []).map(function (z) { return z.storage_path; });
              return (paths.length ? sb.storage.from("log-files").remove(paths) : Promise.resolve()).then(function () { return sb.from(CFG.table).delete().eq("id", x.id).select("id"); });
            }).then(function (q) { if (q && q.error) { m.className = "msg err"; m.textContent = "Not deleted."; return; } load().then(function () { go(""); }); });
          });
          bar.appendChild(del);
        }
        bar.appendChild(m); d.appendChild(bar);
      }
      var c = el("div", "card"), dl = el("dl", "facts");
      S.fact(dl, "Property", propName(x.property_id));
      CFG.fields.forEach(function (f) {
        if (["property_id", "status", "vendor_id", "work_order_id", "cost", "title", "plant_type"].indexOf(f.k) >= 0) return;
        var v = x[f.k];
        if (f.t === "date") v = S.day(v); else if (f.t === "select") v = lab(f.o, v);
        if (f.k === "service_type" || f.k === "category" || f.k === "entry_type" || f.k === "plant_kind") v = lab(f.o, x[f.k]);
        S.fact(dl, f.l, v);
      });
      S.fact(dl, "Vendor", vendorName(x.vendor_id)); S.fact(dl, "Cost", S.money(x.cost));
      var wo = x.work_order_id ? woOf(x.work_order_id) : null;
      if (wo) { dl.appendChild(el("dt", null, "Related work order")); var dd = el("dd"), a = el("a", null, "WO-" + wo.wo_no + "  " + wo.title); a.href = "../work-orders/#wo=" + wo.id; dd.appendChild(a); dl.appendChild(dd); }
      S.fact(dl, "Last updated", S.when(x.updated_at));
      c.appendChild(dl); d.appendChild(c);
      var fc = el("div", "card"); fc.appendChild(el("h2", null, KIND === "plant" ? "Photos and files" : "Attachments")); d.appendChild(fc); renderFiles(fc, x);
      window.scrollTo(0, 0);
    });
  }

  function route() {
    var h = location.hash.replace(/^#/, "");
    if (h.indexOf(CFG.hashKey + "=") === 0) return openDetail(h.slice(2));
    if (h === "new") return st.canWrite ? openForm(null) : (location.hash = "");
    $("detailview").hidden = true; $("listview").hidden = false; render();
  }

  S.gate(["admin", "manager", "maintenance", "finance"]).then(function (me) {
    if (!me) return;
    st.me = me; st.canWrite = ["admin", "manager", "maintenance"].indexOf(me.role) >= 0; st.isAdmin = me.role === "admin";
    $("newentry").hidden = !st.canWrite;
    $("newentry").addEventListener("click", function () { location.hash = "new"; });
    $("back").addEventListener("click", function () { location.hash = ""; });
    $("refresh").addEventListener("click", load);
    ["q", "fstatus", "fprop", "fcat"].forEach(function (i) { $(i).addEventListener(i === "q" ? "input" : "change", render); });
    window.addEventListener("hashchange", route);
    loadRefs().then(load).then(route);
  });
})();
