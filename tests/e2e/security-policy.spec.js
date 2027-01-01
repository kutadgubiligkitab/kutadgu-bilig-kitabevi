"use strict";
/**
 * The blocking security policy, as the local server sends it (every page blocking): the things the site needs still
 * work, and what it should refuse is refused. The live rules come from cloudflare/security-headers.js.
 */
const fs = require("fs");
const path = require("path");
const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const security = require("../../cloudflare/security-headers.js");
const dispatcher = require("../../cloudflare/preview-dispatch.js");
const shared = require("../../scripts/share-page-fixtures.js");

async function watch(page) {
  await page.addInitScript(() => {
    window.__blocked = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      if (e.disposition === "enforce") window.__blocked.push(e.effectiveDirective + " " + e.blockedURI);
    });
  });
}
const blocked = (page) => page.evaluate(() => window.__blocked);

test.describe("browser security policy", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await watch(page);
  });

  test("an added script, handler or outside script does not run", async ({ page }) => {
    await page.route("https://evil.example.com/**", (route) => route.fulfill({ contentType: "text/javascript", body: "window.__ran='outside'" }));
    await page.goto("/about.html");
    await page.evaluate(() => {
      const inline = document.createElement("script");
      inline.textContent = "window.__ran='inline'";
      document.body.appendChild(inline);
      document.body.insertAdjacentHTML("beforeend", '<img src="/missing.png" onerror="window.__ran=\'handler\'">');
      const outside = document.createElement("script");
      outside.src = "https://evil.example.com/x.js";
      document.body.appendChild(outside);
    });
    await expect.poll(async () => (await blocked(page)).length).toBeGreaterThanOrEqual(3);
    expect(await page.evaluate(() => window.__ran)).toBeUndefined();
  });

  test("the visitor counter and the visitor check that Cloudflare serves are allowed", async ({ page }) => {
    await page.route("https://static.cloudflareinsights.com/**", (route) => route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "window.__beacon=1" }));
    await page.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({ contentType: "text/javascript", body: "window.__turnstile=1" }));
    await page.goto("/about.html");
    await page.addScriptTag({ url: "https://static.cloudflareinsights.com/beacon.min.js/v1", type: "module" });
    await page.addScriptTag({ url: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" });
    await expect.poll(() => page.evaluate(() => [window.__beacon, window.__turnstile])).toEqual([1, 1]);
    expect(await blocked(page)).toEqual([]);
  });

  test("ordering on WhatsApp and Google sign-in leave the site as before", async ({ page }) => {
    await page.route(/^https:\/\/(wa\.me|api\.whatsapp\.com|accounts\.google\.com)\//, (route) => route.fulfill({ contentType: "text/html", body: "<p>outside</p>" }));
    await page.goto("/about.html");
    await page.evaluate(() => { location.href = "https://wa.me/900000000000?text=order"; });
    await page.waitForURL(/wa\.me/);
    await page.goto("/about.html");
    await page.evaluate(() => { location.href = "https://accounts.google.com/o/oauth2/v2/auth"; });
    await page.waitForURL(/accounts\.google\.com/);
  });

  test("the admin page may load its spreadsheet library, and no other file from that host", async ({ page }) => {
    await page.route("https://cdnjs.cloudflare.com/**", (route) => route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "window.__lib=(window.__lib||[]).concat(document.currentScript.src)" }));
    await page.goto("/admin");
    await page.addScriptTag({ url: "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js" });
    await page.addScriptTag({ url: "https://cdnjs.cloudflare.com/ajax/libs/angular.js/1.6.0/angular.min.js" }).catch(() => {});
    await expect.poll(async () => (await blocked(page)).join("\n")).toContain("angular");
    expect(await page.evaluate(() => window.__lib)).toEqual(["https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"]);
  });

  test("the admin page reads a PDF and draws a page", async ({ page }) => {
    await page.goto("/admin");
    const drawn = await page.evaluate(async () => {
      const parts = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
        "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
      const text = "BT /F1 24 Tf 20 100 Td (Kutadgu) Tj ET";
      parts.push("<</Length " + text.length + ">>stream\n" + text + "\nendstream");
      let pdf = "%PDF-1.4\n";
      const at = parts.map((part, i) => { const o = pdf.length; pdf += (i + 1) + " 0 obj" + part + "endobj\n"; return o; });
      const xref = pdf.length;
      pdf += "xref\n0 " + (parts.length + 1) + "\n0000000000 65535 f \n" + at.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")
        + "trailer<</Size " + (parts.length + 1) + "/Root 1 0 R>>\nstartxref\n" + xref + "\n%%EOF";
      const lib = await import("/vendor/pdfjs/pdf.min.mjs");
      lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
      const doc = await lib.getDocument({ data: new TextEncoder().encode(pdf), isEvalSupported: false, standardFontDataUrl: "/vendor/pdfjs/standard_fonts/" }).promise;
      const first = await doc.getPage(1);
      const viewport = first.getViewport({ scale: 1 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width; canvas.height = viewport.height;
      await first.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((v, i) => i % 4 === 0 && v < 128 && pixels[i + 3] > 0);
    });
    expect(drawn).toBe(true);
    expect(await blocked(page)).toEqual([]);
  });

  for (const address of ["/scan", "/admin"]) {
    test(`the barcode reader starts on ${address}`, async ({ page }) => {
      await page.goto(address);
      const found = await page.evaluate(async () => {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "/kutadgu-zbar.js?v=1"; s.onload = resolve; s.onerror = reject;
          document.head.appendChild(s);
        });
        window.zbarWasm.setModuleArgs({ locateFile: () => "/zbar.wasm?v=1" });
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 64, 64);
        return (await window.zbarWasm.scanImageData(ctx.getImageData(0, 0, 64, 64))).length;
      });
      expect(found).toBe(0);
      expect(await blocked(page)).toEqual([]);
    });
  }

  test("every page of the site opens without anything being refused", async ({ page }) => {
    test.setTimeout(120_000);
    const root = path.join(__dirname, "..", "..");
    const pages = fs.readdirSync(root).filter((f) => f.endsWith(".html") && !fs.readFileSync(path.join(root, f), "utf8").includes("kt-hub-redirect.js"));
    expect(pages.length).toBeGreaterThan(15);
    const found = [];
    page.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) found.push(page.url() + " " + m.text().slice(0, 200)); });
    for (const file of pages) {
      await page.goto("/" + file, { waitUntil: "load" });
      await page.waitForTimeout(500);
    }
    expect(found).toEqual([]);
  });

  /* The local server does not build these two pages, so the Worker's own code builds them and the browser shows the
     result with every rule blocking. */
  for (const item of shared.pages.filter((p) => p.status === 200)) {
    test(`a shared page keeps its look and pictures with every rule blocking: ${item.path.split("/")[1]}`, async ({ page, baseURL }) => {
      const built = await dispatcher.dispatch(new Request("https://www.kutadgubilik.com" + item.path), { KUTADGU_HOST_MODE: "production" }, { fetchImpl: shared.fetchImpl });
      const body = await built.text();
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==", "base64");
      const asked = [];
      await page.route(/test-cover\.png|\/storage\/v1\/object\/public\//, (route) => { asked.push(route.request().url()); return route.fulfill({ contentType: "image/png", body: png }); });
      const headers = { "Content-Security-Policy": security.cspForStage({}, item.path, 3).enforced };
      await page.route("https://www.kutadgubilik.com/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === item.path) return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", headers, body });
        if (path === "/test-cover.png") { asked.push(path); return route.fulfill({ contentType: "image/png", body: png }); }
        const file = require("path").join(__dirname, "..", "..", path);
        return fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "" });
      });
      await page.goto("https://www.kutadgubilik.com" + item.path, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready);
      expect(asked.length).toBeGreaterThan(0);
      expect(await page.evaluate(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0))).toBe(true);
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(250, 247, 242)");
      expect(await blocked(page)).toEqual([]);
    });
  }

  test("other pages may not start WebAssembly", async ({ page }) => {
    await page.goto("/about.html");
    const result = await page.evaluate(() => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => "ran", () => "refused"));
    expect(result).toBe("refused");
  });
});
