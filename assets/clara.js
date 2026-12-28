// Clara AI staff portal (/staff/clara/). Strict CSP: no inline scripts/styles, textContent only.
(function () {
  "use strict";
  var $ = SC.$, el = SC.el;
  var ENDPOINT = (SC.config && SC.config.FUNCTIONS_URL ? SC.config.FUNCTIONS_URL : "") + "/clara-assistant";
  var APIKEY = (SC.config && SC.config.SUPABASE_PUBLISHABLE_KEY) || "";
  var history = [];
  var currentRole = "";
  var currentName = "";

  var ROLE_PROMPTS = {
    manager: [
      { label: "Update vacancies or specials", text: "Help me draft a staged website update for current vacancies and move-in specials." },
      { label: "Photo or flyer note", text: "I have new property photos or a flyer to add to the preview site. What details do you need from me?" },
      { label: "Flag a fix on preview", text: "I spotted something that needs fixing on the Stone Creek preview site." }
    ],
    finance: [
      { label: "PropertyBoss vs. QuickBooks", text: "Help me walk through comparing Stone Creek PropertyBoss rent and deposits against the Cypress QuickBooks snapshot in /staff/accounting/." },
      { label: "Flag a deposit or rent variance", text: "I found a rent or deposit variance between PropertyBoss and QuickBooks that should be routed privately to Brian, Chief, and CFO." }
    ],
    admin: [
      { label: "Update vacancies or specials", text: "Help me draft a staged website update for vacancies, specials, or pricing." },
      { label: "Flag a fix on preview", text: "Let's log a fix for the Stone Creek preview site." },
      { label: "PropertyBoss vs. QuickBooks", text: "Help me review the read-only PropertyBoss vs. Cypress QuickBooks reconciliation in /staff/accounting/." },
      { label: "Flag a deposit or rent variance", text: "I want to log a deposit or rent variance for review." }
    ]
  };

  var ROLE_CATEGORIES = {
    manager: [
      { value: "Website edit (vacancies / specials / pricing / copy)", label: "Website edit (vacancies, specials, pricing, copy)" },
      { value: "Photo or flyer upload note", label: "Photo or flyer upload note" },
      { value: "Flag a fix on preview", label: "Flag a fix on preview" },
      { value: "Operational question", label: "Operational question" }
    ],
    finance: [
      { value: "Read-only QBO / PropertyBoss reconciliation question", label: "Read-only PropertyBoss vs. QuickBooks reconciliation question" },
      { value: "Deposit or rent variance (private to Brian/Chief/CFO)", label: "Flag a deposit or rent variance (routes privately to Brian/Chief/CFO)" }
    ],
    admin: [
      { value: "Website edit (vacancies / specials / pricing / copy)", label: "Website edit (vacancies, specials, pricing, copy)" },
      { value: "Photo or flyer upload note", label: "Photo or flyer upload note" },
      { value: "Flag a fix on preview", label: "Flag a fix on preview" },
      { value: "Read-only QBO / PropertyBoss reconciliation question", label: "Read-only PropertyBoss vs. QuickBooks reconciliation question" },
      { value: "Deposit or rent variance (private to Brian/Chief/CFO)", label: "Flag a deposit or rent variance (routes privately to Brian/Chief/CFO)" }
    ]
  };

  function getFreshToken() {
    return SC.sb.auth.getSession().then(function (r) {
      return (r && r.data && r.data.session && r.data.session.access_token) || "";
    });
  }

  function callClara(payload) {
    return getFreshToken().then(function (token) {
      if (!token) throw new Error("Your session expired. Please sign in again.");
      return fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + token,
          "apikey": APIKEY
        },
        body: JSON.stringify(payload)
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("Request failed (HTTP " + res.status + ")"));
        return data;
      });
    });
  }

  function renderChat() {
    var log = $("chatlog");
    log.textContent = "";
    if (history.length === 0) {
      var empty = el("div", "hint", "Start a conversation with Clara below, or tap one of the quick prompts above.");
      log.appendChild(empty);
      return;
    }
    history.forEach(function (m) {
      var box = el("div", "clara-msg " + (m.role === "user" ? "user" : "assistant"));
      box.appendChild(el("div", "clara-msg-role", m.role === "user" ? (currentName || "You") : "Clara"));
      box.appendChild(el("div", null, m.content));
      log.appendChild(box);
    });
    log.scrollTop = log.scrollHeight;
  }

  function sendChat(text) {
    var err = $("chaterr");
    var btn = $("chatsend");
    var input = $("chatinput");
    err.hidden = true;
    var trimmed = (text || "").trim();
    if (!trimmed) {
      err.textContent = "Type or dictate a message first.";
      err.hidden = false;
      return;
    }
    history.push({ role: "user", content: trimmed });
    renderChat();
    input.value = "";
    btn.disabled = true;
    btn.textContent = "Thinking...";

    callClara({ action: "chat", messages: history.slice(-12) })
      .then(function (data) {
        history.push({ role: "assistant", content: data.reply || "" });
        renderChat();
      })
      .catch(function (e) {
        history.pop();
        renderChat();
        input.value = trimmed;
        err.textContent = e.message || "Could not reach Clara.";
        err.hidden = false;
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "Send message";
      });
  }

  function renderList(rows) {
    var ul = $("reqlist");
    var msg = $("listmsg");
    ul.textContent = "";
    if (!rows || rows.length === 0) {
      msg.textContent = "No requests sent yet.";
      return;
    }
    msg.textContent = "Showing " + rows.length + " recent request" + (rows.length === 1 ? "" : "s") + ".";
    rows.forEach(function (row) {
      var li = el("li", "clara-item");
      var top = el("div", "clara-item-top");
      var badges = el("div", "clara-badges");
      badges.appendChild(el("span", "badge", row.category || "Request"));
      badges.appendChild(el("span", "badge", row.status || "received"));
      if (row.webhook_sent) {
        badges.appendChild(el("span", "badge", "Delivered to Clara"));
      } else {
        badges.appendChild(el("span", "badge", "Queued"));
      }
      top.appendChild(badges);
      top.appendChild(el("span", "clara-item-meta", SC.when(row.created_at)));
      li.appendChild(top);
      li.appendChild(el("div", "clara-item-msg", row.message || ""));
      var metaParts = [];
      if (row.page_url) metaParts.push("Page / note: " + row.page_url);
      if (currentRole === "admin" && row.user_email) metaParts.push("From: " + row.user_email + " (" + row.user_role + ")");
      if (metaParts.length > 0) {
        li.appendChild(el("div", "clara-item-meta", metaParts.join(" · ")));
      }
      ul.appendChild(li);
    });
  }

  function loadList() {
    $("listmsg").textContent = "Loading recent requests...";
    callClara({ action: "list" })
      .then(function (data) { renderList(data.submissions || []); })
      .catch(function (e) { $("listmsg").textContent = e.message || "Could not load recent requests."; });
  }

  function setupRoleUI(role, name) {
    var welcome = $("welcome");
    var who = name ? "Hi " + name + " — " : "Welcome — ";
    if (role === "finance") {
      welcome.textContent = who + "use Clara for read-only PropertyBoss vs. Cypress QuickBooks reconciliation questions. Nothing here writes to QuickBooks, and any deposit or rent variances you flag route privately to Brian, Chief, and CFO.";
      $("submithint").textContent = "Send a reconciliation question or private variance flag straight to Clara.";
    } else if (role === "manager") {
      welcome.textContent = who + "use Clara to stage Stone Creek website updates (vacancies, specials, pricing, copy, photos) or flag fixes on preview. PropertyBoss stays primary through Jan 1, 2027, and website changes wait for Brian's OK before going live.";
      $("submithint").textContent = "Send a website edit, photo/flyer note, or preview fix straight to Clara.";
    } else {
      welcome.textContent = who + "full Stone Creek Clara AI portal (preview). Stage website edits, review read-only reconciliation questions, and view all staff submissions.";
    }

    var prompts = $("prompts");
    prompts.textContent = "";
    (ROLE_PROMPTS[role] || ROLE_PROMPTS.manager).forEach(function (p) {
      var b = el("button", "clara-chip", p.label);
      b.type = "button";
      b.addEventListener("click", function () {
        $("chatinput").value = p.text;
        $("chatinput").focus();
      });
      prompts.appendChild(b);
    });

    var sel = $("reqcat");
    sel.textContent = "";
    (ROLE_CATEGORIES[role] || ROLE_CATEGORIES.manager).forEach(function (c) {
      SC.option(sel, c.value, c.label);
    });
  }

  $("chatform").addEventListener("submit", function (e) {
    e.preventDefault();
    sendChat($("chatinput").value);
  });

  $("chatclear").addEventListener("click", function () {
    history = [];
    $("chaterr").hidden = true;
    renderChat();
  });

  $("reqform").addEventListener("submit", function (e) {
    e.preventDefault();
    var err = $("reqerr");
    var ok = $("reqok");
    var btn = $("reqsubmit");
    err.hidden = true;
    ok.hidden = true;

    var category = $("reqcat").value;
    var page_url = $("requrl").value.trim();
    var message = $("reqmsg").value.trim();
    if (!message) {
      err.textContent = "Please enter details before sending.";
      err.hidden = false;
      return;
    }

    btn.disabled = true;
    btn.textContent = "Sending...";
    callClara({ action: "submit", category: category, page_url: page_url, message: message })
      .then(function (data) {
        ok.textContent = data.message || "Sent to Clara.";
        ok.hidden = false;
        $("reqmsg").value = "";
        $("requrl").value = "";
        loadList();
      })
      .catch(function (ex) {
        err.textContent = ex.message || "Could not send request.";
        err.hidden = false;
      })
      .finally(function () {
        btn.disabled = false;
        btn.textContent = "Send to Clara";
      });
  });

  $("reqrefresh").addEventListener("click", loadList);

  SC.gate(["admin", "manager", "finance"]).then(function (u) {
    if (!u) return;
    currentRole = u.role;
    currentName = u.name;
    setupRoleUI(u.role, u.name);
    renderChat();
    loadList();
  });
})();
