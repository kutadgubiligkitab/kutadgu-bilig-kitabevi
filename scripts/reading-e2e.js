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
const f = (n) => '#readingFlow [data-rf="' + n + '"]';
const rpcOf = (page) => async (name, args) => page.evaluate(async ([n, a]) => { const r = await window.__db.rpc(n, a); return r; }, [name, args || {}]);
async function openList(page, token) { await page.goto(BASE + "/__harness?token=" + token + "&list"); await page.waitForSelector(f("go")); }
async function pickBook(page, title) {
  await page.fill(f("title"), title);
  await page.waitForFunction((t) => { const l = document.querySelectorAll('#readingFlow [data-rf="matchlist"] li'); return l.length === 1 && l[0].textContent.includes(t); }, title);
  await page.click(f("pick")); await page.waitForSelector(f("picked") + ":not([hidden])");
}
// the page must contain only the compact form and the compact list: assert it, on every screenshot
async function onlyFormAndList(page) {
  const bad = await page.evaluate(() => {
    const card = document.querySelector("#readingCard"); const out = [];
    const direct = [...card.children].map((c) => c.id || c.tagName.toLowerCase());
    if (direct.join(",") !== "h2,readingFlow,readingQueue") out.push("unexpected card children: " + direct.join(","));
    for (const sel of ["details", ".reading-all", "#readingEditor", ".reading-version", ".reading-step", ".reading-extra", ".reading-advanced", ".rf-menu", "table", "[data-rd]", "[data-open]"]) if (card.querySelector(sel)) out.push("old UI present: " + sel);
    return out;
  });
  assert.deepStrictEqual(bad, [], "old admin UI must not render: " + bad.join("; "));
}
async function until(fn, ms, what) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timeout: " + what); await sleep(250); } }
const get = async (p, h) => { const r = await fetch(BASE + p, { headers: h || {} }).catch(() => fetch(BASE + p, { headers: h || {} }));   // a stale keep-alive socket after the blocking runner is retried once
   let b = null; const t = await r.arrayBuffer(); try { b = JSON.parse(Buffer.from(t).toString()); } catch (e) { b = Buffer.from(t); } return { status: r.status, body: b, headers: r.headers }; };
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

    // ---- B. the compact form: explicit store-book selection, nothing is linked or created until the one submit ------------------
    const rpcP = rpcOf(page);
    await openList(page, adminTok);
    await onlyFormAndList(page);
    await shot(page, "01-form-empty");
    await pickBook(page, "100 Questions");
    assert.strictEqual(sql("select count(*) from reading_editions"), "0", "picking a book alone creates nothing");
    await page.setInputFiles(f("file"), "/tmp/e2e-v1.pdf");
    assert.strictEqual(await page.locator(f("go")).isDisabled(), true, "the rights box starts unchecked and submit stays disabled");
    await page.check(f("confirm"));
    await shot(page, "02-book-picked-ready");

    // ---- C. interrupted multipart upload and resume ----------------------------------------------------------------------
    let block = true, puts = [];
    await page.route("**/api/reading/upload/*/part/*", (route) => {
      const n = route.request().url().split("/").pop(); puts.push(n + (block && n === "2" ? "x" : ""));
      return block && n === "2" ? route.abort() : route.continue();
    });
    await page.click(f("go"));
    await page.waitForSelector(f("retry") + ":not([hidden])", { timeout: 60000 });
    await shot(page, "03-upload-interrupted");
    assert.strictEqual(sql("select count(*) from reading_upload_parts"), "1");
    assert.strictEqual(sql("select status from reading_versions"), "uploading");
    assert.strictEqual(sql("select kind||':'||book_id from reading_editions"), "book:1", "the edition is linked to the selected book by id");
    assert.strictEqual(sql("select count(*) from reading_jobs"), "0");
    pass("attach to existing book + interrupted upload", "selected store book linked by id on submit; part 1 stored, part 2 failed after retries; version stays 'uploading', nothing queued");
    block = false; puts = [];
    await openList(page, adminTok);
    await pickBook(page, "100 Questions");
    await page.setInputFiles(f("file"), "/tmp/e2e-v1.pdf");
    await page.waitForSelector(f("confirmbox"), { state: "hidden" });   // an existing confirmation is not asked for again
    await page.click(f("go"));
    await until(() => sql("select status from reading_versions where seq=1") === "queued", 30000, "queued");
    assert.deepStrictEqual(puts, ["2"], "resume must send only the missing part, sent " + puts.join(","));
    const stored = fs.statSync(path.join(BUCKET, sql("select source_key from reading_versions where seq=1")));
    assert.strictEqual(stored.size, fs.statSync("/tmp/e2e-v1.pdf").size);
    pass("resumed upload", "after reload only the missing part was sent; stored size == local file size (" + stored.size + " bytes); preparation queued");

    // ---- D. preparation (real runner) then automatic publication of the stored intent -----------------------------------------
    const secs = runRunner();
    await until(() => sql("select status from reading_editions") === "published", 20000, "published automatically");
    const v1 = sql("select page_count||'/'||coalesce(prep_report->>'blankPages','0')||'/'||(prep_report->>'verified')||'/'||(prep_report->>'totalBytes') from reading_versions where seq=1").split("/");
    assert.strictEqual(v1[0], "72"); assert.strictEqual(v1[2], "true");
    assert.strictEqual(sql("select count(*) from reading_pages"), "72");
    assert.strictEqual((await get("/api/reading/editions")).body.length, 0);
    pass("preparation", "72 pages in " + secs + "s, blank=" + v1[1] + ", total " + (Number(v1[3]) / 1048576).toFixed(1) + " MB, verified=true; published by the server from the stored intent");
    await openList(page, adminTok);
    await page.waitForSelector('#readingQueue li[data-state="published"]');
    await onlyFormAndList(page);
    await shot(page, "04-list-published");

    // ---- E. the confirmation records only admin + time; preview is optional -------------------------------------------------
    assert.strictEqual(sql("select coalesce(rights_holder,'-')||'/'||coalesce(basis,'-')||'/'||coalesce(evidence_note,'-')||'/'||(confirmed_by is not null)||'/'||(confirmed_at is not null) from reading_permissions"), "-/-/-/true/true", "the confirmation records the admin and time and invents nothing");
    pass("publish gating", "submit disabled until the rights box is ticked; confirmation stores admin + time only");

    // ---- E2. preview isolation: a published PREVIEW edition is invisible to the ordinary public path ------------------------------
    assert.strictEqual(sql("select audience from reading_editions"), "preview", "a new edition defaults to the preview audience");
    const lock = await rpcP("reading_admin_set_audience", { p_edition_id: sql("select id from reading_editions"), p_audience: "public" });
    assert.ok(lock.data === null && lock.error, "the audience cannot change while published");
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
    // promote deliberately: hide (list button), switch the audience, show again (list button; the confirmation already exists)
    await openList(page, adminTok);
    await page.click('#readingQueue li[data-state="published"] [data-row="hide"]');
    await until(() => sql("select status from reading_editions") === "hidden", 10000, "hidden for audience change");
    await page.waitForSelector('#readingQueue li[data-state="hidden"] [data-row="show"]');
    assert.strictEqual(await page.locator('#readingQueue li[data-state="hidden"] [data-row="confirm"]').count(), 0, "an existing confirmation is not asked for again");
    await rpcP("reading_admin_set_audience", { p_edition_id: sql("select id from reading_editions"), p_audience: "public" });
    assert.strictEqual(sql("select audience from reading_editions"), "public");
    await page.reload(); await page.waitForSelector('#readingQueue li[data-state="hidden"] [data-row="show"]');
    await page.click('#readingQueue li[data-state="hidden"] [data-row="show"]');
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

    // ---- F2. short-lived signed page URLs against the real stack (secret turned on only for this block) ---------------------
    process.env.READING_E2E_URL_SECRET = "e2e-url-secret-0123456789abcdef0123456789";
    try {
      const sm = (await get("/api/reading/editions/bk-1")).body;
      const su = new URL(sm.pages[0].fit.source.uri);
      assert.ok(/^\d{10}$/.test(su.searchParams.get("exp")) && /^[0-9a-f]{64}$/.test(su.searchParams.get("sig")), "manifest URLs are signed");
      const ttl = Number(su.searchParams.get("exp")) - Math.floor(Date.now() / 1000);
      assert.ok(ttl > 590 && ttl <= 600, "10-minute lifetime, got " + ttl);
      const ok = await get(su.pathname + su.search); assert.strictEqual(ok.status, 200); assert.strictEqual(ok.body.subarray(8, 12).toString(), "WEBP");
      const zoomU = new URL(sm.pages.find((p) => p.zoom).zoom.source.uri); assert.strictEqual((await get(zoomU.pathname + zoomU.search)).status, 200);
      assert.strictEqual((await get(su.pathname)).status, 403, "missing signature");
      assert.strictEqual((await get(su.pathname + "?exp=" + su.searchParams.get("exp"))).status, 403, "missing sig");
      const badSig = su.searchParams.get("sig").replace(/^./, (c) => (c === "0" ? "1" : "0"));
      assert.strictEqual((await get(su.pathname + "?exp=" + su.searchParams.get("exp") + "&sig=" + badSig)).status, 403, "modified signature");
      assert.strictEqual((await get(su.pathname + "?exp=" + (Number(su.searchParams.get("exp")) + 3600) + "&sig=" + su.searchParams.get("sig"))).status, 403, "extended expiry");
      const past = Math.floor(Date.now() / 1000) - 5;
      assert.strictEqual((await get(su.pathname + "?exp=" + past + "&sig=" + su.searchParams.get("sig"))).status, 403, "expired (exp in the past)");
      assert.strictEqual((await get(su.pathname.replace("/p0001/", "/p0002/") + su.search)).status, 200, "one signature covers the edition version");
      assert.strictEqual((await get("/api/reading/asset/bk-1/v1/p0001/source.pdf" + su.search)).status, 404, "no source document is addressable");
      pass("signed page URLs (real stack)", "10-minute signed fit/zoom served; missing / modified / extended / past-expiry signature refused (403); publication gate unchanged; no source path");
    } finally { delete process.env.READING_E2E_URL_SECRET; }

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

    // ---- H. replacement: the same form again -> a new version, stable ids, automatic switch, rollback ---------------------------------
    await openList(page, adminTok);
    await pickBook(page, "100 Questions");
    await page.setInputFiles(f("file"), "/tmp/e2e-v2.pdf");
    await page.click(f("go"));
    await until(() => sql("select status from reading_versions where seq=2") === "queued", 30000, "v2 queued");
    runRunner();
    await until(() => sql("select count(*) from reading_versions where status='prepared'") === "2", 20000, "v2 prepared");
    const ids1 = sql("select string_agg(page_id,',' order by ord) from reading_pages p join reading_versions v on v.id=p.version_id where v.seq=1").split(",");
    const ids2 = sql("select string_agg(page_id,',' order by ord) from reading_pages p join reading_versions v on v.id=p.version_id where v.seq=2").split(",");
    assert.strictEqual(ids1.length, 72); assert.strictEqual(ids2.length, 73);
    assert.deepStrictEqual(ids2.slice(0, 4), ids1.slice(0, 4));          // unchanged pages keep identity
    assert.deepStrictEqual(ids2.slice(4, 71), ids1.slice(5, 72));        // page 5 removed, the rest shift but keep identity
    assert.ok(!ids2.includes(ids1[4]));                                   // the removed page's id is not reused
    assert.ok(ids2[71] && !ids1.includes(ids2[71]) && !ids1.includes(ids2[72]));   // new pages get new ids
    assert.strictEqual(new Set(ids2).size, 73);
    pass("stable page identity across versions", "v2 = v1 minus page 5 plus 2 new pages: 71 ids kept (positions shifted), removed id not reused, 2 new ids");
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v2", 10000, "v2 live (published by the stored intent)");
    await openList(page, adminTok); await onlyFormAndList(page); await shot(page, "08-list-after-replacement");
    const edId = sql("select id from reading_editions"), vId = (n) => sql("select id from reading_versions where seq=" + n);
    const old = await get(new URL(man.pages[0].fit.source.uri).pathname);
    assert.strictEqual(old.status, 200, "previous version keeps serving during the grace window");
    assert.strictEqual(sql("select count(*) from reading_versions where seq=1 and status='prepared'"), "1");
    await rpcP("reading_admin_publish", { p_edition_id: edId, p_version_id: vId(1) });
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v1", 10000, "rolled back to v1");
    await rpcP("reading_admin_publish", { p_edition_id: edId, p_version_id: vId(2) });
    await until(async () => (await get("/api/reading/editions")).body[0].version === "v2", 10000, "v2 live again");
    pass("replace + rollback", "a second upload through the same form becomes v2 and is published by the stored intent; v1 stays prepared and servable; rollback v2->v1->v2 works through the backend (no history UI)");
    const man2 = (await get("/api/reading/editions/bk-1")).body; fs.writeFileSync("/tmp/e2e-manifest-v2.json", JSON.stringify(man2));
    assert.strictEqual(man2.pages.length, 73);

    // ---- I. hide --------------------------------------------------------------------------------------------------------------
    await openList(page, adminTok);
    await page.click('#readingQueue li[data-state="published"] [data-row="hide"]');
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
    await page.reload(); await page.waitForSelector('#readingQueue li[data-state="hidden"] [data-row="show"]'); await onlyFormAndList(page); await shot(page, "10-hidden");
    pass("hide", "catalog/manifest/pages (both versions) 404 after the 10s gate memo; staff preview still works; no rows deleted");

    // ---- J. digital-only title (the same form, no store book) + failed preparation, retry, corrected PDF -----------------------------
    await openList(page, adminTok);
    await page.fill(f("title"), "Digital Only Title"); await page.fill(f("author"), "A. Writer");
    await page.fill(f("cover"), "https://example.com/cover.webp");
    const bad = "/tmp/e2e-bad.pdf"; fs.writeFileSync(bad, fs.readFileSync("/tmp/e2e-v1.pdf").subarray(0, 6 * 1024 * 1024));
    await page.setInputFiles(f("file"), bad); await page.check(f("confirm")); await page.click(f("go"));
    await until(() => sql("select v.status from reading_versions v join reading_editions e on e.id=v.edition_id where e.kind='digital'") === "queued", 30000, "digital queued");
    assert.strictEqual(sql("select count(*) from reading_editions where kind='digital' and book_id is null"), "1");
    runRunner();
    await page.waitForSelector(f("retry") + ":not([hidden])", { timeout: 30000 });
    assert.strictEqual(sql("select count(*) from reading_pages p join reading_versions v on v.id=p.version_id join reading_editions e on e.id=v.edition_id where e.kind='digital'"), "0");
    await openList(page, adminTok);
    const failedRow = '#readingQueue li[data-state="failed"]';
    await page.waitForSelector(failedRow + ' [data-row="retry"]');
    assert.strictEqual(await page.locator(failedRow + ' [data-row="show"], ' + failedRow + ' [data-row="hide"]').count(), 0, "a failed edition offers retry only");
    await onlyFormAndList(page); await shot(page, "11-digital-failed-preparation");
    assert.strictEqual(sql("select count(*) from reading_jobs where status='failed'") >= "1", true);
    pass("partial/failed preparation", "corrupt PDF -> version 'failed' with message, 0 page rows, list row offers retry only (no show/hide)");
    // the corrected PDF through the same form (same title + author) is a new version of the SAME edition, published by the stored intent
    await page.fill(f("title"), "Digital Only Title"); await page.fill(f("author"), "A. Writer");
    await page.setInputFiles(f("file"), "/tmp/e2e-v2.pdf");
    await page.waitForSelector(f("confirmbox") + ":not([hidden])");
    await page.check(f("confirm")); await page.click(f("go"));
    await until(() => sql("select count(*) from reading_versions v join reading_editions e on e.id=v.edition_id where e.kind='digital' and v.status='queued'") === "1", 30000, "digital good queued");
    runRunner();
    await until(() => sql("select status from reading_editions where kind='digital'") === "published", 30000, "digital published by intent");
    assert.strictEqual(sql("select count(*) from reading_editions where kind='digital'"), "1", "the corrected PDF did not create a second edition");
    // promote it to the public audience through the backend (hide -> audience -> show), then check the public catalog
    const dEd = sql("select id from reading_editions where kind='digital'");
    await rpcP("reading_admin_hide", { p_edition_id: dEd });
    await rpcP("reading_admin_set_audience", { p_edition_id: dEd, p_audience: "public" });
    await openList(page, adminTok);
    await page.click('#readingQueue li[data-edition="' + dEd + '"] [data-row="show"]');
    await until(() => sql("select status from reading_editions where kind='digital'") === "published", 10000, "digital shown");
    await until(async () => (await get("/api/reading/editions")).body.length === 1, 20000, "digital live");
    const dig = (await get("/api/reading/editions")).body[0];
    assert.strictEqual(dig.title, "Digital Only Title"); assert.strictEqual(dig.bookId, null); assert.strictEqual(dig.cover.uri, "https://example.com/cover.webp");
    await openList(page, adminTok); await onlyFormAndList(page); await shot(page, "12-management-list");
    pass("digital-only title", "created through the same form without a store book, own metadata and cover; corrected PDF reused the edition; show/hide from the list; published independently");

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
      const pub = await rpcP("reading_admin_publish", { p_edition_id: ed, p_version_id: v0 });
      assert.ok(pub.error, "a purged version can never be published");
      pass("retention", "dry run deleted nothing; wrong hash refused; reviewed apply removed only the 45-day-old superseded version's 2 objects and the 30-day orphan; published + rollback pages and a 1-day-old orphan untouched");
    }

    assert.deepStrictEqual(consoleErrors, [], "page errors: " + consoleErrors.join("; "));
    fs.writeFileSync(path.join(SHOTS, "results.json"), JSON.stringify(results, null, 1));
    console.log("\nE2E: " + results.length + " checks passed");
  } finally {
    await browser.close(); server.close();
  }
})().catch((e) => { console.error("E2E FAILED:", e && e.stack || e); process.exit(1); });
