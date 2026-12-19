const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const MIXED = [
  {
    id: 81001,
    title: "ئەدەبىيات سىناق كىتابى",
    author: "سىناق ئاپتور",
    price: 40,
    source: "romanlar.html",
    category: "رومانلار",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: true,
    is_new: true,
    stock: 8,
    stock_status: "in_stock",
    sales_count: 4,
    created_at: "2026-08-01T00:00:00Z"
  },
  {
    id: 81002,
    title: "دىنىي سىناق كىتابى",
    author: "سىناق ئاپتور",
    price: 90,
    source: "dini.html",
    category: "دىنىي",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: false,
    is_new: false,
    stock: 2,
    stock_status: "low_stock",
    sales_count: 1,
    created_at: "2026-07-01T00:00:00Z"
  },
  {
    id: 81003,
    title: "ئۇنىۋېرسال سىناق كىتابى",
    author: "سىناق ئاپتور",
    price: 25,
    source: "universal.html",
    category: "ئۇنىۋېرسال",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: false,
    is_new: true,
    stock: 0,
    stock_status: "out_of_stock",
    sales_count: 0,
    created_at: "2026-06-01T00:00:00Z"
  }
];

function bookRow(overrides) {
  return {
    id: 91001,
    title: "بارلىق كىتاب سىنىقى",
    author: "سىناق ئاپتور",
    price: 88,
    source: "romanlar.html",
    category: "رومانلار",
    image_url: "/kutadgu-logo.png",
    is_active: true,
    is_recommended: true,
    is_new: true,
    stock: 5,
    stock_status: "in_stock",
    sales_count: 3,
    created_at: "2026-08-01T00:00:00Z",
    ...overrides
  };
}

function matchesMockSearch(row, searchBlob) {
  const patterns = [...String(searchBlob || "").matchAll(/(?:^|[,(])(?:title|author|category|translator|publisher|isbn)\.ilike\.([^,)]+)/gi)]
    .map((m) => String(m[1] || "").trim())
    .filter(Boolean);
  if (!patterns.length) return true;
  const hay = [row.title, row.author, row.category, row.translator, row.publisher, row.isbn]
    .filter(Boolean)
    .join(" ")
    .toLocaleLowerCase("ug");
  return patterns.some((pattern) => {
    const tokens = pattern
      .split("*")
      .map((part) => part.trim().toLocaleLowerCase("ug"))
      .filter(Boolean);
    if (!tokens.length) return true;
    let from = 0;
    return tokens.every((token) => {
      const at = hay.indexOf(token, from);
      if (at < 0) return false;
      from = at + token.length;
      return true;
    });
  });
}

