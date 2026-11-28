#!/usr/bin/env node
"use strict";

// Review aid, not part of CI: renders the REAL admin.css, the REAL card markup from admin.html and the REAL
// admin-content-reports.js in Chromium with a fake RPC client and clearly labelled sample data, and writes screenshots.
// Usage: node scripts/admin-content-reports-screenshots.js --root <checkout dir> --out <dir> [--prefix before]
const fs = require("fs");
const os = require("os");
const path = require("path");

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf("--" + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const root = path.resolve(option("root", path.join(__dirname, "..")));
const out = path.resolve(option("out", path.join(root, "docs", "screenshots", "admin-content-reports")));
const prefix = option("prefix", "shot");
const { chromium } = require("playwright");

const html = fs.readFileSync(path.join(root, "admin.html"), "utf8");
const cardMatch = /<section class="admin-card" id="contentReportsCard"[\s\S]*?<\/section>/.exec(html);
if (!cardMatch) throw new Error("card not found in admin.html");
const card = cardMatch[0].replace(" hidden>", ">");
const cssHref = "file://" + path.join(root, "admin.css");
const scriptSrc = "file://" + path.join(root, "admin-content-reports.js");

function jwt(aal) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return b64({ alg: "none" }) + "." + b64({ aal: aal }) + ".x";
}

const SAMPLE = [
  { content_kind: "review", reason: "abuse", status: "open", author: "SAMPLE ئەزا 1", book: "SAMPLE كىتاب", body: "SAMPLE: بۇ سىناق ئۈچۈن يېزىلغان ئىنكاس مەزمۇنى. ئۇزۇن بىر جۈملە، تار ئېكراندا قۇر ئالماشتۇرۇشنى سىناش ئۈچۈن.", details: "SAMPLE: سىناق ئىزاھات", restricted: false },
  { content_kind: "reply", reason: "spam", status: "open", author: "SAMPLE ئەزا 2", book: "SAMPLE كىتاب", body: "SAMPLE: سىناق جاۋاب.", details: null, restricted: false },
  { content_kind: "review", reason: "privacy", status: "open", author: "SAMPLE ئەزا 3", book: "SAMPLE ئۇزۇن ناملىق كىتاب ئىسمى ئۇزۇن ئىسىم", body: "SAMPLE-" + "UNBROKEN".repeat(8), details: null, restricted: false }
];
const RESOLVED = [
  { content_kind: "review", reason: "abuse", status: "author_restricted", author: "SAMPLE ئەزا 4", book: "SAMPLE كىتاب", body: "SAMPLE: يوشۇرۇلغان ئىنكاس.", details: null, restricted: true },
  { content_kind: "reply", reason: "other", status: "dismissed", author: "SAMPLE ئەزا 5", book: "SAMPLE كىتاب", body: "SAMPLE: رەت قىلىنغان دوكلات.", details: null, restricted: false }
];

async function mount(browser, width, scheme) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme || "light" });
  const page = await context.newPage();
  const shell = '<!doctype html><html lang="ug" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<link rel="stylesheet" href="' + cssHref + '"></head><body><main class="admin-main">' + card + "</main></body></html>";
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "shots-")), "card.html");
  fs.writeFileSync(file, shell);
  await page.goto("file://" + file);
  await page.evaluate(({ sample, resolved, tokens }) => {
    const rows = (list, offset) => list.map((r, i) => ({
      id: "rep-" + (offset + i), content_kind: r.content_kind, reason: r.reason, status: r.status, created_at: "2026-11-28T11:43:00Z",
      author_display_name: r.author, book_title: r.book, content_snapshot: r.body, details: r.details, content_status: "rejected", reports_for_content: 2, author_restricted: r.restricted
    }));
    const restrictions = Array.from({ length: 12 }, (_, i) => ({ id: "res-" + i, display_name: "SAMPLE ئەزا " + (i + 1), created_at: "2026-11-28T11:53:00Z" }));
    window.__kutadguAdminDb = {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: "admin-1" }, access_token: tokens } }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      rpc: async (name, a) => {
        if (name === "admin_book_content_report_page") {
          const list = a.p_status === "open" ? rows(sample, 0) : rows(resolved, 10);
          return { data: { total: list.length, page: 0, rows: list }, error: null };
        }
        if (name === "admin_book_review_restriction_page") {
          const p = Math.min(a.p_page, 1);
          return { data: { total: restrictions.length, page: p, rows: restrictions.slice(p * 10, p * 10 + 10) }, error: null };
        }
        if (name === "admin_book_content_report_retention_status") return { data: { overdue: false, retention_days: 7 }, error: null };
        return { data: null, error: null };
      }
    };
  }, { sample: SAMPLE, resolved: RESOLVED, tokens: jwt("aal2") });
  await page.addScriptTag({ url: scriptSrc });
  await page.evaluate(() => window.KutadguAdminContentReports.load());
  await page.waitForSelector("#contentReportsList .admin-review-item");
  await page.waitForSelector("#contentRestrictionsList .admin-review-item");
  return { context, page };
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const card$ = (page) => page.locator("#contentReportsCard");
  const shoot = async (page, name) => {
    await card$(page).screenshot({ path: path.join(out, prefix + "-" + name + ".png") });
    console.log("wrote", prefix + "-" + name + ".png");
  };

  let m = await mount(browser, 900);
  await shoot(m.page, "desktop-open");
  await m.context.close();

  m = await mount(browser, 360);
  await shoot(m.page, "narrow-open");
  await m.page.click('[data-report-status="resolved"]');
  await m.page.waitForFunction(() => document.querySelector("#contentReportsList .admin-review-item"));
  await m.page.waitForTimeout(150);
  await shoot(m.page, "narrow-resolved-restrictions");
  await m.context.close();

  // Interaction states of a destructive button: default, hover, keyboard focus, disabled.
  m = await mount(browser, 900);
  const page = m.page;
  const danger = page.locator("#contentReportsList .admin-danger");
  await danger.nth(0).scrollIntoViewIfNeeded();
  const box = async (locator, name) => {
    await locator.screenshot({ path: path.join(out, prefix + "-" + name + ".png") });
    console.log("wrote", prefix + "-" + name + ".png");
  };
  const actions = page.locator("#contentReportsList .admin-review-actions").nth(0);
  await box(actions, "button-default");
  await danger.nth(0).hover();
  await box(actions, "button-hover");
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press("Tab");
  await page.evaluate(() => document.querySelector('#contentReportsList .admin-danger').focus());
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await box(actions, "button-focus");
  await page.evaluate(() => document.querySelectorAll("#contentReportsList .admin-review-actions")[0].querySelectorAll("button").forEach((b) => { b.disabled = true; }));
  await page.mouse.move(0, 0);
  await box(actions, "button-disabled");
  await m.context.close();
  await browser.close();
}

main().catch((error) => { console.error(error); process.exit(1); });
