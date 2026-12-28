// Public lease signing page (/lease-sign/?t=token). No login: the secret link is the key. Talks only to the lease-sign Edge Function.
(function () {
  "use strict";
  var C = window.SC_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var token = new URLSearchParams(location.search).get("t") || "";
  var kind = "typed", lease = null, requiredInitials = null;
  function call(body) {
    body.token = token;
    return fetch(C.FUNCTIONS_URL + "/lease-sign", { method: "POST", headers: { "content-type": "application/json", apikey: C.SUPABASE_PUBLISHABLE_KEY }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  var money = function (n) { return "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var day = function (d) { var p = String(d).slice(0, 10).split("-"); return p[1] + "/" + p[2] + "/" + p[0]; };
  var when = function (iso) { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) + " CT"; };
  function msg(t, cls) { var m = $("signmsg"); m.className = "msg" + (cls ? " " + cls : ""); m.textContent = t || ""; }
  function fact(k, v) { var dl = $("facts"); var dt = document.createElement("dt"); dt.textContent = k; var dd = document.createElement("dd"); dd.textContent = v; dl.appendChild(dt); dl.appendChild(dd); }
  // Required tenant initials: shown only when the server says this is a preview lease (review wording).
  function initialsBox(list) {
    requiredInitials = list;
    var wrap = $("reqinit-list"); wrap.textContent = "";
    list.forEach(function (r, i) {
      var d = document.createElement("div"); d.className = "field reqinit-row";
      var lab = document.createElement("label"); lab.htmlFor = "ini-" + r.key;
      lab.textContent = (i + 1) + ". " + r.label + " - type your initials";
      var inp = document.createElement("input"); inp.type = "text"; inp.id = "ini-" + r.key; inp.maxLength = 8; inp.size = 6;
      inp.setAttribute("autocomplete", "off"); inp.setAttribute("aria-required", "true"); inp.style.maxWidth = "6em"; inp.style.textTransform = "uppercase";
      d.appendChild(lab); d.appendChild(inp); wrap.appendChild(d);
    });
    $("reqinit").hidden = false;
  }
  function collectInitials() {
    var out = {}, missing = [];
    requiredInitials.forEach(function (r) {
      var v = ($("ini-" + r.key).value || "").trim();
      if (!/^[A-Za-z][A-Za-z.\-]*$/.test(v)) missing.push(r.label); else out[r.key] = v;
    });
    return { initials: out, missing: missing };
  }
  function show(l) {
    lease = l;
    $("lease").hidden = false; $("testbanner").hidden = !l.is_test;
    $("facts").textContent = "";
    fact("Resident", l.signer_name); fact("Apartment", l.unit_label); fact("Lease term", day(l.start_date) + " to " + day(l.end_date));
    fact("Monthly rent", money(l.monthly_rent)); fact("Security deposit", money(l.security_deposit));
    if (l.status === "signed") {
      $("signarea").hidden = true; $("reqinit").hidden = true; $("done").hidden = false;
      $("done").textContent = "Signed by " + (l.signature_name || l.signer_name) + " on " + when(l.signed_at) + (l.countersigned_at ? ". Countersigned by the office." : ". The office will countersign.") + " Use \"Read the lease (PDF)\" to open your signed copy.";
      $("status").textContent = "This lease is signed. Thank you.";
    } else if (l.status === "declined") {
      $("signarea").hidden = true; $("status").textContent = "This lease was declined. Contact the office if that was a mistake.";
    } else $("status").textContent = "Please read your lease, then sign below.";
  }
  function pdf() {
    var w = window.open("", "_blank");
    call({ action: "pdf" }).then(function (j) { if (j.ok && j.url) { if (w) { w.opener = null; w.location = j.url; } else location.href = j.url; } else { if (w) w.close(); alert(j.error || "Could not open the lease."); } });
  }
  // drawing pad
  var pad = $("pad"), ctx = pad.getContext("2d"), drawing = false, drew = false;
  ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.strokeStyle = "#102040";
  function pos(e) { var r = pad.getBoundingClientRect(); return { x: (e.clientX - r.left) * pad.width / r.width, y: (e.clientY - r.top) * pad.height / r.height }; }
  pad.addEventListener("pointerdown", function (e) { drawing = true; drew = true; pad.setPointerCapture(e.pointerId); var p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); });
  pad.addEventListener("pointermove", function (e) { if (!drawing) return; var p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); });
  ["pointerup", "pointercancel", "pointerleave"].forEach(function (t) { pad.addEventListener(t, function () { drawing = false; }); });
  $("clearpad").addEventListener("click", function () { ctx.clearRect(0, 0, pad.width, pad.height); drew = false; });
  function tab(k) { kind = k; $("tab-typed").setAttribute("aria-pressed", String(k === "typed")); $("tab-drawn").setAttribute("aria-pressed", String(k === "drawn")); $("typed-wrap").hidden = k !== "typed"; $("drawn-wrap").hidden = k !== "drawn"; }
  $("tab-typed").addEventListener("click", function () { tab("typed"); });
  $("tab-drawn").addEventListener("click", function () { tab("drawn"); });
  $("readpdf").addEventListener("click", pdf);
  $("signbtn").addEventListener("click", function () {
    var name = (kind === "typed" ? $("signame").value : $("signame2").value).trim();
    if (name.length < 2) { msg("Please type your full name.", "err"); return; }
    if (kind === "drawn" && !drew) { msg("Please draw your signature.", "err"); return; }
    if (!$("consent").checked) { msg("Please tick the box agreeing to sign electronically.", "err"); return; }
    var ini = null;
    if (requiredInitials) {
      ini = collectInitials();
      if (ini.missing.length) { msg("Please initial every required clause before signing: " + ini.missing.join("; ") + ".", "err"); return; }
    }
    $("signbtn").disabled = true; msg("Signing...");
    call({ action: "sign", signature_kind: kind, signature_name: name, signature_image: kind === "drawn" ? pad.toDataURL("image/png") : undefined, consent: true, initials: ini ? ini.initials : undefined }).then(function (j) {
      $("signbtn").disabled = false;
      if (j.ok) { msg(""); show(j.lease); } else msg(j.error || "Could not sign. Please try again.", "err");
    }).catch(function () { $("signbtn").disabled = false; msg("Could not reach the server. Please try again.", "err"); });
  });
  $("declinebtn").addEventListener("click", function () {
    var reason = window.prompt("Tell the office why you are declining (optional):", "");
    if (reason === null) return;
    call({ action: "decline", reason: reason }).then(function (j) { if (j.ok) { $("signarea").hidden = true; $("status").textContent = "You declined this lease. The office has been notified on its lease list."; } else msg(j.error || "Could not decline.", "err"); });
  });
  if (!/^[0-9a-f]{64}$/.test(token)) { $("status").textContent = "This signing link is not valid. Please contact the office at (985) 781-0149."; return; }
  call({ action: "view" }).then(function (j) { if (j.ok) { show(j.lease); if (j.review && j.required_initials && j.lease.status !== "signed") initialsBox(j.required_initials); } else $("status").textContent = j.error || "Could not load your lease."; }).catch(function () { $("status").textContent = "Could not reach the server. Please try again."; });
})();
