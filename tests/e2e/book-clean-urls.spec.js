const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const CLEAN_URL_BOOKS = require("../../scripts/preview-clean-url-books");

const FIXTURE_BOOK = {
  id: CLEAN_URL_BOOKS[0].id,
  title: CLEAN_URL_BOOKS[0].title,
  searchToken: "پاكىز ئۇنىۋېرسال"
};

// Static preview hosts (*.pages.dev, localhost, 127.0.0.1) have no /book/<id> rewrite, so book links
// there open the shell with ?id=. Production keeps /book/<id>. The rule is the same as kt-home.js / kt-catalog.js.
const PREVIEW_HOST_RE = /^(?:127\.0\.0\.1|localhost)$|\.pages\.dev$/i;
function bookPathFor(id, baseURL) {
  return PREVIEW_HOST_RE.test(new URL(baseURL).hostname) ? `/book-shell.html?id=${id}` : `/book/${id}`;
}

async function installCleanUrlFixtures(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await H.installFixedStorefrontCatalog(page, CLEAN_URL_BOOKS);
  await H.stubNumericBookDocuments(page, CLEAN_URL_BOOKS.map((row) => String(row.id)));
}

function bookNodeOf(payload) {
  return (payload["@graph"] || []).find((node) => {
    const type = node && node["@type"];
    return type === "Book" || (Array.isArray(type) && type.includes("Book"));
  });
}

