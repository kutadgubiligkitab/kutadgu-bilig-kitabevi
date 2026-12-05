"use strict";
// LOCAL end-to-end for the owner workflow: PDF + title + author + ONE button («يوللاش»).
// Real: Postgres 16 + Stage 141-144, PostgREST, the real Worker (incl. the dispatch route), the real admin UI in Chromium, the real
// preparation runner. Stand-ins: the private R2 bucket is a directory; "GitHub" is a mock that, when the Worker commits the trigger file,
// starts the real local runner. No live service is contacted.
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { execFileSync, execFile } = require("child_process");
const { chromium } = require("playwright");
const { start, jwt } = require("./reading-local-server.js");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "docs", "reading-e2e");
const BUCKET = "/tmp/reading-e2e-submit-bucket";
const PGRST = "http://127.0.0.1:3041";
const BASE = "http://127.0.0.1:3042";
const PUB = "http://127.0.0.1:3044"; // the PUBLIC Worker: same bucket and database, no preview key
const MOCK_PORT = 3043;
const DB = "kutadgu_reading_e2e";
const RUNNER_TOKEN = "e2e-runner-token-0123456789abcdef0123456789";
const DISPATCH_SECRET = "mock-dispatch-token-not-a-real-secret";
const PREVIEW_KEY = "e2e-preview-key-0123456789abcdef0123456789";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const DONE = "ئوقۇشقا قوشۇلدى";
const results = [];
const pass = (name, detail) => { results.push(name); console.log("PASS " + name + (detail ? " — " + detail : "")); };
const sql = (q) => execFileSync("sudo", ["-u", "postgres", "psql", "-d", DB, "-tA", "-v", "ON_ERROR_STOP=1", "-c", q]).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(250); } }
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true });
const get = async (p, h, base) => { const r = await fetch((base || BASE) + p, { headers: h || {} }); let b = null; const t = await r.arrayBuffer(); try { b = JSON.parse(Buffer.from(t).toString()); } catch (e) { b = null; } return { status: r.status, body: b }; };

// ---- mock GitHub: GET/PUT of the trigger file; a PUT starts the real runner (unless held) --------------------------------------
const gh = { puts: 0, gets: 0, hold: false, badAuth: 0, running: 0, sha: null };
function runnerAsync() {
  gh.running++;
  execFile("python3", [path.join(ROOT, "tools/reading-prepare/local_runner.py"), PGRST, BUCKET, RUNNER_TOKEN], { cwd: path.join(ROOT, "tools/reading-prepare") }, () => { gh.running--; });
}
const mock = http.createServer((req, res) => {
  const auth = req.headers.authorization || "";
  if (auth !== "Bearer " + DISPATCH_SECRET) { gh.badAuth++; res.writeHead(401); return res.end("{}"); }
  if (!req.url.includes("/contents/.github/reading-preview/prepare.trigger")) { res.writeHead(404); return res.end("{}"); }
  if (req.method === "GET") { gh.gets++; if (!gh.sha) { res.writeHead(404); return res.end("{}"); } res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ sha: gh.sha })); }
  if (req.method === "PUT") {
    let body = ""; req.on("data", (c) => { body += c; }); req.on("end", () => {
      const j = JSON.parse(body);
      assert.strictEqual(j.branch, "claude/free-reading-backend");
      gh.puts++; gh.sha = "sha" + gh.puts;
      if (!gh.hold) runnerAsync();
      res.writeHead(200, { "content-type": "application/json" }); res.end("{}");
    });
    return;
  }
  res.writeHead(405); res.end("{}");
});

