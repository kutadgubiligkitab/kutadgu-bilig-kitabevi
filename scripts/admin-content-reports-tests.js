#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const reports = require(path.join(root, "admin-content-reports.js"));
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log("PASS", name);
  } catch (error) {
    failed += 1;
    console.error("FAIL", name, error && error.message);
  }
}
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function db(handler) {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      return handler(name, args);
    }
  };
}

(async () => {
  await test("the queue is read through the administrator RPC with only a status and a page", async () => {
    const d = db(() => ({ data: { total: 1, page: 0, rows: [{ id: "r1" }] }, error: null }));
    const open = await reports.fetchPage(d, "open", 0);
    assert.strictEqual(open.ok, true);
    assert.deepStrictEqual(d.calls[0], { name: "admin_book_content_report_page", args: { p_status: "open", p_page: 0 } });
    assert.strictEqual((await reports.fetchPage(d, "anything-else", 0)).ok, false);
    assert.strictEqual(d.calls.length, 1, "an invalid filter never reaches the server");
  });

  await test("read failures are reported, never treated as an empty queue", async () => {
    for (const handler of [
      () => ({ data: null, error: { code: "XX000" } }),
      () => ({ data: { total: 0 }, error: null }),
      () => ({ data: null, error: null }),
      () => { throw new Error("offline"); }
    ]) {
      const result = await reports.fetchPage(db(handler), "open", 0);
      assert.strictEqual(result.ok, false);
    }
    const denied = await reports.fetchPage(db(() => ({ data: null, error: { code: "42501" } })), "open", 0);
    assert.strictEqual(reports.errorMessage(denied.error), "بۇ مەشغۇلاتقا ئىجازەت يوق.");
  });

  await test("a decision names the report and one fixed action, never an author", async () => {
    const d = db(() => ({ data: null, error: null }));
    for (const action of ["dismiss", "remove_content", "remove_and_restrict_author"]) {
      assert.strictEqual((await reports.runDecision(d, "report-1", action)).ok, true);
    }
    assert.deepStrictEqual(d.calls.map((c) => c.args), [
      { p_report_id: "report-1", p_action: "dismiss" },
      { p_report_id: "report-1", p_action: "remove_content" },
      { p_report_id: "report-1", p_action: "remove_and_restrict_author" }
    ]);
    assert.strictEqual((await reports.runDecision(d, "report-1", "delete_account")).ok, false);
    assert.strictEqual(d.calls.length, 3, "an unknown action never reaches the server");
    const lifted = db(() => ({ data: null, error: null }));
    await reports.runLiftRestriction(lifted, "report-9");
    assert.deepStrictEqual(lifted.calls[0], { name: "admin_set_report_author_restriction", args: { p_report_id: "report-9", p_restricted: false } });
  });

  await test("failures map to distinct administrator messages and a thrown error is a failure", async () => {
    const stale = await reports.runDecision(db(() => ({ error: { code: "02000" } })), "r", "dismiss");
    assert.strictEqual(stale.ok, false);
    assert.notStrictEqual(reports.errorMessage(stale.error), reports.errorMessage({ code: "XX" }));
    assert.notStrictEqual(reports.errorMessage({ code: "P0514" }), reports.errorMessage({ code: "XX" }));
    const thrown = await reports.runDecision(db(() => { throw new Error("x"); }), "r", "dismiss");
    assert.strictEqual(thrown.ok, false);
    assert.strictEqual(reports.errorMessage(thrown.error), reports.errorMessage({}));
  });

  await test("reason labels match the database constraint", () => {
    assert.deepStrictEqual(Object.keys(reports.REASON_LABELS).sort(), ["abuse", "hate", "other", "privacy", "sexual", "spam", "violence"]);
  });

  await test("the page is wired into the administrator section, and no author id is handled", () => {
    const html = read("admin-new.html");
    assert.ok(/id="contentReportsCard" data-admin-section-panel="reviews" hidden/.test(html));
    assert.ok(/admin-content-reports\.js\?v=1/.test(html));
    const adminJs = read("admin.js");
    assert.ok(/id==="reviews"&&window\.KutadguAdminContentReports/.test(adminJs), "loads when the reviews section opens");
    assert.ok(/KutadguAdminContentReports\.clear/.test(adminJs), "cleared on lock / sign-out");
    const source = read("admin-content-reports.js");
    assert.ok(!/author_id|user_id|reporter_id|authorId/.test(source), "the module never reads an account id");
    assert.ok(!/innerHTML/.test(source), "report text is only ever inserted as text");
  });

  await test("retention health and restrictions are read through administrator RPCs and failures are not hidden", async () => {
    const healthy = db(() => ({ data: { overdue: false, retention_days: 7 }, error: null }));
    assert.deepStrictEqual(await reports.fetchRetentionStatus(healthy), { ok: true, overdue: false, data: { overdue: false, retention_days: 7 } });
    assert.strictEqual(healthy.calls[0].name, "admin_book_content_report_retention_status");
    const late = await reports.fetchRetentionStatus(db(() => ({ data: { overdue: true }, error: null })));
    assert.strictEqual(late.overdue, true);
    for (const handler of [() => ({ data: null, error: { code: "42501" } }), () => { throw new Error("x"); }, () => ({ data: null, error: null })]) {
      assert.strictEqual((await reports.fetchRetentionStatus(db(handler))).ok, false, "unknown health is reported as unknown, never as healthy");
    }
    const listing = db(() => ({ data: { total: 1, page: 0, rows: [{ id: "x", display_name: "Name", created_at: "t" }] }, error: null }));
    assert.strictEqual((await reports.fetchRestrictions(listing, 0)).ok, true);
    assert.deepStrictEqual(listing.calls[0], { name: "admin_book_review_restriction_page", args: { p_page: 0 } });
    assert.strictEqual((await reports.fetchRestrictions(db(() => ({ data: { total: 0 }, error: null })), 0)).ok, false);
  });

  await test("a restriction is lifted by its own opaque id, not through the (possibly expired) report", async () => {
    const d = db(() => ({ data: null, error: null }));
    assert.strictEqual((await reports.runLiftRestrictionById(d, "restriction-1")).ok, true);
    assert.deepStrictEqual(d.calls[0], { name: "admin_lift_review_author_restriction", args: { p_restriction_id: "restriction-1" } });
    const gone = await reports.runLiftRestrictionById(db(() => ({ error: { code: "02000" } })), "r");
    assert.strictEqual(gone.ok, false);
    assert.strictEqual(reports.errorMessage(gone.error), reports.errorMessage({ code: "02000" }));
  });

  await test("the card explains the 7-day retention and lists restrictions", () => {
    const html = read("admin-new.html");
    assert.ok(/id="contentReportsRetention"/.test(html) && /id="contentRestrictionsList"/.test(html));
    const source = read("admin-content-reports.js");
    assert.ok(/7 كۈن/.test(source), "the retention period is shown to administrators");
    assert.ok(!/author_id|user_id|reporter_id/.test(source));
  });

  await test("fetchRestrictions keeps the RPC error code, including a thrown structured error, and transient failures stay distinct", async () => {
    const denied = await reports.fetchRestrictions(db(() => ({ data: null, error: { code: "42501" } })), 0);
    assert.deepStrictEqual([denied.ok, denied.error.code], [false, "42501"]);
    const thrownDenied = await reports.fetchRestrictions(db(() => { throw { code: "42501", message: "denied" }; }), 0);
    assert.deepStrictEqual([thrownDenied.ok, thrownDenied.error.code], [false, "42501"]);
    for (const handler of [() => ({ data: null, error: { code: "XX000" } }), () => { throw new TypeError("network"); }, () => ({ data: { total: 0 }, error: null }), () => ({ data: null, error: null })]) {
      const result = await reports.fetchRestrictions(db(handler), 0);
      assert.strictEqual(result.ok, false);
      assert.notStrictEqual(String(result.error && result.error.code || ""), "42501", "a transient failure is never mistaken for a permission error");
    }
  });

  process.exit(failed ? 1 : 0);
})();
