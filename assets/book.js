// Public "Book a showing" flow. Reads open slots via RPC tour_open_slots (holidays in tour_blackouts are left out)
// and sends the request to the submit-tour Edge Function, which saves it (the database checks the slot, blocks
// double-booking and SSN-like text) and emails the leasing office. Never emails or texts the visitor.
(function () {
  "use strict";
  var C = window.SC_CONFIG || {};
  var API = (C.SUPABASE_URL || "").replace(/\/$/, "") + "/rest/v1";
  var H = { apikey: C.SUPABASE_PUBLISHABLE_KEY, "content-type": "application/json" };
  var TZ = "America/Chicago";
  function $(s) { return document.querySelector(s); }
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  document.querySelectorAll("[data-phone]").forEach(function (a) { if (C.OFFICE_PHONE_TEL) { a.href = "tel:" + C.OFFICE_PHONE_TEL; if (a.textContent.indexOf("Call") === 0) a.textContent = "Call " + C.OFFICE_PHONE_DISPLAY; else a.textContent = C.OFFICE_PHONE_DISPLAY; } });
  var st = { slots: [], day: null, slot: null };
  var dayKey = function (iso) { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso)); };
  var fmt = function (iso, o) { return new Date(iso).toLocaleString("en-US", Object.assign({ timeZone: TZ }, o)); };

  var plan = new URLSearchParams(location.search).get("plan");
  if (plan && [].some.call($("#floor_plan").options, function (o) { return o.value === plan; })) $("#floor_plan").value = plan;

  function press(box, btn) { box.querySelectorAll(".chip").forEach(function (b) { b.setAttribute("aria-pressed", b === btn ? "true" : "false"); }); }
  function renderDays() {
    var box = $("#days"); box.textContent = "";
    var days = []; st.slots.forEach(function (s) { var k = dayKey(s.slot_start); if (days.indexOf(k) < 0) days.push(k); });
    if (!days.length) { box.appendChild(el("p", "hint", "No open times online right now. Please call the office.")); return; }
    days.forEach(function (k) {
      var first = st.slots.filter(function (s) { return dayKey(s.slot_start) === k; })[0];
      var b = el("button", "chip"); b.type = "button"; b.setAttribute("aria-pressed", "false"); b.setAttribute("data-day", k);
      b.appendChild(document.createTextNode(fmt(first.slot_start, { weekday: "short" })));
      b.appendChild(el("small", null, fmt(first.slot_start, { month: "short", day: "numeric" })));
      b.addEventListener("click", function () { st.day = k; st.slot = null; press(box, b); renderTimes(); });
      box.appendChild(b);
    });
  }
  function renderTimes() {
    var box = $("#times"); box.textContent = "";
    st.slots.filter(function (s) { return dayKey(s.slot_start) === st.day; }).forEach(function (s) {
      var b = el("button", "chip", fmt(s.slot_start, { hour: "numeric", minute: "2-digit" })); b.type = "button";
      b.setAttribute("aria-pressed", "false"); b.setAttribute("data-slot", s.slot_start);
      b.addEventListener("click", function () { st.slot = s.slot_start; press(box, b); });
      box.appendChild(b);
    });
  }
  function loadSlots() {
    return fetch(API + "/rpc/tour_open_slots", { method: "POST", headers: H, body: JSON.stringify({ p_property: "stone-creek", p_days: 14 }) })
      .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(function (rows) { st.slots = rows || []; renderDays(); if (st.day) { renderTimes(); } })
      .catch(function () { $("#days").textContent = ""; $("#days").appendChild(el("p", "hint", "Online booking is not available right now. Please call the office.")); });
  }
  function err(t) { var m = $("#msg"); m.className = "msg err"; m.textContent = t; }

  $("#formwrap").addEventListener("submit", function (e) {
    e.preventDefault();
    if ($("#website").value) return; // bot trap
    var name = $("#full_name").value.trim(), phone = $("#phone").value.trim(), email = $("#email").value.trim(), notes = $("#notes").value.trim();
    if (!st.slot) return err("Please pick a day and a time.");
    if (name.length < 2) return err("Please enter your name.");
    if (phone.replace(/\D/g, "").length < 10) return err("Please enter a 10-digit phone number.");
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("Please check your email address.");
    if (/\b\d{3}-?\d{2}-?\d{4}\b/.test(notes + " " + name) || /\b(?:\d[ -]?){13,19}\b/.test(notes)) return err("Please do not include Social Security or card numbers.");
    if (!tsToken) return err("Please complete the spam check below, then try again.");
    var btn = $("#submit"); btn.disabled = true; btn.textContent = "Sending…"; $("#msg").textContent = "";
    var body = { floor_plan: $("#floor_plan").value, slot_start: st.slot, full_name: name, phone: phone, email: email || null, notes: notes || null };
    var FN = (C.FUNCTIONS_URL || "").replace(/\/$/, "") + "/submit-tour";
    fetch(FN, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.assign({ website: $("#website").value, turnstile: tsToken }, body)) })
      .then(function (r) {
        tsToken = ""; if (window.turnstile) try { window.turnstile.reset(); } catch (e) {}
        if (r.ok) {
          var when = fmt(st.slot, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
          var d = $("#done"); d.textContent = "";
          d.appendChild(el("strong", null, "Request received: " + when + " (Central time)."));
          d.appendChild(el("p", null, "This time is held for you. The leasing office will call or text " + phone + " to confirm. Bring a photo ID. To change it, call " + (C.OFFICE_PHONE_DISPLAY || "the office") + "."));
          var a = el("a", "btn btn-ghost", "Next: apply online"); a.href = "../apply/"; d.appendChild(a);
          d.hidden = false; $("#formwrap").hidden = true; d.focus(); window.scrollTo(0, 0);
          return;
        }
        return r.json().catch(function () { return {}; }).then(function (j) {
          btn.disabled = false; btn.textContent = "Request this showing";
          if (j.code === "23505") { err("Sorry, that time was just taken. Please pick another."); st.slot = null; loadSlots(); return; }
          err(j.code === "22023" && (j.error || j.message) ? (j.error || j.message) : "Something went wrong. Please call the office.");
        });
      })
      .catch(function () { tsToken = ""; if (window.turnstile) try { window.turnstile.reset(); } catch (e) {} btn.disabled = false; btn.textContent = "Request this showing"; err("Could not reach the booking system. Please call the office."); });
  });
  loadSlots();
  // Spam check (Cloudflare Turnstile, same site key as the application and repair forms)
  var tsToken = "";
  if (C.TURNSTILE_SITE_KEY) {
    window.__scTsLoaded = function () {
      window.turnstile.render("#turnstile", { sitekey: C.TURNSTILE_SITE_KEY, callback: function (t) { tsToken = t; }, "expired-callback": function () { tsToken = ""; }, "error-callback": function () { tsToken = ""; } });
    };
    var ts = document.createElement("script");
    ts.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__scTsLoaded";
    ts.async = true; ts.defer = true; document.head.appendChild(ts);
  }
})();
