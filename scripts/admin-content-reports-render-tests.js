#!/usr/bin/env node
"use strict";

// Behavioural tests of the REAL admin-content-reports.js and the REAL card markup from admin.html, rendered in Chromium with a
// fake RPC client. No jsdom/browser-free substitute: the controls are clicked and the DOM is read.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
let chromium;
try {
  chromium = require("playwright").chromium;
} catch (error) {
  console.log("admin content reports render tests SKIPPED: playwright is not installed here; the rendered controls are UNTESTED in this run");
  process.exit(0);
}

const moduleSource = fs.readFileSync(path.join(root, "admin-content-reports.js"), "utf8");
const html = fs.readFileSync(path.join(root, "admin.html"), "utf8");
const cardMatch = /<section class="admin-card" id="contentReportsCard"[\s\S]*?<\/section>/.exec(html);
assert.ok(cardMatch, "the card exists in admin.html");
const card = cardMatch[0].replace(" hidden>", ">");

function jwt(aal) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return b64({ alg: "none" }) + "." + b64({ aal: aal }) + ".x";
}

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log("PASS", name);
  } catch (error) {
    failed += 1;
    console.error("FAIL", name, error && error.stack || error);
  }
}

async function open(browser, restrictionCount, reportTotal) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setContent("<!doctype html><html><body>" + card + "</body></html>");
  await page.evaluate(({ count, reports, tokens }) => {
    const state = {
      restrictions: Array.from({ length: count }, (_, i) => ({ id: "res-" + String(i).padStart(2, "0"), display_name: "R" + i, created_at: "2026-01-01T00:00:00Z" })),
      reportTotal: reports,
      calls: [],
      holds: {},
      fail: {},
      session: { id: "admin-1", aal: "aal2" }
    };
    window.__state = state;
    window.__tokens = tokens;
    const gate = async (name) => {
      const pending = state.holds[name];
      if (pending) { delete state.holds[name]; await pending; }
    };
    const pageOf = (total, requested) => (total === 0 ? 0 : Math.min(requested, Math.floor((total - 1) / 10)));
    window.__kutadguAdminDb = {
      auth: {
        getSession: async () => state.session ? { data: { session: { user: { id: state.session.id }, access_token: tokens[state.session.aal] } }, error: null } : { data: { session: null }, error: null },
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      rpc: async (name, args) => {
        state.calls.push({ name, args });
        await gate(name);
        if (state.throws && state.throws[name]) throw state.throws[name];
        if (state.fail[name]) return { data: null, error: { code: typeof state.fail[name] === "string" ? state.fail[name] : "XX000" } };
        if (name === "admin_book_review_restriction_page") {
          const page = pageOf(state.restrictions.length, args.p_page);
          return { data: { total: state.restrictions.length, page, rows: state.restrictions.slice(page * 10, page * 10 + 10) }, error: null };
        }
        if (name === "admin_lift_review_author_restriction") {
          const index = state.restrictions.findIndex((r) => r.id === args.p_restriction_id);
          if (index < 0) return { data: null, error: { code: "02000" } };
          state.restrictions.splice(index, 1);
          return { data: null, error: null };
        }
        if (name === "admin_book_content_report_page") {
          const page = pageOf(state.reportTotal, args.p_page);
          const rows = [];
          for (let i = page * 10; i < Math.min(state.reportTotal, page * 10 + 10); i += 1) {
            rows.push({ id: "rep-" + i, content_kind: "review", reason: "abuse", status: "open", created_at: "2026-01-01T00:00:00Z", author_display_name: "A" + i, book_title: "B", content_snapshot: "S" + i, content_status: "approved", reports_for_content: 1, author_restricted: false });
          }
          return { data: { total: state.reportTotal, page, rows }, error: null };
        }
        if (name === "admin_book_content_report_retention_status") return { data: { overdue: false, retention_days: 7 }, error: null };
        return { data: null, error: { code: "XX000" } };
      }
    };
    window.__hold = (name) => { let release; state.holds[name] = new Promise((resolve) => { release = resolve; }); return release; };
  }, { count: restrictionCount, reports: reportTotal, tokens: { aal1: jwt("aal1"), aal2: jwt("aal2") } });
  await page.addScriptTag({ content: moduleSource });
  await page.evaluate(() => window.KutadguAdminContentReports.load());
  return { page, errors };
}

