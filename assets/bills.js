// Enter bill (preview). Submits through the submit-bill Edge Function; the list is read from bills_submitted,
// where row level security shows a submitter only their own bills and Brian (is_owner) all of them.
// Vendor, account, class and terms are picked from the QuickBooks code lists (bill_qbo_* tables, readable only by
// logins that may submit bills). The QuickBooks lists are not in any static file.
(function () {
  "use strict";
  var S = window.SC, sb = S.sb, $ = S.$, el = S.el;
  var MAXFILE = 25 * 1024 * 1024, OKTYPE = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  var PROP = { stone_creek: "Stone Creek", ost: "OST" };
  var STATUS = { sent_for_approval: "Sent to the office for approval", approved: "Approved", rejected: "Rejected", entered_in_quickbooks: "Entered in QuickBooks" };
  var DELIV = { pending: "Held (not sent yet)", sent: "Sent", failed: "Send failed" };
  var st = { me: null, owner: false, classes: [], picked: { vendor: null, account: null } };

  function showErr(t) { var e = $("billerr"); e.textContent = t; e.hidden = !t; }
  function safeName(n) { return String(n || "file").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80); }
  function likeSafe(q) { return q.replace(/[\\%_,()]/g, " ").trim(); }

  // ---------- QuickBooks code lists ----------
  function loadCodes() {
    return Promise.all([
      sb.from("bill_qbo_classes").select("id,name,default_for_property").order("name"),
      sb.from("bill_qbo_terms").select("id,name").order("name")
    ]).then(function (r) {
      st.classes = (r[0].data || []);
      var cs = $("qbo_class"); cs.textContent = "";
      st.classes.forEach(function (c) { S.option(cs, c.id, c.name); });
      var ts = $("qbo_terms");
      (r[1].data || []).forEach(function (t) { S.option(ts, t.id, t.name); });
      defaultClass();
      if (!st.classes.length) showErr("The QuickBooks code lists could not be loaded. Try Refresh or sign in again.");
    });
  }
  function defaultClass() {
    var p = $("property").value;
    var c = st.classes.filter(function (x) { return x.default_for_property === p; })[0];
    if (c) $("qbo_class").value = c.id;
  }

  // Type-ahead: empty box shows the top-25 list; typing searches the full QuickBooks list by name.
  function typeahead(kind, inputId, hiddenId, listId, table, sub) {
    var input = $(inputId), hidden = $(hiddenId), list = $(listId), items = [], active = -1, timer = null, seq = 0;
    function close() { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; }
    function pick(x) {
      st.picked[kind] = { id: x.id, name: x.name };
      input.value = x.name; hidden.value = x.id; input.classList.add("ta-picked"); close();
    }
    function draw(rows, head) {
      list.textContent = ""; items = rows;
      if (head) list.appendChild(el("li", "ta-head", head));
      if (!rows.length) list.appendChild(el("li", "ta-head", "No match in the QuickBooks list."));
      rows.forEach(function (x, i) {
        var li = el("li", null, x.name); li.setAttribute("role", "option"); li.setAttribute("data-i", i);
        if (sub && sub(x)) li.appendChild(el("span", "ta-sub", "  " + sub(x)));
        li.addEventListener("mousedown", function (e) { e.preventDefault(); pick(x); });
        list.appendChild(li);
      });
      list.hidden = false; input.setAttribute("aria-expanded", "true");
    }
    function search() {
      var q = likeSafe(input.value), my = ++seq;
      var req = q ? sb.from(table).select("id,name,is_top,top_rank" + (kind === "account" ? ",account_type,acct_num" : "")).ilike("name", "%" + q + "%").order("is_top", { ascending: false }).order("top_rank", { nullsFirst: false }).order("name").limit(30)
                  : sb.from(table).select("id,name,is_top,top_rank" + (kind === "account" ? ",account_type,acct_num" : "")).eq("is_top", true).order("top_rank").limit(25);
      req.then(function (r) {
        if (my !== seq) return;
        var rows = r.data || [];
        if (!q) return draw(rows, "Most-used for Stone Creek (top " + rows.length + "). Type to search all.");
        draw(rows, rows.length ? rows.length + (rows.length === 30 ? "+" : "") + " match" + (rows.length === 1 ? "" : "es") : "");
      });
    }
    input.addEventListener("input", function () {
      st.picked[kind] = null; hidden.value = ""; input.classList.remove("ta-picked");
      clearTimeout(timer); timer = setTimeout(search, 150);
    });
    input.addEventListener("focus", function () { if (!st.picked[kind]) search(); });
    input.addEventListener("blur", function () { setTimeout(close, 150); });
    input.addEventListener("keydown", function (e) {
      var lis = list.querySelectorAll("li[data-i]");
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault(); if (list.hidden) { search(); return; }
        active = e.key === "ArrowDown" ? Math.min(active + 1, lis.length - 1) : Math.max(active - 1, 0);
        [].slice.call(lis).forEach(function (l, i) { l.classList.toggle("ta-active", i === active); });
        if (lis[active]) lis[active].scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && !list.hidden && active >= 0 && items[active]) { e.preventDefault(); pick(items[active]); }
      else if (e.key === "Escape") close();
    });
    return { reset: function () { st.picked[kind] = null; hidden.value = ""; input.classList.remove("ta-picked"); close(); } };
  }

  function load() {
    $("listmsg").textContent = "Loading...";
    return sb.from("bills_submitted").select("id,bill_no,vendor,amount,bill_date,due_date,property,invoice_number,attachment_path,attachment_name,attachment_link,submitted_by,submitted_by_email,submitted_by_name,status,delivery_status,created_at,qbo_vendor_id,qbo_account_name,qbo_class_name,qbo_terms_name").order("created_at", { ascending: false }).limit(500).then(function (r) {
      var tb = $("billrows"); tb.textContent = "";
      if (r.error) { $("listmsg").textContent = "Could not load. Try again, or sign in again."; return; }
      var rows = r.data || [];
      $("listh").textContent = st.owner ? "All submitted bills (owner)" : "My submitted bills";
      [].slice.call(document.querySelectorAll(".ownercol")).forEach(function (c) { c.hidden = !st.owner; });
      $("listmsg").textContent = rows.length ? rows.length + (rows.length === 1 ? " bill" : " bills") + ", newest first." : "No bills submitted yet.";
      rows.forEach(function (x) {
        var tr = el("tr");
        function td(t) { tr.appendChild(el("td", null, t == null ? "" : String(t))); }
        td("B-" + x.bill_no); td(x.vendor); td(S.money(x.amount)); td(S.day(x.bill_date)); td(S.day(x.due_date)); td(PROP[x.property] || x.property);
        td(x.qbo_account_name); td(x.qbo_class_name); td(x.invoice_number);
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

  var taV, taA;
  function submit(ev) {
    ev.preventDefault();
    showErr(""); $("billok").hidden = true;
    var amount = Number($("amount").value), billDate = $("bill_date").value;
    var link = $("attachment_link").value.trim();
    var f = $("attachment").files && $("attachment").files[0];
    if (!st.picked.vendor || !$("vendor_id").value) return showErr("Pick the vendor from the QuickBooks list.");
    if (!st.picked.account || !$("account_id").value) return showErr("Pick the expense account from the QuickBooks list.");
    if (!(amount > 0)) return showErr("Type the bill amount.");
    if (!billDate) return showErr("Pick the bill date.");
    if (!$("qbo_class").value) return showErr("Pick the class.");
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
            action: "submit", vendor_id: $("vendor_id").value, account_id: $("account_id").value, class_id: $("qbo_class").value || null,
            terms_id: $("qbo_terms").value || null, amount: amount, bill_date: billDate, due_date: $("due_date").value || null,
            property: $("property").value,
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
      taV.reset(); taA.reset();
      defaultClass();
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
        taV = typeahead("vendor", "vendor", "vendor_id", "vendor_list", "bill_qbo_vendors");
        taA = typeahead("account", "expense_account", "account_id", "account_list", "bill_qbo_accounts", function (x) { return [x.acct_num, x.account_type].filter(Boolean).join(" "); });
        $("property").addEventListener("change", defaultClass);
        $("billform").addEventListener("submit", submit);
        return loadCodes().then(load);
      });
    });
  });
})();
