// Shared staff header + section nav for every /staff/ page (same tiles, same menu everywhere).
// Load after sc-common.js (sub-pages) or before staff.js (/staff/). Builds DOM with textContent only.
// Visibility by role is cosmetic; row level security in the database is what protects the data.
(function () {
  "use strict";
  var me = document.currentScript && document.currentScript.src;
  var STAFF = me ? new URL("../staff/", me).href : "/staff/";
  var here = location.href.split("#")[0].split("?")[0];
  var onIndex = here === STAFF || here === STAFF + "index.html";
  // One list for every page. kind = tab handled by staff.js on /staff/ itself.
  var SECTIONS = [
    { id: "tab-app", label: "Applications", kind: "application", hash: "#applications", count: "count-app", roles: ["admin", "manager"], table: "applications" },
    { id: "tab-mnt", label: "Repair requests", kind: "maintenance", hash: "#repairs", count: "count-mnt", roles: ["admin", "manager", "maintenance"], table: "maintenance_requests" },
    { id: "tab-tours", label: "Showings", href: "tours/", roles: ["admin", "manager"] },
    { id: "tab-leases", label: "Lease signing", href: "leases/", roles: ["admin", "manager"] },
    { id: "tab-movein", label: "Move-in checklist", href: "move-in/", roles: ["admin", "manager"] },
    { id: "tab-wo", label: "Work orders", href: "work-orders/", roles: ["admin", "manager", "maintenance", "finance"] },
    { id: "tab-plant", label: "Plant log", href: "plant-log/", roles: ["admin", "manager", "maintenance", "finance"] },
    { id: "tab-plog", label: "Property log", href: "property-log/", roles: ["admin", "manager", "maintenance", "finance"] },
    { id: "tab-mlog", label: "Maintenance log", href: "maintenance-log/", roles: ["admin", "manager", "maintenance", "finance"] },
    { id: "tab-ten", label: "Tenants", href: "tenants/", roles: ["admin", "manager", "finance"] },
    { id: "tab-rc", label: "Rent collection", href: "rent-collection/", roles: ["admin", "manager", "finance"] },
    { id: "tab-delq", label: "Delinquency", href: "delinquency/", roles: ["admin", "manager", "finance"] },
    { id: "tab-lease", label: "Expirations and renewals", href: "lease-expirations/", roles: ["admin", "manager", "finance"] },
    { id: "tab-rr", label: "Rent roll", href: "rent-roll/", roles: ["admin", "manager", "finance"] },
    { id: "tab-pay", label: "Payments", href: "payments/", roles: ["admin", "manager", "finance"] },
    { id: "tab-rcpt", label: "Receipts", href: "receipts/", roles: ["admin", "manager", "finance"] },
    { id: "tab-moves", label: "Move-ins and outs", href: "moves/", roles: ["admin", "manager", "finance"] },
    { id: "tab-occ", label: "Occupancy", href: "occupancy/", roles: ["admin", "manager", "finance"] },
    { id: "tab-pbr", label: "More reports", href: "pb-reports/", roles: ["admin", "manager", "finance"] },
    { id: "tab-acct", label: "Accounting", href: "accounting/", roles: ["admin", "manager", "finance"] },
    { id: "tab-clara", label: "Clara AI", href: "clara/", roles: ["admin", "manager", "finance"] },
    // Enter bill (preview): owner, admin, manager and staff_owner_view (staff_role reports it as admin); can_submit_bill() decides.
    { id: "tab-bill", label: "Enter bill", href: "enter-bill/", roles: ["admin", "manager"] },
    // Owner view: shown when public.can_view_owner() is true: the owner (Brian) or the staff_owner_view bot role (view only).
    // The database enforces it either way.
    { id: "tab-owner", label: "Owner view", href: "owner/", roles: [], owner: true },
    { id: "tab-books", label: "Owner books", href: "owner-books/", roles: [], owner: true },
    // Staff usage (preview, Dec 15 2026): owner or staff_owner_view, same gate as Owner view. Database enforces it.
    { id: "tab-usage", label: "Staff usage", href: "usage/", roles: [], owner: true, previewOnly: true },
  ];
  // ---------- preview/test records ----------
  // Rows made on the preview site (is_preview = true, set by the server from the request origin) are hidden on the live site
  // unless "Show preview/test records" is on. On the preview/local sites they show by default.
  var LIVE = /(^|\.)stonecreekapartmentsslidell\.com$/.test(location.hostname);
  function showPv() { var v = null; try { v = localStorage.getItem("sc_show_preview"); } catch (e) { /* ignore */ } return v == null ? !LIVE : v === "1"; }
  function setPv(on) { try { localStorage.setItem("sc_show_preview", on ? "1" : "0"); } catch (e) { /* ignore */ } }
  function pvq(q) { return showPv() ? q : q.eq("is_preview", false); }
  function pvBadge() { var b = el("span", "badge pv", "PREVIEW"); b.title = "Made on the preview site, not a real request"; return b; }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }

  // ---------- section tiles ----------
  function buildNav() {
    var nav = document.getElementById("staffnav");
    if (!nav) return;
    nav.textContent = ""; nav.className = "tabs"; nav.setAttribute("aria-label", "Staff sections");
    SECTIONS.forEach(function (s) {
      if (s.previewOnly && LIVE) return; // preview-only pages (Staff usage) are not on the live site
      var t;
      if (s.kind && onIndex) { t = el("button", "tab"); t.type = "button"; t.setAttribute("data-kind", s.kind); }
      else {
        t = el("a", "tab"); t.href = s.kind ? STAFF + s.hash : STAFF + s.href;
        if (!s.kind && here.indexOf(STAFF + s.href) === 0) t.setAttribute("aria-current", "page");
      }
      t.id = s.id; t.hidden = true;
      t.appendChild(el("span", "tab-label", s.label));
      if (s.count) { var c = el("span", "count"); c.id = s.count; t.appendChild(c); }
      nav.appendChild(t);
    });
  }

  // ---------- header: name + small menu ----------
  function buildMenu() {
    var who = document.getElementById("who");
    if (!who || who.getAttribute("data-menu")) return;
    who.setAttribute("data-menu", "1");
    var name = document.getElementById("whoname");
    var wrap = el("div", "acct");
    var btn = el("button", "kebab"); btn.type = "button";
    btn.setAttribute("aria-label", "Account menu"); btn.setAttribute("aria-haspopup", "true"); btn.setAttribute("aria-expanded", "false");
    btn.appendChild(el("span", null, "\u22EE")); btn.firstChild.setAttribute("aria-hidden", "true");
    var menu = el("div", "acct-menu"); menu.hidden = true; menu.setAttribute("role", "menu");
    function add(node) { node.setAttribute("role", "menuitem"); node.classList.add("acct-item"); menu.appendChild(node); }
    if (!onIndex) { var off = el("a", null, "Office home"); off.href = STAFF; add(off); }
    // Existing buttons on /staff/ (staff.js wires them); links on sub-pages.
    var pw = document.getElementById("open-password");
    if (pw) { pw.className = ""; add(pw); } else { var a = el("a", null, "Change password"); a.href = STAFF + "#password"; add(a); }
    var pvb = el("button", null, ""); pvb.type = "button"; pvb.id = "toggle-preview";
    function pvLabel() { pvb.textContent = "Preview/test records: " + (showPv() ? "shown" : "hidden"); pvb.setAttribute("aria-pressed", String(showPv())); }
    pvLabel();
    pvb.addEventListener("click", function () { setPv(!showPv()); location.reload(); });
    add(pvb);
    var so = document.getElementById("signout");
    if (so) { so.className = ""; add(so); }
    else {
      so = el("button", null, "Sign out"); so.type = "button";
      so.addEventListener("click", function () { if (window.SC && SC.sb) SC.sb.auth.signOut().then(function () { location.href = STAFF; }); else location.href = STAFF; });
      add(so);
    }
    // drop the old inline "Office" button on sub-pages
    [].slice.call(who.querySelectorAll("a.btn")).forEach(function (x) { x.remove(); });
    who.textContent = "";
    if (name) { name.className = "whoname"; who.appendChild(name); }
    wrap.appendChild(btn); wrap.appendChild(menu); who.appendChild(wrap);
    function close() { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); }
    btn.addEventListener("click", function (e) { e.stopPropagation(); var open = menu.hidden; menu.hidden = !open; btn.setAttribute("aria-expanded", String(open)); if (open) { var f = menu.querySelector(".acct-item:not([hidden])"); if (f) f.focus(); } });
    menu.addEventListener("click", function () { close(); });
    document.addEventListener("click", function (e) { if (!wrap.contains(e.target)) close(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !menu.hidden) { close(); btn.focus(); } });
  }

  // ---------- toolbar: Refresh as a small icon button ----------
  function iconRefresh() {
    [].slice.call(document.querySelectorAll(".toolbar #refresh, .toolbar [data-refresh]")).forEach(function (b) {
      b.className = "icon-btn"; b.setAttribute("aria-label", "Refresh"); b.title = "Refresh"; b.textContent = "";
      var s = el("span", null, "\u21BB"); s.setAttribute("aria-hidden", "true"); b.appendChild(s);
    });
  }

  // ---------- role: show the tiles this role can use (+ "new" counts on sub-pages) ----------
  function applyRole(role, client) {
    SECTIONS.forEach(function (s) { var t = document.getElementById(s.id); if (t) t.hidden = s.roles.indexOf(role) < 0; });
    var cl = client || (window.SC && SC.sb);
    var ots = SECTIONS.filter(function (s) { return s.owner; }).map(function (s) { return document.getElementById(s.id); }).filter(Boolean);
    if (ots.length && cl) cl.rpc("can_view_owner").then(function (r) { ots.forEach(function (ot) { ot.hidden = !(r && r.data === true); }); });
    if (onIndex || !(window.SC && SC.sb)) return; // staff.js fills counts on /staff/
    SECTIONS.forEach(function (s) {
      if (!s.table || s.roles.indexOf(role) < 0) return;
      pvq(SC.sb.from(s.table).select("id", { count: "exact", head: true }).eq("status", "new")).then(function (r) {
        var c = document.getElementById(s.count); if (c) c.textContent = r.error ? "" : (r.count ? r.count + " new" : "0 new");
      });
    });
  }
  // Sub-pages: hook the shared gate so tiles follow the signed-in role.
  if (window.SC && typeof SC.gate === "function" && !SC.gate.__nav) {
    var g = SC.gate;
    SC.gate = function (allowed) { return g(allowed).then(function (me) { if (me) applyRole(me.role); return me; }); };
    SC.gate.__nav = true;
  }

  function init() { buildNav(); buildMenu(); iconRefresh(); }
  init(); // this script sits at the end of <body>, so the header and #staffnav already exist
  window.SCNav = { applyRole: applyRole, sections: SECTIONS, pvq: pvq, pvBadge: pvBadge, showPv: showPv };
})();
