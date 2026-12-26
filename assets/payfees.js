// Processing fees passed to the payer (updated Dec 26, 2026). Same formulas as the create-checkout Edge Function, which
// recalculates the fee itself; this file only shows the payer the numbers before they go to Stripe.
//   Bank (ACH): exact 0.8% gross-up recovery, Math.min(500, Math.round(baseCents / 124)), max $5.00 ($500 -> $4.03, $1,000 -> $5.00).
//   Card: $0.00 (card surcharges disabled for Visa compliance).
(function () {
  "use strict";
  var LABELS = { us_bank_account: "ACH bank processing fee (0.8%, max $5)", card: "Card processing fee ($0)" };
  function fee(method, baseCents) {
    if (method === "us_bank_account") return Math.min(500, Math.round(baseCents / 124));
    return 0;
  }
  function usd(c) { return "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function chosen(name) {
    var r = document.querySelector('input[name="' + name + '"]:checked');
    return r ? r.value : "";
  }
  // Fill a summary box: base line(s), fee line, total. lines = [[label, cents], ...]
  function summary(box, lines, method) {
    if (!box) return;
    box.textContent = "";
    var base = 0;
    lines.forEach(function (l) { base += l[1]; });
    function row(a, b, cls) { var d = document.createElement("div"); d.className = "feerow" + (cls ? " " + cls : ""); var x = document.createElement("span"); x.textContent = a; var y = document.createElement("span"); y.textContent = b; d.appendChild(x); d.appendChild(y); box.appendChild(d); }
    lines.forEach(function (l) { row(l[0], usd(l[1])); });
    if (!method) { row("Processing fee", "Choose bank or card"); box.hidden = false; return; }
    var f = fee(method, base);
    row(LABELS[method], usd(f));
    row("Total", usd(base + f), "feetotal");
    box.hidden = false;
  }
  window.SCFees = { fee: fee, usd: usd, chosen: chosen, summary: summary, labels: LABELS };
})();
