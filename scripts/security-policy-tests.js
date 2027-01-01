#!/usr/bin/env node
"use strict";
/* The browser security policy: which pages block at each rollout stage, the switch that stops all blocking, and the
 * counting of what was blocked (no reader details kept, limited size and rate). Does not use production. */
const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");
const H = require(path.join(root, "cloudflare", "security-headers.js"));
const report = require(path.join(root, "cloudflare", "csp-report.js"));
const dispatcher = require(path.join(root, "cloudflare", "preview-dispatch.js"));

const pending = [];
let failed = 0;
function test(name, run) {
  pending.push(Promise.resolve().then(run).then(() => console.log("ok " + name), (err) => { failed++; console.log("FAIL " + name + "\n" + (err && err.stack || err)); }));
}
const directive = (policy, name) => (policy.split("; ").find((part) => part.split(" ")[0] === name) || "").split(" ").slice(1);

test("no page may run inline or eval'd script, and nothing is allowed by wildcard", () => {
  ["/index.html", "/admin-new.html", "/scan.html"].forEach((file) => {
    const policy = H.pagePolicy(file, "");
    const scripts = directive(policy, "script-src");
    assert.ok(!scripts.includes("'unsafe-inline'") && !scripts.includes("'unsafe-eval'"), file);
    assert.ok(!/\*|\shttps:(\s|;|$)/.test(policy), file);
  });
});

test("only the admin page may load the spreadsheet file, and only scanning pages WebAssembly", () => {
  const xlsx = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
  const admin = require("fs").readFileSync(path.join(root, "admin.js"), "utf8");
  assert.ok(admin.includes(xlsx), "the admin page loads exactly the allowed file");
  assert.ok(directive(H.pagePolicy("/admin-new.html", ""), "script-src").includes(xlsx));
  ["/index.html", "/scan.html", "/account.html"].forEach((f) => assert.ok(!H.pagePolicy(f, "").includes("cdnjs"), f));
  ["/scan.html", "/admin-new.html"].forEach((f) => assert.ok(H.pagePolicy(f, "").includes("'wasm-unsafe-eval'"), f));
  ["/index.html", "/account.html", "/book-staff.html", ""].forEach((f) => assert.ok(!H.pagePolicy(f, "").includes("wasm"), f));
});

test("each stage blocks its pages and only reports on the others", () => {
  const blocks = (stage, file) => /default-src/.test(H.cspForStage({}, file, stage).enforced);
  ["/about.html", "/admin-new.html", "/index.html"].forEach((f) => assert.strictEqual(blocks(0, f), false, f));
  assert.strictEqual(blocks(1, "/about.html"), true);
  assert.strictEqual(blocks(1, "/admin-new.html"), false);
  assert.strictEqual(blocks(2, "/admin-new.html"), true);
  assert.strictEqual(blocks(2, "/about.html"), true);
  assert.strictEqual(blocks(2, "/account.html"), false);
  ["/account.html", "/index.html", ""].forEach((f) => assert.strictEqual(blocks(3, f), true, f));
  const early = H.cspForStage({}, "/account.html", 0);
  assert.strictEqual(early.enforced, H.ENFORCED_CSP);
  assert.ok(/script-src/.test(early.reportOnly));
  assert.strictEqual(H.cspForStage({}, "/about.html", 1).reportOnly, "");
});

test("the off switch stops all blocking and keeps the reports", () => {
  const off = H.cspForStage({ KUTADGU_CSP_ENFORCE: " OFF " }, "/about.html", 3);
  assert.strictEqual(off.enforced, "frame-ancestors 'none'");
  assert.ok(/report-uri/.test(off.reportOnly));
});

test("a page that blocks does not keep the report-only header of the file", () => {
  const stage = H.cspForStage({}, "/about.html", H.ENFORCE_STAGE);
  const headers = new Headers({ "Content-Security-Policy-Report-Only": "stale" });
  H.applySecurity(headers, {}, "www.kutadgubilik.com", "/about.html");
  assert.strictEqual(headers.get("Content-Security-Policy-Report-Only") || "", stage.reportOnly);
});

const sent = (fields) => JSON.stringify({ "csp-report": Object.assign({ "effective-directive": "script-src-elem", "blocked-uri": "https://bad.example/a/b.js?k=1", "document-uri": "https://www.kutadgubilik.com/account?token=secret#x" }, fields) });
const parse = (fields) => report.parseReport(sent(fields), "www.kutadgubilik.com");

test("a report is reduced to rule, outside address without path, and page without query or id", () => {
  assert.deepStrictEqual(parse({}), { directive: "script-src-elem", blocked: "https://bad.example", page: "/account" });
  assert.strictEqual(parse({ "document-uri": "https://www.kutadgubilik.com/post/4c35483a-e301" }).page, "/post/:id");
  assert.strictEqual(parse({ "document-uri": "https://www.kutadgubilik.com/c/AbC123" }).page, "/c/:id");
  assert.strictEqual(parse({ "document-uri": "https://www.kutadgubilik.com/" }).page, "/");
  assert.strictEqual(parse({ "blocked-uri": "inline" }).blocked, "inline");
  assert.ok(!JSON.stringify(parse({})).includes("secret"));
});

