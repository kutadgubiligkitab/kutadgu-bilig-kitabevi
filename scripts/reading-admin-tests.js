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

// `fill` makes two files of the same size differ; arrayBuffer is what the identity check reads.
const file = (size, name = "book.pdf", fill = 1) => ({ name, size, type: "application/pdf", slice: (a, b) => ({ start: a, end: b, size: b - a, arrayBuffer: async () => new Uint8Array([fill, a % 251, (b - a) % 251]).buffer }) });
const MiB = 1024 * 1024;
function deps(over) {
  const log = { rpc: [], http: [], parts: [], bound: null };
  const state = { open: null, failPart: {} };
  return {
    log, state,
    deps: Object.assign({
      rpc: async (name, args) => {
        log.rpc.push(name);
        if (name === "reading_admin_open_upload") return { data: state.open, error: null };
        if (name === "reading_admin_abort_upload") { state.open = null; return { data: {}, error: null }; }
        if (name === "reading_admin_bind_upload") { log.bound = args; return { data: {}, error: null }; }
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
  const openFor = async (f, over) => Object.assign({ uploadId: "U0", versionId: "V0", status: "open", declaredBytes: f.size, partSize: 8 * MiB,
    fileId: await core.fileIdentity(f), excludePages: [], coverPage: null, parts: [{ partNumber: 1, bytes: 8 * MiB }, { partNumber: 2, bytes: 8 * MiB }] }, over || {});
  await test("resume: the same file and page choice skips stored parts and sends only the rest, after asking", async () => {
    const { deps: d, log, state } = deps(); const f = file(20 * MiB); state.open = await openFor(f); const asked = [];
    const res = await core.uploadPdf({ editionId: "E", file: f, deps: d, decide: async (i) => { asked.push(i); return "resume"; }, ...noSleep });
    assert.deepStrictEqual(asked, [{ canResume: true, sameFile: true, sent: 16 * MiB, total: 20 * MiB, saved: { exclude: [], cover: null, ownCover: false, split: false, coverOnly: false } }]);
    assert.deepStrictEqual(log.parts, [3]); assert.strictEqual(res.resumed, true); assert.ok(!log.rpc.includes("reading_admin_begin_version"));
  });
  await test("start new: the old upload is discarded in storage and everything is sent again", async () => {
    const { deps: d, log, state } = deps(); const f = file(20 * MiB); state.open = await openFor(f);
    await core.uploadPdf({ editionId: "E", file: f, deps: d, decide: async () => "new", ...noSleep });
    assert.ok(log.http.includes("POST /api/reading/upload/U0/abort"));
    assert.deepStrictEqual([...log.parts].sort((a, b) => a - b), [1, 2, 3]);
  });
  await test("equal size, different file: never resumed, even if asked to", async () => {
    const { deps: d, log, state } = deps(); state.open = await openFor(file(20 * MiB, "book.pdf", 1)); const other = file(20 * MiB, "book.pdf", 2);
    assert.notStrictEqual(await core.fileIdentity(other), state.open.fileId);
    const asked = [];
    await core.uploadPdf({ editionId: "E", file: other, deps: d, decide: async (i) => { asked.push(i); return "resume"; }, ...noSleep });
    assert.strictEqual(asked[0].canResume, false); assert.strictEqual(asked[0].sameFile, false);
    assert.deepStrictEqual([...log.parts].sort((a, b) => a - b), [1, 2, 3]);
    assert.strictEqual(log.bound.p_version_id, "V", "the new upload is bound to the new file");
  });
  await test("changed page selection on resume: not resumable; the new choice is bound to a new upload", async () => {
    const { deps: d, log, state } = deps(); const f = file(20 * MiB); state.open = await openFor(f, { excludePages: [2] });
    const asked = [];
    await core.uploadPdf({ editionId: "E", file: f, deps: d, selection: { exclude: [3], cover: 1 }, decide: async (i) => { asked.push(i); return "new"; }, ...noSleep });
    assert.deepStrictEqual([asked[0].canResume, asked[0].sameFile], [false, true]);
    assert.ok(log.rpc.includes("reading_admin_begin_version"));
    assert.deepStrictEqual([log.bound.p_exclude, log.bound.p_cover_page], [[3], 1]);
  });
  await test("after a reload: the same file can continue with the page choice stored with the upload", async () => {
    const { deps: d, log, state } = deps(); const f = file(20 * MiB); state.open = await openFor(f, { excludePages: [2], coverPage: 3, ownCover: true });
    await core.uploadPdf({ editionId: "E", file: f, deps: d, selection: { exclude: [], cover: 1 }, decide: async () => "resume-saved", ...noSleep });
    assert.deepStrictEqual(log.parts, [3], "only the missing part is sent");
    assert.deepStrictEqual([log.bound.p_version_id, log.bound.p_exclude, log.bound.p_cover_page, log.bound.p_own_cover, log.bound.p_split_pages], ["V0", [2], 3, true, false]);
    assert.ok(!log.rpc.includes("reading_admin_begin_version"));
  });
  await test("the stored choice is never used for another file", async () => {
    const { deps: d, log, state } = deps(); state.open = await openFor(file(20 * MiB, "book.pdf", 1), { excludePages: [2] });
    await core.uploadPdf({ editionId: "E", file: file(20 * MiB, "book.pdf", 2), deps: d, decide: async () => "resume-saved", ...noSleep });
    assert.deepStrictEqual([log.bound.p_version_id, log.bound.p_exclude], ["V", []]);
  });
  await test("the cover override is part of the choice", async () => {
    const v = { fileId: "f", excludePages: [], coverPage: 2, ownCover: false };
    assert.ok(core.sameUpload(v, "f", { exclude: [], cover: 2 }));
    assert.ok(!core.sameUpload(v, "f", { exclude: [], cover: 2, ownCover: true }));
  });
  await test("the cover page as a cover only is part of the choice, and is sent with the upload", async () => {
    const v = { fileId: "f", excludePages: [], coverPage: 1 };
    assert.ok(!core.sameUpload(v, "f", { exclude: [], cover: 1, coverOnly: true }), "a book prepared before the rule is not the same upload");
    assert.ok(core.sameUpload(Object.assign({ coverOnly: true }, v), "f", { exclude: [], cover: 1, coverOnly: true }));
    const { deps: d, log } = deps();
    await core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: d, selection: { exclude: [], cover: 1, coverOnly: true }, ...noSleep });
    assert.deepStrictEqual([log.bound.p_cover_page, log.bound.p_cover_only], [1, true]);
    const old = deps(); old.state.open = await openFor(file(20 * MiB), { coverPage: 1 });
    await core.uploadPdf({ editionId: "E", file: file(20 * MiB), deps: old.deps, selection: { exclude: [], cover: 1, coverOnly: true }, decide: async () => "resume-saved", ...noSleep });
    assert.deepStrictEqual([old.log.bound.p_version_id, old.log.bound.p_cover_only], ["V0", false], "an unfinished older upload keeps its own choice");
  });
  await test("a permanent failure or a deleted PDF offers no retry", async () => {
    const failed = (over) => core.describe({ version: Object.assign({ status: "failed" }, over) });
    assert.strictEqual(failed({}).canRetry, true);
    assert.strictEqual(failed({ retryable: true, sourceKept: true }).canRetry, true);
    assert.strictEqual(failed({ retryable: false }).canRetry, false);
    assert.strictEqual(failed({ sourceKept: false }).canRetry, false);
    assert.ok(/ئۆچۈرۈلگەن/.test(core.failureText("Every page was left out of the book", true)));
    assert.ok(!/قايتا سىناڭ/.test(core.failureText("something else", true)));
  });
  await test("file identity: the value the preparation runner computes from the same bytes", async () => {
    const bytes = Buffer.from("abc");
    const f = { size: 3, slice: (a, b) => ({ arrayBuffer: async () => Uint8Array.from(bytes.subarray(a, b)).buffer }) };
    assert.strictEqual(await core.fileIdentity(f), "s1-3-4f8b42c22dd3729b519ba6f68d2da7cc5b2d606d05daed5ad5128cc03e6c6358");
  });
  await test("every error the owner can meet is in Uyghur and says what to do next", async () => {
    const english = /[A-Za-z]{4,}/;
    const cases = [{ code: "55006", message: "This edition already has an unfinished version" }, { code: "55006", message: "Only a hidden book can be restored" },
      { code: "55P03", message: "Another publish or delete is running for this edition" }, { code: "42501", message: "AAL2 required" }, { code: "22023", message: "A title is required" },
      { code: "55006", message: "Permission must be confirmed before publishing" }, { code: "P0002", message: "Version not found" }, { code: "XX000", message: "some internal failure" },
      { code: "", message: "TypeError: Failed to fetch" }, { code: "55006", message: "something new" }];
    for (const c of cases) {
      const text = core.dbErrorText(c);
      assert.ok(!english.test(text.replace(/PDF|GB/g, "")), c.message + " -> " + text);
      assert.ok(/[\u0600-\u06ff]/.test(text) && /(سىناڭ|يېڭىلاڭ|تاللاڭ|يېزىپ|كىرىڭ|داۋاملاشتۇرۇڭ|بەلگىلەپ|يوللاڭ|يۈكلەڭ)/.test(text), "no next step: " + text);
    }
    const { deps: d } = deps();
    d.rpc = async () => ({ data: null, error: { code: "55006", message: "This edition already has an unfinished version" } });
    await assert.rejects(core.uploadPdf({ editionId: "E", file: file(10), deps: d, ...noSleep }), (e) => !english.test(e.userMessage.replace("PDF", "")));
  });
  await test("answering «cancel» keeps the unfinished upload and sends nothing", async () => {
    const { deps: d, log, state } = deps(); const f = file(20 * MiB); state.open = await openFor(f);
    await assert.rejects(core.uploadPdf({ editionId: "E", file: f, deps: d, decide: async () => "cancel", ...noSleep }), (e) => e.aborted === true);
    assert.deepStrictEqual([log.parts, log.http], [[], []]);
    assert.ok(!log.rpc.includes("reading_admin_abort_upload"));
  });
  await test("lost completion response: the same request is sent again and the upload succeeds", async () => {
    let calls = 0;
    const { deps: d, log } = deps();
    d.http.post = async (p) => { log.http.push("POST " + p); if (p.endsWith("/complete") && ++calls === 1) throw new Error("network"); return { status: 200, body: {} }; };
    const res = await core.uploadPdf({ editionId: "E", file: file(10 * MiB), deps: d, ...noSleep });
    assert.strictEqual(calls, 2); assert.strictEqual(res.versionId, "V");
    assert.strictEqual(log.parts.length, 2, "no part is sent twice");
  });
  await test("cancel cuts the request in flight and is not retried", async () => {
    const { deps: d, log } = deps(); const ctl = new AbortController(); let cut = 0;
    d.http.putPart = (p, b, on, signal) => new Promise((resolve, reject) => { log.parts.push(Number(p.split("/").pop())); signal.addEventListener("abort", () => { cut++; reject(Object.assign(new Error("aborted"), { aborted: true })); }); if (log.parts.length === 2) setImmediate(() => ctl.abort()); });
    await assert.rejects(core.uploadPdf({ editionId: "E", file: file(10 * MiB), deps: d, signal: ctl.signal, ...noSleep }), (e) => e.aborted === true);
    assert.strictEqual(cut, 2); assert.strictEqual(log.parts.length, 2);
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
    assert.deepStrictEqual([...card.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]), ["readingFlow", "readingRequests", "readingQueue"]);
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
    // every match comes back: the exact name, then names that start with the words, then the rest; series parts by number
    const books = ["چوڭ مىڭ ئۆي", "مىڭ بىر كېچە 10", "مىڭ بىر كېچە 2", "مىڭ بىر كېچە ١١", "مىڭ", "مىڭ بىر كېچە 1", "مىڭ بىر كېچە (3-قىسىم)"].map((title, i) => ({ id: i + 1, title }));
    assert.deepStrictEqual(core.sortPicks(rank, books, "مىڭ").map((r) => r.title),
      ["مىڭ", "مىڭ بىر كېچە 1", "مىڭ بىر كېچە 2", "مىڭ بىر كېچە (3-قىسىم)", "مىڭ بىر كېچە 10", "مىڭ بىر كېچە ١١", "چوڭ مىڭ ئۆي"]);
    const same = [{ id: 1, title: "ئانا يۇرت", author: "ئەلى" }, { id: 2, title: "ئانا يۇرت", author: "مەھمۇد" }];
    assert.deepStrictEqual(core.sortPicks(rank, same, "ئانا يۇرت", "مەھمۇد").map((r) => r.id), [2, 1]);
    assert.strictEqual(core.sortPicks(rank, Array.from({ length: 30 }, (_, id) => ({ id, title: "t" + id })), "t").length, 30);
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
    await core.uploadPdf({ editionId: "E", file, fileId: "s1-10-x", deps: { rpc, http }, selection: { exclude: [2], cover: 1 } });
    assert.deepStrictEqual(order, ["reading_admin_open_upload", "reading_admin_begin_version", "reading_admin_bind_upload", "init", "part", "complete"]);
  });
  await test("double pages: every landscape page is cut in the middle, the left half is kept, and the choice is part of the upload", () => {
    const split = require("../admin-reading-split.js");
    assert.deepStrictEqual(split.LEFT_HALF, [0, 0, 0.5, 1]);
    assert.deepStrictEqual([[842, 595], [500, 400], [1000, 990], [501, 500], [500, 500], [595, 842]].map(([w, h]) => split.isLandscape(w, h)), [true, true, false, false, false, false], "square books are not cut");
    assert.deepStrictEqual(split.a5Page(420.945, 595.276), [420.945, 595.276]);
    for (const [w, h] of [[435.12, 595.2], [396, 612], [500, 400], [200, 600]]) {
      const [pw, ph] = split.a5Page(w, h);
      assert.ok(Math.abs(pw / ph - 148 / 210) < 1e-9 && pw >= w - 1e-9 && ph >= h - 1e-9, "padded, never cut");
      assert.ok(Math.abs(pw - w) < 1e-9 || Math.abs(ph - h) < 1e-9);
    }
    // the runner's copy of the rule holds the same numbers
    const py = require("fs").readFileSync(require("path").join(__dirname, "..", "tools", "reading-prepare", "split.py"), "utf8");
    assert.match(py, /^LEFT_HALF = \(0\.0, 0\.0, 0\.5, 1\.0\)/m);
    assert.match(py, /^A5 = 148\.0 \/ 210\.0/m);
    assert.match(py, /^TOLERANCE = 0\.01/m);
    assert.match(py, /^DOUBLE_RATIO = 1\.1$/m);
    assert.match(py, /return width > height \* DOUBLE_RATIO/);
    assert.strictEqual(core.sameUpload({ fileId: "f", splitPages: true }, "f", { split: true }), true);
    assert.strictEqual(core.sameUpload({ fileId: "f" }, "f", { split: true }), false);
  });
  await test("shop-book link: titles match across spelling variants, and only unlinked reading books of their own are offered", () => {
    const link = require("../admin-reading-link.js"), same = (a, b) => link.normalizeTitle(a) === link.normalizeTitle(b);
    for (const [a, b] of [
      ["  ئانا   يۇرت ", "ئانا يۇرت"], ["«ئانا-يۇرت!»", "ئانا يۇرت"], ["ئانا يۇرت", "انا يۇرت"], ["ئېلىم", "ىلىم"],
      ["يىپەك", "يېپەك"], ["كۈز", "كۇز"], ["ھاياتلىق", "هاياتلىق"], ["ەقىل", "هقىل"], ["كىتاب", "کىتاب"], ["ئىز", "ئېز"],
      ["ﻛﯩﺘﺎﺏ", "كىتاب"], ["تارىخ ۳. قىسىم", "تارىخ 3 قىسىم"], ["ئەلـــم", "ئەلم"], ["قۇتادغۇ\u200cبىلىك", "قۇتادغۇبىلىك"]
    ]) assert.ok(same(a, b), a + " = " + b);
    for (const [a, b] of [["تارىخ 2. قىسىم", "تارىخ 3. قىسىم"], ["ئانا يۇرت", "ئانا تىل"], ["ئانا يۇرت", "ئانا يۇرتۇم"], ["ئانا يۇرت", "يۇرت"]]) assert.ok(!same(a, b), a + " != " + b);
    const list = [{ editionId: "a", kind: "digital", bookId: null, title: "انا يۇرت" }, { editionId: "b", kind: "digital", bookId: 5, title: "ئانا يۇرت" },
      { editionId: "c", kind: "book", bookId: 6, title: "ئانا يۇرت" }, { editionId: "d", kind: "digital", bookId: null, title: "ئانا تىل" }];
    assert.deepStrictEqual(link.findMatches("ئانا يۇرت", list).map((e) => e.editionId), ["a"]);
    for (const none of ["", "...", null]) assert.deepStrictEqual(link.findMatches(none, [{ kind: "digital", bookId: null, title: "!" }]), []);
    const books = [{ id: 1, title: "ئانا يۇرتۇم" }, { id: 2, title: "ئانا يۇرت" }, { id: 3, title: "باشقا" }];
    assert.deepStrictEqual(link.searchBooks("انايۇرت", books).map((b) => b.id), [2, 1]);
    assert.deepStrictEqual(link.searchBooks(" ", books), []);
    // linking goes through the one admin function and nothing else writes; the other two calls only read
    const src = fs.readFileSync(path.join(root, "admin-reading-link.js"), "utf8");
    assert.ok(!/\.(insert|update|upsert|delete)\(/.test(src));
    assert.deepStrictEqual([...new Set([...src.matchAll(/rpc\("([a-z_]+)"/g)].map((m) => m[1]))].sort(), ["reading_admin_books", "reading_admin_link_book", "reading_admin_reserved_books"]);
  });
  await test("cover crop: the frame finds white and grey strips, leaves a cover with text whole, and is dragged by corner, side or inside", () => {
    const crop = require("../admin-reading-crop.js");
    const picture = (w, h, paint) => {
      const data = new Uint8ClampedArray(w * h * 4).fill(255);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = paint(x, y); if (c) data.set(c, (y * w + x) * 4); }
      return { data, width: w, height: h };
    };
    const near = (rect, want, what) => ["x", "y", "w", "h"].forEach((k, i) => assert.ok(Math.abs(rect[k] - want[i]) < 0.012, what + " " + k + "=" + rect[k] + " want " + want[i]));
    const red = [120, 30, 30], cover = (x, y) => x >= 56 && x < 376 && y >= 24 && y < 476;
    const title = (x, y) => (cover(x, y) && y > 80 && y < 110 && x > 120 && x < 320 ? [255, 255, 255] : null);
    // a grey strip on the left, white around: a scanner's edges
    near(crop.detectFrame(picture(400, 500, (x, y) => title(x, y) || (cover(x, y) ? red : x < 32 ? [185, 185, 185] : null))), [56 / 400, 24 / 500, 320 / 400, 452 / 500], "strips");
    // black scanner lid
    near(crop.detectFrame(picture(400, 500, (x, y) => (cover(x, y) ? red : [12, 12, 12]))), [56 / 400, 24 / 500, 320 / 400, 452 / 500], "black");
    // a slightly tilted cover: the frame stays outside it
    const tilted = crop.detectFrame(picture(400, 500, (x, y) => (cover(x + Math.round(y / 90), y) ? red : null)));
    assert.ok(tilted.x > 0.08 && tilted.x * 400 <= 56 && tilted.w < 0.9, JSON.stringify(tilted));
    // nothing to trim, or unsure: the whole picture
    for (const [what, paint] of [
      ["full bleed", () => red],
      ["white cover with text", (x, y) => (x > 100 && x < 300 && y % 40 < 12 && y > 100 && y < 400 && x % 30 < 20 ? [20, 20, 20] : null)],
      ["all white", () => null],
      ["a coloured plain border", (x, y) => (cover(x, y) ? [240, 240, 200] : [20, 90, 60])],
      ["a thin line only", (x, y) => (x >= 40 && x < 42 ? [0, 0, 0] : null)]
    ]) near(crop.detectFrame(picture(400, 500, paint)), [0, 0, 1, 1], what);
    assert.strictEqual(crop.isFull(crop.FULL), true);
    assert.strictEqual(crop.isFull({ x: 0.1, y: 0, w: 0.9, h: 1 }), false);
    // what a press takes hold of, on a 300x400 frame at (20,20): sides anywhere along them
    const box = { x: 20, y: 20, w: 300, h: 400 };
    const at = (x, y) => crop.hit(box, x, y, 24);
    assert.deepStrictEqual([at(20, 20), at(320, 20), at(20, 420), at(325, 440)], ["nw", "ne", "sw", "se"]);
    assert.deepStrictEqual([at(2, 90), at(30, 350), at(340, 100), at(100, 0), at(250, 430)], ["w", "w", "e", "n", "s"]);
    assert.deepStrictEqual([at(170, 220), at(60, 220), at(400, 220), at(170, 460)], ["move", "move", null, null]);
    // a small frame can still be moved
    assert.strictEqual(crop.hit({ x: 100, y: 100, w: 60, h: 60 }, 130, 130, 28), "move");
    const start = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
    const round = (r) => [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 1000) / 1000);
    assert.deepStrictEqual(round(crop.drag(start, "nw", 0.1, -0.1)), [0.3, 0.1, 0.5, 0.7]);
    assert.deepStrictEqual(round(crop.drag(start, "e", 0.1, 0.3)), [0.2, 0.2, 0.7, 0.6]);
    assert.deepStrictEqual(round(crop.drag(start, "move", 0.5, -0.5)), [0.4, 0, 0.6, 0.6]);
    assert.deepStrictEqual(round(crop.drag(start, "se", -2, -2)), [0.2, 0.2, 0.2, 0.2]);
    assert.deepStrictEqual(round(crop.drag(start, "n", 0, 2)), [0.2, 0.6, 0.6, 0.2]);
    assert.deepStrictEqual(round(crop.drag(start, "sw", -2, 2)), [0, 0.2, 0.8, 0.8]);
    assert.ok(read("admin-new.html").indexOf("admin-reading-crop.js") < read("admin-new.html").indexOf("admin-reading-pages.js"));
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
  await test("reading covers follow one rule: own PDF cover first, then the shop picture, and a PDF-only book has its PDF page", () => {
    const covers = require("../kutadgu-reading-cover.js");
    const pdf = "/api/reading/asset/bk-1/3/cover/cover.webp", shop = "https://shop.example/a.webp", cut = "https://www.kutadgubilik.com/__r2/book-covers/reading-crop/x.jpg";
    assert.strictEqual(covers.pdfCoverPath("bk-1", 3), pdf);
    // useOwnCover: the PDF page over the shop picture, which stays behind it (said by the service, or a shop-book edition given its PDF page)
    assert.deepStrictEqual(covers.coverSources({ editionKey: "bk-1", cover: pdf, shop, ownCover: true }), [pdf, shop]);
    assert.deepStrictEqual(covers.coverSources({ editionKey: "bk-1", cover: pdf, shop }), [pdf, shop]);
    // coverOnly with no shop link: the PDF page
    assert.deepStrictEqual(covers.coverSources({ editionKey: "dg-1", cover: pdf, shop: "", ownCover: false }), [pdf]);
    assert.deepStrictEqual(covers.coverSources({ editionKey: "dg-1", cover: pdf, shop }), [shop, pdf]);
    // a shop or uploaded cover keeps the PDF page behind it for when it does not load
    assert.deepStrictEqual(covers.coverSources({ editionKey: "bk-1", cover: shop, shop, pdfCover: pdf, ownCover: false }), [shop, pdf]);
    assert.deepStrictEqual(covers.coverSources({ editionKey: "dg-2", cover: cut, pdfCover: pdf }), [cut, pdf]);
    assert.deepStrictEqual(covers.coverSources({ editionKey: "dg-3" }), []);
  });
  await test("no website page decides a reading book's cover for itself", () => {
    const own = "kutadgu-reading-cover.js";
    const files = fs.readdirSync(root).filter((f) => f.endsWith(".js") && f !== own).concat(fs.readdirSync(path.join(root, "cloudflare")).filter((f) => f.endsWith(".js")).map((f) => "cloudflare/" + f));
    for (const f of files) {
      const src = read(f);
      // the order of a book's pictures is only in the shared file; others may ask it, sign addresses or name the fields they pass on
      assert.ok(!/\.cover\s*=\s*[\w.]*image_url/.test(src), f + " puts the shop picture over the reading cover itself");
      assert.ok(!/cover\/cover\.webp/.test(src), f + " builds the address of a PDF cover");
    }
    const html = read("admin-new.html");
    assert.ok(html.indexOf(own) > 0 && html.indexOf(own) < html.indexOf("admin-reading-link.js") && html.indexOf(own) < html.indexOf("admin-reading-flow.js"));
    for (const f of ["admin-reading-flow.js", "cloudflare/reading-api.js"]) assert.match(read(f), /coverSources\(/, f);
  });
  if (failed) process.exit(1);
  console.log("reading admin tests: PASS");
})();
