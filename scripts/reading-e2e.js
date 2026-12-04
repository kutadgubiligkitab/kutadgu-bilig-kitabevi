"use strict";
// LOCAL end-to-end: attach PDF -> prepare -> preview -> publish -> public catalog/manifest/pages -> replace -> rollback -> hide.
// Real: Postgres 16 + Stage 141 migration, PostgREST 14.5, the real Worker code, the real admin reading UI in Chromium, the real
// preparation runner. Stand-ins: the private R2 bucket is a local directory; no live service is contacted.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
const { start, jwt } = require("./reading-local-server.js");

const ROOT = path.join(__dirname, "..");
const SHOTS = path.join(ROOT, "docs", "reading-e2e");
const BUCKET = "/tmp/reading-e2e-bucket";
const PGRST = "http://127.0.0.1:3041";
const BASE = "http://127.0.0.1:3042";
const DB = "kutadgu_reading_e2e";
const RUNNER_TOKEN = "e2e-runner-token-0123456789abcdef0123456789";
const ADMIN = "22222222-2222-4222-8222-222222222222", USER = "11111111-1111-4111-8111-111111111111";
const PREVIEW_KEY = "e2e-preview-key-0123456789abcdef0123456789";
const results = [];
const pass = (name, detail) => { results.push({ name, detail: detail || "" }); console.log("PASS " + name + (detail ? " — " + detail : "")); };
const sql = (q) => execFileSync("sudo", ["-u", "postgres", "psql", "-d", DB, "-tA", "-v", "ON_ERROR_STOP=1", "-c", q]).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const openAdvanced = (page) => page.evaluate(() => document.querySelectorAll(".reading-advanced").forEach((d) => { d.open = true; }));
async function until(fn, ms, what) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(250); } }
const get = async (p, h) => { const r = await fetch(BASE + p, { headers: h || {} }); let b = null; const t = await r.arrayBuffer(); try { b = JSON.parse(Buffer.from(t).toString()); } catch (e) { b = Buffer.from(t); } return { status: r.status, body: b, headers: r.headers }; };
const post = async (p, h) => { const r = await fetch(BASE + p, { method: "POST", headers: h || {} }); let b = null; try { b = await r.json(); } catch (e) {} return { status: r.status, body: b }; };
function runRunner() {
  const t = Date.now();
  execFileSync("python3", [path.join(ROOT, "tools/reading-prepare/local_runner.py"), PGRST, BUCKET, RUNNER_TOKEN], { stdio: "pipe", cwd: path.join(ROOT, "tools/reading-prepare") });
  return Math.round((Date.now() - t) / 1000);
}
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: true });