(async () => {
  fs.rmSync(BUCKET, { recursive: true, force: true });
  await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));
  const { server } = await start({ port: 3042, pgrst: PGRST, bucketDir: BUCKET, previewKey: PREVIEW_KEY, dispatchEnv: { token: DISPATCH_SECRET, api: "http://127.0.0.1:" + MOCK_PORT } });
  sql("insert into reading_preview_keys (label, key_sha256) values ('e2e', '" + require("crypto").createHash("sha256").update(PREVIEW_KEY).digest("hex") + "')");
  const pub = await start({ port: 3044, pgrst: PGRST, bucketDir: BUCKET });
  const adminTok = jwt({ sub: ADMIN, role: "authenticated", aal: "aal2" });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("dialog", (d) => d.accept());
  const consoleErrors = []; page.on("pageerror", (e) => consoleErrors.push(String(e)));
  const bodies = []; page.on("response", async (r) => { if (r.url().includes("/api/reading/") || r.url().includes("/__pgrst/")) { try { bodies.push(await r.text()); } catch (e) { /* streamed */ } } });
  const form = "#readingFlow";
  const f = (n) => form + ' [data-rf="' + n + '"]';
  const open = async () => { await page.goto(BASE + "/__harness?token=" + adminTok + "&list"); await page.waitForSelector(f("go")); };
  const previewList = async () => (await get("/api/reading/editions")).body;
  const publicList = async () => (await get("/api/reading/editions", {}, PUB)).body;
  const coverOf = (x) => (x && x.cover && (x.cover.uri || x.cover)) || null;
  const statusOf = (title) => sql("select v.status from reading_versions v join reading_editions e on e.id=v.edition_id where e.title='" + title + "'");
  const onlyFormAndList = async () => {
    const bad = await page.evaluate(() => {
      const card = document.querySelector("#readingCard"), out = [];
      const direct = [...card.children].map((c) => c.id || c.tagName.toLowerCase());
      if (direct.join(",") !== "h2,readingFlow,readingQueue") out.push("unexpected card children: " + direct.join(","));
      for (const sel of ["details", ".reading-all", "#readingEditor", ".reading-version", ".reading-step", ".reading-extra", ".reading-advanced", ".rf-menu", "table", "[data-rd]", "[data-open]", "[data-row=maintain]", "[data-row=view]"]) if (card.querySelector(sel)) out.push("old UI present: " + sel);
      const btn = [...card.querySelectorAll("#readingQueue button")].map((b) => b.getAttribute("data-row"));
      for (const b of btn) if (!["hide", "show", "retry"].includes(b)) out.push("unexpected list action: " + b);
      return out;
    });
    assert.deepStrictEqual(bad, [], "only the compact form and list may render: " + bad.join("; "));
  };
  const doneText = () => page.waitForFunction((d) => ((document.querySelector('#readingFlow [data-rf="text"]') || {}).textContent || "").includes(d), DONE, { timeout: 180000 });
  try {
    sql("insert into books (title, author, price, image_url, stock) values ('ئاۋات كېچە','ئابدۇللا',10,'/covers/a.webp',5),('ئاۋات كۈن','ئەركىن',10,'/covers/b.webp',5),('Unrelated','Nobody',10,'/covers/c.webp',5)");
    sql("insert into books (title, author, price, image_url, stock, submission_status) values ('100 Questions Pending','Draft',10,'/covers/d.webp',5,'pending')");

    // ---- 1. compact form + explicit catalog matching ---------------------------------------------------------------
    await open();
    await shot(page, "20-form-empty");
    assert.strictEqual(await page.locator(f("go")).isDisabled(), true);
    await page.fill(f("title"), "100 QUESTIONS");
    await page.waitForSelector(f("matches") + ":not([hidden])");
    const found = await page.locator(f("matchlist") + " li strong").allTextContents();
    assert.deepStrictEqual(found, ["100 Questions"], "only the approved matching book is offered, got " + JSON.stringify(found));
    assert.strictEqual(sql("select count(*) from reading_editions"), "0", "typing must not create or link anything");
    await shot(page, "21-matches-offered");
    await page.fill(f("title"), "ئاۋات");
    await page.waitForFunction(() => document.querySelectorAll('#readingFlow [data-rf="matchlist"] li').length === 2);
    assert.strictEqual(sql("select count(*) from reading_editions"), "0");
    pass("explicit catalog matching", "typing offers approved matches only (pending book hidden, case folded, Uyghur prefix finds 2); nothing linked until a row is chosen");

    await page.fill(f("title"), "100 QUESTIONS");
    await page.waitForFunction(() => /100 Questions/.test((document.querySelector('#readingFlow [data-rf="matchlist"]') || {}).textContent || "") && document.querySelectorAll('#readingFlow [data-rf="matchlist"] li').length === 1);
    await page.click(f("pick"));
    await page.waitForSelector(f("picked") + ":not([hidden])");
    assert.match(await page.textContent(f("picked")), /100 Questions/);
    assert.strictEqual(await page.locator(f("title")).isDisabled(), true);
    assert.strictEqual(await page.inputValue(f("title")), "100 Questions");
    await shot(page, "22-book-picked");
    await page.click(f("unpick"));
    assert.strictEqual(await page.locator(f("title")).isDisabled(), false);
    await page.fill(f("title"), "100 Questions");
    await page.waitForFunction(() => /100 Questions/.test((document.querySelector('#readingFlow [data-rf="matchlist"]') || {}).textContent || "") && document.querySelectorAll('#readingFlow [data-rf="matchlist"] li').length === 1);
    await page.click(f("pick"));
    await page.waitForSelector(f("picked") + ":not([hidden])");
    pass("selected-book row", "title/author/cover come from the catalog row; change returns to free text");

    // ---- 2. ONE submit: upload -> prepare (automatic dispatch) -> publish ------------------------------------------
    await page.setInputFiles(f("file"), "/tmp/e2e-v1.pdf");
    assert.strictEqual(await page.locator(f("go")).isDisabled(), true, "disabled until the rights box is ticked");
    await page.check(f("confirm"));
    await shot(page, "23-ready-to-submit");
    await page.click(f("go"));
    await until(async () => /./.test(await page.textContent(f("text"))), 20000, "status text");
    await shot(page, "24-in-progress");
    await doneText();
    await onlyFormAndList();
    await shot(page, "25-added-to-reading");
    assert.strictEqual(gh.puts, 1, "exactly one automatic dispatch");
    assert.strictEqual(sql("select count(*) from reading_editions"), "1");
    assert.strictEqual(sql("select kind||':'||book_id||':'||audience||':'||(published_version_id is not null) from reading_editions"), "book:1:preview:true");
    assert.strictEqual(sql("select count(*) from reading_versions"), "1");
    assert.strictEqual(sql("select count(*) from reading_permissions where confirmed_by is not null and rights_holder is null and basis is null and evidence_note is null and evidence_key is null"), "1", "only the confirmation is recorded - no invented holder/evidence");
    assert.deepStrictEqual(await publicList(), [], "preview audience: nothing public");
    assert.strictEqual((await previewList()).length, 1);
    pass("single submit", "one click: edition linked to book 1, uploaded, prepared by the automatic dispatch (1 commit), published to the preview audience; public catalog still []");
    const v1Id = sql("select id from reading_versions");
    const parts1 = sql("select count(*) from reading_upload_parts");

    // ---- 3. idempotent re-submit -----------------------------------------------------------------------------------
    await open();
    await page.fill(f("title"), "100 Questions"); await page.waitForFunction(() => document.querySelectorAll('#readingFlow [data-rf="matchlist"] li').length === 1); await page.click(f("pick"));
    await page.setInputFiles(f("file"), "/tmp/e2e-v1.pdf");
    await page.waitForFunction(() => !document.querySelector('#readingFlow [data-rf="go"]').disabled);
    await page.click(f("go"));
    await doneText();
    assert.strictEqual(sql("select count(*) from reading_editions"), "1");
    assert.strictEqual(sql("select id from reading_versions"), v1Id);
    assert.strictEqual(sql("select count(*) from reading_upload_parts"), parts1);
    assert.strictEqual(gh.puts, 1);
    pass("safe retry of a completed submit", "same picks again -> still 1 edition, same version, no new upload parts, no new dispatch");

    // ---- 4. digital-only: derived cover, then optional replacement -------------------------------------------------
    await open();
    await page.fill(f("title"), "Digital Only Test");
    await page.fill(f("author"), "Some Author");
    await page.waitForTimeout(600);
    assert.strictEqual(await page.locator(f("matchlist") + " li").count(), 0, "no catalog match offered");
    await page.setInputFiles(f("file"), "/tmp/e2e-v2.pdf");
    await page.check(f("confirm"));
    await shot(page, "26-digital-only-ready");
    await sleep(15500); // the Worker spaces dispatches
    await page.click(f("go"));
    await doneText();
    assert.strictEqual(sql("select kind||':'||coalesce(book_id::text,'-')||':'||title||':'||coalesce(cover_url,'none') from reading_editions where kind='digital'"), "digital:-:Digital Only Test:none");
    const dg = (await previewList()).find((x) => x.title === "Digital Only Test");
    assert.ok(dg && /\/api\/reading\/asset\/dg-[^/]+\/v\d+\/[^/]+\/fit\.webp$/.test(coverOf(dg) || ""), "cover derived from the PDF first page: " + JSON.stringify(dg && dg.cover));
    assert.strictEqual(gh.puts, 2);
    pass("digital-only edition", "created from the entered title/author; cover derived from page 1 (served privately); prepared and published with one click");
    sql("update reading_editions set cover_url='https://example.com/own.webp' where title='Digital Only Test'");
    assert.strictEqual(coverOf((await previewList()).find((x) => x.title === "Digital Only Test")), "https://example.com/own.webp");
    pass("optional replacement cover", "an explicit cover wins over the derived one");
    sql("update reading_editions set cover_url=null where title='Digital Only Test'");

    // ---- 5. failure -> actionable retry; stays unpublished ---------------------------------------------------------
    await open();
    await page.fill(f("title"), "Broken Book"); await page.fill(f("author"), "X");
    await page.setInputFiles(f("file"), "/tmp/e2e-bad.pdf");
    await page.check(f("confirm"));
    await sleep(15500);
    await page.click(f("go"));
    await page.waitForSelector(f("retry") + ":not([hidden])", { timeout: 120000 });
    await shot(page, "27-failed-retry");
    assert.strictEqual(statusOf("Broken Book"), "failed");
    assert.strictEqual(sql("select published_version_id is null from reading_editions where title='Broken Book'"), "t", "a failed preparation is never published");
    const putsBefore = gh.puts; await sleep(15500);
    await page.click(f("retry"));
    await until(() => gh.puts > putsBefore, 30000, "retry dispatch");
    await until(() => statusOf("Broken Book") === "failed" && gh.running === 0, 120000, "failed again");
    assert.strictEqual(sql("select published_version_id is null from reading_editions where title='Broken Book'"), "t");
    assert.strictEqual(sql("select count(*) from reading_versions v join reading_editions e on e.id=v.edition_id where e.title='Broken Book'"), "1", "retry reuses the version");
    pass("failure and retry", "corrupt PDF -> failed with a retry button; retry re-queues and re-dispatches the same version; still unpublished");

    // ---- 6. cancel before publication ------------------------------------------------------------------------------
    gh.hold = true;
    await open();
    await page.fill(f("title"), "Cancel Me"); await page.fill(f("author"), "Y");
    await page.setInputFiles(f("file"), "/tmp/e2e-v2.pdf");
    await page.check(f("confirm"));
    await sleep(15500);
    await page.click(f("go"));
    await until(() => statusOf("Cancel Me") === "queued", 60000, "queued");
    await page.waitForSelector(f("cancel") + ":not([hidden])");
    await page.click(f("cancel"));
    await until(() => sql("select publish_intent_at is null from reading_editions where title='Cancel Me'") === "t", 10000, "intent cleared");
    await shot(page, "28-cancelled");
    gh.hold = false; runnerAsync();
    await until(() => statusOf("Cancel Me") === "prepared", 120000, "prepared");
    await sleep(500);
    assert.strictEqual(sql("select published_version_id is null from reading_editions where title='Cancel Me'"), "t", "cancelled intent: prepared but NOT published");
    pass("cancellation", "cancel clears the stored intent; the later preparation completes but does not publish");

    // ---- 7. complete an already prepared edition that has no confirmation yet (the owner's existing v1): no upload, no job -----------
    sql("delete from reading_permissions where edition_id=(select id from reading_editions where title='Cancel Me')");   // same state as the owner's edition: prepared, 0 permission rows
    await open();
    await page.waitForSelector('#readingQueue li[data-state="ready"]');
    const row = '#readingQueue li[data-state="ready"]';
    assert.strictEqual(await page.locator(row + ' [data-row="show"]').isDisabled(), true, "show is disabled until the rights box is ticked");
    assert.strictEqual(await page.locator(row + ' [data-row="hide"]').count(), 0);
    await onlyFormAndList();
    await shot(page, "29-list-ready-to-show");
    const vers = sql("select count(*) from reading_versions"), jobs = sql("select count(*) from reading_jobs"), parts = sql("select count(*) from reading_upload_parts");
    await page.check(row + ' [data-row="confirm"]');
    await page.click(row + ' [data-row="show"]');
    await until(() => sql("select published_version_id is not null from reading_editions where title='Cancel Me'") === "t", 10000, "published");
    assert.strictEqual(sql("select count(*) from reading_versions"), vers);
    assert.strictEqual(sql("select count(*) from reading_jobs"), jobs);
    assert.strictEqual(sql("select count(*) from reading_upload_parts"), parts);
    assert.strictEqual(sql("select count(*) from reading_permissions p join reading_editions e on e.id=p.edition_id where e.title='Cancel Me' and p.confirmed_by is not null and p.rights_holder is null and p.basis is null"), "1");
    assert.strictEqual(sql("select audience from reading_editions where title='Cancel Me'"), "preview");
    pass("complete an already prepared edition", "list row «كۆرسىتىش» asks for the tick, then confirms + publishes with no upload, no new version and no new job; audience stays preview");

    // ---- 7b. hide / show from the list ------------------------------------------------------------------------------------------
    await open();
    const cm = '#readingQueue li:has-text("Cancel Me")';
    await page.waitForSelector(cm + '[data-state="published"] [data-row="hide"]');
    await page.click(cm + ' [data-row="hide"]');
    await until(() => sql("select status from reading_editions where title='Cancel Me'") === "hidden", 10000, "hidden");
    await page.waitForSelector(cm + '[data-state="hidden"] [data-row="show"]');
    assert.strictEqual(await page.locator(cm + ' [data-row="confirm"]').count(), 0, "no second confirmation");
    await onlyFormAndList(); await shot(page, "30-list-hidden");
    assert.ok(!(await previewList()).some((x) => x.title === "Cancel Me"), "a hidden edition is not served");
    await page.click(cm + ' [data-row="show"]');
    await until(() => sql("select status from reading_editions where title='Cancel Me'") === "published", 10000, "shown again");
    assert.strictEqual(sql("select count(*) from reading_versions"), vers);
    pass("hide and show", "«يوشۇرۇش» withdraws it from the preview catalog; «كۆرسىتىش» restores the same version without another confirmation, upload or job");

    // ---- 8. publication intent survives closing the browser --------------------------------------------------------
    gh.hold = true;
    await open();
    await page.fill(f("title"), "Closed Browser"); await page.fill(f("author"), "Z");
    await page.setInputFiles(f("file"), "/tmp/e2e-v1.pdf");
    await page.check(f("confirm"));
    await sleep(15500);
    await page.click(f("go"));
    await until(() => statusOf("Closed Browser") === "queued", 60000, "queued");
    await page.goto("about:blank");
    assert.strictEqual(sql("select publish_intent_at is not null from reading_editions where title='Closed Browser'"), "t");
    gh.hold = false; runnerAsync();
    await until(() => sql("select published_version_id is not null from reading_editions where title='Closed Browser'") === "t", 180000, "auto-published without a browser");
    pass("intent survives closing the browser", "tab closed after upload; the server published as soon as verification succeeded");

    // ---- 9. isolation, secrets -------------------------------------------------------------------------------------
    assert.deepStrictEqual(await publicList(), [], "public catalog empty throughout");
    assert.strictEqual((await get("/api/reading/manifest/" + sql("select edition_key from reading_editions where book_id=1"), {}, PUB)).status, 404, "public manifest 404");
    assert.ok((await previewList()).length >= 4);
    assert.strictEqual(sql("select count(*) from reading_editions where audience <> 'preview'"), "0");
    assert.strictEqual(gh.badAuth, 0);
    assert.ok(!bodies.some((b) => b.includes(DISPATCH_SECRET) || b.includes(RUNNER_TOKEN) || b.includes(PREVIEW_KEY)), "no secret reaches the browser");
    assert.strictEqual(consoleErrors.length, 0, consoleErrors.join("\n"));
    pass("isolation + secrets", "every edition stays in the preview audience; public catalog []; dispatch token never in a browser-visible response; no page errors");
    console.log("\nE2E-SUBMIT: " + results.length + " checks passed");
  } catch (err) {
    console.error("FAIL", (err && err.stack) || err);
    try { await shot(page, "99-failure"); } catch (e) { /* ignore */ }
    process.exitCode = 1;
  } finally {
    await browser.close(); server.close(); pub.server.close(); mock.close();
    console.log("FINISHED " + (process.exitCode || 0));
    process.exit(process.exitCode || 0);
  }
})();
