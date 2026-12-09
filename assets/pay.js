// Payment result page + "pay my application fee later" form. No third-party code. Text goes on the page with textContent only.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  document.querySelectorAll("[data-phone]").forEach(function (a) { a.textContent = C.OFFICE_PHONE_DISPLAY; a.href = "tel:" + C.OFFICE_PHONE_TEL; });
  var q = new URLSearchParams(location.search);
  var s = q.get("s"), k = q.get("k");
  if (s === "ok") $("ok").hidden = false;
  else {
    if (s === "cancel") $("cancel").hidden = false;
    if (k === "application_fee" || !s) $("appfee").hidden = false;
  }
  if (!C.ONLINE_PAYMENTS) { $("appfee").hidden = true; }
  var ref = q.get("ref"); if (ref && /^A-?\d{1,9}$/i.test(ref)) $("ref").value = ref;
  $("go").addEventListener("click", function () {
    var err = $("error"); err.hidden = true;
    var btn = $("go"); btn.disabled = true;
    fetch(C.FUNCTIONS_URL.replace(/\/$/, "") + "/create-checkout", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "application_fee", application_ref: $("ref").value.trim(), email: $("email").value.trim() })
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        if (!x.ok || !x.d.url) throw new Error(x.d.error || "We could not start the payment. Please call the office.");
        location.href = x.d.url;
      }).catch(function (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; });
  });
})();
