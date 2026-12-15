// Preview-only staff page-view logger (Dec 15 2026). Loaded only on the preview build (stage1).
// Sends the staff page name to public.usage_log_page_view() once the page is open and a staff login is signed in.
// Never blocks the page; failures are ignored. No IP, no query string, no page contents.
(function () {
  "use strict";
  try {
    var host = location.hostname;
    if (/(^|\.)stonecreekapartmentsslidell\.com$/.test(host)) return; // never on the live site
    var m = /\/staff\/(.*)$/.exec(location.pathname);
    if (!m) return;
    var page = "/staff/" + m[1].replace(/index\.html$/, "");
    var site = /github\.io$/.test(host) ? "preview" : "local";
    function go() {
      var sb = window.SC && SC.sb;
      if (!sb && window.supabase && window.SC_CONFIG) {
        sb = window.supabase.createClient(SC_CONFIG.SUPABASE_URL, SC_CONFIG.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
      }
      if (!sb) return;
      sb.auth.getSession().then(function (r) {
        if (!(r.data && r.data.session)) return;
        return sb.rpc("usage_log_page_view", { p_page: page, p_site: site });
      }).then(null, function () { /* ignore */ });
    }
    if (document.readyState === "complete") setTimeout(go, 800); else window.addEventListener("load", function () { setTimeout(go, 800); });
  } catch (e) { /* ignore */ }
})();
