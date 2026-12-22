"use strict";
// Admin reading UI: upload orchestration (resume, retry, fatal errors), publish gating mirror, wiring into admin.html/admin.js.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const core = require("../kutadgu-reading-admin-core.js");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
let failed = 0;
async function test(name, fn) { try { await fn(); console.log("PASS " + name); } catch (e) { failed++; console.error("FAIL " + name + "\n", e && e.stack || e); } }

const file = (size, name = "book.pdf") => ({ name, size, type: "application/pdf", slice: (a, b) => ({ start: a, end: b, size: b - a }) });
const MiB = 1024 * 1024;
function deps(over) {
  const log = { rpc: [], http: [], parts: [] };
  const state = { open: null, failPart: {} };
  return {
    log, state,
    deps: Object.assign({
      rpc: async (name, args) => {
        log.rpc.push(name);
        if (name === "reading_admin_open_upload") return { data: state.open, error: null };
        if (name === "reading_admin_abort_upload") { state.open = null; return { data: {}, error: null }; }
        if (name === "reading_admin_begin_version") return { data: { uploadId: "U", versionId: "V", partSize: args.p_part_size }, error: null };
        return { data: null, error: { message: "unexpected " + name } };
      },
      http: {
        post: async (p) => { log.http.push("POST " + p); return { status: 200, body: {} }; },
        putPart: async (p, blob, onBytes) => {
          const n = Number(p.split("/").pop()); log.parts.push(n);
          const f = state.failPart[n];
          if (f && f.times-- > 0) { if (f.throws) throw new Error("network"); return { status: f.status, body: { error: f.code } }; }
          onBytes(blob.size); return { status: 200, body: {} };
        }
      }
    }, over || {})
  };
}
const noSleep = { sleep: async () => {} };

