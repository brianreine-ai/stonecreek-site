// Enter bill (preview). Submits through the submit-bill Edge Function; the list is read from bills_submitted,
// where row level security shows a submitter only their own bills and Brian (is_owner) all of them.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var MAXFILE = 25 * 1024 * 1024, OKTYPE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  var PROP = { stone_creek: "Stone Creek", ost: "OST" };
  var STATUS = { sent_for_approval: "Sent to the office for approval", approved: "Approved", rejected: "Rejected", entered_in_quickbooks: "Entered in QuickBooks" };
  var DELIV = { pending: "Held (not sent yet)", sent: "Sent", failed: "Send failed" };
  var st = { me: null, owner: false };

  function showErr(t) { var e = $("billerr"); e.textContent = t; e.hidden = !t; }
  function safeName(n) { return String(n || "file").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80); }

  function load() {
    $("listmsg").textContent = "Loading...";
    return sb.from("bills_submitted").select("id,bill_no,vendor,amount,bill_date,due_date,property,invoice_number,attachment_path,attachment_name,attachment_link,submitted_by,submitted_by_email,submitted_by_name,status,delivery_status,created_at").order("created_at", { ascending: false }).limit(500).then(function (r) {
      var tb = $("billrows"); tb.textContent = "";
      if (r.error) { $("listmsg").textContent = "Could not load. Try again, or sign in again."; return; }
      var rows = r.data || [];
      $("listh").textContent = st.owner ? "All submitted bills (owner)" : "My submitted bills";
      [].slice.call(document.querySelectorAll(".ownercol")).forEach(function (c) { c.hidden = !st.owner; });
      $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " bill" : " bills") + ", newest first." : "No bills submitted yet.";
      rows.forEach(function (x) {
        var tr = el("tr");
        function td(t) { tr.appendChild(el("td", null, t == null ? "" : String(t))); }
        td("B-" + x.bill_no); td(x.vendor); td(S.money(x.amount)); td(S.day(x.bill_date)); td(S.day(x.due_date)); td(PROP[x.property] || x.property); td(x.invoice_number);
        var a = el("td");
        if (x.attachment_path) {
          var btn = el("button", "small-btn", x.attachment_name || "Open file"); btn.type = "button";
          btn.addEventListener("click", function () {
            sb.storage.from("bill-files").createSignedUrl(x.attachment_path, 120).then(function (s) { if (s.data && s.data.signedUrl) window.open(s.data.signedUrl, "_blank", "noopener"); });
          });
          a.appendChild(btn);
        }
        if (x.attachment_link && /^https?:\/\//i.test(x.attachment_link)) {
          var l = el("a", null, "Link"); l.href = x.attachment_link; l.target = "_blank"; l.rel = "noopener noreferrer"; a.appendChild(l);
        }
        tr.appendChild(a);
        var by = el("td", "ownercol", x.submitted_by_name || x.submitted_by_email || ""); by.hidden = !st.owner; tr.appendChild(by);
        td(STATUS[x.status] || x.status);
        var dv = el("td", "ownercol", DELIV[x.delivery_status] || x.delivery_status); dv.hidden = !st.owner; tr.appendChild(dv);
        tb.appendChild(tr);
      });
    });
  }

  function submit(ev) {
    ev.preventDefault();
    showErr(""); $("billok").hidden = true;
    var vendor = $("vendor").value.trim(), amount = Number($("amount").value), billDate = $("bill_date").value;
    var link = $("attachment_link").value.trim();
    var f = $("attachment").files && $("attachment").files[0];
    if (!vendor) return showErr("Type the vendor.");
    if (!(amount > 0)) return showErr("Type the bill amount.");
    if (!billDate) return showErr("Pick the bill date.");
    if (link && !/^https?:\/\/\S+$/i.test(link)) return showErr("The link must start with http:// or https://.");
    if (f && (f.size > MAXFILE || OKTYPE.indexOf(f.type) < 0)) return showErr("The attachment must be a PDF, JPG, PNG or WEBP file up to 25 MB.");
    var btn = $("billsubmit"); btn.disabled = true; btn.textContent = "Sending...";
    var up = Promise.resolve(null);
    if (f) {
      var path = st.me.uid + "/" + crypto.randomUUID() + "-" + safeName(f.name);
      up = sb.storage.from("bill-files").upload(path, f, { contentType: f.type, upsert: false }).then(function (u) {
        if (u.error) throw new Error("The attachment could not be uploaded.");
        return { path: path, name: f.name };
      });
    }
    up.then(function (att) {
      return sb.auth.getSession().then(function (s) {
        var t = s.data && s.data.session && s.data.session.access_token;
        return fetch(S.config.FUNCTIONS_URL + "/submit-bill", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + t, apikey: S.config.SUPABASE_PUBLISHABLE_KEY },
          body: JSON.stringify({
            action: "submit", vendor: vendor, amount: amount, bill_date: billDate, due_date: $("due_date").value || null,
            expense_account: $("expense_account").value.trim() || null, property: $("property").value,
            invoice_number: $("invoice_number").value.trim() || null, memo: $("memo").value.trim() || null,
            attachment_path: att ? att.path : null, attachment_name: att ? att.name : null, attachment_link: link || null
          })
        }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j, att: att }; }); });
      });
    }).then(function (res) {
      if (!res.ok || !res.j.ok) {
        if (res.att) sb.storage.from("bill-files").remove([res.att.path]);
        showErr(res.j.error || "The bill could not be sent. Try again.");
        return;
      }
      $("billform").reset();
      $("bill_date").value = S.todayISO();
      $("submitted_by").value = st.me.name || "";
      var ok = $("billok"); ok.textContent = "Sent to the office for approval."; ok.hidden = false;
      return load();
    }).catch(function (e) { showErr(e && e.message ? e.message : "The bill could not be sent. Try again."); })
      .then(function () { btn.disabled = false; btn.textContent = "Send for approval"; });
  }

  S.gate(["admin", "manager"]).then(function (me) {
    if (!me) return;
    st.me = me;
    return sb.rpc("can_submit_bill").then(function (c) {
      if (!(c && c.data === true)) { ["app", "nostaff"].forEach(function (id) { $(id).hidden = id !== "nostaff"; }); return; }
      return sb.rpc("is_owner").then(function (o) {
        st.owner = !!(o && o.data === true);
        $("submitted_by").value = me.name || "";
        $("bill_date").value = S.todayISO();
        $("billform").addEventListener("submit", submit);
        return load();
      });
    });
  });
})();
