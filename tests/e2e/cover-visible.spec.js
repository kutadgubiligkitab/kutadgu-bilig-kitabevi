const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");
const ssr = require("../../cloudflare/shelf-ssr.js");

// A cover must never stay invisible. Covers fade in once loaded, but the code that reveals them can
// run after the image has finished (server-written pages, cached images, a slow or missing script).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const BASE = "https://www.kutadgubilik.com/__r2/book-covers/";
const ROOT = path.join(__dirname, "..", "..");
const ITEMS = Array.from({ length: 40 }, (_, i) => ({ kind: "book", id: i + 1, unit_key: "book:" + (i + 1), title: "سىناق كىتاب " + (i + 1), author: "ئاپتور", price: 100 + i, image_url: BASE + "book-t" + (i + 1) + "/c" + (i + 1) + ".webp", category: "ئۇنىۋېرسال", source: "universal.html", is_active: true, stock: 5 }));
const NOW = 1_800_000_000_000;
const html = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const reqFor = (mobile) => ({ headers: new Headers({ "user-agent": mobile ? "Mozilla/5.0 (iPhone) Mobile" : "Mozilla/5.0 (X11; Linux)" }) });

function fakeFetch() {
  return async (url, init) => {
    const u = String(url);
    const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
    if (/rpc\/list_public_book_series_routes/.test(u)) return json([]);
    if (/rpc\/list_public_book_volume_discovery_unit_ids/.test(u)) return json(ITEMS.map((i) => i.unit_key));
    if (/rpc\/query_public_book_catalog/.test(u)) {
      const want = new Set(JSON.parse(init.body).p_query.ids || []);
      return json({ items: ITEMS.filter((i) => want.has(i.unit_key)), total: ITEMS.length, has_more: true });
    }
    if (/rest\/v1\/books\?select=id,title/.test(u)) return json(ITEMS.slice(0, 12));
    return json([]);
  };
}

async function prepare(page, { night, scriptMode }) {
  const served = {
    books: await ssr.render("books", html("books.html"), reqFor(true), { fetchImpl: fakeFetch(), now: () => NOW, cache: null }),
    home: await ssr.render("home", html("index.html"), reqFor(true), { fetchImpl: fakeFetch(), now: () => NOW, cache: null })
  };
  await page.addInitScript((n) => { if (n) localStorage.setItem("kutadgu-theme", "night"); }, !!night);
  await page.route("**/api/currency", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false }) }));
  await page.route("**/__r2/**", (route) => {
    if (/availability\.json/.test(route.request().url())) return route.fulfill({ status: 200, contentType: "application/json", body: '{"version":"v1","sources":{}}' });
    return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
  });
  await page.route(/supabase\.co/, async (route) => {
    const u = route.request().url();
    const n = (u.match(/rpc\/([a-z_]+)/) || [])[1] || (/rest\/v1\/books/.test(u) ? "books" : "x");
    let body = "[]";
    if (/rest\/v1\/books\?select=id,title/.test(u)) body = JSON.stringify(ITEMS.slice(0, 12));
    else if (n === "query_public_book_catalog") {
      const ids = JSON.parse(route.request().postData() || "{}").p_query?.ids;
      body = JSON.stringify({ items: ids ? ITEMS.filter((i) => ids.includes(i.unit_key)) : ITEMS.slice(0, 12), total: ITEMS.length, has_more: false });
    } else if (n === "list_public_book_volume_discovery_unit_ids") body = JSON.stringify(ITEMS.map((i) => i.unit_key));
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body });
  });
  // The reveal script arrives late (after the covers) or not at all.
  if (scriptMode === "late") await page.route("**/kt-skeleton.js*", async (r) => { await new Promise((x) => setTimeout(x, 1500)); return r.continue(); });
  if (scriptMode === "missing") await page.route("**/kt-skeleton.js*", (r) => r.abort());
  await page.route((u) => new URL(u).pathname === "/books" && !new URL(u).search, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: served.books }));
  await page.route((u) => new URL(u).pathname === "/" && !new URL(u).search, (r) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: served.home }));
}

