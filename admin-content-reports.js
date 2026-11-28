/*
  Administrator queue for reported public reviews and replies (App Store Guideline 1.2 "report content").
  Reads and acts only through the SECURITY DEFINER RPCs added by the UGC safeguards migration
  (supabase/sql/ugc-report-block.sql in the mobile repository). Every RPC requires an administrator AND an AAL2 session.
  Author account ids are never returned by those RPCs and are never shown here; actions name the REPORT, not the author.
*/
(function (root) {
  "use strict";

  var DENIED_MESSAGE = "بۇ مەشغۇلاتقا ئىجازەت يوق.";
  var AAL2_MESSAGE = "بۇ مەشغۇلات ئۈچۈن 2-باسقۇچلۇق دەلىللەش (AAL2) كېرەك. قايتا كىرىپ قايتا سىناڭ.";
  var LOADING_MESSAGE = "دوكلاتلار يۈكلىنىۋاتىدۇ.";
  var EMPTY_OPEN = "بىر تەرەپ قىلىنمىغان دوكلات يوق.";
  var EMPTY_RESOLVED = "بىر تەرەپ قىلىنغان دوكلات يوق.";
  var READ_FAILED = "دوكلاتلار يۈكلەنمىدى.";
  var RETAINED_NOTE = " كۆرۈنۈپ تۇرغان تىزىملىك ئالدىنقى نەتىجە.";
  var ACTION_DONE = "دوكلات بىر تەرەپ قىلىندى.";
  var ACTION_STALE = "بۇ دوكلات ئىلگىرى بىر تەرەپ قىلىنغان. تىزىملىك يېڭىلاندى.";
  var ACTION_PROTECTED = "باشقۇرغۇچى ياكى خىزمەتچى ھېساب ئىگىسىنىڭ يېزىشىنى چەكلىگىلى بولمايدۇ.";
  var ACTION_AUTHOR_GONE = "ئاپتور ھېسابى ئەمدى يوق.";
  var ACTION_FAILED = "مەشغۇلات تاماملانمىدى. قايتا سىناڭ.";
  var RESTRICTION_LIFTED = "چەكلىمە ئېلىۋېتىلدى.";
  var RESTRICTIONS_EMPTY = "ھازىرچە يېزىش چەكلىمىسى يوق.";
  var RESTRICTIONS_FAILED = "چەكلىمىلەر يۈكلەنمىدى.";
  var RETENTION_NOTE = "دوكلات خاتىرىلىرى قۇرۇلغان كۈنىدىن باشلاپ 7 كۈندىن كېيىن ئاپتوماتىك ئۆچۈرۈلىدۇ (ھەر سائەتتە بىر قېتىم تازىلىنىدۇ).";
  var RETENTION_OVERDUE = "دىققەت: ئاپتوماتىك ئۆچۈرۈش ۋاقتىدا ئىشلىمىدى. 7 كۈندىن ئېشىپ كەتكەن خاتىرىلەر ساقلىنىپ قالغان بولۇشى مۇمكىن؛ سىستېما باشقۇرغۇچىسىغا ئۇقتۇرۇڭ.";
  var RETENTION_UNKNOWN = "ئاپتوماتىك ئۆچۈرۈش ھالىتى تەكشۈرۈلمىدى.";

  var REASON_LABELS = {
    spam: "ئېلان ياكى ئىغۋا",
    abuse: "ھاقارەت ياكى ئەدەپسىز سۆز",
    hate: "ئۆچمەنلىك ياكى كەمسىتىش",
    sexual: "ئەخلاققا زىت مەزمۇن",
    violence: "زوراۋانلىق ياكى تەھدىت",
    privacy: "شەخسىي ئۇچۇرنى ئاشكارىلاش",
    other: "باشقا"
  };
  var STATUS_LABELS = {
    open: "ئېچىق",
    dismissed: "رەت قىلىنغان (مەزمۇن قالدى)",
    content_removed: "مەزمۇن يوشۇرۇلدى",
    author_restricted: "مەزمۇن يوشۇرۇلدى، ئاپتور چەكلەندى"
  };
  var CONTENT_STATUS_LABELS = {
    approved: "كۆرۈنىدۇ",
    pending: "كۈتۈۋاتىدۇ",
    rejected: "يوشۇرۇلغان",
    deleted: "ئۆچۈرۈلگەن"
  };
  var ACTION_LABELS = {
    dismiss: "مەسىلە يوق (دوكلاتنى تاقاش)",
    remove_content: "مەزمۇننى يوشۇرۇش",
    remove_and_restrict_author: "مەزمۇننى يوشۇرۇش ۋە ئاپتورنىڭ يېزىشىنى چەكلەش"
  };
  var ACTION_CONFIRM = {
    dismiss: "بۇ دوكلاتنى «مەسىلە يوق» دەپ تاقامسىز؟ مەزمۇن كۆرۈنۈشىنى داۋاملاشتۇرىدۇ.",
    remove_content: "مەزمۇننى يوشۇرامسىز؟ ئۇ ئاممىغا ۋە ئۇقتۇرۇشلاردا كۆرۈنمەيدۇ، شۇ مەزمۇنغا قىلىنغان بارلىق دوكلات تاقىلىدۇ.",
    remove_and_restrict_author: "مەزمۇننى يوشۇرۇپ، ئاپتورنىڭ يېڭى ئىنكاس ۋە جاۋاب يېزىشىنى چەكلەمسىز؟ بۇ ھېسابنى ئۆچۈرمەيدۇ."
  };

  var epoch = 0;
  var gen = 0;
  var filter = "open";
  var pageIndex = 0;
  // The active-restrictions list has its OWN page, generation and committed view: it is independent of the report queue.
  var restrictionPage = 0;
  var restrictionGen = 0;
  var restrictionCommitted = null;
  var committed = null;
  var acting = false;
  var authWatch = false;
  var seenAdminId = "";

  function client() {
    return root.__kutadguAdminDb || null;
  }

  function jwtClaim(token, key) {
    try {
      var part = String(token || "").split(".")[1] || "";
      if (!part) return "";
      var base = part.replace(/-/g, "+").replace(/_/g, "/");
      var padded = base + "=".repeat((4 - (base.length % 4)) % 4);
      var json = JSON.parse(atob(padded));
      return String(json && json[key] || "");
    } catch (error) {
      return "";
    }
  }

  async function sessionContext(db) {
    if (!db || !db.auth || typeof db.auth.getSession !== "function") return null;
    var result;
    try {
      result = await db.auth.getSession();
    } catch (error) {
      return null;
    }
    if (!result || result.error || !result.data || !result.data.session) return null;
    var session = result.data.session;
    return {
      id: session.user && session.user.id ? String(session.user.id) : "",
      aal: jwtClaim(session.access_token, "aal")
    };
  }

  function sameAdmin(before, after) {
    return !!(before && after && before.id && before.id === after.id && before.aal === "aal2" && after.aal === "aal2");
  }

  function dateText(value) {
    if (!value) return "—";
    var d = new Date(value);
    if (Number.isNaN(d.getTime())) return "—";
    var two = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  }

  function pageCount(total) {
    var n = Number(total) || 0;
    return n <= 0 ? 1 : Math.floor((n - 1) / 10) + 1;
  }

  /** Maps an RPC error to the message shown to the administrator. Unknown errors are a retryable failure. */
  function errorMessage(error) {
    var code = String(error && error.code || "");
    if (code === "42501") return DENIED_MESSAGE;
    if (code === "02000") return ACTION_STALE;
    if (code === "P0514") return ACTION_PROTECTED;
    return ACTION_FAILED;
  }

  /** Reads one page. Never throws; returns { ok, data } or { ok:false, error }. */
  async function fetchPage(db, status, page) {
    if (status !== "open" && status !== "resolved") return { ok: false, error: { code: "22023" } };
    try {
      var result = await db.rpc("admin_book_content_report_page", { p_status: status, p_page: page });
      if (!result || result.error || !result.data || typeof result.data !== "object" || !Array.isArray(result.data.rows)) {
        return { ok: false, error: result && result.error ? result.error : { code: "" } };
      }
      return { ok: true, data: result.data };
    } catch (error) {
      return { ok: false, error: error || { code: "" } };
    }
  }

  /** Retention job health (counts and times only). Never throws. */
  async function fetchRetentionStatus(db) {
    try {
      var result = await db.rpc("admin_book_content_report_retention_status");
      if (!result || result.error || !result.data || typeof result.data !== "object") return { ok: false };
      return { ok: true, overdue: result.data.overdue === true, data: result.data };
    } catch (error) {
      return { ok: false };
    }
  }

  /** Active posting restrictions: an opaque id and the author's public name. They outlive the report that caused them. */
  async function fetchRestrictions(db, page) {
    try {
      var result = await db.rpc("admin_book_review_restriction_page", { p_page: page });
      // The RPC error is kept: a permission error (42501) must clear the protected view, a transient one must not.
      if (!result || result.error || !result.data || !Array.isArray(result.data.rows)) return { ok: false, error: result && result.error ? result.error : { code: "" } };
      return { ok: true, data: result.data };
    } catch (error) {
      return { ok: false, error: error || { code: "" } };
    }
  }

  async function runLiftRestrictionById(db, restrictionId) {
    try {
      var result = await db.rpc("admin_lift_review_author_restriction", { p_restriction_id: restrictionId });
      return result && !result.error ? { ok: true } : { ok: false, error: result && result.error || { code: "" } };
    } catch (error) {
      return { ok: false, error: error || { code: "" } };
    }
  }

  /** Runs one decision on one report. The author is resolved by the server from the report id. */
  async function runDecision(db, reportId, action) {
    if (!ACTION_LABELS[action]) return { ok: false, error: { code: "22023" } };
    try {
      var result = await db.rpc("admin_resolve_book_content_report", { p_report_id: reportId, p_action: action });
      return result && !result.error ? { ok: true } : { ok: false, error: result && result.error || { code: "" } };
    } catch (error) {
      return { ok: false, error: error || { code: "" } };
    }
  }

  async function runLiftRestriction(db, reportId) {
    try {
      var result = await db.rpc("admin_set_report_author_restriction", { p_report_id: reportId, p_restricted: false });
      return result && !result.error ? { ok: true } : { ok: false, error: result && result.error || { code: "" } };
    } catch (error) {
      return { ok: false, error: error || { code: "" } };
    }
  }

  function node(selector) {
    return root.document ? root.document.querySelector(selector) : null;
  }

  function setStatus(text) {
    var el = node("#contentReportsStatus");
    if (el) el.textContent = text || "";
  }

  function clear() {
    epoch += 1;
    gen += 1;
    committed = null;
    seenAdminId = "";
    acting = false;
    var list = node("#contentReportsList");
    if (list) list.replaceChildren();
    restrictionGen += 1;
    restrictionPage = 0;
    restrictionCommitted = null;
    var restrictionList = node("#contentRestrictionsList");
    if (restrictionList) restrictionList.replaceChildren();
    var restrictionPager = node("#contentRestrictionsPager");
    if (restrictionPager) {
      restrictionPager.hidden = true;
      restrictionPager.replaceChildren();
    }
    var restrictionStatus = node("#contentRestrictionsStatus");
    if (restrictionStatus) restrictionStatus.textContent = "";
    var retentionNote = node("#contentReportsRetention");
    if (retentionNote) retentionNote.textContent = "";
    var pager = node("#contentReportsPager");
    if (pager) {
      pager.hidden = true;
      pager.replaceChildren();
    }
    setStatus("");
  }

  function textNode(tag, className, text) {
    var el = root.document.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    return el;
  }

  function button(label, className, handler) {
    var el = root.document.createElement("button");
    el.type = "button";
    el.className = className;
    el.textContent = label;
    el.addEventListener("click", handler);
    return el;
  }

  function paint(view, problem) {
    var list = node("#contentReportsList");
    if (!list || !root.document) return;
    list.replaceChildren();
    (view && view.rows || []).forEach(function (row) {
      var item = root.document.createElement("article");
      item.className = "admin-review-item";
      var kind = row.content_kind === "reply" ? "جاۋاب" : "ئىنكاس";
      item.append(
        textNode("p", "admin-help", kind + " · " + (REASON_LABELS[row.reason] || "—") + " · " + dateText(row.created_at)),
        textNode("p", "admin-help", (row.book_title ? String(row.book_title) : "") + " — " + String(row.author_display_name || "")),
        textNode("p", "admin-review-body", String(row.content_snapshot || "")),
        textNode("p", "admin-help", "مەزمۇن ھالىتى: " + (CONTENT_STATUS_LABELS[row.content_status] || "—") +
          " · بۇ مەزمۇنغا دوكلات: " + String(Number(row.reports_for_content) || 1) +
          " · دوكلات ھالىتى: " + (STATUS_LABELS[row.status] || "—") +
          (row.author_restricted ? " · ئاپتورنىڭ يېزىشى چەكلەنگەن" : ""))
      );
      if (row.details) item.append(textNode("p", "admin-help", "ئىزاھات: " + String(row.details)));
      var actions = root.document.createElement("div");
      actions.className = "admin-review-actions";
      if (row.status === "open") {
        ["dismiss", "remove_content", "remove_and_restrict_author"].forEach(function (action) {
          var danger = action !== "dismiss";
          actions.append(button(ACTION_LABELS[action], danger ? "admin-danger" : "admin-secondary", function () { decide(row.id, action); }));
        });
      } else if (row.author_restricted) {
        actions.append(button("ئاپتورنىڭ يېزىش چەكلىمىسىنى ئېلىۋېتىش", "admin-secondary", function () { lift(row.id); }));
      }
      item.append(actions);
      list.appendChild(item);
    });
    setStatus(problem || ((view && view.total) ? "" : (filter === "open" ? EMPTY_OPEN : EMPTY_RESOLVED)));
    var pager = node("#contentReportsPager");
    if (pager) {
      pager.replaceChildren();
      var total = view && view.total ? Number(view.total) : 0;
      pager.hidden = !total;
      if (total) {
        var page = view.page || 0;
        var pages = pageCount(total);
        var prev = button("ئالدىنقى بەت", "admin-secondary", function () { load(page - 1); });
        var next = button("كېيىنكى بەت", "admin-secondary", function () { load(page + 1); });
        prev.disabled = page <= 0;
        next.disabled = page >= pages - 1;
        pager.append(textNode("p", "admin-help", "جەمئىي " + total + " دوكلات · بەت " + (page + 1) + " / " + pages), prev, next);
      }
    }
  }

  function paintRetention(retention) {
    var note = node("#contentReportsRetention");
    if (!note) return;
    note.textContent = !retention.ok ? RETENTION_UNKNOWN : retention.overdue ? RETENTION_OVERDUE : RETENTION_NOTE;
    note.setAttribute("data-overdue", retention.ok && retention.overdue ? "1" : "0");
  }

  function setRestrictionStatus(text) {
    var el = node("#contentRestrictionsStatus");
    if (el) el.textContent = text || "";
  }

  /** Renders one page of active restrictions with its own previous/next controls. `problem` is a message shown with a retained list. */
  function paintRestrictions(view, problem) {
    var list = node("#contentRestrictionsList");
    var pager = node("#contentRestrictionsPager");
    if (!list || !root.document) return;
    list.replaceChildren();
    (view && view.rows || []).forEach(function (row) {
      var item = root.document.createElement("article");
      item.className = "admin-review-item";
      item.append(textNode("p", "admin-review-body", String(row.display_name || "")), textNode("p", "admin-help", dateText(row.created_at)));
      item.append(button("چەكلىمىنى ئېلىۋېتىش", "admin-secondary", function () { liftById(row.id); }));
      list.appendChild(item);
    });
    setRestrictionStatus(problem || ((view && view.total) ? "" : RESTRICTIONS_EMPTY));
    if (!pager) return;
    pager.replaceChildren();
    var total = view && view.total ? Number(view.total) : 0;
    pager.hidden = !total;
    if (!total) return;
    var page = view.page || 0;
    var pages = pageCount(total);
    var prev = button("ئالدىنقى بەت", "admin-secondary", function () { loadRestrictions(page - 1); });
    var next = button("كېيىنكى بەت", "admin-secondary", function () { loadRestrictions(page + 1); });
    prev.disabled = !!problem || page <= 0;
    next.disabled = !!problem || page >= pages - 1;
    pager.append(textNode("p", "admin-help", "جەمئىي " + total + " چەكلىمە · بەت " + (page + 1) + " / " + pages), prev, next);
    if (problem) pager.append(button("قايتا سىناش", "admin-secondary", function () { loadRestrictions(page); }));
  }

  /**
   * Loads one page of ACTIVE restrictions. The server clamps a page past the end, so the page that comes back is the one shown (and
   * remembered). Independent of the report queue: its own generation, its own committed view, its own controls.
   */
  async function loadRestrictions(page) {
    var db = client();
    var started = epoch;
    var mine = ++restrictionGen;
    var wanted = Number.isInteger(page) && page >= 0 ? page : 0;
    var before = await sessionContext(db);
    if (started !== epoch || mine !== restrictionGen) return;
    if (!before || !before.id || before.aal !== "aal2") {
      clear();
      setStatus(before && before.id ? AAL2_MESSAGE : DENIED_MESSAGE);
      return;
    }
    var result = await fetchRestrictions(db, wanted);
    if (started !== epoch || mine !== restrictionGen) return;
    var after = await sessionContext(db);
    if (started !== epoch || mine !== restrictionGen) return;
    if (!sameAdmin(before, after)) {
      clear();
      setStatus(after && after.id && after.aal !== "aal2" ? AAL2_MESSAGE : DENIED_MESSAGE);
      return;
    }
    if (!result.ok) {
      if (String(result.error && result.error.code || "") === "42501") {
        clear();
        setStatus(DENIED_MESSAGE);
        return;
      }
      if (restrictionCommitted && restrictionCommitted.adminId === after.id) paintRestrictions(restrictionCommitted.view, RESTRICTIONS_FAILED + RETAINED_NOTE);
      else paintRestrictions({ total: 0, page: 0, rows: [] }, RESTRICTIONS_FAILED);
      return;
    }
    var data = result.data;
    var view = { total: Number(data.total) || 0, page: Number.isInteger(data.page) ? data.page : 0, rows: data.rows };
    restrictionPage = view.page;
    restrictionCommitted = { view: view, adminId: after.id };
    paintRestrictions(view, "");
  }

  async function loadAux(db, started, mine) {
    var retention = await fetchRetentionStatus(db);
    if (started !== epoch || mine !== gen) return;
    paintRetention(retention);
    await loadRestrictions(0);
  }

  async function liftById(restrictionId) {
    if (acting) return;
    acting = true;
    var started = epoch;
    var db = client();
    var before = await sessionContext(db);
    var outcome = before && before.aal === "aal2" ? await runLiftRestrictionById(db, restrictionId) : { ok: false, error: { code: "42501" } };
    var after = await sessionContext(db);
    acting = false;
    if (started !== epoch) return;
    if (!sameAdmin(before, after)) {
      clear();
      setStatus(DENIED_MESSAGE);
      return;
    }
    // Re-read the SAME page of restrictions (the server clamps it if that was the last item of the last page), and the report
    // queue's own current page (its "restricted" markers may have changed). Neither list's page number is reset.
    await loadRestrictions(restrictionPage);
    await load(pageIndex);
    setRestrictionStatus(outcome.ok ? RESTRICTION_LIFTED : errorMessage(outcome.error));
  }

  async function load(page, withAux) {
    var db = client();
    var started = epoch;
    var mine = ++gen;
    var before = await sessionContext(db);
    if (started !== epoch || mine !== gen) return;
    if (!before || !before.id || before.aal !== "aal2") {
      clear();
      setStatus(before && before.id ? AAL2_MESSAGE : DENIED_MESSAGE);
      return;
    }
    seenAdminId = before.id;
    pageIndex = Number.isInteger(page) && page >= 0 ? page : 0;
    setStatus(LOADING_MESSAGE);
    var result = await fetchPage(db, filter, pageIndex);
    if (started !== epoch || mine !== gen) return;
    var after = await sessionContext(db);
    if (started !== epoch || mine !== gen) return;
    if (!sameAdmin(before, after)) {
      clear();
      setStatus(after && after.id && after.aal !== "aal2" ? AAL2_MESSAGE : DENIED_MESSAGE);
      return;
    }
    if (!result.ok) {
      if (String(result.error && result.error.code || "") === "42501") {
        clear();
        setStatus(DENIED_MESSAGE);
        return;
      }
      if (committed && committed.adminId === after.id) paint(committed.view, READ_FAILED + RETAINED_NOTE);
      else paint({ total: 0, page: 0, rows: [] }, READ_FAILED);
      return;
    }
    var data = result.data;
    var view = { total: Number(data.total) || 0, page: Number.isInteger(data.page) ? data.page : 0, rows: data.rows };
    pageIndex = view.page;
    committed = { view: view, adminId: after.id };
    paint(view, "");
    if (withAux) await loadAux(db, started, mine);
  }

  async function decide(reportId, action) {
    if (acting) return;
    if (root.confirm && !root.confirm(ACTION_CONFIRM[action])) return;
    acting = true;
    var started = epoch;
    var db = client();
    var before = await sessionContext(db);
    var outcome = before && before.aal === "aal2" ? await runDecision(db, reportId, action) : { ok: false, error: { code: "42501" } };
    var after = await sessionContext(db);
    acting = false;
    if (started !== epoch) return;
    if (!sameAdmin(before, after)) {
      clear();
      setStatus(DENIED_MESSAGE);
      return;
    }
    await load(pageIndex);
    if (outcome.ok) await loadRestrictions(restrictionPage); // a decision can add a restriction
    // The message is shown AFTER the reload so the refreshed queue cannot overwrite it.
    setStatus(outcome.ok ? ACTION_DONE : errorMessage(outcome.error));
  }

  async function lift(reportId) {
    if (acting) return;
    acting = true;
    var started = epoch;
    var db = client();
    var before = await sessionContext(db);
    var outcome = before && before.aal === "aal2" ? await runLiftRestriction(db, reportId) : { ok: false, error: { code: "42501" } };
    var after = await sessionContext(db);
    acting = false;
    if (started !== epoch) return;
    if (!sameAdmin(before, after)) {
      clear();
      setStatus(DENIED_MESSAGE);
      return;
    }
    await load(pageIndex);
    if (outcome.ok) await loadRestrictions(restrictionPage);
    setStatus(outcome.ok ? RESTRICTION_LIFTED : errorMessage(outcome.error));
  }

  function setFilter(next) {
    if (next !== "open" && next !== "resolved") return;
    filter = next;
    root.document && root.document.querySelectorAll("[data-report-status]").forEach(function (el) {
      el.setAttribute("aria-pressed", el.getAttribute("data-report-status") === next ? "true" : "false");
    });
    load(0);
  }

  function boot() {
    var doc = root.document;
    if (!doc) return;
    doc.querySelectorAll("[data-report-status]").forEach(function (el) {
      el.addEventListener("click", function () { setFilter(el.getAttribute("data-report-status")); });
    });
    var db = client();
    if (!authWatch && db && db.auth && typeof db.auth.onAuthStateChange === "function") {
      authWatch = true;
      db.auth.onAuthStateChange(function (event, session) {
        var id = session && session.user && session.user.id ? String(session.user.id) : "";
        if (event === "SIGNED_OUT" || !id || jwtClaim(session && session.access_token, "aal") !== "aal2" || (seenAdminId && id !== seenAdminId)) {
          if (committed || seenAdminId) clear();
        }
      });
    }
  }

  var api = {
    REASON_LABELS: REASON_LABELS,
    ACTION_LABELS: ACTION_LABELS,
    errorMessage: errorMessage,
    fetchPage: fetchPage,
    runDecision: runDecision,
    runLiftRestriction: runLiftRestriction,
    runLiftRestrictionById: runLiftRestrictionById,
    fetchRetentionStatus: fetchRetentionStatus,
    fetchRestrictions: fetchRestrictions,
    pageCount: pageCount,
    dateText: dateText,
    clear: clear,
    load: function () { return load(0, true); },
    loadRestrictions: loadRestrictions
  };

  if (typeof module === "object" && module.exports) module.exports = api;
  root.KutadguAdminContentReports = api;
  if (root.document) {
    if (root.document.readyState === "loading") root.document.addEventListener("DOMContentLoaded", boot, { once: true });
    else boot();
  }
})(typeof window !== "undefined" ? window : globalThis);
