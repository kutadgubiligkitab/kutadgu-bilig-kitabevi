const fs = require("fs");
const path = require("path");
const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const dispatcher = require("../../cloudflare/preview-dispatch.js");
const sitemap = require("../../kutadgu-sitemap.js");
const seo = require("../../kutadgu-book-seo.js");

const ROOT = path.join(__dirname, "..", "..");
const HOST = "https://www.kutadgubilik.com";
const LOCAL = "http://127.0.0.1:4173";
const AUTHOR = "تۇرسۇن قادىر";
const PUBLISHER = "شىنجاڭ خەلق نەشرىياتى";
const SLUGS = { [AUTHOR]: "tursun-qadir", [PUBLISHER]: "shinjang-xelq-neshriyati" };

/* ---------- The Worker, run on the live host name with stand-in data ---------- */

function workerGet(url, opts = {}) {
  const env = {
    KUTADGU_HOST_MODE: "production",
    MULTI_VOLUME_BOOKS_ENABLED: "true",
    ASSETS: {
      fetch: async (request) => {
        const file = path.join(ROOT, new URL(request.url).pathname);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response("not found", { status: 404 });
        return new Response(fs.readFileSync(file), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      }
    }
  };
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fetchImpl = async (target, init) => {
    if (opts.down) throw new Error("database unreachable");
    const href = String(target);
    const args = init && init.body ? JSON.parse(init.body) : {};
    if (href.includes("/rpc/find_public_credit_slugs")) {
      return json(Object.fromEntries((args.p_names || []).filter((n) => SLUGS[n]).map((n) => [n, SLUGS[n]])));
    }
    if (href.includes("/rpc/find_public_credit")) {
      const name = Object.keys(SLUGS).find((n) => SLUGS[n] === args.p_slug || args.p_id);
      return json(name ? { name, slug: SLUGS[name] } : null);
    }
    return json([]);
  };
  const listing = {
    CATEGORY_LABELS: { grammar: "گرامماتىكا", romanlar: "رومانلار" },
    fetchPublicCategoryDirectory: async () => ({
      status: 200,
      body: { categories: [], direct: [{ slug: "grammar", source: "grammar.html", label: "گرامماتىكا" }], redirects: [] }
    })
  };
  return dispatcher.dispatch(new Request(HOST + url), env, { fetchImpl, listing, sitemap, publicBook: {}, publicVolumeGroup: {}, seo, aiSearch: {} });
}

const enc = encodeURIComponent;
const OLD_TO_NEW = [
  ["/index.html", "/"],
  ["/books.html", "/books"],
  ["/books?category=grammar.html", "/books/grammar"],
  ["/books?category=grammar", "/books/grammar"],
  ["/books.html?category=grammar.html&sort=title", "/books/grammar?sort=title"],
  ["/grammar.html", "/books/grammar"],
  ["/grammar", "/books/grammar"],
  ["/romanlar-2.html", "/books/romanlar"],
  ["/adabiyat.html", "/books"],
  ["/books?q=abc", "/search?q=abc"],
  ["/books.html?author=" + enc(AUTHOR), "/author/tursun-qadir"],
  ["/books?publisher=" + enc(PUBLISHER), "/publisher/shinjang-xelq-neshriyati"],
  ["/book.html?id=508", "/book/508"],
  ["/book?id=508", "/book/508"],
  ["/ozumuzni-etirap-qilayli.html", "/book/508"],
  ["/cart.html", "/cart"],
  ["/cart.html?share=v1.12x1", "/cart?share=v1.12x1"],
  ["/favorites.html", "/favorites"],
  ["/account.html?code=abc", "/account?code=abc"],
  ["/my-books.html", "/my-books"],
  ["/about.html", "/about"],
  ["/order-info.html", "/order-info"],
  ["/privacy.html", "/privacy"],
  ["/returns.html", "/returns"],
  ["/delete-account.html", "/delete-account"],
  ["/feedback.html", "/feedback"],
  ["/scan.html", "/scan"],
  ["/book-staff.html", "/book-staff"]
];

test.describe("old addresses keep working", () => {
  for (const [from, to] of OLD_TO_NEW) {
    test(`${decodeURIComponent(from)} moves to ${to}`, async () => {
      const res = await workerGet(from);
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(to);
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    });
  }

  test("an author name nobody has alone is searched for, and nothing is lost while the database is away", async () => {
    const unknown = await workerGet("/books?author=" + enc("باشقا بىرى"));
    expect(unknown.status).toBe(301);
    expect(unknown.headers.get("location")).toBe("/search?q=" + new URLSearchParams({ q: "باشقا بىرى" }).toString().slice(2));
    const down = await workerGet("/books?author=" + enc(AUTHOR), { down: true });
    expect(down.status).toBe(200);
  });
});

test.describe("clean addresses answer with the right page", () => {
  test("a category page carries its own title and address", async () => {
    const res = await workerGet("/books/grammar");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>گرامماتىكا - قۇتادغۇبىلىك كىتابخانىسى</title>");
    expect(html).toContain(`<link rel="canonical" href="${HOST}/books/grammar">`);
    expect(html).toContain(`<meta property="og:url" content="${HOST}/books/grammar">`);
    expect(html).toMatch(/og:image" content="[^"]+kutadgu-logo\.png"/);
    expect((await workerGet("/books/no-such-category")).status).toBe(404);
  });

  test("an author page carries the name, and an unknown one is not found", async () => {
    const res = await workerGet("/author/tursun-qadir");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`content="${AUTHOR} نىڭ كىتابلىرى - قۇتادغۇبىلىك كىتابخانىسى"`);
    expect(html).toContain(`<meta name="kutadgu-credit" data-role="author" data-slug="tursun-qadir" content="${AUTHOR}">`);
    expect((await workerGet("/author/nobody-here")).status).toBe(404);
  });

  test("search, cart and account pages open", async () => {
    for (const url of ["/search?q=abc", "/cart", "/favorites", "/account", "/my-books", "/about", "/book-staff"]) {
      const res = await workerGet(url);
      expect(res.status, url).toBe(200);
      expect(await res.text(), url).toContain("<!DOCTYPE html");
    }
  });
});

test.describe("no page gives out a .html link", () => {
  test("links, forms and share tags in the public pages", () => {
    const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith(".html") && !/^admin|quality-preview|^reading-/.test(f));
    const bad = [];
    for (const file of pages) {
      const html = fs.readFileSync(path.join(ROOT, file), "utf8");
      const found = html.match(/(?:href|action|content)="(?:https:\/\/www\.kutadgubilik\.com)?\/?[^"#:]*\.html[^"]*"|url=\/[^"]*\.html[^"]*"/g);
      if (found) bad.push(`${file}: ${found.join(" ")}`);
    }
    expect(bad).toEqual([]);
  });
});

/* ---------- The pages in a browser, on the live host name ---------- */

const BOOK = {
  unit_id: "91001", kind: "book", id: 91001, title: "سىناق كىتابى", author: AUTHOR, publisher: PUBLISHER,
  price: 100, source: "grammar.html", image_url: "/kutadgu-logo.png", is_active: true, stock: 3,
  stock_status: "in_stock", created_at: "2026-08-01T00:00:00Z"
};

async function openOnLiveHost(page, url) {
  await H.installReadSafeNetwork(page);
  const reply = (route, body, headers) => route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: Object.assign({ "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "content-range" }, headers),
    body: JSON.stringify(body)
  });
  await page.route("**/rest/v1/rpc/find_public_credit", (route) => reply(route, { name: AUTHOR, slug: "tursun-qadir" }));
  await page.route("**/rest/v1/rpc/query_public_book_catalog", (route) => reply(route, { items: [BOOK], total: 1 }));
  await page.route("**/rest/v1/rpc/list_public_book_categories", (route) => reply(route, {
    categories: [], redirects: [],
    direct: [
      { slug: "grammar", source: "grammar.html", label: "گرامماتىكا" },
      { slug: "romanlar", source: "romanlar.html", label: "رومانلار" }
    ]
  }));
  await page.route("**/rest/v1/books**", (route) => reply(route, [BOOK], { "content-range": "0-0/1" }));
  await page.route(HOST + "/**", async (route) => {
    const u = new URL(route.request().url());
    const response = await route.fetch({ url: LOCAL + u.pathname + u.search, maxRedirects: 0 });
    await route.fulfill({ response });
  });
  await page.goto(HOST + url, { waitUntil: "domcontentloaded" });
}

function htmlLinks(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll("a[href], form[action], link[rel=canonical]"))
    .map((node) => node.getAttribute("href") || node.getAttribute("action") || "")
    .filter((value) => /\.html(?:[?#&]|$)/i.test(value)));
}

test.describe("clean addresses in the browser", () => {
  for (const url of ["/", "/books", "/books/grammar", "/cart", "/favorites", "/account", "/about"]) {
    test(`${url} gives out no .html link`, async ({ page }) => {
      await openOnLiveHost(page, url);
      await page.waitForLoadState("load");
      await page.waitForTimeout(1500);
      expect(await htmlLinks(page)).toEqual([]);
    });
  }

  test("category, sort, search and author views write short addresses", async ({ page }) => {
    await openOnLiveHost(page, "/books/grammar");
    await expect(page.locator("#catTitle")).toHaveText("گرامماتىكا");
    await page.locator("#catSort").selectOption("title");
    await expect(page).toHaveURL(HOST + "/books/grammar?sort=title");
    await page.getByRole("link", { name: "رومانلار", exact: true }).click();
    await expect(page).toHaveURL(HOST + "/books/romanlar?sort=title");
    await openOnLiveHost(page, "/author/tursun-qadir");
    await expect(page.locator("#catTitle")).toHaveText(AUTHOR + " نىڭ كىتابلىرى");
    await expect(page).toHaveURL(HOST + "/author/tursun-qadir");
    await openOnLiveHost(page, "/search?q=abc");
    await expect(page.locator("#catTitle")).toHaveText("«abc»");
  });
});