// Every cover that is on the page (not only in view) must be fully opaque within 5 seconds.
async function expectAllCoversVisible(page, label) {
  await expect.poll(async () => page.evaluate(() => {
    const imgs = [...document.querySelectorAll("img.kt-img-fade")];
    return { n: imgs.length, hidden: imgs.filter((i) => Number(getComputedStyle(i).opacity) < 1).length };
  }), { timeout: 5000, message: label }).toMatchObject({ hidden: 0 });
  const n = await page.evaluate(() => document.querySelectorAll("img.kt-img-fade").length);
  expect(n, label + ": there are covers to check").toBeGreaterThan(0);
}

const SIZES = [{ w: 390, h: 844 }, { w: 1280, h: 800 }];
for (const vp of SIZES) {
  for (const night of [false, true]) {
    for (const scriptMode of ["normal", "late", "missing"]) {
      for (const url of ["/", "/books"]) {
        test(`covers are visible: ${url} ${vp.w}px ${night ? "night" : "light"}, script ${scriptMode}, cold and reload`, async ({ page }) => {
          await prepare(page, { night, scriptMode });
          await page.setViewportSize({ width: vp.w, height: vp.h });
          await page.goto(url, { waitUntil: "domcontentloaded" });
          await expectAllCoversVisible(page, "cold");
          await page.reload({ waitUntil: "domcontentloaded" });
          await expectAllCoversVisible(page, "reload");
        });
      }
    }
  }
}

test("the style only hides covers when the page script is known to run, and the page script stays versioned", async () => {
  const css = html("kt-home.css");
  expect(css).toMatch(/html\.kt-js \.kt-cover img\.kt-img-fade\s*\{\s*opacity: 0/);
  expect(css).not.toMatch(/^\.kt-cover img\.kt-img-fade\s*\{\s*opacity: 0/m);
  for (const file of ["index.html", "books.html", "book-shell.html", "about.html", "cart.html"]) {
    const page = html(file);
    expect(page, file).toMatch(/kt-home\.css\?v=\d+/);
    if (/kt-home\.js/.test(page)) expect(page, file).toMatch(/kt-home\.js\?v=\d+/);
    if (/kt-skeleton\.js/.test(page)) expect(page, file).toMatch(/kt-skeleton\.js\?v=\d+/);
  }
});

test("covers added later and covers that failed are handled", async ({ page }) => {
  await prepare(page, { night: false, scriptMode: "normal" });
  await page.goto("/books", { waitUntil: "domcontentloaded" });
  await expectAllCoversVisible(page, "start");
  await page.evaluate(() => {
    const host = document.querySelector(".kt-cat-covers") || document.body;
    const ok = document.createElement("a"); ok.className = "kt-cover"; ok.id = "lateOk"; ok.setAttribute("aria-label", "بالا كىتاب");
    ok.innerHTML = '<img class="kt-img-fade" alt="" width="140" height="210" src="/__r2/book-covers/late.webp">';
    const bad = document.createElement("a"); bad.className = "kt-cover"; bad.id = "lateBad"; bad.setAttribute("aria-label", "بۇزۇلغان كىتاب");
    bad.innerHTML = '<img class="kt-img-fade" alt="" width="140" height="210" src="https://invalid.invalid/x.webp">';
    host.appendChild(ok); host.appendChild(bad);
  });
  await expect.poll(() => page.evaluate(() => Number(getComputedStyle(document.querySelector("#lateOk img")).opacity)), { timeout: 5000 }).toBe(1);
  // A cover that cannot load is replaced by the book title instead of an invisible hole.
  await expect(page.locator("#lateBad.kt-cover--blank")).toContainText("بۇزۇلغان كىتاب", { timeout: 8000 });
});
