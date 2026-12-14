// Stone Creek staff screen. Talks to Supabase with the publishable key; every read and write is
// enforced by row level security on the database (staff_roles). Nothing here is trusted for security.
// All applicant-typed text is shown with textContent only (never innerHTML).
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  var STATUS = {
    application: {
      choices: [["new", "New"], ["in_review", "In review"], ["screening", "Screening"], ["approved", "Approved"], ["denied", "Denied"], ["withdrawn", "Withdrawn"], ["leased", "Leased"]],
      extra: {},
      table: "applications", roles: ["admin", "manager"]
    },
    maintenance: {
      choices: [["new", "New"], ["scheduled", "Scheduled"], ["in_progress", "In progress"], ["done", "Done"]],
      extra: { seen: "Seen", cancelled: "Cancelled" },
      table: "maintenance_requests", roles: ["admin", "manager", "maintenance"]
    }
  };
  var CATEGORY = {
    plumbing: "Plumbing", electrical: "Electrical", heating_cooling: "Heating or A/C", appliance: "Appliance",
    washer_dryer: "Washer or dryer", doors_locks_windows: "Doors, locks or windows", pests: "Pests",
    walls_floors_ceilings: "Walls, floors or ceiling", smoke_detector: "Smoke detector", other: "Other"
  };
  var URGENCY = { routine: "Routine", urgent: "Urgent", emergency: "Emergency" };
  var ACTION = { created: "Submitted", status_changed: "Status changed", note_added: "Note added" };

  var state = { role: null, name: "", kind: null, rows: [], openId: null, openKind: null, uid: null };

  function label(kind, status) {
    var s = STATUS[kind];
    for (var i = 0; i < s.choices.length; i++) if (s.choices[i][0] === status) return s.choices[i][1];
    return s.extra[status] || status;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function badge(status, text) { return el("span", "badge " + status, text); }
  function when(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function day(d) {
    if (!d) return "";
    var p = String(d).split("-");
    return p.length === 3 ? new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : d;
  }
  function money(n) { return n == null || n === "" ? "" : "$" + Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 }); }
  function show(id) {
    ["loading", "signin", "recover", "nostaff", "app", "password-screen"].forEach(function (s) { $(s).hidden = (s !== id); });
    $("who").hidden = !(id === "app" || id === "nostaff" || id === "password-screen");
    $("open-password").hidden = !(id === "app");
  }
  function err(id, msg) { var e = $(id); e.textContent = msg || ""; e.hidden = !msg; }

  // ---------- sign in / out ----------
  $("signinform").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("signinerr", "");
    $("signinbtn").disabled = true;
    sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value }).then(function (r) {
      $("signinbtn").disabled = false;
      if (r.error) { err("signinerr", "That email and password did not work."); return; }
      $("password").value = "";
      start();
    });
  });
  $("forgot").addEventListener("click", function () {
    var em = $("email").value.trim();
    var m = $("forgotmsg"); m.hidden = false;
    if (!em) { m.textContent = "Type your email above first, then tap this again."; return; }
    m.textContent = "Sending...";
    var done = function () { m.textContent = "If that email is a staff login, a reset link is on its way. Check your inbox (and junk mail). It works for 1 hour."; };
    fetch(C.FUNCTIONS_URL + "/staff-reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: em }) })
      .then(done, function () { m.textContent = "Could not send right now. Please try again in a minute, or call the office."; });
  });
  if ($("magiclink")) $("magiclink").addEventListener("click", function () {
    var em = $("email").value.trim();
    var m = $("magicmsg"); m.hidden = false;
    if (!em) { m.textContent = "Type your email above first, then tap this again."; return; }
    m.textContent = "Sending...";
    var done = function () { m.textContent = "If that email is a staff login, a sign-in link is on its way. Check your inbox (and junk mail). It works once, for 1 hour. No password is needed."; };
    fetch(C.FUNCTIONS_URL + "/staff-magic", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: em }) })
      .then(done, function () { m.textContent = "Could not send right now. Please try again in a minute, or call the office."; });
  });
  $("recoverform").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("recovererr", "");
    sb.auth.updateUser({ password: $("newpw").value }).then(function (r) {
      if (r.error) { err("recovererr", "Could not save that password. Try a longer one."); return; }
      recovering = false;
      history.replaceState(null, "", location.pathname);
      start();
    });
  });
  $("signout").addEventListener("click", function () { sb.auth.signOut().then(function () { location.reload(); }); });
  sb.auth.onAuthStateChange(function (event) { if (event === "PASSWORD_RECOVERY") { recovering = true; show("recover"); } });

  // ---------- change password (needs an active staff session; no email, no current password) ----------
  function openPassword() {
    $("password-form").reset(); err("password-error", ""); $("password-success").hidden = true;
    show("password-screen");
    if (location.hash !== "#password") history.replaceState(null, "", "#password");
    $("new-password").focus();
  }
  function closePassword() {
    history.replaceState(null, "", location.pathname);
    show("app");
  }
  $("open-password").addEventListener("click", openPassword);
  window.addEventListener("hashchange", function () {
    if (location.hash === "#password" && state.role && $("password-screen").hidden) openPassword();
  });
  $("password-back").addEventListener("click", closePassword);
  $("password-form").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("password-error", ""); $("password-success").hidden = true;
    var a = $("new-password").value, b = $("confirm-password").value;
    if (a.length < 12) { err("password-error", "Use at least 12 characters."); return; }
    if (a !== b) { err("password-error", "The two passwords do not match."); return; }
    $("password-submit").disabled = true;
    sb.auth.getSession().then(function (r) {
      if (!r.data || !r.data.session) { $("password-submit").disabled = false; err("password-error", "Your session ended. Sign in again."); return; }
      return sb.auth.updateUser({ password: a }).then(function (u) {
        $("password-submit").disabled = false;
        if (u.error) { err("password-error", "Could not update the password. Try a different one."); return; }
        $("password-form").reset();
        $("password-success").hidden = false;
      });
    });
  });

  // sign out after 60 minutes with no clicks or typing
  var idle;
  function bump() { clearTimeout(idle); idle = setTimeout(function () { sb.auth.signOut().then(function () { location.reload(); }); }, 60 * 60 * 1000); }
  ["click", "keydown", "touchstart"].forEach(function (e) { document.addEventListener(e, bump, { passive: true }); });

  // ---------- start ----------
  // True while the person arrived from a reset link and still has to choose a new password.
  var recovering = /[#&]type=recovery(&|$)/.test(location.hash);
  // Sign-in link from "Email me a sign-in link": ?token_hash=...&type=magiclink signs in with no password.
  function takeMagicLink() {
    var q = new URLSearchParams(location.search);
    var th = q.get("token_hash");
    if (!th || q.get("type") !== "magiclink") return Promise.resolve();
    history.replaceState(null, "", location.pathname);
    return sb.auth.verifyOtp({ token_hash: th, type: "magiclink" }).then(function (r) {
      if (r.error) { show("signin"); err("signinerr", "That sign-in link has expired or was already used. Type your email and tap 'Email me a sign-in link' for a new one."); }
    });
  }
  function start() {
    show("loading");
    sb.auth.getSession().then(function (r) {
      var sess = r.data && r.data.session;
      if (!sess) { show("signin"); return; }
      if (recovering) { show("recover"); $("newpw").focus(); return; }
      state.uid = sess.user.id;
      return sb.rpc("staff_role").then(function (rr) {
        state.role = rr.error ? null : rr.data;
        if (!state.role) { show("nostaff"); $("whoname").textContent = sess.user.email || ""; return; }
        return sb.from("staff_roles").select("display_name").eq("user_id", state.uid).maybeSingle().then(function (n) {
          state.name = (n.data && n.data.display_name) || "";
          $("whoname").textContent = state.name;
          bump();
          setupTabs();
          if (location.hash === "#password") openPassword();
        });
      });
    });
  }

  function pvq(q) { return window.SCNav ? window.SCNav.pvq(q) : q; }
  function can(kind) { return STATUS[kind].roles.indexOf(state.role) >= 0; }

  function setupTabs() {
    show("app");
    $("tab-app").hidden = !can("application");
    $("tab-mnt").hidden = !can("maintenance");
    $("tab-tours").hidden = ["admin", "manager"].indexOf(state.role) < 0;
    $("tab-rr").hidden = ["admin", "manager", "finance"].indexOf(state.role) < 0;
    $("tab-wo").hidden = ["admin", "manager", "maintenance", "finance"].indexOf(state.role) < 0;
    $("tab-acct").hidden = ["admin", "manager", "finance"].indexOf(state.role) < 0;
    if (window.SCNav) window.SCNav.applyRole(state.role, sb);
    $("q").oninput = function () { renderList(); };
    $("tab-app").onclick = function () { openTab("application"); };
    $("tab-mnt").onclick = function () { openTab("maintenance"); };
    $("refresh").onclick = function () { loadList(); };
    $("filter").onchange = renderList;
    $("back").onclick = closeDetail;
    refreshCounts();
    if (!can("application") && !can("maintenance")) { location.href = state.role === "finance" ? "rent-roll/" : "work-orders/"; return; }
    openTab(location.hash === "#repairs" && can("maintenance") ? "maintenance" : (can("application") ? "application" : "maintenance"));
  }

  function refreshCounts() {
    [["application", "count-app"], ["maintenance", "count-mnt"]].forEach(function (p) {
      if (!can(p[0])) return;
      pvq(sb.from(STATUS[p[0]].table).select("id", { count: "exact", head: true }).eq("status", "new")).then(function (r) {
        $(p[1]).textContent = r.error ? "" : (r.count ? r.count + " new" : "0 new");
      });
    });
  }

  function openTab(kind) {
    state.kind = kind;
    $("tab-app").setAttribute("aria-selected", kind === "application");
    $("tab-mnt").setAttribute("aria-selected", kind === "maintenance");
    var f = $("filter"); f.textContent = "";
    var all = el("option", null, "All"); all.value = "all"; f.appendChild(all);
    var open = el("option", null, kind === "application" ? "Needs attention (new + in review)" : "Open (not done)"); open.value = "open"; f.appendChild(open);
    STATUS[kind].choices.forEach(function (c) { var o = el("option", null, c[1]); o.value = c[0]; f.appendChild(o); });
    f.value = "all";
    closeDetail();
    loadList();
  }

  // ---------- list ----------
  function loadList() {
    var kind = state.kind, s = STATUS[kind];
    $("listmsg").textContent = "Loading...";
    var cols = kind === "application"
      ? "id,application_no,created_at,status,full_name,unit_type_pref,move_in_date,phone,email,is_preview"
      : "id,ticket_no,created_at,status,urgency,category,unit,reporter_name,phone,description,is_preview";
    pvq(sb.from(s.table).select(cols)).order("created_at", { ascending: false }).limit(300).then(function (r) {
      if (kind !== state.kind) return;
      if (r.error) { $("listmsg").textContent = "Could not load. Try Refresh, or sign in again."; state.rows = []; renderList(); return; }
      state.rows = r.data || [];
      renderList();
      refreshCounts();
    });
  }

  function renderList() {
    var kind = state.kind, f = $("filter").value, q = $("q").value.trim().toLowerCase();
    var rows = state.rows.filter(function (x) {
      if (q) {
        var hay = (kind === "application" ? [x.application_no, x.full_name, x.phone, x.email, x.unit_type_pref] : [x.ticket_no, x.unit, x.reporter_name, x.phone, x.description, CATEGORY[x.category]]).join(" ").toLowerCase();
        if (q.split(/\s+/).some(function (t) { return hay.indexOf(t) < 0; })) return false;
      }
      if (f === "all") return true;
      if (f === "open") return kind === "application" ? (x.status === "new" || x.status === "in_review") : (x.status !== "done" && x.status !== "cancelled");
      return x.status === f;
    });
    var ul = $("list"); ul.textContent = "";
    $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " item, newest first" : " items, newest first") : "Nothing here.";
    rows.forEach(function (x) {
      var li = el("li"), b = el("button", "item"); b.type = "button";
      var top = el("div", "top");
      if (kind === "application") {
        top.appendChild(el("span", "name", "#" + x.application_no + "  " + x.full_name));
        var rt = el("span"); if (x.is_preview && window.SCNav) { rt.appendChild(window.SCNav.pvBadge()); rt.appendChild(document.createTextNode(" ")); }
        rt.appendChild(badge(x.status, label(kind, x.status))); top.appendChild(rt);
        b.appendChild(top);
        b.appendChild(el("div", "sub", [x.unit_type_pref, x.move_in_date ? "Move-in " + day(x.move_in_date) : "", "Applied " + when(x.created_at)].filter(Boolean).join("  ·  ")));
      } else {
        top.appendChild(el("span", "name", "#" + x.ticket_no + "  Unit " + x.unit + "  ·  " + (CATEGORY[x.category] || x.category)));
        var right = el("span"); if (x.is_preview && window.SCNav) { right.appendChild(window.SCNav.pvBadge()); right.appendChild(document.createTextNode(" ")); } right.appendChild(badge(x.urgency, URGENCY[x.urgency] || x.urgency)); right.appendChild(document.createTextNode(" ")); right.appendChild(badge(x.status, label(kind, x.status)));
        top.appendChild(right);
        b.appendChild(top);
        b.appendChild(el("div", "sub", x.reporter_name + "  ·  " + when(x.created_at)));
        b.appendChild(el("div", "sub", (x.description || "").slice(0, 110) + ((x.description || "").length > 110 ? "..." : "")));
      }
      b.addEventListener("click", function () { openDetail(kind, x.id); });
      li.appendChild(b); ul.appendChild(li);
    });
  }

  // ---------- detail ----------
  function closeDetail() {
    state.openId = null;
    $("detailview").hidden = true; $("listview").hidden = false;
    $("detail").textContent = "";
  }

  function fact(dl, k, v) {
    if (v == null || v === "") return;
    dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, String(v)));
  }
  function phoneLink(p) { var a = el("a", null, p); a.href = "tel:" + String(p).replace(/[^0-9+]/g, ""); return a; }
  function factNode(dl, k, node) { dl.appendChild(el("dt", null, k)); var dd = el("dd"); dd.appendChild(node); dl.appendChild(dd); }
  function mailLink(e) { var a = el("a", null, e); a.href = "mailto:" + e; return a; }
  function listText(arr, keys) {
    return (arr || []).map(function (o) { return keys.map(function (k) { return o && o[k]; }).filter(Boolean).join(", "); }).filter(Boolean).join("  |  ");
  }

  function openDetail(kind, id) {
    state.openId = id; state.openKind = kind;
    $("listview").hidden = true; $("detailview").hidden = false;
    var d = $("detail"); d.textContent = "";
    d.appendChild(el("p", "hint", "Loading..."));
    var s = STATUS[kind];
    Promise.all([
      sb.from(s.table).select("*").eq("id", id).maybeSingle(),
      sb.from("staff_notes").select("id,created_at,author_name,body").eq("entity", kind).eq("entity_id", id).order("created_at", { ascending: false }),
      sb.from("activity_log").select("at,action,detail").eq("entity", kind).eq("entity_id", id).order("at", { ascending: false }).limit(30)
    ]).then(function (res) {
      if (state.openId !== id) return;
      var row = res[0].data;
      if (res[0].error || !row) { d.textContent = ""; d.appendChild(el("div", "err", "Could not open this one.")); return; }
      renderDetail(kind, row, res[1].data || [], res[2].data || []);
    });
  }

  function renderDetail(kind, row, notes, log) {
    var d = $("detail"); d.textContent = "";
    var wrap = el("div", "detail");
    var h = el("h1", null, kind === "application" ? "Application #" + row.application_no : "Repair request #" + row.ticket_no);
    if (row.is_preview && window.SCNav) { h.appendChild(document.createTextNode(" ")); h.appendChild(window.SCNav.pvBadge()); }
    wrap.appendChild(h);
    var sub = el("p", "lead", "Submitted " + when(row.created_at)); wrap.appendChild(sub);
    // Test records from the preview site only: an admin can delete a preview application. Real applications are never deleted here.
    if (kind === "application" && row.is_preview && state.role === "admin") {
      var tdel = el("button", "btn btn-ghost", "Delete this TEST application"); tdel.type = "button"; tdel.id = "testdelete";
      var tmsg = el("span", "msg");
      tdel.addEventListener("click", function () {
        if (!window.confirm("Delete preview application #" + row.application_no + " (" + row.full_name + ")? This cannot be undone.")) return;
        tdel.disabled = true;
        sb.from("applications").delete().eq("id", row.id).eq("is_preview", true).select("id").then(function (r) {
          if (r.error || !r.data || !r.data.length) { tdel.disabled = false; tmsg.className = "msg err"; tmsg.textContent = "Not deleted."; return; }
          location.hash = "#applications"; location.reload();
        });
      });
      var tp = el("p"); tp.appendChild(tdel); tp.appendChild(tmsg); wrap.appendChild(tp);
    }

    // status
    var sbx = el("div", "card");
    sbx.appendChild(el("h2", null, "Status"));
    var line = el("div", "statusbox");
    var sel = el("select"); sel.id = "statussel"; sel.setAttribute("aria-label", "Status");
    var known = STATUS[kind].choices.map(function (c) { return c[0]; });
    if (known.indexOf(row.status) < 0) { var ox = el("option", null, label(kind, row.status) + " (current)"); ox.value = row.status; sel.appendChild(ox); }
    STATUS[kind].choices.forEach(function (c) { var o = el("option", null, c[1]); o.value = c[0]; sel.appendChild(o); });
    sel.value = row.status;
    var save = el("button", "btn btn-primary", "Save status"); save.type = "button";
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    save.addEventListener("click", function () {
      if (sel.value === row.status) { msg.className = "msg"; msg.textContent = "No change."; return; }
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      sb.from(STATUS[kind].table).update({ status: sel.value }).eq("id", row.id).select("id").then(function (r) {
        save.disabled = false;
        if (r.error || !r.data || !r.data.length) { msg.className = "msg err"; msg.textContent = "Not saved. You may not have permission."; return; }
        openDetail(kind, row.id);
        loadList();
      });
    });
    line.appendChild(sel); line.appendChild(save); sbx.appendChild(line); sbx.appendChild(msg);
    wrap.appendChild(sbx);

    // facts
    var card = el("div", "card");
    var dl = el("dl", "facts");
    if (kind === "application") {
      card.appendChild(el("h2", null, row.full_name));
      factNode(dl, "Phone", phoneLink(row.phone)); factNode(dl, "Email", mailLink(row.email));
      fact(dl, "Floor plan wanted", row.unit_type_pref); fact(dl, "Desired move-in", day(row.move_in_date));
      fact(dl, "Current address", row.current_address); fact(dl, "Current rent", money(row.current_rent));
      fact(dl, "Living there since", row.move_in_current); fact(dl, "Landlord", row.current_landlord);
      fact(dl, "Landlord phone", row.landlord_phone); fact(dl, "Reason for moving", row.reason_leaving);
      fact(dl, "Employer", row.employer); fact(dl, "Job title", row.job_title); fact(dl, "Employer phone", row.employer_phone);
      fact(dl, "Employed since", row.employed_since); fact(dl, "Monthly income", money(row.monthly_income));
      fact(dl, "Other income", money(row.other_income)); fact(dl, "Other income source", row.other_income_src);
      fact(dl, "Other people moving in", listText(row.occupants, ["name", "relationship", "age"]));
      fact(dl, "Pets", listText(row.pets, ["name", "kind", "breed", "weight_lbs"]));
      fact(dl, "Vehicles", listText(row.vehicles, ["year", "make", "model", "color", "plate"]));
      fact(dl, "References", listText(row.refs, ["name", "phone", "relationship"]));
      fact(dl, "Comments", row.comments);
      if (row.decided_at) fact(dl, "Decided", when(row.decided_at));
      if (row.screening_sent_at) fact(dl, "Screening sent", when(row.screening_sent_at));
    } else {
      card.appendChild(el("h2", null, "Unit " + row.unit + "  ·  " + (CATEGORY[row.category] || row.category)));
      var u = el("span"); u.appendChild(badge(row.urgency, URGENCY[row.urgency] || row.urgency)); factNode(dl, "Urgency", u);
      fact(dl, "Reported by", row.reporter_name); factNode(dl, "Phone", phoneLink(row.phone));
      if (row.email) factNode(dl, "Email", mailLink(row.email));
      fact(dl, "May we enter?", row.permission_to_enter === "yes" ? "Yes, may enter if no one is home" : "Call first");
      fact(dl, "Pets in unit", row.pets_in_unit ? "Yes" : "No");
      fact(dl, "Scheduled for", when(row.scheduled_for)); fact(dl, "Completed", when(row.completed_at));
      fact(dl, "Description", row.description);
    }
    card.appendChild(dl);
    wrap.appendChild(card);
    if (kind === "application") wrap.appendChild(reviewCard(row));
    if (kind === "application") {
      // Move-in checklist (preview): open the applicant's checklist, or start one from this application.
      var mc = el("p", "mi-applink");
      sb.from("move_in_checklists").select("id").eq("application_id", row.id).limit(1).then(function (q) {
        var a = el("a", "btn btn-ghost", q.data && q.data.length ? "Open move-in checklist" : "Start move-in checklist");
        a.href = q.data && q.data.length ? "move-in/#c=" + q.data[0].id : "move-in/#new=1&app=" + row.id;
        mc.appendChild(a);
      }, function () { /* table not available */ });
      wrap.appendChild(mc);
    }
    if (kind === "maintenance") wrap.appendChild(workOrderCard(row));

    // photos
    if (kind === "maintenance" && row.photo_paths && row.photo_paths.length) {
      var pc = el("div", "card"); pc.appendChild(el("h2", null, "Photos"));
      var grid = el("div", "photos staffphotos"); pc.appendChild(grid); wrap.appendChild(pc);
      row.photo_paths.forEach(function (p) {
        sb.storage.from("maintenance-photos").createSignedUrl(p, 600).then(function (r) {
          if (r.error || !r.data) return;
          var box = el("div"), a = el("a"); a.href = r.data.signedUrl; a.target = "_blank"; a.rel = "noopener";
          var im = el("img"); im.src = r.data.signedUrl; im.alt = "Photo from the repair request"; im.loading = "lazy";
          a.appendChild(im); box.appendChild(a); grid.appendChild(box);
        });
      });
    }

    // notes
    var nc = el("div", "card"); nc.appendChild(el("h2", null, "Internal notes"));
    nc.appendChild(el("p", "hint", "Only staff see these. Do not type Social Security, bank or card numbers."));
    var ta = el("textarea"); ta.id = "newnote"; ta.maxLength = 2000; ta.setAttribute("aria-label", "New note");
    var add = el("button", "btn btn-primary", "Add note"); add.type = "button";
    var nmsg = el("div", "msg"); nmsg.setAttribute("aria-live", "polite");
    add.addEventListener("click", function () {
      var body = ta.value.trim(); if (!body) return;
      add.disabled = true; nmsg.className = "msg"; nmsg.textContent = "Saving...";
      sb.from("staff_notes").insert({ entity: kind, entity_id: row.id, body: body }).then(function (r) {
        add.disabled = false;
        if (r.error) { nmsg.className = "msg err"; nmsg.textContent = r.error.code === "22023" ? "That looks like an SSN or card number. Remove it." : "Note not saved."; return; }
        openDetail(kind, row.id);
      });
    });
    var nf = el("div", "field"); nf.appendChild(ta);
    nc.appendChild(nf); nc.appendChild(add); nc.appendChild(nmsg);
    var nl = el("div");
    nl.className = "noteslist";
    notes.forEach(function (n) {
      var b = el("div", "note");
      b.appendChild(el("div", "meta", (n.author_name || "Staff") + "  ·  " + when(n.created_at)));
      b.appendChild(el("p", null, n.body));
      nl.appendChild(b);
    });
    if (!notes.length) nl.appendChild(el("p", "hint", "No notes yet."));
    nc.appendChild(nl);
    wrap.appendChild(nc);

    // history
    var hc = el("div", "card"); hc.appendChild(el("h2", null, "History"));
    var ol = el("ul", "history");
    log.forEach(function (a) {
      var t = ACTION[a.action] || a.action;
      if (a.action === "status_changed" && a.detail) t += ": " + label(kind, a.detail.from) + " to " + label(kind, a.detail.to);
      ol.appendChild(el("li", null, when(a.at) + "  ·  " + t));
    });
    if (!log.length) ol.appendChild(el("li", null, "Nothing yet."));
    hc.appendChild(ol); wrap.appendChild(hc);

    d.appendChild(wrap);
    window.scrollTo(0, 0);
  }

  // ---------- application review ----------
  var SCREEN = [["not_sent", "Not sent yet"], ["invited", "Sent to applicant (outside screening site)"], ["completed", "Screening done"], ["not_needed", "Not needed"]];
  var FEE = [["unpaid", "Not paid"], ["paid_office", "Paid at office"], ["paid_online", "Paid online"], ["waived", "Waived"]];
  function selectOf(id, opts, val) { var s = el("select"); s.id = id; opts.forEach(function (o) { var x = el("option", null, o[1]); x.value = o[0]; s.appendChild(x); }); if (val == null || val === "") { var b = el("option", null, "(not chosen)"); b.value = ""; s.insertBefore(b, s.firstChild); s.value = ""; } else s.value = val; return s; }
  function fieldOf(lbl, inp, hint) { var f = el("div", "field"); var l = el("label", null, lbl); l.htmlFor = inp.id; f.appendChild(l); f.appendChild(inp); if (hint) f.appendChild(el("span", "hint", hint)); return f; }
  function reviewCard(row) {
    var c = el("div", "card"); c.appendChild(el("h2", null, "Review"));
    c.appendChild(el("p", "hint", "Background and credit checks are done on the outside screening site. Never type SSN, date of birth, bank or card numbers here."));
    var scr = selectOf("rv-screen", SCREEN, row.screening_status), fee = selectOf("rv-fee", FEE, row.fee_status);
    var pref = selectOf("rv-pref", [["Evangeline", "Evangeline"], ["Feliciana", "Feliciana"], ["Vermillion", "Vermillion"], ["Acadianne", "Acadianne"], ["No preference", "No preference"]], row.unit_type_pref);
    var mi = el("input"); mi.type = "date"; mi.id = "rv-movein"; mi.value = row.move_in_date || "";
    var unit = el("select"); unit.id = "rv-unit"; var o0 = el("option", null, "None yet"); o0.value = ""; unit.appendChild(o0);
    var note = el("textarea"); note.id = "rv-note"; note.maxLength = 2000; note.value = row.decision_note || "";
    sb.from("rent_roll").select("unit_id,building,unit_number,floor_plan,status,market_rent").order("building").order("unit_number").then(function (r) {
      (r.data || []).filter(function (u) { return u.status !== "occupied" || u.unit_id === row.offered_unit_id; }).forEach(function (u) {
        var m = /^(\d{3}) /.exec(u.building || ""); var o = el("option", null, (m && /^\d{1,2}$/.test(u.unit_number || "") ? m[1] + "-" : "") + u.unit_number + "  " + (u.floor_plan || "") + "  " + (u.status || "") + (u.market_rent ? "  $" + u.market_rent : ""));
        o.value = u.unit_id; unit.appendChild(o);
      });
      unit.value = row.offered_unit_id || "";
    });
    [fieldOf("Screening", scr), fieldOf("Application fee", fee), fieldOf("Floor plan wanted", pref), fieldOf("Move-in date", mi), fieldOf("Unit offered", unit, "Vacant and notice units"), fieldOf("Decision note (staff only)", note)].forEach(function (f) { c.appendChild(f); });
    var save = el("button", "btn btn-primary", "Save review"); save.type = "button"; save.id = "rv-save";
    var msg = el("div", "msg"); msg.setAttribute("aria-live", "polite");
    save.addEventListener("click", function () {
      save.disabled = true; msg.className = "msg"; msg.textContent = "Saving...";
      sb.from("applications").update({ screening_status: scr.value, fee_status: fee.value, unit_type_pref: pref.value || null, move_in_date: mi.value || null, offered_unit_id: unit.value || null, decision_note: note.value.trim() || null }).eq("id", row.id).select("id").then(function (r) {
        save.disabled = false;
        if (r.error || !r.data || !r.data.length) { msg.className = "msg err"; msg.textContent = r.error && r.error.code === "22023" ? "That looks like an SSN or card number. Remove it." : r.error && r.error.code === "23514" ? "Not saved. One of the choices is not allowed; check the floor plan wanted and fee." : "Not saved. You may not have permission."; return; }
        msg.className = "msg ok"; msg.textContent = "Saved."; loadList();
      });
    });
    c.appendChild(save); c.appendChild(msg);
    return c;
  }
  // ---------- work orders on a repair request ----------
  function workOrderCard(row) {
    var c = el("div", "card"); c.appendChild(el("h2", null, "Work orders"));
    var ul = el("ul", "history"); c.appendChild(ul);
    sb.from("work_orders").select("id,wo_no,status,assignee_name,scheduled_for,total_cost").eq("request_id", row.id).order("created_at").then(function (r) {
      (r.data || []).forEach(function (w) { var li = el("li"); var a = el("a", null, "WO-" + w.wo_no + "  ·  " + w.status.replace("_", " ") + (w.assignee_name ? "  ·  " + w.assignee_name : "") + (w.scheduled_for ? "  ·  " + when(w.scheduled_for) : "")); a.href = "work-orders/#wo=" + w.id; li.appendChild(a); ul.appendChild(li); });
      if (!(r.data || []).length) ul.appendChild(el("li", null, "None yet."));
    });
    var a = el("a", "btn btn-primary", "Create work order"); a.id = "mkwo"; a.href = "work-orders/#new=" + row.id; c.appendChild(a);
    return c;
  }

  // go
  takeMagicLink().then(start, start);
})();