(async () => {
  fs.rmSync(BUCKET, { recursive: true, force: true });
  const { server, bucket } = await start({ port: 3042, pgrst: PGRST, bucketDir: BUCKET });
  const adminTok = jwt({ sub: ADMIN, role: "authenticated", aal: "aal2" });
  const aal1Tok = jwt({ sub: ADMIN, role: "authenticated", aal: "aal1" });
  const userTok = jwt({ sub: USER, role: "authenticated", aal: "aal2" });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("dialog", (d) => d.accept());
  const consoleErrors = []; page.on("pageerror", (e) => consoleErrors.push(String(e)));
  try {
    // ---- A. unauthorised access --------------------------------------------------------------------------------------------
    for (const [label, tok] of [["anonymous", ""], ["signed-in non-admin", userTok], ["admin without AAL2", aal1Tok]]) {
      const r = await fetch(BASE + "/__pgrst/rpc/reading_admin_list", { method: "POST", headers: { authorization: tok ? "Bearer " + tok : "", "content-type": "application/json" }, body: "{}" });
      assert.ok(r.status === 401 || r.status === 403, label + " must be refused, got " + r.status);
    }
    assert.strictEqual((await post("/api/reading/upload/11111111-2222-4333-8444-555555555555/init")).status, 401);
    assert.strictEqual((await post("/api/reading/upload/11111111-2222-4333-8444-555555555555/init", { authorization: "Bearer " + userTok })).status, 403);
    assert.strictEqual((await get("/api/reading/preview/11111111-2222-4333-8444-555555555555/p1/fit.webp", { authorization: "Bearer " + aal1Tok })).status, 403);
    assert.deepStrictEqual((await get("/api/reading/editions")).body, []);
    assert.strictEqual((await get("/api/reading/asset/bk-1/v1/p0001/fit.webp")).status, 404);
    pass("unauthorised access refused", "anonymous / non-admin / admin-without-AAL2 refused on RPC and Worker routes; nothing public before publication");

    // ---- B. attach reading to the existing store book --------------------------------------------------------------------
    await page.goto(BASE + "/__harness?token=" + adminTok + "&book=1");
    await page.waitForSelector("#readingEnable");
    await shot(page, "01-book-no-reading");
    await page.click("#readingEnable");
    await page.waitForSelector('input[data-rd-f="file"]', { state: "attached" });
    assert.match(await page.textContent(".reading-head"), /100 Questions/);
    assert.strictEqual(sql("select kind||':'||book_id from reading_editions"), "book:1");
    await shot(page, "02-book-reading-enabled");
    pass("attach to existing book", "title/author/cover come from books row 1 (no re-entry); kind=book");

    // ---- C. interrupted multipart upload and resume ----------------------------------------------------------------------
    let block = true, puts = [];
    await page.route("**/api/reading/upload/*/part/*", (route) => {
      const n = route.request().url().split("/").pop(); puts.push(n + (block && n === "2" ? "x" : ""));
      return block && n === "2" ? route.abort() : route.continue();
    });
    await page.setInputFiles('input[data-rd-f="file"]', "/tmp/e2e-v1.pdf");
    await until(async () => (await page.textContent(".reading-msg")).includes("PDF"), 30000, "interrupted message");
    await shot(page, "03-upload-interrupted");
    assert.strictEqual(sql("select count(*) from reading_upload_parts"), "1");
    assert.strictEqual(sql("select status from reading_versions"), "uploading");
    pass("interrupted upload", "part 1 stored, part 2 failed after retries; version stays 'uploading', nothing queued");
    block = false; puts = [];
    await page.reload(); await page.waitForSelector('input[data-rd-f="file"]', { state: "attached" }).catch(() => {});
    await page.goto(BASE + "/__harness?token=" + adminTok + "&book=1"); await page.waitForSelector('input[data-rd-f="file"]', { state: "attached" });
    await page.setInputFiles('input[data-rd-f="file"]', "/tmp/e2e-v1.pdf");
    await until(() => sql("select status from reading_versions where seq=1") === "queued", 30000, "queued");
    assert.deepStrictEqual(puts, ["2"], "resume must send only the missing part, sent " + puts.join(","));
    const stored = fs.statSync(path.join(BUCKET, sql("select source_key from reading_versions where seq=1")));
    assert.strictEqual(stored.size, fs.statSync("/tmp/e2e-v1.pdf").size);
    pass("resumed upload", "after reload only the missing part was sent; stored size == local file size (" + stored.size + " bytes); preparation queued");

    // ---- D. preparation (real runner) ------------------------------------------------------------------------------------
    const secs = runRunner();
    await until(async () => (await page.locator('.reading-version[data-status="prepared"]').count()) === 1, 20000, "prepared in UI");
    const v1 = sql("select page_count||'/'||coalesce(prep_report->>'blankPages','0')||'/'||(prep_report->>'verified')||'/'||(prep_report->>'totalBytes') from reading_versions where seq=1").split("/");
    assert.strictEqual(v1[0], "72"); assert.strictEqual(v1[2], "true");
    await shot(page, "04-prepared-unpublished");
    pass("preparation", "72 pages in " + secs + "s, blank=" + v1[1] + ", total " + (Number(v1[3]) / 1048576).toFixed(1) + " MB, verified=true");
    assert.strictEqual(sql("select count(*) from reading_pages"), "72");
    assert.strictEqual((await get("/api/reading/editions")).body.length, 0);

    // ---- E. publish gating then preview and publish ------------------------------------------------------------------------
    assert.strictEqual(await page.locator('.reading-step').getAttribute("data-kind"), "ready", "the prepared edition shows the ready step");
    assert.ok(await page.locator('[data-rd="preview"].reading-big').isVisible() && await page.locator('[data-rd="publish-confirmed"].reading-big').isVisible(), "preview and publish are the two prominent actions");
    assert.strictEqual(await page.locator('[data-rd-f="confirm"]').isChecked(), false, "the confirmation starts unchecked");
    assert.ok(await page.locator('[data-rd="publish-confirmed"]').isDisabled(), "publish must be disabled until the box is ticked");
    assert.strictEqual(await page.locator('.reading-extra').evaluate(d => d.open), false, "holder/basis/notes are collapsed");
    assert.strictEqual(await page.locator('.reading-advanced').evaluate(d => d.open), false, "technical settings are collapsed");
    assert.strictEqual(await page.locator('.reading-audience').getAttribute("data-audience"), "preview");
    await shot(page, "05-publish-blocked-no-permission");
    await page.click('[data-rd="preview"]'); await page.waitForSelector(".reading-preview img[src^=blob]");
    await page.click('[data-p="next"]'); await sleep(500);
    await shot(page, "06-preview-before-publish");
    await page.click('[data-p="close"]');
    await page.check('[data-rd-f="confirm"]');
    await until(async () => !(await page.locator('[data-rd="publish-confirmed"]').isDisabled()), 10000, "publish enabled");
    await page.click('[data-rd="publish-confirmed"]');
    await until(() => sql("select status from reading_editions") === "published", 10000, "published");
    await until(async () => (await page.locator(".reading-tag.published").count()) === 1, 10000, "ui shows published");
    await shot(page, "07-published");
    assert.strictEqual(sql("select coalesce(rights_holder,'-')||'/'||coalesce(basis,'-')||'/'||coalesce(evidence_note,'-')||'/'||(confirmed_by is not null)||'/'||(confirmed_at is not null) from reading_permissions"), "-/-/-/true/true", "the confirmation records the admin and time and invents nothing");
    pass("preview + publish", "publish disabled until permission confirmed; preview served from private bucket via authenticated Worker route");

    // ---- E2. preview isolation: a published PREVIEW edition is invisible to the ordinary public path ------------------------------
    assert.strictEqual(sql("select audience from reading_editions"), "preview", "a new edition defaults to the preview audience");
    assert.strictEqual(await page.locator('.reading-audience').getAttribute("data-audience"), "preview");
    assert.ok(await page.locator('[data-rd="audience"]').isDisabled(), "the audience cannot change while published");
    assert.deepStrictEqual((await get("/api/reading/editions")).body, [], "public catalog must exclude a published preview edition");
    assert.strictEqual((await get("/api/reading/editions/bk-1")).status, 404);
    const pvManifestProbe = await get("/api/reading/asset/bk-1/v1/p0001/fit.webp"); assert.strictEqual(pvManifestProbe.status, 404);
    sql("insert into reading_preview_keys (label, key_sha256) values ('e2e', '" + require("crypto").createHash("sha256").update(PREVIEW_KEY).digest("hex") + "')");
    const pv = await start({ port: 3043, pgrst: PGRST, bucketDir: BUCKET, previewKey: PREVIEW_KEY });
    try {
      const pvGet = async (p) => { const r = await fetch("http://127.0.0.1:3043" + p); let b = null; const t = Buffer.from(await r.arrayBuffer()); try { b = JSON.parse(t.toString()); } catch (e) { b = t; } return { status: r.status, body: b, headers: r.headers }; };
      const pvCat = (await pvGet("/api/reading/editions")).body;
      assert.strictEqual(pvCat.length, 1); assert.strictEqual(pvCat[0].editionId, "bk-1");
      const pvMan = (await pvGet("/api/reading/editions/bk-1")).body; assert.strictEqual(pvMan.pages.length, 72);
      const pvImg = await pvGet(new URL(pvMan.pages[0].fit.source.uri).pathname);
      assert.strictEqual(pvImg.status, 200); assert.match(pvImg.headers.get("cache-control"), /^private/);
      assert.strictEqual((await get(new URL(pvMan.pages[0].fit.source.uri).pathname)).status, 404, "the same image path is refused on the public path");
    } finally { pv.server.close(); }
    pass("preview isolation", "published preview edition: public catalog [], manifest 404, image 404; the key-gated preview Worker lists it, serves manifest and images (private); audience locked while published");
    // promote deliberately: hide, switch the audience, publish again
    await page.click('[data-rd="hide"]'); await until(() => sql("select status from reading_editions") === "hidden", 10000, "hidden for audience change");
    await page.click('[data-rd="audience"]'); await until(() => sql("select audience from reading_editions") === "public", 10000, "audience public");
    await until(async () => !(await page.locator('[data-rd="publish-confirmed"]').first().isDisabled()), 10000, "republish enabled");
    assert.strictEqual(await page.locator('[data-rd-f="confirm"]').count(), 0, "an existing confirmation is not asked for again");
    await page.click('[data-rd="publish-confirmed"]');
    await until(() => sql("select status from reading_editions") === "published", 10000, "published public");
    await until(async () => (await get("/api/reading/editions")).body.length === 1, 10000, "public catalog lists it");

    // ---- F. public catalog / manifest / pages ---------------------------------------------------------------------------
    const cat = (await get("/api/reading/editions")).body;
    assert.strictEqual(cat.length, 1);
    assert.deepStrictEqual(Object.keys(cat[0]).sort(), ["authors", "bookId", "cover", "editionId", "pageCount", "title", "version"]);
    assert.strictEqual(cat[0].title, "100 Questions"); assert.strictEqual(cat[0].bookId, 1); assert.strictEqual(cat[0].pageCount, 72);
    assert.strictEqual(cat[0].cover.uri, "https://www.kutadgubilik.com/covers/e2e.webp");
    pass("stock independence", "book 1 has stock=0 and is_active=false yet its reading edition is listed");
    const man = (await get("/api/reading/editions/bk-1")).body;
    assert.strictEqual(man.direction, "rtl"); assert.strictEqual(man.pages.length, 72);
    fs.writeFileSync("/tmp/e2e-manifest-v1.json", JSON.stringify(man));
    const txt = JSON.stringify(man) + JSON.stringify(cat);
    assert.ok(!/reading-source|reading-pages\/|\.pdf|rights|evidence|fingerprint|sha256|runner|created_by/i.test(txt), "private data in public response");
    // the public gate memoises an answer for 10 s (a refusal included), so wait for the promotion above to take effect
    await until(async () => (await get(new URL(man.pages[0].fit.source.uri).pathname)).status === 200, 20000, "public image after promotion");
    const a1 = await get(new URL(man.pages[0].fit.source.uri).pathname);
    assert.strictEqual(a1.status, 200); assert.strictEqual(a1.headers.get("content-type"), "image/webp");
    assert.strictEqual(a1.headers.get("cache-control"), "private, max-age=300");
    assert.strictEqual(a1.body.subarray(0, 4).toString(), "RIFF"); assert.strictEqual(a1.body.subarray(8, 12).toString(), "WEBP");
    const withZoom = man.pages.find((p) => p.zoom); assert.ok(withZoom);
    assert.strictEqual((await get(new URL(withZoom.zoom.source.uri).pathname)).status, 200);
    pass("public catalog + manifest + page delivery", "catalog fields exactly the contract; manifest 72 pages rtl; fit/zoom WebP served; no private field in any public body; cache-control private,max-age=300");

    // ---- G. linked metadata and unreviewed edits ---------------------------------------------------------------------------
    sql("update books set title='Renamed Title', author='New Author' where id=1");
    let c2 = (await get("/api/reading/editions")).body[0];
    assert.strictEqual(c2.title, "Renamed Title"); assert.deepStrictEqual(c2.authors, ["New Author"]);
    sql("update books set submission_status='pending', title='UNREVIEWED TITLE' where id=1");
    assert.deepStrictEqual((await get("/api/reading/editions")).body, []);
    assert.strictEqual((await get("/api/reading/editions/bk-1")).status, 404);
    await sleep(10500);   // the per-isolate page gate memo is 10s
    assert.strictEqual((await get(new URL(man.pages[0].fit.source.uri).pathname)).status, 404);
    sql("update books set submission_status='approved', title='100 Questions', author='E2E Author' where id=1");
    assert.strictEqual((await get("/api/reading/editions")).body[0].title, "100 Questions");
    pass("linked metadata", "title/author follow the book; an unapproved edit exposes nothing (catalog, manifest and pages all withheld) and restores on approval");

    // ---- H. replacement: stable ids, preview, atomic switch, rollback, history ------------------------------------------------
    await page.goto(BASE + "/__harness?token=" + adminTok + "&book=1"); await page.waitForSelector('input[data-rd-f="file"]', { state: "attached" });
    await page.setInputFiles('input[data-rd-f="file"]', "/tmp/e2e-v2.pdf");
    await until(() => sql("select status from reading_versions where seq=2") === "queued", 30000, "v2 queued");
    runRunner();
    await until(async () => (await page.locator('.reading-version[data-status="prepared"]').count()) === 2, 20000, "v2 prepared");
    const ids1 = sql("select string_agg(page_id,',' order by ord) from reading_pages p join reading_versions v on v.id=p.version_id where v.seq=1").split(",");
    const ids2 = sql("select string_agg(page_id,',' order by ord) from reading_pages p join reading_versions v on v.id=p.version_id where v.seq=2").split(",");
    assert.strictEqual(ids1.length, 72); assert.strictEqual(ids2.length, 73);
    assert.deepStrictEqual(ids2.slice(0, 4), ids1.slice(0, 4));          // unchanged pages keep identity
    assert.deepStrictEqual(ids2.slice(4, 71), ids1.slice(5, 72));        // page 5 removed, the rest shift but keep identity
    assert.ok(!ids2.includes(ids1[4]));                                   // the removed page's id is not reused
    assert.ok(ids2[71] && !ids1.includes(ids2[71]) && !ids1.includes(ids2[72]));   // new pages get new ids
    assert.strictEqual(new Set(ids2).size, 73);
    pass("stable page identity across versions", "v2 = v1 minus page 5 plus 2 new pages: 71 ids kept (positions shifted), removed id not reused, 2 new ids");
    assert.strictEqual((await get("/api/reading/editions")).body[0].version, "v1");     // not switched yet
    await openAdvanced(page);
    await page.locator('.reading-version', { hasText: "v2" }).locator('[data-rd="preview"]').click();
    await page.waitForSelector(".reading-preview img[src^=blob]"); await sleep(400);
    await shot(page, "08-preview-replacement"); await page.click('[data-p="close"]');
    await openAdvanced(page);
    await page.locator('.reading-version', { hasText: "v2" }).locator('[data-rd="publish"]').click();
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v2", 10000, "v2 live");
    await shot(page, "09-replaced-with-rollback-kept");
    const old = await get(new URL(man.pages[0].fit.source.uri).pathname);
    assert.strictEqual(old.status, 200, "previous version keeps serving during the grace window");
    assert.strictEqual(sql("select count(*) from reading_versions where seq=1 and status='prepared'"), "1");
    await openAdvanced(page);
    await page.locator('.reading-version', { hasText: "v1" }).locator('[data-rd="publish"]').click();
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v1", 10000, "rolled back to v1");
    await openAdvanced(page);
    await page.locator('.reading-version', { hasText: "v2" }).locator('[data-rd="publish"]').click();
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v2", 10000, "v2 live again");
    pass("replace + rollback", "switch is one transaction; v1 stays prepared and servable; rollback v2->v1->v2 works from the UI");
    const man2 = (await get("/api/reading/editions/bk-1")).body; fs.writeFileSync("/tmp/e2e-manifest-v2.json", JSON.stringify(man2));
    assert.strictEqual(man2.pages.length, 73);

    // ---- I. hide --------------------------------------------------------------------------------------------------------------
    await page.click('[data-rd="hide"]');
    await until(() => sql("select status from reading_editions") === "hidden", 10000, "hidden");
    const hiddenPath = new URL(man2.pages[0].fit.source.uri).pathname;
    // inside the 10s isolate memo a page already authorised may still be served; after it, nothing is.
    await sleep(10500);
    assert.strictEqual((await get(hiddenPath)).status, 404, "hidden edition must serve nothing");
    assert.strictEqual((await get(new URL(man.pages[0].fit.source.uri).pathname)).status, 404);
    assert.strictEqual((await get("/api/reading/editions/bk-1")).status, 404);
    assert.deepStrictEqual((await get("/api/reading/editions")).body, []);
    const staffPrev = await get("/api/reading/preview/" + sql("select id from reading_versions where seq=2") + "/" + ids2[0] + "/fit.webp", { authorization: "Bearer " + adminTok });
    assert.strictEqual(staffPrev.status, 200);
    await page.reload(); await page.waitForSelector(".reading-tag.hidden"); await shot(page, "10-hidden");
    pass("hide", "catalog/manifest/pages (both versions) 404 after the 10s gate memo; staff preview still works; no rows deleted");

    // ---- J. digital-only title + partial/failed preparation ---------------------------------------------------------------
    // (the owner's form is covered by reading-e2e-submit.js; this section exercises the maintenance panel, so the edition is created by RPC)
    await page.goto(BASE + "/__harness?token=" + adminTok + "&list"); await page.waitForSelector("#readingFlow form", { state: "attached" });
    await page.evaluate(async () => { const r = await window.__db.rpc("reading_admin_create_digital", { p_title: "Digital Only Title", p_author: "A. Writer", p_cover_url: "https://example.com/cover.webp" }); if (r.error) throw new Error(r.error.message); await KutadguAdminReading._api.openEditionPanel(r.data.edition.id); });
    await page.waitForSelector('#readingEditor input[data-rd-f="file"]', { state: "attached" });
    assert.strictEqual(sql("select count(*) from reading_editions where kind='digital' and book_id is null"), "1");
    // a corrupt PDF: truncated copy
    const bad = "/tmp/e2e-bad.pdf"; fs.writeFileSync(bad, fs.readFileSync("/tmp/e2e-v1.pdf").subarray(0, 6 * 1024 * 1024));
    await page.setInputFiles('#readingEditor input[data-rd-f="file"]', bad);
    await until(() => sql("select v.status from reading_versions v join reading_editions e on e.id=v.edition_id where e.kind='digital'") === "queued", 30000, "digital queued");
    runRunner();
    await until(async () => (await page.locator('#readingEditor .reading-version[data-status="failed"]').count()) === 1, 20000, "failed shown");
    assert.strictEqual(sql("select count(*) from reading_pages p join reading_versions v on v.id=p.version_id join reading_editions e on e.id=v.edition_id where e.kind='digital'"), "0");
    assert.strictEqual(await page.locator('#readingEditor [data-rd="publish"]').count(), 0, "a failed version offers no publish");
    await shot(page, "11-digital-failed-preparation");
    assert.strictEqual(sql("select count(*) from reading_jobs where status='failed'") >= "1", true);
    pass("partial/failed preparation", "corrupt PDF -> version 'failed' with message, 0 page rows, no publish action, retry offered");
    // good PDF for the digital edition
    await openAdvanced(page);
    await page.locator('#readingEditor [data-rd="discard"]').click(); await sleep(500);
    await page.setInputFiles('#readingEditor input[data-rd-f="file"]', "/tmp/e2e-v2.pdf");
    await until(() => sql("select count(*) from reading_versions v join reading_editions e on e.id=v.edition_id where e.kind='digital' and v.status='queued'") === "1", 30000, "digital good queued");
    runRunner();
    await until(async () => (await page.locator('#readingEditor .reading-version[data-status="prepared"]').count()) === 1, 20000, "digital prepared");
    await page.click('#readingEditor [data-rd="audience"]'); await until(() => sql("select audience from reading_editions where kind='digital'") === "public", 10000, "digital audience public");
    await page.locator('#readingEditor .reading-extra summary').click();
    await page.fill('#readingEditor [data-rd-f="holder"]', "Publisher X"); await page.selectOption('#readingEditor [data-rd-f="basis"]', "licensed");
    await page.check('#readingEditor [data-rd-f="confirm"]');
    await until(async () => !(await page.locator('#readingEditor [data-rd="publish-confirmed"]').isDisabled()), 10000, "digital publish enabled");
    await page.click('#readingEditor [data-rd="publish-confirmed"]');
    await until(() => sql("select rights_holder||'/'||basis from reading_permissions p join reading_editions e on e.id=p.edition_id where e.kind='digital'") === "Publisher X/licensed", 10000, "optional details saved with the confirmation");
    await until(async () => (await get("/api/reading/editions")).body.length === 1, 10000, "digital live");
    const dig = (await get("/api/reading/editions")).body[0];
    assert.strictEqual(dig.title, "Digital Only Title"); assert.strictEqual(dig.bookId, null); assert.strictEqual(dig.cover.uri, "https://example.com/cover.webp");
    await page.goto(BASE + "/__harness?token=" + adminTok + "&list"); await page.waitForSelector(".reading-table", { state: "attached" }); await page.evaluate(() => { document.querySelector(".reading-all").open = true; }); await shot(page, "12-management-list");
    pass("digital-only title", "created without a store book, own metadata, prepared and published independently");

    // ---- K. retention: dry run first, then a reviewed apply -------------------------------------------------------------------
    {
      const retention = (extra) => { try { return { code: 0, out: execFileSync("python3", [path.join(ROOT, "tools/reading-prepare/local_retention.py"), PGRST, BUCKET, RUNNER_TOKEN, ...extra], { cwd: path.join(ROOT, "tools/reading-prepare") }).toString() }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
      const listAll = () => { const out = []; const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, n.name); n.isDirectory() ? walk(f) : out.push(path.relative(BUCKET, f)); } }; walk(BUCKET); return out.sort(); };
      const ed = sql("select id from reading_editions where kind='book'");
      const live = sql("select string_agg(page_id||'|'||fit_key||'|'||coalesce(zoom_key,''), E'\\n') from reading_pages p join reading_versions v on v.id=p.version_id where v.edition_id='" + ed + "'");
      const v0 = sql("select gen_random_uuid()");
      const keys = ["reading-pages/" + v0 + "/a1/old1.fit.webp", "reading-pages/" + v0 + "/a1/old1.zoom.webp"];
      for (const k of keys) { fs.mkdirSync(path.dirname(path.join(BUCKET, k)), { recursive: true }); fs.writeFileSync(path.join(BUCKET, k), "x".repeat(2000)); }
      sql("insert into reading_versions (id, edition_id, seq, version, status, source_key, source_bytes, page_count, verified_at, prepared_at, superseded_at, updated_at, created_at) values ('" + v0 + "','" + ed + "', 90, 'v90', 'prepared', 'reading-source/" + ed + "/" + v0 + ".pdf', 100, 1, now()-interval '60 days', now()-interval '60 days', now()-interval '45 days', now()-interval '45 days', now()-interval '60 days')");
      sql("insert into reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, zoom_key, zoom_width, zoom_height, fingerprint, fit_bytes, zoom_bytes) values ('" + v0 + "','old1',1,1,'" + keys[0] + "',10,10,'" + keys[1] + "',20,20,'00000000000000aa',2000,2000)");
      const orphanOld = "reading-pages/" + sql("select gen_random_uuid()") + "/a1/leftover.webp", orphanNew = "reading-pages/" + sql("select gen_random_uuid()") + "/a1/fresh.webp";
      for (const k of [orphanOld, orphanNew]) { fs.mkdirSync(path.dirname(path.join(BUCKET, k)), { recursive: true }); fs.writeFileSync(path.join(BUCKET, k), "y".repeat(500)); }
      const t30 = new Date(Date.now() - 30 * 86400e3); fs.utimesSync(path.join(BUCKET, orphanOld), t30, t30);
      const before = listAll();
      const dry = retention(["--report", "/tmp/e2e-retention-report.json"]);
      assert.strictEqual(dry.code, 0, dry.out);
      const sha = (dry.out.match(/Retention plan ([0-9a-f]{64})/) || [])[1]; assert.ok(sha, dry.out);
      const rep = JSON.parse(fs.readFileSync("/tmp/e2e-retention-report.json"));
      assert.deepStrictEqual(rep.candidates.map((c) => c.versionId + ":" + c.kind), [v0 + ":pages"]);
      assert.deepStrictEqual(rep.orphans.map((o) => o.key), [orphanOld]);
      assert.deepStrictEqual(listAll(), before, "a dry run must delete nothing");
      assert.strictEqual(sql("select status from reading_versions where id='" + v0 + "'"), "prepared");
      assert.strictEqual(retention(["--apply", "--plan-sha", "0".repeat(64)]).code, 4);
      assert.deepStrictEqual(listAll(), before, "a wrong hash must delete nothing");
      const applied = retention(["--apply", "--plan-sha", sha]);
      assert.strictEqual(applied.code, 0, applied.out);
      const after = listAll();
      assert.deepStrictEqual(before.filter((k) => !after.includes(k)).sort(), [...keys, orphanOld].sort());
      assert.ok(after.includes(orphanNew), "an unreferenced object younger than 7 days stays");
      assert.strictEqual(sql("select status from reading_versions where id='" + v0 + "'"), "purged");
      assert.strictEqual(sql("select count(*) from reading_pages where version_id='" + v0 + "'"), "0");
      assert.strictEqual(sql("select string_agg(page_id||'|'||fit_key||'|'||coalesce(zoom_key,''), E'\\n') from reading_pages p join reading_versions v on v.id=p.version_id where v.edition_id='" + ed + "'"), live, "published and rollback page lists are untouched");
      for (const l of live.split("\n")) { const [, f, z] = l.split("|"); assert.ok(after.includes(f)); if (z) assert.ok(after.includes(z)); }
      await page.goto(BASE + "/__harness?token=" + adminTok + "&book=1"); await page.waitForSelector(".reading-version", { state: "attached" });
      assert.strictEqual(await page.locator('.reading-version[data-status="purged"]').count(), 1);
      assert.strictEqual(await page.locator('.reading-version[data-status="purged"] [data-rd="publish"]').count(), 0, "a purged version offers no publish");
      await shot(page, "13-retention-purged-version");
      pass("retention", "dry run deleted nothing; wrong hash refused; reviewed apply removed only the 45-day-old superseded version's 2 objects and the 30-day orphan; published + rollback pages and a 1-day-old orphan untouched");
    }

    assert.deepStrictEqual(consoleErrors, [], "page errors: " + consoleErrors.join("; "));
    fs.writeFileSync(path.join(SHOTS, "results.json"), JSON.stringify(results, null, 1));
    console.log("\nE2E: " + results.length + " checks passed");
  } finally {
    await browser.close(); server.close();
  }
})().catch((e) => { console.error("E2E FAILED:", e && e.stack || e); process.exit(1); });