test("browser extensions, other sites and junk are not counted", () => {
  assert.strictEqual(parse({ "blocked-uri": "chrome-extension://abc/x.js" }), null);
  assert.strictEqual(parse({ "document-uri": "https://other.example/x" }), null);
  assert.strictEqual(parse({ "effective-directive": "made-up" }), null);
  assert.strictEqual(report.parseReport("not json", "www.kutadgubilik.com"), null);
  assert.strictEqual(report.parseReport("null", "www.kutadgubilik.com"), null);
});

const post = (body, type) => new Request("https://www.kutadgubilik.com/api/csp-report", { method: "POST", headers: { "content-type": type || "application/csp-report" }, body });

test("too large or wrongly typed reports are dropped, and writes are limited each minute", async () => {
  const saved = [];
  const save = async (found) => saved.push(found);
  await report.receive(post(sent({ pad: "x".repeat(report.MAX_BODY) })), save, 1);
  await report.receive(post(sent({}), "text/plain"), save, 1);
  assert.strictEqual(saved.length, 0);
  for (let i = 0; i < report.WRITES_PER_MINUTE + 10; i++) await report.receive(post(sent({})), save, 600000);
  assert.strictEqual(saved.length, report.WRITES_PER_MINUTE);
  await report.receive(post(sent({})), save, 660000);
  assert.strictEqual(saved.length, report.WRITES_PER_MINUTE + 1);
});

test("only the live website counts a report, in Analytics Engine and never in the database", async () => {
  const points = [];
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return new Response("null", { status: 200 }); };
  const dataset = { writeDataPoint: (point) => points.push(point) };
  const env = { KUTADGU_HOST_MODE: "production", SUPABASE_SECRET_KEY: "test-key", CSP_REPORTS: dataset };
  const answer = await dispatcher.dispatch(post(sent({})), env, { fetchImpl });
  assert.strictEqual(answer.status, 204);
  assert.deepStrictEqual(points, [{ blobs: ["script-src-elem", "https://bad.example", "/account"], indexes: ["script-src-elem"] }]);
  assert.strictEqual(calls.length, 0, "nothing is sent to the database");
  await dispatcher.dispatch(new Request("http://127.0.0.1:8787/api/csp-report", { method: "POST", headers: { "content-type": "application/csp-report" }, body: sent({ "document-uri": "http://127.0.0.1:8787/about" }) }), { CSP_REPORTS: dataset }, { fetchImpl });
  await dispatcher.dispatch(post(sent({})), { KUTADGU_HOST_MODE: "production" }, { fetchImpl });
  assert.strictEqual(points.length, 1);
  const get = await dispatcher.dispatch(new Request("https://www.kutadgubilik.com/api/csp-report"), env, { fetchImpl });
  assert.strictEqual(get.status, 405);
  const config = require("fs").readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
  assert.ok(config.includes('"binding": "CSP_REPORTS", "dataset": "kutadgu_csp_reports"'));
});

test("shared post and book pages send the same headers and keep their preview and app links", async () => {
  const shared = require("./share-page-fixtures.js");
  const env = { KUTADGU_HOST_MODE: "production" };
  for (const item of shared.pages) {
    const answer = await dispatcher.dispatch(new Request("https://www.kutadgubilik.com" + item.path), env, { fetchImpl: shared.fetchImpl });
    const html = await answer.text();
    assert.strictEqual(answer.status, item.status, item.path);
    assert.strictEqual(answer.headers.get("Content-Security-Policy"), H.ENFORCED_CSP, item.path);
    assert.strictEqual(answer.headers.get("Content-Security-Policy-Report-Only"), H.PRODUCTION_CSP_REPORT_ONLY, item.path);
    assert.strictEqual(answer.headers.get("X-Frame-Options"), "DENY");
    assert.strictEqual(answer.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
    assert.strictEqual(answer.headers.get("X-Content-Type-Options"), "nosniff");
    assert.ok(answer.headers.get("Strict-Transport-Security"), item.path);
    assert.strictEqual(answer.headers.get("Cache-Control"), item.cache, item.path);
    assert.strictEqual(answer.headers.get("Content-Type"), "text/html; charset=utf-8");
    // Post pages stay out of search results.
    assert.strictEqual(answer.headers.get("X-Robots-Tag"), item.path.startsWith("/post/") ? "noindex, nofollow" : null, item.path);
    // No script and no form: nothing here that a blocking policy would take away.
    assert.ok(!/<script|<form|<iframe|\son\w+=/i.test(html), item.path);
    item.contains.forEach((part) => assert.ok(html.includes(part), item.path + " lacks " + part));
    const head = await dispatcher.dispatch(new Request("https://www.kutadgubilik.com" + item.path, { method: "HEAD" }), env, { fetchImpl: shared.fetchImpl });
    assert.strictEqual(head.status, item.status);
    assert.strictEqual(await head.text(), "");
  }
});

Promise.all(pending).then(() => {
  if (failed) { console.log(failed + " security policy test(s) failed"); process.exit(1); }
  console.log("security policy tests passed");
});