const names = (page) => page.evaluate(() => Array.from(document.querySelectorAll("#contentRestrictionsList .admin-review-body")).map((n) => n.textContent));
const pagerText = (page) => page.evaluate(() => (document.querySelector("#contentRestrictionsPager p") || {}).textContent || "");
const calls = (page, name) => page.evaluate((n) => window.__state.calls.filter((c) => c.name === n).map((c) => c.args), name);
const click = (page, selector, label) => page.locator(selector + " button", { hasText: label }).first().click();
const NEXT = "كېيىنكى بەت";
const PREV = "ئالدىنقى بەت";
const waitNames = (page, first) => page.waitForFunction((value) => { const el = document.querySelector("#contentRestrictionsList .admin-review-body"); return el && el.textContent === value; }, first, { timeout: 5000 });
const settle = (page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 80)));

(async () => {
  const browser = await chromium.launch();
  for (const count of [11, 21]) {
    const pages = Math.ceil(count / 10);
    await test("restrictions: " + count + " are all reachable with their own controls; a restriction whose report expired is lifted alone", async () => {
      const { page, errors } = await open(browser, count, 0); // no reports exist at all: every originating report has expired
      await waitNames(page, "R0");
      assert.strictEqual((await names(page)).length, 10);
      assert.ok((await pagerText(page)).includes("1 / " + pages) && (await pagerText(page)).includes(String(count)), await pagerText(page));
      assert.strictEqual(await page.evaluate(() => document.querySelector("#contentRestrictionsPager button").disabled), true, "previous is disabled on page 1");
      assert.strictEqual((await page.evaluate(() => document.querySelector("#contentReportsPager").hidden)), true, "the report pager is not involved");
      // walk to the last page
      for (let i = 1; i < pages; i += 1) {
        await click(page, "#contentRestrictionsPager", NEXT);
        await waitNames(page, "R" + (i * 10));
      }
      const lastRows = await names(page);
      assert.deepStrictEqual(lastRows, Array.from({ length: count - (pages - 1) * 10 }, (_, i) => "R" + ((pages - 1) * 10 + i)));
      assert.ok((await pagerText(page)).includes(pages + " / " + pages));
      assert.strictEqual(await page.evaluate((label) => Array.from(document.querySelectorAll("#contentRestrictionsPager button")).find((b) => b.textContent === label).disabled, NEXT), true, "next is disabled on the last page");
      assert.deepStrictEqual((await calls(page, "admin_book_review_restriction_page")).map((a) => a.p_page), Array.from({ length: pages }, (_, i) => i));
      // go back one page and forward again
      await click(page, "#contentRestrictionsPager", PREV);
      await waitNames(page, "R" + ((pages - 2) * 10));
      await click(page, "#contentRestrictionsPager", NEXT);
      await waitNames(page, "R" + ((pages - 1) * 10));
      // lift the LAST row (the only one on the last page when count is 11)
      const before = await page.evaluate(() => window.__state.restrictions.map((r) => r.id));
      const lastId = before[before.length - 1];
      await page.locator("#contentRestrictionsList article").last().locator("button").click();
      await page.waitForFunction((n) => window.__state.restrictions.length === n, count - 1);
      await settle(page);
      const after = await page.evaluate(() => window.__state.restrictions.map((r) => r.id));
      assert.deepStrictEqual(after, before.filter((id) => id !== lastId), "exactly that restriction was removed; no other one changed");
      assert.deepStrictEqual(await calls(page, "admin_lift_review_author_restriction"), [{ p_restriction_id: lastId }], "lifted by its own opaque id");
      assert.strictEqual((await calls(page, "admin_set_report_author_restriction")).length, 0, "the report-based path is not used");
      const nowPages = Math.ceil((count - 1) / 10);
      const shown = await names(page);
      assert.ok(shown.length >= 1 && shown.length <= 10, "a valid, non-empty page is shown after the last item of the last page was lifted");
      assert.ok((await pagerText(page)).includes(String(count - 1)));
      assert.ok((await pagerText(page)).includes(nowPages + " / " + nowPages), "clamped to the new last page: " + (await pagerText(page)));
      assert.ok(!shown.includes("R" + (count - 1)), "the lifted one is gone");
      assert.deepStrictEqual(errors, []);
      await page.close();
    });
  }

  await test("lifting from a middle page keeps that page and changes only the chosen restriction", async () => {
    const { page, errors } = await open(browser, 21, 0);
    await waitNames(page, "R0");
    await click(page, "#contentRestrictionsPager", NEXT);
    await waitNames(page, "R10");
    await page.locator("#contentRestrictionsList article").nth(3).locator("button").click(); // R13
    await page.waitForFunction(() => window.__state.restrictions.length === 20);
    await settle(page);
    const remaining = await page.evaluate(() => window.__state.restrictions.map((r) => r.display_name));
    assert.deepStrictEqual(remaining, Array.from({ length: 21 }, (_, i) => "R" + i).filter((n) => n !== "R13"));
    assert.ok((await pagerText(page)).includes("2 / 2"), await pagerText(page));
    assert.strictEqual((await names(page))[0], "R10");
    assert.ok(!(await names(page)).includes("R13"));
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await test("restriction paging and report paging are independent", async () => {
    const { page, errors } = await open(browser, 21, 25);
    await waitNames(page, "R0");
    await page.waitForFunction(() => document.querySelectorAll("#contentReportsList article").length === 10);
    const reportsBefore = (await calls(page, "admin_book_content_report_page")).length;
    await click(page, "#contentRestrictionsPager", NEXT);
    await waitNames(page, "R10");
    assert.strictEqual((await calls(page, "admin_book_content_report_page")).length, reportsBefore, "restriction paging never re-reads the report queue");
    const restrictionCalls = (await calls(page, "admin_book_review_restriction_page")).length;
    await click(page, "#contentReportsPager", NEXT);
    await page.waitForFunction(() => /2 \/ 3/.test(document.querySelector("#contentReportsPager p").textContent));
    assert.strictEqual((await calls(page, "admin_book_review_restriction_page")).length, restrictionCalls, "report paging never re-reads restrictions");
    assert.strictEqual((await names(page))[0], "R10", "the restriction page did not move");
    assert.ok((await pagerText(page)).includes("2 / 3"));
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await test("a stale restriction response never overwrites a newer page", async () => {
    const { page, errors } = await open(browser, 21, 0);
    await waitNames(page, "R0");
    const release = await page.evaluate(() => { window.__r = window.__hold("admin_book_review_restriction_page"); return true; });
    await page.evaluate(() => { window.KutadguAdminContentReports.loadRestrictions(2); }); // slow
    await page.evaluate(() => { window.KutadguAdminContentReports.loadRestrictions(1); }); // newer, answered first
    await waitNames(page, "R10");
    await page.evaluate(() => window.__r()); // the old answer arrives late
    await settle(page);
    assert.strictEqual((await names(page))[0], "R10", "still page 2");
    assert.ok((await pagerText(page)).includes("2 / 3"));
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await test("loss of AAL2, an account change and read failures are handled safely", async () => {
    const { page, errors } = await open(browser, 21, 0);
    await waitNames(page, "R0");
    // read failure keeps the list, disables the page controls, and offers a retry that works
    await page.evaluate(() => { window.__state.fail.admin_book_review_restriction_page = true; });
    await click(page, "#contentRestrictionsPager", NEXT);
    await page.waitForFunction(() => /يۈكلەنمىدى/.test(document.querySelector("#contentRestrictionsStatus").textContent));
    assert.strictEqual((await names(page))[0], "R0", "the previous page stays visible");
    assert.strictEqual(await page.evaluate(() => Array.from(document.querySelectorAll("#contentRestrictionsPager button")).filter((b) => b.disabled).length), 2);
    await page.evaluate(() => { window.__state.fail.admin_book_review_restriction_page = false; });
    await click(page, "#contentRestrictionsPager", "قايتا سىناش");
    await waitNames(page, "R0");
    await click(page, "#contentRestrictionsPager", NEXT);
    await waitNames(page, "R10");
    // AAL2 lost before the request: nothing is requested and the list is cleared
    const requested = (await calls(page, "admin_book_review_restriction_page")).length;
    await page.evaluate(() => { window.__state.session = { id: "admin-1", aal: "aal1" }; });
    await click(page, "#contentRestrictionsPager", NEXT);
    await page.waitForFunction(() => document.querySelectorAll("#contentRestrictionsList article").length === 0);
    assert.strictEqual((await calls(page, "admin_book_review_restriction_page")).length, requested, "no restriction request without AAL2");
    assert.ok((await page.evaluate(() => document.querySelector("#contentReportsStatus").textContent)).includes("2-باسقۇچلۇق دەلىللەش"));
    assert.strictEqual(await page.evaluate(() => document.querySelector("#contentRestrictionsPager").hidden), true);
    // a different administrator signing in mid-request: the answer is discarded and the list stays empty
    await page.evaluate(() => { window.__state.session = { id: "admin-1", aal: "aal2" }; return window.KutadguAdminContentReports.load(); });
    await waitNames(page, "R0");
    await page.evaluate(() => { window.__r = window.__hold("admin_book_review_restriction_page"); window.KutadguAdminContentReports.loadRestrictions(1); });
    await settle(page);
    await page.evaluate(() => { window.__state.session = { id: "admin-2", aal: "aal2" }; window.__r(); });
    await settle(page);
    assert.strictEqual((await names(page)).length, 0, "an answer read under another account is never shown");
    // AAL2 lost while the request was in flight
    await page.evaluate(() => { window.__state.session = { id: "admin-1", aal: "aal2" }; return window.KutadguAdminContentReports.load(); });
    await waitNames(page, "R0");
    await page.evaluate(() => { window.__r = window.__hold("admin_book_review_restriction_page"); window.KutadguAdminContentReports.loadRestrictions(1); });
    await settle(page);
    await page.evaluate(() => { window.__state.session = { id: "admin-1", aal: "aal1" }; window.__r(); });
    await settle(page);
    assert.strictEqual((await names(page)).length, 0);
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await test("an authorization denial clears the protected view (initial load and after a committed page), while transient failures keep it", async () => {
    const denied = (page) => page.waitForFunction(() => document.querySelector("#contentReportsStatus").textContent.includes("ئىجازەت يوق"));
    const cleared = async (page) => {
      assert.strictEqual((await names(page)).length, 0, "no restriction rows remain");
      assert.strictEqual(await page.evaluate(() => document.querySelector("#contentRestrictionsPager").hidden), true, "the pager is hidden");
      assert.strictEqual(await page.evaluate(() => document.querySelector("#contentRestrictionsPager").children.length), 0, "no controls remain");
      assert.strictEqual(await page.evaluate(() => document.querySelectorAll("#contentReportsList article").length), 0, "the whole protected view is cleared");
    };
    // 1. denial on the INITIAL load (same user, same AAL2 session)
    {
      const page = await browser.newPage();
      await page.setContent("<!doctype html><html><body>" + card + "</body></html>");
      await page.evaluate(({ tokens }) => {
        window.__state = { calls: [], fail: { admin_book_review_restriction_page: "42501" }, session: { id: "admin-1", aal: "aal2" } };
        const s = window.__state;
        window.__kutadguAdminDb = {
          auth: { getSession: async () => ({ data: { session: { user: { id: "admin-1" }, access_token: tokens.aal2 } }, error: null }), onAuthStateChange: () => ({}) },
          rpc: async (name) => {
            s.calls.push(name);
            if (name === "admin_book_review_restriction_page") return { data: null, error: { code: "42501" } };
            if (name === "admin_book_content_report_page") return { data: { total: 1, page: 0, rows: [{ id: "r0", content_kind: "review", reason: "abuse", status: "open", created_at: "2026-01-01T00:00:00Z", author_display_name: "A", book_title: "B", content_snapshot: "S", content_status: "approved", reports_for_content: 1 }] }, error: null };
            return { data: { overdue: false }, error: null };
          }
        };
      }, { tokens: { aal2: jwt("aal2") } });
      await page.addScriptTag({ content: moduleSource });
      await page.evaluate(() => window.KutadguAdminContentReports.load());
      await denied(page);
      await cleared(page);
      await page.close();
    }
    // 2. denial AFTER a committed page, same user and AAL2; then a transient failure on a fresh session keeps the page
    {
      const { page, errors } = await open(browser, 21, 0);
      await waitNames(page, "R0");
      await click(page, "#contentRestrictionsPager", NEXT);
      await waitNames(page, "R10");
      await page.evaluate(() => { window.__state.fail.admin_book_review_restriction_page = "42501"; });
      await click(page, "#contentRestrictionsPager", NEXT);
      await denied(page);
      await cleared(page);
      assert.strictEqual(await page.evaluate(() => window.__state.session.aal), "aal2", "the session itself was never downgraded");
      // thrown structured permission error
      await page.evaluate(() => { window.__state.fail.admin_book_review_restriction_page = false; return window.KutadguAdminContentReports.load(); });
      await waitNames(page, "R0");
      await page.evaluate(() => { window.__state.throws = { admin_book_review_restriction_page: { code: "42501", message: "denied" } }; });
      await click(page, "#contentRestrictionsPager", NEXT);
      await denied(page);
      await cleared(page);
      // a thrown NETWORK error is transient: the committed page stays and can be retried
      await page.evaluate(() => { window.__state.throws = {}; return window.KutadguAdminContentReports.load(); });
      await waitNames(page, "R0");
      await page.evaluate(() => { window.__state.throws = { admin_book_review_restriction_page: new TypeError("Failed to fetch") }; });
      await click(page, "#contentRestrictionsPager", NEXT);
      await page.waitForFunction(() => /يۈكلەنمىدى/.test(document.querySelector("#contentRestrictionsStatus").textContent));
      assert.strictEqual((await names(page))[0], "R0", "a network failure keeps the previous page");
      await page.evaluate(() => { window.__state.throws = {}; });
      await click(page, "#contentRestrictionsPager", "قايتا سىناش");
      await waitNames(page, "R0");
      assert.deepStrictEqual(errors, []);
      await page.close();
    }
  });

  await test("lifting a restriction that is already gone reports it and removes nothing else", async () => {
    const { page, errors } = await open(browser, 11, 0);
    await waitNames(page, "R0");
    await page.evaluate(() => { window.__state.restrictions = window.__state.restrictions.filter((r) => r.display_name !== "R2"); });
    await page.locator("#contentRestrictionsList article").nth(2).locator("button").click(); // R2 is already gone on the server
    await page.waitForFunction(() => window.__state.calls.some((c) => c.name === "admin_lift_review_author_restriction"));
    await settle(page);
    assert.strictEqual(await page.evaluate(() => window.__state.restrictions.length), 10, "nothing else was removed");
    assert.ok(!(await names(page)).includes("R2"), "the list was re-read");
    assert.deepStrictEqual(errors, []);
    await page.close();
  });

  await browser.close();
  process.exit(failed ? 1 : 0);
})();