async function mockBooks(page, { delayMs = 0, fail = false, hang = false, books = MIXED, onRequest } = {}) {
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    const url = req.url();
    if (onRequest) onRequest(url, req);
    if (hang) {
      await new Promise((r) => setTimeout(r, 20_000));
      return route.abort();
    }
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (fail) {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "catalog down" })
      });
    }
    if (url.includes("is_active=eq.false")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "*/0" },
        body: "[]"
      });
    }
    const parsed = new URL(url);
    let filtered = books.slice();
    const source = parsed.searchParams.get("source");
    if (source && source.startsWith("eq.")) {
      filtered = filtered.filter((row) => row.source === source.slice(3));
    } else if (source && source.startsWith("in.(")) {
      const allowed = source.slice(4, -1).split(",");
      filtered = filtered.filter((row) => allowed.includes(row.source));
    }
    const searchBlob = `${parsed.searchParams.get("or") || ""} ${parsed.searchParams.get("and") || ""}`;
    if (/ilike\./i.test(searchBlob)) {
      filtered = filtered.filter((row) => matchesMockSearch(row, searchBlob));
    }
    const collectionRec = parsed.searchParams.get("is_recommended");
    if (collectionRec === "eq.true") filtered = filtered.filter((row) => row.is_recommended);
    const idFilter = parsed.searchParams.get("id") || "";
    if (idFilter.startsWith("eq.")) filtered = filtered.filter((row) => String(row.id) === idFilter.slice(3));
    else if (idFilter.startsWith("in.(") && idFilter.endsWith(")")) {
      const wanted = new Set(idFilter.slice(4, -1).split(",").map((part) => part.trim()).filter(Boolean));
      filtered = filtered.filter((row) => wanted.has(String(row.id)));
    }
    const order = parsed.searchParams.get("order") || "";
    if (order.startsWith("id.asc")) filtered.sort((a, b) => Number(a.id) - Number(b.id));
    else if (order.startsWith("price.desc")) filtered.sort((a, b) => Number(b.price) - Number(a.price) || Number(b.id) - Number(a.id));
    else if (order.startsWith("price.asc")) filtered.sort((a, b) => Number(a.price) - Number(b.price) || Number(a.id) - Number(b.id));
    else if (order.startsWith("created_at")) filtered.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id));
    const rangeHeaders = {
      "access-control-expose-headers": "Content-Range"
    };
    if (req.method() === "HEAD") {
      const total = filtered.length;
      return route.fulfill({
        status: total ? 206 : 200,
        contentType: "application/json",
        headers: { ...rangeHeaders, "content-range": total ? `0-0/${total}` : "*/0" },
        body: ""
      });
    }
    const range = String(req.headers()["range"] || "0-23");
    const [fromRaw, toRaw] = range.split("-").map(Number);
    const from = Number.isFinite(fromRaw) ? fromRaw : 0;
    const to = Number.isFinite(toRaw) ? toRaw : from + 23;
    if (!filtered.length || from >= filtered.length) {
      return route.fulfill({
        status: filtered.length ? 416 : 200,
        contentType: "application/json",
        headers: { ...rangeHeaders, "content-range": `*/${filtered.length}` },
        body: "[]"
      });
    }
    const slice = filtered.slice(from, to + 1);
    const select = parsed.searchParams.get("select") || "";
    const indexRequest = select === "id" || select === "id,is_active";
    const payload = indexRequest ? slice.map((row) => ({ id: row.id, is_active: row.is_active !== false })) : slice;
    const end = from + slice.length - 1;
    return route.fulfill({
      status: 206,
      contentType: "application/json",
      headers: { ...rangeHeaders, "content-range": `${from}-${end}/${filtered.length}` },
      body: JSON.stringify(payload)
    });
  });
}

test.describe("Stage 5D global /books page", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
  });

  test("/books serves the global listing and /books.html permanently redirects", async ({ page }) => {
    await mockBooks(page);
    const redirected = await page.goto("/books.html", { waitUntil: "domcontentloaded" });
    await expect.poll(async () => new URL(page.url()).pathname).toBe("/books");
    let hop = redirected && redirected.request();
    let fromHtml = false;
    while (hop) {
      if (/\/books\.html(?:\?|$)/i.test(hop.url())) fromHtml = true;
      hop = hop.redirectedFrom();
    }
    expect(fromHtml).toBeTruthy();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://www.kutadgubilik.com/books");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /index,\s*follow/);
    await expect(page.locator("h1")).toHaveText("بارلىق كىتابلار");
    expect(new URL(page.url()).pathname).not.toMatch(/adabiyat|universal|dini/);
  });

  test("category routes keep their source filter", async ({ page }) => {
    await mockBooks(page);
    await page.goto("/dini", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#catList")).toContainText("دىنىي سىناق كىتابى");
    await expect(page.locator("#catList")).not.toContainText("ئەدەبىيات سىناق كىتابى");
  });

  test("homepage and shared header Books links go to /books", async ({ page }) => {
    await mockBooks(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator(".kt-toc-all[href='/books'], a[href='/books'], a[href='books.html']").first()).toBeVisible();
    await page.locator("#shelfNew .kt-shelf-all").click();
    await expect.poll(async () => new URL(page.url()).pathname).toMatch(/^\/books(\.html)?$/);
    await H.waitForShop(page);
    await expect(page.locator("#catTitle")).toContainText("بارلىق كىتابلار");
  });

});
