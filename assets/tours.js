// Staff showings (tour requests). Reads/updates tour_requests through RLS (admin/manager). Sends nothing.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var STATUS = { requested: "Needs confirming", confirmed: "Confirmed", cancelled: "Cancelled", completed: "Shown", no_show: "No-show" };
  var st = { rows: [] };
  function badge(cls, t) { return el("span", "badge " + cls, t); }
  function slot(x) { return new Date(x.slot_start).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " CT"; }
  function future(x) { return new Date(x.slot_start).getTime() > Date.now() - 30 * 60000; }
  function fetchRows() {
    return (window.SCNav ? window.SCNav.pvq : function (q) { return q; })(sb.from("tour_requests").select("id,ref,property_id,floor_plan,slot_start,slot_minutes,full_name,phone,email,notes,status,staff_note,handled_by_name,handled_at,created_at,is_preview"))
      .order("slot_start", { ascending: true }).limit(1000);
  }
  // First load is started right away, alongside the sign-in check, instead of after it (Dec 16 2026). Nothing is shown until the gate passes.
  var first = fetchRows().then(function (r) { return r; }); // .then starts the request now (query builders are lazy)
  function load(pre) {
    $("listmsg").textContent = "Loading...";
    var p = pre && pre.then ? pre : fetchRows();
    return p.then(function (r) {
        if (r.error) { $("listmsg").textContent = "Could not load showings. Try Refresh, or sign in again."; return; }
        st.rows = r.data || []; fillProps(); render(); route();
      });
  }
  function filtered() {
    var f = $("fstatus").value, q = $("q").value.trim().toLowerCase(), pf = $("fprop") ? $("fprop").value : "";
    return st.rows.filter(function (x) {
      if (pf && (x.property_id || SCPROP) !== pf) return false;
      var open = x.status === "requested" || x.status === "confirmed";
      if (f === "upcoming" && !(x.status === "requested" || (x.status === "confirmed" && future(x)))) return false; // requested showings stay listed until confirmed or cancelled, even after the slot time
      if (f === "requested" && x.status !== "requested") return false; // still needs confirming even after the slot time passed
      if (f === "confirmed" && !(x.status === "confirmed" && future(x))) return false;
      if (f === "past" && future(x)) return false;
      if (f === "cancelled" && x.status !== "cancelled") return false;
      if (q) { var hay = [x.ref, x.full_name, x.phone, x.email, x.floor_plan].join(" ").toLowerCase(); if (q.split(/\s+/).some(function (t) { return hay.indexOf(t) < 0; })) return false; }
      return true;
    }).sort(function (a, b) { return f === "past" || f === "all" || f === "cancelled" ? (b.slot_start > a.slot_start ? 1 : -1) : 0; });
  }
  function kpi(k, v) { var d = el("div", "kpi"); d.appendChild(el("div", "k", k)); d.appendChild(el("div", "v", v)); return d; }
  function render() {
    var k = $("kpis"); k.textContent = "";
    var up = st.rows.filter(function (x) { return future(x) && (x.status === "requested" || x.status === "confirmed"); });
    var reqAll = st.rows.filter(function (x) { return x.status === "requested"; });
    var reqPast = reqAll.length - up.filter(function (x) { return x.status === "requested"; }).length;
    k.appendChild(kpi("Needs confirming", String(reqAll.length) + (reqPast ? " (" + reqPast + " past the time)" : "")));
    k.appendChild(kpi("Confirmed upcoming", String(up.filter(function (x) { return x.status === "confirmed"; }).length)));
    var today = S.todayISO();
    k.appendChild(kpi("Today", String(up.filter(function (x) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(x.slot_start)) === today; }).length)));
    var rows = filtered(), ul = $("list"); ul.textContent = "";
    $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " showing" : " showings") : "No showings here.";
    rows.forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button"; b.setAttribute("data-ref", x.ref);
      var top = el("div", "top"); top.appendChild(el("span", "name", slot(x) + "  ·  " + x.full_name));
      if (x.is_preview && window.SCNav) top.appendChild(window.SCNav.pvBadge()); top.appendChild(badge(x.status, STATUS[x.status] || x.status)); b.appendChild(top);
      b.appendChild(el("div", "sub", [x.ref, x.floor_plan, x.phone, x.email].filter(Boolean).join("  ·  ")));
      b.addEventListener("click", function () { location.hash = "t=" + x.id; });
      li.appendChild(b); ul.appendChild(li);
    });
  }
  function setStatus(x, status, note, msg) {
    msg.className = "msg"; msg.textContent = "Saving...";
    var row = { status: status }; if (note != null) row.staff_note = note || null;
    sb.from("tour_requests").update(row).eq("id", x.id).select("id").then(function (r) {
      if (r.error || !r.data || !r.data.length) { msg.className = "msg err"; msg.textContent = r.error && r.error.code === "22023" ? "That looks like an SSN or card number. Remove it." : "Not saved. You may not have permission."; return; }
      msg.className = "msg ok"; msg.textContent = "Saved."; load();
    });
  }
  function detail(x) {
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = "";
    var h1 = el("h1", null, "Showing " + x.ref); if (x.is_preview && window.SCNav) { h1.appendChild(document.createTextNode(" ")); h1.appendChild(window.SCNav.pvBadge()); } d.appendChild(h1);
    var card = el("div", "card"), dl = el("dl", "facts");
    S.fact(dl, "When", slot(x) + " (" + x.slot_minutes + " min)"); S.fact(dl, "Status", STATUS[x.status]); S.fact(dl, "Name", x.full_name);
    S.fact(dl, "Phone", x.phone); S.fact(dl, "Email", x.email); S.fact(dl, "Floor plan", x.floor_plan); S.fact(dl, "Their note", x.notes);
    S.fact(dl, "Requested", S.when(x.created_at)); if (x.handled_at) S.fact(dl, "Last updated by", (x.handled_by_name || "staff") + ", " + S.when(x.handled_at));
    card.appendChild(dl);
    var call = el("a", "btn btn-ghost", "Call " + x.phone); call.href = "tel:" + x.phone.replace(/[^\d+]/g, ""); card.appendChild(call);
    card.appendChild(el("p", "hint", "Nothing is sent to the prospect from here. Call or text them yourself to confirm."));
    var nl = el("label", null, "Staff note (optional)"); var note = el("textarea"); note.id = "t-note"; note.maxLength = 1000; note.value = x.staff_note || ""; nl.htmlFor = "t-note";
    card.appendChild(nl); card.appendChild(note);
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    var acts = el("div", "actions");
    [["confirmed", "Confirm", "btn-primary"], ["cancelled", "Cancel showing", "btn-ghost"], ["completed", "Mark shown", "btn-ghost"], ["no_show", "No-show", "btn-ghost"]].forEach(function (a) {
      if (a[0] === x.status) return;
      var b = el("button", "btn " + a[2], a[1]); b.type = "button"; b.id = "t-" + a[0];
      b.addEventListener("click", function () { setStatus(x, a[0], note.value.trim(), msg); });
      acts.appendChild(b); acts.appendChild(document.createTextNode(" "));
    });
    card.appendChild(acts); card.appendChild(msg); d.appendChild(card); window.scrollTo(0, 0);
  }
  function route() {
    var m = /^t=(.+)$/.exec(location.hash.replace(/^#/, ""));
    var x = m && st.rows.filter(function (r) { return r.id === m[1]; })[0];
    if (x) detail(x); else { $("listview").hidden = false; $("detailview").hidden = true; }
  }
  // Property filter (Dec 22 2026). Showings without a property on file count as Stone Creek Apartments.
  var SCPROP = "738c2aee-0299-40fc-819f-7af72467b380", propsLoaded = false;
  function fillProps() {
    var s = $("fprop"); if (!s || propsLoaded) return; propsLoaded = true;
    sb.from("properties").select("id,name,sort_order").order("sort_order").then(function (p) {
      (p.data || []).forEach(function (x) { S.option(s, x.id, x.name); });
    });
  }
  S.gate(["admin", "manager"]).then(function (me) {
    if (!me) return;
    if ($("fprop")) $("fprop").addEventListener("change", render);
    $("fstatus").addEventListener("change", render); $("q").addEventListener("input", render);
    $("refresh").addEventListener("click", function () { load(); });
    $("back").addEventListener("click", function () { location.hash = ""; });
    window.addEventListener("hashchange", route);
    load(first); first = null;
  });
})();