(async () => {
  await test("fresh upload: begin, init, every part in order, complete; progress reaches 100%", async () => {
    const { deps: d, log } = deps(); const prog = [];
    const res = await core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: d, onProgress: (p) => prog.push(p), ...noSleep });
    assert.deepStrictEqual([...log.parts].sort((a, b) => a - b), [1, 2, 3]);
    assert.deepStrictEqual(log.http, ["POST /api/reading/upload/U/init", "POST /api/reading/upload/U/complete"]);
    assert.strictEqual(prog[prog.length - 1].sent, 20 * MiB);
    assert.strictEqual(res.versionId, "V");
  });
  await test("parts go up in parallel: more than one at a time, never more than four, every part lands", async () => {
    const { deps: d, log } = deps();
    let inFlight = 0, peak = 0;
    const inner = d.http.putPart;
    d.http.putPart = async (p, b, on) => { inFlight += 1; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 5)); inFlight -= 1; return inner(p, b, on); };
    await core.uploadPdf({ editionId: "E", file: file(64 * MiB), deps: d, ...noSleep });
    assert.ok(peak >= 2, "more than one part at a time");
    assert.ok(peak <= 4, "never more than four at a time");
    assert.deepStrictEqual([...log.parts].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  });
  await test("resume: an open upload for the same file skips stored parts and sends only the rest", async () => {
    const { deps: d, log, state } = deps();
    state.open = { uploadId: "U0", versionId: "V0", status: "open", declaredBytes: 20 * MiB, partSize: 8 * MiB, parts: [{ partNumber: 1, bytes: 8 * MiB }, { partNumber: 2, bytes: 8 * MiB }] };
    const res = await core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: d, ...noSleep });
    assert.deepStrictEqual(log.parts, [3]); assert.strictEqual(res.resumed, true); assert.ok(!log.rpc.includes("reading_admin_begin_version"));
  });
  await test("a different file than the one being uploaded discards the old upload and starts over", async () => {
    const { deps: d, log, state } = deps();
    state.open = { uploadId: "U0", status: "open", declaredBytes: 5 * MiB, partSize: 8 * MiB, parts: [{ partNumber: 1, bytes: 5 * MiB }] };
    await core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: d, ...noSleep });
    assert.ok(log.rpc.includes("reading_admin_abort_upload") && log.rpc.includes("reading_admin_begin_version"));
    assert.deepStrictEqual([...log.parts].sort((a, b) => a - b), [1, 2, 3]);
  });
  await test("transient part failures (network, 502) are retried; the upload still completes", async () => {
    const { deps: d, log, state } = deps(); state.failPart[2] = { times: 2, throws: true }; state.failPart[1] = { times: 1, status: 502, code: "storage_error" };
    await core.uploadPdf({ editionId: "E", file: file(12 * MiB), deps: d, ...noSleep });
    assert.strictEqual(log.parts.filter((n) => n === 1).length, 2, "part 1 retried once"); assert.strictEqual(log.parts.filter((n) => n === 2).length, 3, "part 2 retried twice");
  });
  await test("persistent failure stops after the retry budget and reports; the stored parts remain for a resume", async () => {
    const { deps: d, log, state } = deps(); state.failPart[2] = { times: 99, throws: true };
    await assert.rejects(core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: d, ...noSleep }), (e) => e.message === "network");
    assert.strictEqual(log.parts.filter((n) => n === 2).length, 4);
    assert.ok(!log.http.some((h) => h.endsWith("/complete")), "never completes with a missing part");
  });
  await test("a 4xx (not 408/429) from the Worker is fatal and not retried; messages are Uyghur", async () => {
    const { deps: d, log, state } = deps(); state.failPart[1] = { times: 99, status: 403, code: "forbidden" };
    await assert.rejects(core.uploadPdf({ editionId: "E", file: file(10 * MiB), deps: d, ...noSleep }), (e) => e.fatal && /ھوقۇق/.test(e.userMessage));
    assert.strictEqual(log.parts.filter((n) => n === 1).length, 1, "the fatal part is sent once, never retried");
  });
  await test("a non-PDF / empty / oversize file is refused before any request", async () => {
    for (const f of [{ name: "a.png", size: 10, type: "image/png" }, { name: "a.pdf", size: 0, type: "application/pdf" }, file(core.MAX_PDF_BYTES + 1)]) {
      const { deps: d, log } = deps();
      await assert.rejects(core.uploadPdf({ editionId: "E", file: f, deps: d, ...noSleep }), (e) => e.fatal);
      assert.strictEqual(log.rpc.length, 0);
    }
  });
  await test("complete rejection (not a PDF) surfaces the server reason", async () => {
    const { deps: d } = deps({ http: { post: async (p) => (p.endsWith("/complete") ? { status: 422, body: { error: "not_a_pdf" } } : { status: 200, body: {} }), putPart: async (p, b, on) => { on(b.size); return { status: 200, body: {} }; } } });
    await assert.rejects(core.uploadPdf({ editionId: "E", file: file(10 * MiB), deps: d, ...noSleep }), (e) => /PDF/.test(e.userMessage));
  });
  await test("abort signal stops between parts", async () => {
    const { deps: d, log } = deps(); const ctl = new AbortController();
    const ps = core.uploadPdf({ editionId: "E", file: file(40 * MiB), deps: Object.assign(d, { http: Object.assign({}, d.http, { putPart: async (p, b, on) => { log.parts.push(Number(p.split("/").pop())); ctl.abort(); on(b.size); return { status: 200, body: {} }; } }) }), signal: ctl.signal, ...noSleep });
    await assert.rejects(ps, (e) => e.aborted === true);
    assert.deepStrictEqual(log.parts, [1]);
  });
  await test("publish blockers mirror the server rules", () => {
    const ok = { edition: { meta: { title: "t" } }, permission: { confirmed: true } };
    const v = { status: "prepared", verifiedAt: "x" };
    assert.deepStrictEqual(core.publishBlockers(ok, v), []);
    assert.strictEqual(core.publishBlockers(ok, { status: "preparing" }).length, 1);
    assert.strictEqual(core.publishBlockers(ok, { status: "prepared" }).length, 1);
    assert.strictEqual(core.publishBlockers({ ...ok, permission: null }, v).length, 1);
    assert.strictEqual(core.publishBlockers({ edition: { meta: null }, permission: { confirmed: true } }, v).length, 1);
    assert.ok(core.publishBlockers(ok, null).length);
    assert.ok(core.publishBlockers(ok, { status: "purged", verifiedAt: "x" }).length, "a purged version is never publishable");
    assert.ok(core.VERSION_STATUS.purged);
  });
  await test("confirming now unblocks an unconfirmed record; everything else still blocks", () => {
    const st = { edition: { meta: { title: "t" } }, permission: null };
    const v = { status: "prepared", verifiedAt: "x" };
    assert.strictEqual(core.publishBlockers(st, v).length, 1);
    assert.deepStrictEqual(core.publishBlockers(st, v, { confirming: true }), []);
    assert.strictEqual(core.publishBlockers(st, { status: "preparing" }, { confirming: true }).length, 1, "an unprepared version is never publishable");
    assert.strictEqual(core.publishBlockers({ edition: { meta: null }, permission: null }, v, { confirming: true }).length, 1);
  });
  await test("next step: upload -> working -> ready -> live, failures and hidden", () => {
    const mk = (status, vs) => ({ edition: { status, publishedVersionId: status === "published" ? "a" : null }, versions: vs });
    assert.strictEqual(core.nextStep(mk("draft", [])).kind, "upload");
    assert.strictEqual(core.nextStep(mk("draft", [{ id: "x", seq: 1, status: "discarded" }])).kind, "upload");
    assert.strictEqual(core.nextStep(mk("draft", [{ id: "x", seq: 1, status: "preparing" }])).kind, "working");
    assert.strictEqual(core.nextStep(mk("draft", [{ id: "x", seq: 1, status: "uploading" }])).kind, "working");
    assert.strictEqual(core.nextStep(mk("draft", [{ id: "x", seq: 1, status: "failed" }])).kind, "failed");
    const r = core.nextStep(mk("draft", [{ id: "a", seq: 1, status: "prepared" }, { id: "b", seq: 2, status: "prepared" }]));
    assert.deepStrictEqual([r.kind, r.versionId], ["ready", "b"], "the newest prepared version is the one to publish");
    assert.strictEqual(core.nextStep(mk("hidden", [{ id: "a", seq: 1, status: "prepared" }])).kind, "hidden");
    const l = core.nextStep(mk("published", [{ id: "a", seq: 1, status: "prepared", isPublished: true }, { id: "b", seq: 2, status: "prepared" }]));
    assert.deepStrictEqual([l.kind, l.versionId, l.candidateId], ["live", "a", "b"]);
  });
  await test("failure messages: known causes get a Uyghur explanation, unknown ones a generic one", () => {
    assert.match(core.failureText("The file is not a PDF"), /PDF/);
    assert.match(core.failureText("pdfinfo failed: Couldn't read xref table"), /بۇزۇلغان/);
    assert.ok(core.failureText("something odd").length > 10);
  });
  await test("describe: one-line state, and which single action is offered", () => {
    const base = { published: false, intent: true, version: null };
    assert.strictEqual(core.describe(null).state, "empty");
    const w = core.describe({ ...base, version: { status: "queued" } });
    assert.deepStrictEqual([w.state, w.canCancel, w.canRetry, w.canFinish], ["working", true, false, false]);
    const f = core.describe({ ...base, version: { status: "failed" } });
    assert.deepStrictEqual([f.state, f.tone, f.canRetry, f.canCancel], ["failed", "warn", true, true]);
    const pub = core.describe({ ...base, published: true, version: { status: "prepared", isPublished: true, verified: true } });
    assert.deepStrictEqual([pub.state, pub.label], ["published", "ئېلان قىلىنغان"]);
    const r = core.describe({ ...base, intent: false, version: { status: "prepared", verified: true } });
    assert.deepStrictEqual([r.state, r.canFinish], ["ready", true]);
    assert.strictEqual(core.describe({ ...base, intent: false, version: { status: "prepared", verified: false } }).canFinish, false, "an unverified version can never be finished");
  });
  await test("describe: hide/show actions - published offers hide, hidden or prepared-but-not-shown offers show, failed offers retry only", () => {
    const ok = { verified: true, status: "prepared" };
    const pub = core.describe({ status: "published", published: true, intent: false, version: { ...ok, isPublished: true } });
    assert.deepStrictEqual([pub.state, pub.canHide, pub.canShow, pub.canRetry], ["published", true, false, false]);
    const hid = core.describe({ status: "hidden", published: false, intent: false, version: { ...ok, isPublished: true } });
    assert.deepStrictEqual([hid.state, hid.label, hid.canHide, hid.canShow], ["hidden", "يوشۇرۇلغان", false, true]);
    const rdy = core.describe({ status: "draft", published: false, intent: false, version: ok });
    assert.deepStrictEqual([rdy.state, rdy.canHide, rdy.canShow], ["ready", false, true]);
    const bad = core.describe({ status: "draft", published: false, intent: true, version: { status: "failed" } });
    assert.deepStrictEqual([bad.canRetry, bad.canShow, bad.canHide], [true, false, false]);
    const wip = core.describe({ status: "draft", published: false, intent: true, version: { status: "preparing" } });
    assert.deepStrictEqual([wip.canRetry, wip.canShow, wip.canHide], [false, false, false]);
    assert.strictEqual(core.describe({ status: "draft", published: false, intent: false, version: { status: "prepared", verified: false } }).canShow, false, "an unverified version can never be shown");
  });
  await test("one rendering path: the page has only the compact form and list; no old panel code, ids or styles remain", () => {
    const html = read("admin-new.html"), flow = read("admin-reading-flow.js"), ui = read("admin-reading.js"), css = read("admin.css");
    const card = html.slice(html.indexOf('id="readingCard"'), html.indexOf("</section>", html.indexOf('id="readingCard"')));
    assert.deepStrictEqual([...card.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]), ["readingFlow", "readingQueue"]);
    assert.ok(!/<details|reading-all|readingEditor|readingList|readingDigitalForm/.test(card));
    for (const dead of ["openEditionPanel", "createDigital", "versionRow", "publish-confirmed", "data-rd", "reading-version", "reading-step", "reading-advanced", "reading-extra", "rf-menu", "maintain", "createQueue"]) {
      assert.ok(!flow.includes(dead) && !ui.includes(dead), "dead code: " + dead);
    }
    assert.ok(!/\.reading-(version|step|advanced|extra|all|head|tag)\b|\.rf-menu/.test(css), "dead styles");
    assert.ok(!/<details/.test(flow), "no collapsed sections in the form");
    for (const label of ["يوشۇرۇش", "كۆرسىتىش", "يوللاش"]) assert.ok(flow.includes(label), label);
  });
  await test("fingerprint: same submission => same key; any difference => different key", () => {
    const a = core.fingerprint(["b1", "x.pdf", 10]);
    assert.strictEqual(a, core.fingerprint(["b1", "x.pdf", 10]));
    assert.strictEqual(a, core.fingerprint([" B1 ", "X.pdf", "10"]));
    assert.notStrictEqual(a, core.fingerprint(["b2", "x.pdf", 10]));
    assert.notStrictEqual(a, core.fingerprint(["b1", "x.pdf", 11]));
  });
  await test("catalog matching uses the storefront's own normalisation and ranking; short input finds nothing", () => {
    const rank = require("../kutadgu-search-rank.js");
    assert.strictEqual(core.matchFilter(rank, "a"), null);
    assert.strictEqual(core.matchFilter(rank, "   "), null);
    assert.strictEqual(core.matchFilter(null, "abc"), null);
    const f = core.matchFilter(rank, "100 QUESTIONS");
    assert.ok(f && f.or.includes("title.ilike.") && f.or.includes("author.ilike.") && f.pattern === rank.postgrestPattern("100 QUESTIONS"));
    assert.ok(!/[(),]/.test(f.pattern.replace(/^\*|\*$/g, "")), "pattern must not break the PostgREST or() syntax");
    const rows = [{ id: 1, title: "Other", author: "x" }, { id: 2, title: "100 Questions", author: "y" }, { id: null, title: "bad" }];
    const out = core.rankMatches(rank, rows, "100 questions", 5);
    assert.ok(out.length <= 2 && out.every((r) => r.id != null));
    assert.strictEqual(core.rankMatches(rank, [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, title: "t" + id })), "t", 3).length, 3);
  });
  await test("page choice: ranges, blank detection, and the choice is stored while the version is uploading", async () => {
    const pages = require("../admin-reading-pages.js");
    assert.deepStrictEqual(pages.parseRange("1-3, 8", 10), [1, 2, 3, 8]);
    assert.deepStrictEqual(pages.parseRange("۵،٢-۱", 10), [1, 2, 5]);
    for (const bad of ["", "0", "11", "a", "1-"]) assert.strictEqual(pages.parseRange(bad, 10), null, bad);
    const white = new Uint8ClampedArray(100 * 100 * 4).fill(255);
    assert.strictEqual(pages.isBlankPixels(white, 100, 100), true);
    for (let i = 40 * 100; i < 42 * 100; i++) white.fill(0, i * 4, i * 4 + 3);
    assert.strictEqual(pages.isBlankPixels(white, 100, 100), false);
    const order = [];
    const rpc = async (name) => { order.push(name); return name === "reading_admin_open_upload" ? { data: null, error: null } : { data: { uploadId: "U", versionId: "V", partSize: 5 * 1024 * 1024 }, error: null }; };
    const http = { post: async (p) => { order.push(p.split("/").pop()); return { status: 200, body: {} }; }, putPart: async () => { order.push("part"); return { status: 200, body: {} }; } };
    const file = { name: "a.pdf", size: 10, type: "application/pdf", slice: () => ({}) };
    await core.uploadPdf({ editionId: "E", file, deps: { rpc, http }, onSession: async (s) => { await s.call("reading_admin_set_prep_params", { p_version_id: s.versionId }); } });
    assert.deepStrictEqual(order, ["reading_admin_open_upload", "reading_admin_begin_version", "reading_admin_set_prep_params", "init", "part", "complete"]);
  });
  await test("title and author suggestions: file name first, junk and broken text ignored", async () => {
    const pages = require("../admin-reading-pages.js");
    assert.strictEqual(pages.titleFromFileName("Ana_Yurt (2).pdf"), "Ana Yurt");
    assert.strictEqual(pages.titleFromFileName("ئانا-يۇرت.pdf"), "ئانا يۇرت");
    for (const junk of ["scan0001.pdf", "Document1.pdf", "20240101.pdf", "IMG_2231.pdf"]) assert.strictEqual(pages.titleFromFileName(junk), "", junk);
    for (const junk of ["Administrator", "Microsoft Word - x.doc", "Ã©tude", "a\ufffdb", "", null]) assert.strictEqual(pages.cleanText(junk), "", String(junk));
    const doc = { numPages: 1, getMetadata: async () => ({ info: { Title: "Meta Title", Author: "Zordun Sabir" } }) };
    assert.deepStrictEqual(await pages.suggest(doc, "scan.pdf"), { title: "Meta Title", author: "Zordun Sabir" });
    assert.deepStrictEqual(await pages.suggest(doc, "Real Name.pdf"), { title: "Real Name", author: "Zordun Sabir" });
  });
  await test("wiring: nav item, section panel, book-editor panel, scripts and hooks exist; reading is not in public pages", () => {
    const html = read("admin-new.html"), js = read("admin.js");
    assert.match(html, /data-admin-section="reading"/); assert.match(html, /id="readingCard"[^>]*data-admin-section-panel="reading"/);
    assert.match(html, /id="bookReadingSection"/); assert.match(html, /kutadgu-reading-admin-core\.js/); assert.match(html, /admin-reading\.js/); assert.match(html, /admin-reading-flow\.js/); assert.match(html, /id="readingFlow"/); assert.match(html, /id="readingQueue"/);
    assert.ok(html.indexOf("kutadgu-reading-admin-core.js") < html.indexOf("admin-reading.js") && html.indexOf("admin-reading.js") < html.indexOf("admin.js?v="));
    assert.match(js, /const ADMIN_SECTIONS=\[[^\]]*"reading"/); assert.match(js, /KutadguAdminReading\.load\(\)/); assert.match(js, /KutadguAdminReading\.mountBook\(isPendingSubmissionRow\(b\)\?null:b\)/);
    assert.match(js, /setSaveMode\("create"\);\s*if\(window\.KutadguAdminReading[^\n]*mountBook\(null\)/);
    for (const f of ["index.html", "cart.html"].filter((x) => fs.existsSync(path.join(root, x)))) assert.ok(!/admin-reading|api\/reading/.test(read(f)), f);
  });
  await test("the UI never writes private data into the DOM and never uses innerHTML with unescaped record text", () => {
    const ui = read("admin-reading.js");
    assert.ok(!/source_key|sourceKey|evidenceKey/.test(ui));
    for (const m of ui.matchAll(/\+(?:v|e|r|h|p|data\.meta|st\.edition)\.(?:filename|error|title|author|version|action|editionKey|rightsHolder|note)\b(?!\s*\))/g)) {
      const around = ui.slice(Math.max(0, m.index - 12), m.index + m[0].length + 1);
      assert.ok(/esc\(/.test(around), "unescaped: " + around);
    }
  });
  if (failed) process.exit(1);
  console.log("reading admin tests: PASS");
})();