test.describe("book clean URLs", () => {
  test.beforeEach(async ({ page }) => {
    await installCleanUrlFixtures(page);
  });

  test("A clean active book uses /book/{id} SEO and does not bounce to book.html", async ({ page }) => {
    const book = FIXTURE_BOOK;
    const failed = [];
    page.on("requestfailed", (req) => {
      const url = req.url();
      if (/\/book\/[^/]+\/(theme|shop|mobile|covers|catalog|kutadgu)/.test(url)) failed.push(url);
    });
    await H.openFresh(page, `/book/${book.id}`);
    await H.waitForDetailTitle(page, book.title);
    const url = new URL(page.url());
    expect(url.pathname).toBe(`/book/${book.id}`);
    expect(url.pathname).not.toContain("book.html");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
    const canonical = `https://www.kutadgubilik.com/book/${book.id}`;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", canonical);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", canonical);
    const jsonLd = JSON.parse(await page.locator("#kutadguBookSchema").textContent());
    const bookNode = bookNodeOf(jsonLd);
    expect(await page.locator("#kutadguBookSchema").count()).toBe(1);
    expect(bookNode && bookNode.url).toBe(canonical);
    expect(failed, failed.join("\n")).toEqual([]);
  });

  function assertCleanBookLocation(location, origin, bookId, extraSearch = "") {
    expect(location, "missing Location").toBeTruthy();
    const dest = new URL(location, origin);
    expect(dest.pathname).toBe(`/book/${bookId}`);
    expect(dest.pathname).not.toContain("book.html");
    expect(dest.searchParams.has("id"), `Location kept id query: ${location}`).toBe(false);
    expect(String(location), location).not.toMatch(/[?&]id=/);
    expect(dest.pathname + dest.search).toBe(`/book/${bookId}${extraSearch}`);
  }

  test("B legacy /book.html?id={id} permanently lands on /book/{id}", async ({ page, request, baseURL }) => {
    const book = FIXTURE_BOOK;
    const origin = String(baseURL || "").replace(/\/$/, "");
    const redirect = await request.get(`${origin}/book.html?id=${encodeURIComponent(book.id)}`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(308);
    assertCleanBookLocation(redirect.headers().location, origin, book.id);

    await page.goto(H.legacyBookHtmlPath(book.id), { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForDetailTitle(page, book.title);
    const landed = new URL(page.url());
    expect(landed.pathname).toBe(`/book/${book.id}`);
    expect(page.url()).not.toMatch(/book\.html/);
    expect(landed.searchParams.has("id")).toBe(false);
    expect(page.url()).not.toMatch(/[?&]id=/);
  });

  test("B1b legacy /book.html?id= keeps utm and drops id", async ({ request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    const redirect = await request.get(`${origin}/book.html?id=106&utm_source=test`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(308);
    assertCleanBookLocation(redirect.headers().location, origin, "106", "?utm_source=test");
  });

  test("B2 legacy /book?id={id} permanently lands on /book/{id}", async ({ page, request, baseURL }) => {
    const book = FIXTURE_BOOK;
    const origin = String(baseURL || "").replace(/\/$/, "");
    const redirect = await request.get(`${origin}/book?id=${encodeURIComponent(book.id)}`, { maxRedirects: 0 });
    expect(redirect.status()).toBe(308);
    assertCleanBookLocation(redirect.headers().location, origin, book.id);

    await page.goto(`/book?id=${encodeURIComponent(book.id)}`, { waitUntil: "domcontentloaded" });
    await H.waitForShop(page);
    await H.waitForDetailTitle(page, book.title);
    const landed = new URL(page.url());
    expect(landed.pathname).toBe(`/book/${book.id}`);
    expect(page.url()).not.toMatch(/book\.html/);
    expect(landed.searchParams.has("id")).toBe(false);
    expect(page.url()).not.toMatch(/[?&]id=/);
  });

  test("B3 /book/{id} stays put with no redirect loop", async ({ page, request, baseURL }) => {
    const book = FIXTURE_BOOK;
    const origin = String(baseURL || "").replace(/\/$/, "");
    const first = await request.get(`${origin}/book/${book.id}`, { maxRedirects: 0 });
    expect(first.status()).toBe(200);
    expect(first.headers().location || "").toBe("");
    const head = await request.fetch(`${origin}/book/${book.id}`, { method: "HEAD" });
    expect(head.status()).toBe(200);
    await page.goto(`/book/${book.id}`, { waitUntil: "domcontentloaded" });
    await H.waitForDetailTitle(page, book.title);
    expect(new URL(page.url()).pathname).toBe(`/book/${book.id}`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await H.waitForDetailTitle(page, book.title);
    expect(new URL(page.url()).pathname).toBe(`/book/${book.id}`);
    expect(page.url()).not.toMatch(/[?&]id=/);
  });

  test("B4 raw GET HTML for a found numeric book already has one clean canonical", async ({ page, request, baseURL }) => {
    const book = FIXTURE_BOOK;
    const origin = String(baseURL || "").replace(/\/$/, "");
    const res = await request.get(`${origin}/book/${book.id}`, { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    const html = await res.text();
    const canonical = `https://www.kutadgubilik.com/book/${book.id}`;
    expect(html).toContain(`<link rel="canonical" href="${canonical}">`);
    expect(html).toMatch(/<meta\s+name=["']robots["']\s+content=["']index,\s*follow["']/i);
    expect((html.match(/rel=["']canonical["']/gi) || []).length).toBe(1);
    expect((html.match(/name=["']robots["']/gi) || []).length).toBe(1);
    expect((html.match(/id=["']kutadguBookSchema["']/gi) || []).length).toBe(1);
    const schemaMatch = html.match(/<script id="kutadguBookSchema" type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(schemaMatch).toBeTruthy();
    const payload = JSON.parse(schemaMatch[1]);
    const bookNode = bookNodeOf(payload);
    const types = [].concat(bookNode["@type"]);
    expect(types).toContain("Book");
    if (bookNode.offers && Number(bookNode.offers.price) > 0) {
      expect(types).toContain("Product");
      expect((payload["@graph"] || []).filter((node) => [].concat(node["@type"]).includes("Product")).length).toBe(1);
    }
    expect(bookNode).toBeTruthy();
    expect(bookNode.url).toBe(canonical);
    expect(String(bookNode.name || "").trim().length).toBeGreaterThan(0);
    expect(bookNode.inLanguage).toBeUndefined();
    const detailH1 = html.match(/<div class="book-detail-info">\s*<h1>([\s\S]*?)<\/h1>/);
    expect(detailH1).toBeTruthy();
    expect(String(detailH1[1] || "").trim().length).toBeGreaterThan(0);
    expect(detailH1[1]).not.toBe("كىتاب");
  });

  test("C invalid /book/not-a-number is a real HTTP 404 and noindex", async ({ page, request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    const res = await request.get(`${origin}/book/not-a-number`, { maxRedirects: 0 });
    expect(res.status()).toBe(404);
    const html = await res.text();
    expect(html).toMatch(/noindex/i);
    expect(html).not.toMatch(/kutadguBookSchema/);
    expect(html).not.toMatch(/"@type"\s*:\s*"Book"/);
    expect(html).not.toMatch(/data-dynamic-book/);
    expect(html).toMatch(/كىتاب تېپىلمىدى/);
    const landed = await page.goto("/book/not-a-number", { waitUntil: "domcontentloaded" });
    expect(landed && landed.status()).toBe(404);
    expect(new URL(page.url()).pathname).toBe("/book/not-a-number");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    expect(await page.locator("#kutadguBookSchema").count()).toBe(0);
    await expect(page.locator('a[href="/#books"]').first()).toBeVisible();
  });

  test("D0 numeric fixture book stays server-rendered and legacy queries still 308", async ({ request, baseURL }) => {
    const book = FIXTURE_BOOK;
    const origin = String(baseURL || "").replace(/\/$/, "");
    const response = await request.get(`${origin}/book/${book.id}`, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/index, follow/);
    expect(html).toMatch(/data-dynamic-book/);
    expect(html).toMatch(new RegExp(`rel="canonical" href="https:\\/\\/www\\.kutadgubilik\\.com\\/book\\/${book.id}"`));
    expect(html).not.toMatch(/كىتاب تېپىلمىدى/);
    for (const path of [`${origin}/book.html?id=${book.id}`, `${origin}/book?id=${book.id}`]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(308);
      expect(new URL(res.headers().location, origin).pathname).toBe(`/book/${book.id}`);
    }
  });

  test("D missing book /book/999999999 is a real HTTP 404", async ({ page, request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    const head = await request.fetch(`${origin}/book/999999999`, { method: "HEAD" });
    expect(head.status()).toBe(404);
    const res = await request.get(`${origin}/book/999999999`, { maxRedirects: 0 });
    expect(res.status()).toBe(404);
    const html = await res.text();
    expect(html).toMatch(/noindex/i);
    expect(html).not.toMatch(/kutadguBookSchema/);
    expect(html).not.toMatch(/"@type"\s*:\s*"Book"/);
    expect(html).not.toMatch(/canonical[^>]+\/book\/999999999/);
    expect(html).toMatch(/كىتاب تېپىلمىدى|كىتابلارغا قايتىش/);

    const landed = await page.goto("/book/999999999", { waitUntil: "domcontentloaded" });
    expect(landed && landed.status()).toBe(404);
    expect(new URL(page.url()).pathname).toBe("/book/999999999");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    expect(await page.locator("#kutadguBookSchema").count()).toBe(0);
    await expect(page.locator('a[href="/#books"]').first()).toBeVisible();
  });

  test("E homepage featured and search cards use /book/{id}", async ({ page }) => {
    const book = FIXTURE_BOOK;
    await H.openFresh(page, "/");
    const cards = page.locator(".home-feature-card a[href], .home-carousel-link[href]");
    await expect(cards.first()).toBeVisible({ timeout: 30_000 });
    const hrefs = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") || ""));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href, href).toMatch(/^\/(?:book\/\d+|book-shell\.html\?id=\d+|(?:series|volume-group)\/[^/?#]+)$/);
      expect(href, href).not.toMatch(/book\.html/);
    }
    expect(hrefs.some((href) => /^\/(?:book\/\d+|book-shell\.html\?id=\d+)$/.test(href))).toBe(true);

    await page.locator("#searchInput").fill(book.searchToken);
    await page.locator("#searchButton").click();
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary", { timeout: 45_000 });
    const searchHref = await page.locator(`.advanced-search-result[data-live-book-id="${book.id}"] a`).first().getAttribute("href");
    expect(searchHref).toBe(bookPathFor(book.id, test.info().project.use.baseURL));
  });

  test("F nested /book/{id} assets load from site root", async ({ page }) => {
    const book = FIXTURE_BOOK;
    const bad = [];
    page.on("response", (res) => {
      const url = res.url();
      if (res.status() === 404 && /\/book\/\d+\//.test(new URL(url).pathname)) bad.push(url);
    });
    await H.openFresh(page, `/book/${book.id}`);
    await H.waitForDetailTitle(page, book.title);
    const assets = await page.evaluate(() => {
      const hrefs = [...document.querySelectorAll("link[rel=stylesheet]")].map((n) => n.getAttribute("href") || "");
      const scripts = [...document.querySelectorAll("script[src]")].map((n) => n.getAttribute("src") || "");
      return { hrefs, scripts };
    });
    expect(assets.hrefs.some((h) => h.startsWith("/theme.css"))).toBeTruthy();
    expect(assets.hrefs.some((h) => h.startsWith("/shop.css"))).toBeTruthy();
    expect(assets.scripts.some((s) => s.startsWith("/shop.js"))).toBeTruthy();
    expect(assets.scripts.some((s) => s.startsWith("/mobile.js"))).toBeTruthy();
    expect(assets.hrefs.some((h) => h.startsWith("theme.css"))).toBeFalsy();
    expect(assets.scripts.some((s) => s.startsWith("shop.js"))).toBeFalsy();
    expect(bad, bad.join("\n")).toEqual([]);
  });

  test("G category clean URLs still rewrite and redirect", async ({ request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    const clean = await request.get(`${origin}/universal`, { maxRedirects: 0 });
    expect(clean.status()).toBe(200);
    expect(await clean.text()).toContain("ئۇنىۋېرسال");
    const legacy = await request.get(`${origin}/universal.html`, { maxRedirects: 0 });
    expect(legacy.status()).toBe(308);
    expect(new URL(legacy.headers().location, origin).pathname).toBe("/universal");
  });

  test("non-numeric legacy query does not 308 into /book/{slug}", async ({ request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    for (const path of [
      `${origin}/book.html`,
      `${origin}/book.html?id=`,
      `${origin}/book.html?id=abc`,
      `${origin}/book.html?id=children-3`,
      `${origin}/book?id=children-3`
    ]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(404);
      expect(res.headers().location || "").toBe("");
      const html = await res.text();
      expect(html, path).toMatch(/noindex/i);
      expect(html, path).not.toMatch(/data-dynamic-book/);
      const loc = String(res.headers().location || "");
      expect(loc).not.toMatch(/\/book\/(abc|children-3)\b/i);
    }
  });

  test("invalid legacy ids do not redirect to /book/undefined|null|NaN", async ({ request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    for (const prefix of [`${origin}/book.html`, `${origin}/book`]) {
      for (const raw of ["undefined", "null", "NaN", "", "12.5"]) {
        const path = raw === "" ? prefix : `${prefix}?id=${encodeURIComponent(raw)}`;
        const res = await request.get(path, { maxRedirects: 0 });
        expect(res.status(), path).toBe(404);
        const html = await res.text();
        expect(html, path).toMatch(/noindex/i);
        expect(html, path).not.toMatch(/data-dynamic-book/);
        const location = String(res.headers().location || "");
        expect(location).not.toMatch(/\/book\/(undefined|null|NaN)\b/i);
        expect(location).not.toMatch(/\/book\/12\.5\b/);
      }
    }
  });
});

const VIEWPORTS = [
  { name: "mobile-390", width: 390, height: 844, mobileNav: true },
  { name: "mobile-412", width: 412, height: 915, mobileNav: true },
  { name: "tablet-768", width: 768, height: 1024, mobileNav: true },
  { name: "desktop-1280", width: 1280, height: 800, mobileNav: false }
];

async function overflowPx(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function bodyNotHidden(page) {
  return page.evaluate(() => {
    const html = document.documentElement;
    const body = document.body;
    const htmlHidden = html.classList.contains("kutadgu-maint-pending");
    const vis = getComputedStyle(body).visibility;
    return { htmlHidden, vis };
  });
}

test.describe("book clean URLs — responsive", () => {
  test.beforeEach(async ({ page }) => {
    await installCleanUrlFixtures(page);
  });

  for (const vp of VIEWPORTS) {
    test(`${vp.name} homepage/category/search cards open the book without overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const book = FIXTURE_BOOK;

      await H.openFresh(page, "/");
      const baseURL = test.info().project.use.baseURL;
      const bookPath = bookPathFor(book.id, baseURL);
      const homeCard = page.locator(`.home-feature-card a[href="${bookPath}"]`).first();
      await expect(homeCard).toBeVisible({ timeout: 30_000 });
      const homeHref = await homeCard.getAttribute("href");
      expect(homeHref).toBe(bookPath);
      expect(homeHref).not.toMatch(/book\.html/);
      await homeCard.click();
      await H.waitForShop(page);
      await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/(?:book\/\d+|book-shell\.html)$/);
      expect(page.url()).not.toMatch(/book\.html/);
      await H.waitForDetailTitle(page);
      expect(await overflowPx(page)).toBeLessThanOrEqual(4);
      const hiddenHome = await bodyNotHidden(page);
      expect(hiddenHome.htmlHidden).toBe(false);
      expect(hiddenHome.vis).not.toBe("hidden");

      // Legacy category routes redirect to the catalog filter (confirmed redirect decision).
      await H.openFresh(page, "/universal");
      expect(new URL(page.url()).pathname).toBe("/books");
      expect(new URL(page.url()).searchParams.get("category")).toBe("universal.html");
      const catCard = page.locator(`.book-card a[href="${bookPath}"]`).first();
      await expect(catCard).toBeVisible({ timeout: 30_000 });
      const catHref = await catCard.getAttribute("href");
      expect(catHref).toBe(bookPath);
      await catCard.click();
      await H.waitForShop(page);
      await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/(?:book\/\d+|book-shell\.html)$/);
      await H.waitForDetailTitle(page);
      expect(await overflowPx(page)).toBeLessThanOrEqual(4);

      await H.openFresh(page, "/");
      await page.locator("#searchInput").fill(book.searchToken);
      await page.locator("#searchButton").click();
      await page.waitForSelector(".advanced-search-result", { timeout: 45_000 });
      const searchLink = page.locator(`.advanced-search-result[data-live-book-id="${book.id}"] a[href^='/book/']`).first();
      await expect(searchLink).toBeVisible();
      expect(await searchLink.getAttribute("href")).toBe(`/book/${book.id}`);
      await searchLink.click();
      await H.waitForShop(page);
      await expect.poll(() => new URL(page.url()).pathname).toBe(`/book/${book.id}`);
      await H.waitForDetailTitle(page, book.title);
      await expect(page.locator(".book-cover-box img").first()).toBeVisible();
      expect(await overflowPx(page)).toBeLessThanOrEqual(4);
    });

    test(`${vp.name} /book/{id} assets, SEO-ready shell, and navigation`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const book = FIXTURE_BOOK;
      const bad = [];
      page.on("response", (res) => {
        if (res.status() === 404 && /\/book\/\d+\//.test(new URL(res.url()).pathname)) bad.push(res.url());
      });
      await H.openFresh(page, `/book/${book.id}`);
      await H.waitForDetailTitle(page, book.title);
      expect(new URL(page.url()).pathname).toBe(`/book/${book.id}`);
      const hidden = await bodyNotHidden(page);
      expect(hidden.htmlHidden).toBe(false);
      expect(hidden.vis).not.toBe("hidden");
      const assets = await page.evaluate(() => ({
        css: [...document.querySelectorAll("link[rel=stylesheet]")].map((n) => n.getAttribute("href") || ""),
        js: [...document.querySelectorAll("script[src]")].map((n) => n.getAttribute("src") || ""),
        maint: [...document.querySelectorAll("script[data-kutadgu-maintenance]")].map((n) => n.getAttribute("src") || ""),
        announce: [...document.querySelectorAll("script[data-kutadgu-announcements]")].map((n) => n.getAttribute("src") || "")
      }));
      expect(assets.css.some((h) => h.startsWith("/theme.css"))).toBeTruthy();
      expect(assets.css.some((h) => h.startsWith("/shop.css"))).toBeTruthy();
      expect(assets.js.some((s) => s.startsWith("/shop.js"))).toBeTruthy();
      expect(assets.js.some((s) => s.startsWith("/mobile.js"))).toBeTruthy();
      expect(assets.maint.every((s) => s.startsWith("/kutadgu-maintenance.js"))).toBeTruthy();
      expect(assets.announce.every((s) => s.startsWith("/kutadgu-announcements.js"))).toBeTruthy();
      expect(bad, bad.join("\n")).toEqual([]);
      expect(await overflowPx(page)).toBeLessThanOrEqual(4);

      if (vp.mobileNav) {
        await expect(page.locator(".mobile-menu-toggle")).toBeVisible();
        await page.locator(".mobile-menu-toggle").click();
        await expect(page.locator("nav#mobileSiteMenu.mobile-site-menu")).toHaveClass(/is-open/);
        await expect(page.locator(".mobile-menu-backdrop")).toHaveClass(/is-open/);
        const booksLink = page.locator("nav#mobileSiteMenu.mobile-site-menu a[href='/books']").first();
        await expect(booksLink).toBeVisible();
        await page.locator(".mobile-menu-toggle").click();
        await expect(page.locator("nav#mobileSiteMenu.mobile-site-menu")).not.toHaveClass(/is-open/);
        await expect(page.locator(".mobile-bottom-nav")).toBeVisible();
      } else {
        await expect(page.locator(".mobile-menu-toggle")).toBeHidden();
        await expect(page.locator("a.detail-brand")).toBeVisible();
        await expect(page.locator("nav#mobileSiteMenu.is-open")).toHaveCount(0);
      }
    });
  }

  test("390 menu backdrop and close still work around book cards", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    const toggle = page.locator(".mobile-menu-toggle");
    await toggle.click();
    await expect(page.locator("nav#mobileSiteMenu.mobile-site-menu")).toHaveClass(/is-open/);
    await expect(page.locator(".mobile-menu-backdrop")).toHaveClass(/is-open/);
    await expect.poll(async () => page.evaluate(() => {
      const backdrop = document.querySelector(".mobile-menu-backdrop");
      return backdrop ? Number(getComputedStyle(backdrop).opacity) >= 0.99 : false;
    })).toBe(true);
    await page.locator(".mobile-menu-toggle").click();
    await expect(page.locator("nav#mobileSiteMenu.mobile-site-menu")).not.toHaveClass(/is-open/);
    await expect(page.locator("body")).not.toHaveClass(/mobile-menu-open/);
    await expect(page.locator(".mobile-menu-backdrop")).not.toHaveClass(/is-open/);
    const card = page.locator(".home-feature-card a[href^='/book/']").first();
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await card.click();
    await H.waitForShop(page);
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/book\/\d+$/);
  });
});
