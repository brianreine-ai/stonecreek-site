// Shared helpers for the Stone Creek staff pages. Security is enforced by row level security in the
// database, never by this file. All data is put on the page with textContent only.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function money(n) {
    if (n == null || n === "") return "";
    var v = Number(n), s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? "-$" : "$") + s;
  }
  function day(d) { if (!d) return ""; var p = String(d).slice(0, 10).split("-"); return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : d; }
  function when(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) + " CT";
  }
  function todayISO() { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  function unitLabel(b, u) { var m = /^(\d{3}) /.exec(b || ""); return (m && /^\d{1,2}$/.test(u || "")) ? m[1] + "-" + u : (u || ""); }
  function fact(dl, k, v) { if (v == null || v === "") return; dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, String(v))); }
  function option(sel, value, text) { var o = el("option", null, text); o.value = value; sel.appendChild(o); return o; }
  function show(ids, id) { ids.forEach(function (s) { var e = $(s); if (e) e.hidden = (s !== id); }); }
  // Gate a page: resolves { role, name, uid } for allowed staff, or shows #needsignin / #nostaff.
  function gate(allowed) {
    return sb.auth.getSession().then(function (r) {
      var sess = r.data && r.data.session;
      if (!sess) { show(["loading", "needsignin", "nostaff", "app"], "needsignin"); return null; }
      // Role and display name are fetched together (one round trip instead of two in a row). Dec 16 2026.
      return Promise.all([sb.rpc("staff_role"), sb.from("staff_roles").select("display_name").eq("user_id", sess.user.id).maybeSingle()]).then(function (a) {
        var rr = a[0], n = a[1];
        var role = rr.error ? null : rr.data;
        if (!role || allowed.indexOf(role) < 0) { show(["loading", "needsignin", "nostaff", "app"], "nostaff"); return null; }
        var name = (n.data && n.data.display_name) || "";
        if ($("whoname")) $("whoname").textContent = name;
        if ($("who")) $("who").hidden = false;
        show(["loading", "needsignin", "nostaff", "app"], "app");
        return { role: role, name: name, uid: sess.user.id, token: sess.access_token };
      });
    });
  }
  var idle;
  function bump() { clearTimeout(idle); idle = setTimeout(function () { sb.auth.signOut().then(function () { location.reload(); }); }, 60 * 60 * 1000); }
  ["click", "keydown", "touchstart"].forEach(function (e) { document.addEventListener(e, bump, { passive: true }); });
  bump();
  window.SC = { sb: sb, $: $, el: el, money: money, day: day, when: when, todayISO: todayISO, unitLabel: unitLabel, fact: fact, option: option, gate: gate, config: C };
})();
