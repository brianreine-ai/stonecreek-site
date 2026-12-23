// Payment result page, "pay my application fee later" form, and staff payment links (?link=<id>).
// No third-party code. Text goes on the page with textContent only.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var F = window.SCFees;
  var $ = function (id) { return document.getElementById(id); };
  var FN = C.FUNCTIONS_URL.replace(/\/$/, "") + "/create-checkout";
  document.querySelectorAll("[data-phone]").forEach(function (a) { a.textContent = C.OFFICE_PHONE_DISPLAY; a.href = "tel:" + C.OFFICE_PHONE_TEL; });
  var q = new URLSearchParams(location.search);
  var s = q.get("s"), k = q.get("k");
  var link = q.get("link") || "";
  function post(body) {
    return fetch(FN, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); });
  }

  if (/^[0-9a-f-]{36}$/i.test(link) && !s) {
    // ---- staff payment link: show the amount, let the resident pick bank or card, show fee + total, then open Stripe ----
    var box = $("linkpay"); box.hidden = false;
    var quote = null;
    function draw() {
      if (!quote) return;
      var lines = [[quote.description || "Payment", quote.amount_cents]];
      F.summary($("linksum"), lines, F.chosen("linkmethod"));
      $("linkgo").disabled = !F.chosen("linkmethod");
    }
    document.querySelectorAll('input[name="linkmethod"]').forEach(function (r) { r.addEventListener("change", draw); });
    post({ kind: "payment_link", action: "quote", payment_id: link }).then(function (x) {
      if (!x.ok) throw new Error(x.d.error || "This payment link could not be opened. Please call the office.");
      quote = x.d;
      var what = quote.payment_kind === "rent" ? "Rent" : quote.payment_kind === "deposit" ? "Security deposit" : "Payment";
      $("linkdesc").textContent = what + ": " + F.usd(quote.amount_cents) + (quote.description ? " (" + quote.description + ")" : "");
      draw();
    }).catch(function (e) { $("linkerr").textContent = e.message; $("linkerr").hidden = false; });
    $("linkgo").addEventListener("click", function () {
      var method = F.chosen("linkmethod");
      var err = $("linkerr"); err.hidden = true;
      if (!method) { err.textContent = "Choose bank account (ACH) or credit/debit card."; err.hidden = false; return; }
      $("linkgo").disabled = true;
      post({ kind: "payment_link", action: "start", payment_id: link, payment_method_choice: method }).then(function (x) {
        if (!x.ok || !x.d.url) throw new Error(x.d.error || "We could not start the payment. Please call the office.");
        location.href = x.d.url;
      }).catch(function (e) { err.textContent = e.message; err.hidden = false; $("linkgo").disabled = false; });
    });
    return;
  }

  if (s === "ok") $("ok").hidden = false;
  else {
    if (s === "cancel") $("cancel").hidden = false;
    if (k === "application_fee" || !s) $("appfee").hidden = false;
  }
  if (!C.ONLINE_PAYMENTS) { $("appfee").hidden = true; }
  var ref = q.get("ref"); if (ref && /^A-?\d{1,9}$/i.test(ref)) $("ref").value = ref;

  // Application fees: card only. Show $50 + $25 and the card processing fee before continuing (amounts from the database).
  if (F && !$("appfee").hidden && C.SUPABASE_URL) {
    fetch(C.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/rpc/public_app_fee", { method: "POST", headers: { "content-type": "application/json", apikey: C.SUPABASE_PUBLISHABLE_KEY }, body: "{}" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !(d.cents > 0)) return;
        var lines = [["Application fee", d.cents]];
        if (d.admin_cents > 0) lines.push(["Administrative fee", d.admin_cents]);
        F.summary($("appsum"), lines, "card");
      }).catch(function () {});
  }

  $("go").addEventListener("click", function () {
    var err = $("error"); err.hidden = true;
    var btn = $("go"); btn.disabled = true;
    post({ kind: "application_fee", application_ref: $("ref").value.trim(), email: $("email").value.trim(), payment_method_choice: "card" })
      .then(function (x) {
        if (!x.ok || !x.d.url) throw new Error(x.d.error || "We could not start the payment. Please call the office.");
        location.href = x.d.url;
      }).catch(function (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; });
  });
})();
