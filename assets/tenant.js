// Stone Creek resident portal (invite only). Tenants only reach their own data through tenant_* database
// functions that check auth.uid(); they have no direct table access. Text goes on the page with textContent only.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var startHash = location.hash || "";
  var linkType = (/[#&]type=([a-z_]+)/.exec(startHash) || [])[1] || "";
  var linkError = /[#&]error_description=([^&]+)/.exec(startHash);
  var sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" }
  });
  var CAT = { plumbing: "Plumbing", electrical: "Electrical", heating_cooling: "Heating or A/C", appliance: "Appliance", washer_dryer: "Washer or dryer",
    doors_locks_windows: "Doors, locks or windows", pests: "Pests", walls_floors_ceilings: "Walls, floors or ceiling", smoke_detector: "Smoke detector", other: "Other" };
  var STATUS = { new: "Received", seen: "Seen by the office", scheduled: "Scheduled", in_progress: "In progress", done: "Done", cancelled: "Cancelled" };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function show(id) { ["loading", "signin", "setpw", "notlinked", "app"].forEach(function (s) { $(s).hidden = (s !== id); }); $("who").hidden = !(id === "app" || id === "notlinked" || id === "setpw"); }
  function err(id, m) { $(id).textContent = m || ""; $(id).hidden = !m; }
  function money(n) { return n == null ? "" : "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function day(d) { if (!d) return ""; var p = String(d).split("-"); return p.length === 3 ? p[1] + "/" + p[2] + "/" + p[0] : d; }
  function when(iso) { return iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }
  function fact(dl, k, v) { if (v == null || v === "") return; dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, String(v))); }
  function clearHash() { if (location.hash) history.replaceState(null, "", location.pathname + location.search); }

  $("signinform").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("signinerr"); $("signinbtn").disabled = true;
    sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value }).then(function (r) {
      $("signinbtn").disabled = false; $("password").value = "";
      if (r.error) { err("signinerr", "That email and password did not work."); return; }
      route();
    });
  });
  $("forgot").addEventListener("click", function () {
    var em = $("email").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { $("forgotmsg").textContent = "Type your email above first."; return; }
    $("forgotmsg").textContent = "Sending...";
    fetch(C.FUNCTIONS_URL.replace(/\/$/, "") + "/tenant-reset", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: em })
    }).then(function () {
      $("forgotmsg").textContent = "If that email has a login, a reset link is on its way. Check your inbox and junk mail. It works for 1 hour.";
    }, function () {
      $("forgotmsg").textContent = "Could not send right now. Please try again in a minute, or call the office.";
    });
  });
  $("setpwform").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("setpwerr");
    var a = $("pw1").value, b = $("pw2").value;
    if (a.length < 10) { err("setpwerr", "Use at least 10 characters."); return; }
    if (a !== b) { err("setpwerr", "The two passwords do not match."); return; }
    $("setpwbtn").disabled = true;
    sb.auth.updateUser({ password: a }).then(function (r) {
      $("setpwbtn").disabled = false; $("pw1").value = ""; $("pw2").value = "";
      if (r.error) { err("setpwerr", /weak|pwned|leaked/i.test(r.error.message || "") ? "Pick a harder password." : "Could not save. Ask the office for a new link."); return; }
      linkType = ""; route();
    });
  });
  $("signout").addEventListener("click", function () { sb.auth.signOut().then(function () { location.reload(); }); });
  sb.auth.onAuthStateChange(function (event) { if (event === "PASSWORD_RECOVERY") { linkType = "recovery"; show("setpw"); } });

  $("repairform").addEventListener("submit", function (ev) {
    ev.preventDefault(); err("repairerr"); $("repairmsg").textContent = "";
    var cat = $("r-cat").value, desc = $("r-desc").value.trim(), ph = $("r-phone").value.trim();
    if (!cat) { err("repairerr", "Choose what needs fixing."); return; }
    if (desc.length < 5) { err("repairerr", "Tell us a little more about the problem."); return; }
    if (ph.replace(/\D/g, "").length < 7) { err("repairerr", "Type a phone number we can call."); return; }
    $("repairbtn").disabled = true;
    sb.rpc("tenant_submit_request", { p_category: cat, p_urgency: $("r-urg").value, p_description: desc, p_permission_to_enter: $("r-enter").value, p_pets_in_unit: $("r-pets").checked, p_phone: ph }).then(function (r) {
      $("repairbtn").disabled = false;
      if (r.error) { err("repairerr", r.error.code === "22023" ? "Please remove any Social Security, bank or card numbers." : (r.error.code === "P0001" ? r.error.message : "Could not send. Please call the office.")); return; }
      $("repairmsg").className = "msg ok"; $("repairmsg").textContent = "Sent. Your request number is #" + r.data + ".";
      $("repairform").reset(); loadRequests();
    });
  });

  function loadRequests() {
    sb.rpc("tenant_requests").then(function (r) {
      var ul = $("myreq"); ul.textContent = "";
      (r.data || []).forEach(function (m) {
        var li = el("li"); li.appendChild(el("strong", null, "#" + m.ticket_no + "  " + (CAT[m.category] || m.category) + "  ·  " + (STATUS[m.status] || m.status)));
        li.appendChild(el("div", "hint", "Sent " + when(m.created_at) + " CT" + (m.scheduled_for ? "  ·  Scheduled " + when(m.scheduled_for) + " CT" : "") + (m.completed_at ? "  ·  Done " + when(m.completed_at) + " CT" : "")));
        li.appendChild(el("div", null, (m.description || "").slice(0, 160)));
        ul.appendChild(li);
      });
      if (!(r.data || []).length) ul.appendChild(el("li", null, "No requests yet."));
    });
  }

  // ---- online rent payment (Stripe Checkout, test mode). The server picks the lease and checks the login; we only send an amount. ----
  var PAYST = { pending: "Not finished", processing: "Processing (bank payment)", succeeded: "Paid", failed: "Failed", expired: "Expired", refunded: "Refunded", partially_refunded: "Partly refunded" };
  function usd(c) { return "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function loadPayments() {
    sb.from("stripe_payments").select("id, created_at, kind, description, amount_cents, status, method, paid_at").neq("status", "expired").order("created_at", { ascending: false }).limit(20).then(function (r) {
      var ul = $("mypay"); ul.textContent = "";
      (r.data || []).forEach(function (p) {
        var li = el("li"); li.appendChild(el("strong", null, usd(p.amount_cents) + "  ·  " + (PAYST[p.status] || p.status)));
        li.appendChild(el("div", "hint", (p.description || "Payment") + "  ·  " + when(p.paid_at || p.created_at) + " CT" + (p.method === "us_bank_account" ? "  ·  Bank" : p.method === "card" ? "  ·  Card" : "")));
        ul.appendChild(li);
      });
      if (!(r.data || []).length) ul.appendChild(el("li", null, "No online payments yet."));
    });
  }
  // Processing fee preview (the server recalculates it). The resident picks bank or card here, before Stripe opens.
  var F = window.SCFees;
  function payPreview() {
    var amt = Number($("pay-amt").value.replace(/[$,\s]/g, ""));
    if (!F || !isFinite(amt) || amt < 1 || amt > 10000) { if ($("paysum")) $("paysum").hidden = true; return; }
    F.summary($("paysum"), [["Rent", Math.round(amt * 100)]], F.chosen("paymethod"));
  }
  $("pay-amt").addEventListener("input", payPreview);
  document.querySelectorAll('input[name="paymethod"]').forEach(function (r) { r.addEventListener("change", payPreview); });
  $("paybtn").addEventListener("click", function () {
    err("payerr"); $("paymsg").textContent = "";
    var amt = Number($("pay-amt").value.replace(/[$,\s]/g, ""));
    if (!isFinite(amt) || amt < 1 || amt > 10000) { err("payerr", "Type an amount between $1 and $10,000."); return; }
    var method = F ? F.chosen("paymethod") : "";
    if (!method) { err("payerr", "Choose bank account (ACH) or credit/debit card."); return; }
    $("paybtn").disabled = true;
    sb.auth.getSession().then(function (r) {
      var sess = r.data && r.data.session;
      if (!sess) { location.reload(); return; }
      return fetch(C.FUNCTIONS_URL.replace(/\/$/, "") + "/create-checkout", {
        method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + sess.access_token, apikey: C.SUPABASE_PUBLISHABLE_KEY },
        body: JSON.stringify({ kind: "rent", amount: amt, payment_method_choice: method })
      }).then(function (x) { return x.json().catch(function () { return {}; }).then(function (d) { return { ok: x.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok || !x.d.url) { err("payerr", x.d.error || "Could not start the payment. Please call the office."); $("paybtn").disabled = false; return; }
          location.href = x.d.url;
        });
    }).catch(function () { err("payerr", "Could not start the payment. Please call the office."); $("paybtn").disabled = false; });
  });

  function route() {
    sb.auth.getSession().then(function (r) {
      var sess = r.data && r.data.session;
      if (!sess) { show("signin"); if (linkError) err("signinerr", "That link has expired or was already used. Ask the office for a new one."); return; }
      $("whoname").textContent = sess.user.email || "";
      if (linkType === "invite" || linkType === "recovery" || linkType === "magiclink") { clearHash(); show("setpw"); return; }
      clearHash();
      sb.rpc("tenant_me").then(function (x) {
        var me = x.data;
        if (x.error || !me) { show("notlinked"); return; }
        $("hello").textContent = "Welcome, " + me.name;
        var box = $("leases"); box.textContent = "";
        (me.leases || []).forEach(function (l) {
          var c = el("div", "card"); c.appendChild(el("h2", null, "Unit " + l.unit + (me.property ? "  ·  " + me.property.name : "")));
          var dl = el("dl", "facts");
          fact(dl, "Floor plan", l.floor_plan); fact(dl, "Bedrooms / baths", l.bedrooms != null ? l.bedrooms + " / " + l.bathrooms : "");
          fact(dl, "Lease start", day(l.start_date)); fact(dl, "Lease end", day(l.end_date)); fact(dl, "Monthly rent", money(l.rent));
          fact(dl, "Deposit on file", money(l.deposit)); fact(dl, "On the lease", (l.household || []).join(", "));
          c.appendChild(dl); box.appendChild(c);
        });
        if (me.property) { var oc = el("p", "hint", "Office: " + (me.property.address || "") + (me.property.phone ? "  ·  " + me.property.phone : "")); box.appendChild(oc); }
        $("paycard").hidden = !C.ONLINE_PAYMENTS;
        if (C.ONLINE_PAYMENTS && (me.leases || []).length === 1) { $("payform").hidden = false; $("pay-amt").value = me.leases[0].rent != null ? Number(me.leases[0].rent).toFixed(2) : ""; }
        else { $("payform").hidden = true; if (C.ONLINE_PAYMENTS) $("paymsg").textContent = "To pay online, please call the office so we can link your lease."; }
        show("app"); loadRequests(); loadPayments();
      });
    });
  }
  // Reset link sent from rent@: /tenant/?token_hash=...&type=recovery opens "Set your password".
  function takeRecoveryLink() {
    var q = new URLSearchParams(location.search);
    var th = q.get("token_hash");
    if (!th || q.get("type") !== "recovery") return Promise.resolve();
    history.replaceState(null, "", location.pathname);
    return sb.auth.verifyOtp({ token_hash: th, type: "recovery" }).then(function (r) {
      if (r.error) { linkError = "expired"; return; }
      linkType = "recovery";
    });
  }
  // let the client read any link tokens first
  takeRecoveryLink().then(function () { setTimeout(route, 0); });
  var idle;
  function bump() { clearTimeout(idle); idle = setTimeout(function () { sb.auth.signOut().then(function () { location.reload(); }); }, 60 * 60 * 1000); }
  ["click", "keydown", "touchstart"].forEach(function (e) { document.addEventListener(e, bump, { passive: true }); });
  bump();
})();
