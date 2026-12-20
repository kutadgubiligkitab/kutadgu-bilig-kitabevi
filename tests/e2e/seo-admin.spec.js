const { test, expect } = require("./playwright-test");
const H = require("./helpers");

test.describe("seo + admin", () => {
  test("19 sitemap.xml returns 200", async ({ request, baseURL }) => {
    const res = await request.get(new URL("/sitemap.xml", baseURL).href);
    expect(res.status(), await res.text().then((t) => t.slice(0, 200)).catch(() => "")).toBe(200);
    const body = await res.text();
    expect(body).toContain("www.kutadgubilik.com");
    expect(body).toMatch(/sitemapindex|urlset/);
  });

  test("20 sitemap-books.xml returns 200", async ({ request, baseURL }) => {
    const res = await request.get(new URL("/sitemap-books.xml", baseURL).href);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toContain("<urlset");
    expect(body).toMatch(/\/book\/\d+/);
    expect(body).toContain("https://www.kutadgubilik.com/book/");
    expect(body).not.toContain("book.html?id=");
    expect(body).not.toContain("kutadgu-bilig-kitab.vercel.app");
  });

  test("21 robots.txt returns 200 and production sitemap URL", async ({ request, baseURL }) => {
    const res = await request.get(new URL("/robots.txt", baseURL).href);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toContain("Sitemap: https://www.kutadgubilik.com/sitemap.xml");
    expect(body).not.toContain("Disallow: /admin.html");
    expect(body).not.toMatch(/Disallow:\s*\/(admin\.html|account\.html|cart\.html)/);
  });

  test("17 admin login page loads", async ({ page }) => {
    const errors = H.collectPageErrors(page);
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#adminEmail")).toBeVisible();
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("18 admin page requires authentication", async ({ page }) => {
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("#dashboardPanel")).toBeHidden();
    await expect(page.locator("#loginForm")).toBeVisible();
  });

  test("admin dashboard login (optional credentials)", async ({ page }) => {
    const creds = H.adminCreds();
    test.skip(!creds, "KUTADGU_ADMIN_EMAIL / KUTADGU_ADMIN_PASSWORD not set");
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await page.goto("/admin-classic", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginPanel")).toBeVisible({ timeout: 30_000 });
    await page.locator("#adminEmail").fill(creds.email);
    await page.locator("#adminPassword").fill(creds.password);
    await page.locator("#loginForm button[type=submit]").click();
    await expect(page.locator("#dashboardPanel")).toBeVisible({ timeout: 45_000 });
    await expect(page.locator("#loginPanel")).toBeHidden();
  });

  test("member account login (optional credentials)", async ({ page }) => {
    const creds = H.memberCreds();
    test.skip(!creds, "KUTADGU_MEMBER_EMAIL / KUTADGU_MEMBER_PASSWORD not set");
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await page.goto("/account.html", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#loginEmail")).toBeVisible({ timeout: 30_000 });
    await page.locator("#loginEmail").fill(creds.email);
    await page.locator("#loginPassword").fill(creds.password);
    await page.locator("#loginForm button[type=submit]").click();
    await expect(page.locator("#accountApp, .account-dashboard, #accountHome").first()).toBeVisible({
      timeout: 45_000
    });
  });

  test("missing numeric book is HTTP 404 without a valid book canonical", async ({ page, request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    const legacy = await request.get(`${origin}/book.html?id=999999999`, { maxRedirects: 0 });
    expect(legacy.status()).toBe(308);
    expect(new URL(legacy.headers().location || "", origin).pathname).toBe("/book/999999999");
    const missing = await request.get(`${origin}/book/999999999`, { maxRedirects: 0 });
    expect(missing.status()).toBe(404);
    const html = await missing.text();
    expect(html).toMatch(/noindex/i);
    expect(html).not.toContain("kutadguBookSchema");
    expect(html).not.toMatch(/"@type"\s*:\s*"Book"/);

    await page.goto("/book.html?id=999999999", { waitUntil: "domcontentloaded" });
    await expect.poll(() => new URL(page.url()).pathname).toBe("/book/999999999");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    expect(await page.locator("#kutadguBookSchema").count()).toBe(0);
    const canonical = await page.locator('link[rel="canonical"]').count();
    if (canonical) {
      const href = await page.locator('link[rel="canonical"]').getAttribute("href");
      expect(href).not.toContain("999999999");
    }
  });

  test("resolved live book becomes index,follow with numeric www canonical", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, book.detailPath);
    await H.waitForDetailTitle(page, book.title);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
    await expect(page.locator('meta[name="robots"]')).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://www.kutadgubilik.com/book/${encodeURIComponent(book.id)}`
    );
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
      "content",
      `https://www.kutadgubilik.com/book/${encodeURIComponent(book.id)}`
    );
    expect(await page.locator("#kutadguBookSchema").count()).toBe(1);
  });

  test("category hub uses clean URL; old .html redirects; numbered stubs stay put", async ({ page, request, baseURL }) => {
    const origin = String(baseURL || "").replace(/\/$/, "");
    /* Category hubs now live in the catalog filter. The static e2e server does not apply vercel.json,
       so the redirects are checked against the config and the clean-URL handler directly. */
    const vercel = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "..", "vercel.json"), "utf8"));
    const redirects = vercel.redirects || [];
    const legacy = redirects.find((r) => r.source === "/universal.html");
    expect(legacy && legacy.destination).toBe("/books?category=universal.html");
    expect(legacy.permanent).toBe(true);
    const handler = require("../../api/category-listing.js");
    const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end() {} };
    await handler({ url: "/api/category-listing?slug=universal", headers: {} }, res);
    expect(res.statusCode).toBe(301);
    expect(new URL(res.headers.location, origin).pathname).toBe("/books");
    expect(new URL(res.headers.location, origin).searchParams.get("category")).toBe("universal.html");

    const stub = await request.get(`${origin}/universal-2.html`, { maxRedirects: 0 });
    expect(stub.status()).toBe(200);

    const cart = await request.get(`${origin}/cart.html`, { maxRedirects: 0 });
    expect(cart.status()).toBe(200);
    const trust = await request.get(`${origin}/privacy.html`, { maxRedirects: 0 });
    expect(trust.status()).toBe(308);
    expect(new URL(trust.headers().location || "", origin).pathname).toBe("/privacy");
    const trustClean = await request.get(`${origin}/privacy`, { maxRedirects: 0 });
    expect(trustClean.status()).toBe(200);
    const homeHtml = await request.get(`${origin}/index.html`, { maxRedirects: 0 });
    expect(homeHtml.status()).toBe(308);
    expect(new URL(homeHtml.headers().location || "/", origin).pathname).toBe("/");

    const pages = await request.get(`${origin}/sitemap-pages.xml`);
    expect(pages.status()).toBe(200);
    const pagesXml = await pages.text();
    /* Category hubs are catalog filters now: the pages sitemap lists /books?category=<file>, not /universal. */
    expect(pagesXml).toContain("https://www.kutadgubilik.com/books?category=universal.html</loc>");
    expect(pagesXml).not.toContain("https://www.kutadgubilik.com/universal</loc>");
    expect(pagesXml).not.toContain("https://www.kutadgubilik.com/universal.html");
    expect(pagesXml).toContain("https://www.kutadgubilik.com/privacy</loc>");
    expect(pagesXml).not.toContain("https://www.kutadgubilik.com/privacy.html");

    await page.goto("/universal.html", { waitUntil: "domcontentloaded" });
    /* The legacy hub file lands on the catalog filter; the catalog page owns its canonical. */
    expect(new URL(page.url()).pathname).toBe("/books");
    expect(new URL(page.url()).searchParams.get("category")).toBe("universal.html");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "index, follow");
    const shopPath = await page.evaluate(() => {
      const el = document.querySelector('script[src*="shop.js"]');
      return el ? new URL(el.src, location.href).pathname : "";
    });
    expect(shopPath).toBe("/shop.js");
    /* Numbered stubs are noindex pages that send visitors to the catalog filter (meta refresh + script). */
    const stubBody = await stub.text();
    expect(stubBody).toMatch(/<meta name="robots" content="noindex">/);
    expect(stubBody).toContain("/books?category=universal.html");
    await page.goto("/universal-2.html", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/books\?category=universal\.html/, { timeout: 20_000 });
  });
});
