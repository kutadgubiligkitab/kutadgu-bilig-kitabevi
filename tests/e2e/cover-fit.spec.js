const { test, expect } = require("./playwright-test");
const fs = require("fs");
const path = require("path");
const api = require("../../kutadgu-cover-meta.js");

// Every book cover fills its frame and is never cut (kutadgu-cover-meta.js, kt-cover-fit.js).
// Everything here is served by the test itself: no database, no real pictures.
const ROOT = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const SITE = "https://www.kutadgubilik.com";
const COVERS = SITE + "/__r2/book-covers/";
const meta = (w, h) => ({ w, h, l: "#aa0000", r: "#00bb00", t: "#0000cc", b: "#dddd00" });
const SHAPES = { wide: [900, 1100], tall: [600, 1100], near: [710, 1000], unknown: [900, 1100] };
const META = {
  [COVERS + "wide/c.webp"]: meta(...SHAPES.wide),
  [COVERS + "tall/c.webp"]: meta(...SHAPES.tall),
  [COVERS + "near/c.webp"]: meta(...SHAPES.near)
};

async function open(page, body, rpcStatus = 200, lateConfig = false) {
  const asked = [];
  const config = `window.KUTADGU_SUPABASE_CONFIG={url:"${SITE}/db",anonKey:"test"}`;
  await page.route(SITE + "/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/cover-fit-test") {
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html dir="rtl"><style>
        .frame{width:140px;height:200px}.frame img{display:block;width:100%;height:100%;object-fit:contain}
        .cart-item-cover{width:84px;height:122px}.cart-item-cover img{display:block;width:84px;height:auto;aspect-ratio:2/3;padding:3px;box-sizing:border-box;object-fit:contain}
      </style><body>${body}
      ${lateConfig
        // the order of the real pages: these two first, the database settings in a later deferred script
        ? '<script defer src="/kutadgu-cover-meta.js"></script><script defer src="/kt-cover-fit.js"></script><script defer src="/config.js"></script>'
        : `<script>${config}</script><script>${read("kutadgu-cover-meta.js")}</script><script>${read("kt-cover-fit.js")}</script>`}</body></html>` });
    }
    if (url.pathname === "/kutadgu-cover-meta.js" || url.pathname === "/kt-cover-fit.js") {
      return route.fulfill({ contentType: "application/javascript", body: read(url.pathname.slice(1)) });
    }
    if (url.pathname === "/config.js") {
      await new Promise((done) => setTimeout(done, 600)); // the pictures have loaded long before this arrives
      return route.fulfill({ contentType: "application/javascript", body: config });
    }
    if (url.pathname === "/db/rest/v1/rpc/get_cover_meta") {
      const urls = JSON.parse(route.request().postData()).p_urls;
      asked.push(...urls);
      const found = {};
      urls.forEach((u) => { if (META[u]) found[u] = META[u]; });
      return route.fulfill({ status: rpcStatus, contentType: "application/json", body: JSON.stringify(rpcStatus === 200 ? found : {}) });
    }
    const name = url.pathname.split("/").find((part) => SHAPES[part] || SHAPES[part.replace(/\.webp$/, "")]) || "unknown";
    const [w, h] = SHAPES[name] || SHAPES.unknown;
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#888"/></svg>` });
  });
  await page.goto(SITE + "/cover-fit-test");
  return asked;
}

const look = (page, id) => page.locator("#" + id).evaluate((img) => {
  const style = getComputedStyle(img);
  return { fit: style.objectFit, bands: style.backgroundImage, width: img.offsetWidth, height: img.offsetHeight, padding: style.paddingTop };
});

test("a cover fills its frame: stretched when close, edge colors beside it otherwise", async ({ page }) => {
  await open(page, ["wide", "tall", "near", "unknown"].map((n) => `<div class="frame"><img id="${n}" src="${COVERS}${n}/c.webp"></div>`).join(""));
  await expect.poll(() => look(page, "near").then((x) => x.fit)).toBe("fill");

  const wide = await look(page, "wide");
  expect(wide.fit).toBe("contain");
  expect(wide.bands).toBe("linear-gradient(rgb(0, 0, 204) 50%, rgb(221, 221, 0) 50%)"); // above and below
  const tall = await look(page, "tall");
  expect(tall.fit).toBe("contain");
  expect(tall.bands).toBe("linear-gradient(to right, rgb(170, 0, 0) 50%, rgb(0, 187, 0) 50%)"); // left and right

  // no entry: drawn as the page's CSS says, and the frames keep their size
  const unknown = await look(page, "unknown");
  expect(unknown).toMatchObject({ fit: "contain", bands: "none", width: 140, height: 200 });
  expect(wide).toMatchObject({ width: 140, height: 200 });
});

test("a small copy of a cover uses the cover's entry, and a reused picture drops the old colors", async ({ page }) => {
  const asked = await open(page, `<div class="frame"><img id="a" src="${COVERS}variants/v1/w480/wide/c.webp.webp"></div>`);
  await expect.poll(() => look(page, "a").then((x) => x.bands)).toContain("rgb(0, 0, 204)");
  expect(asked).toContain(COVERS + "wide/c.webp");

  await page.locator("#a").evaluate((img, src) => { img.src = src; }, COVERS + "unknown/c.webp");
  await expect.poll(() => look(page, "a").then((x) => x.bands)).toBe("none");
});

test("a cover that loads before the database settings still gets its colors", async ({ page }) => {
  await open(page, `<div class="frame"><img id="a" src="${COVERS}wide/c.webp"></div>`, 200, true);
  await expect.poll(() => look(page, "a").then((x) => x.bands)).toContain("rgb(0, 0, 204)");
});

test("a cart picture takes its whole frame, so nothing is left around it or cut off", async ({ page }) => {
  await open(page, `<div class="cart-item-cover"><img id="a" src="${COVERS}tall/c.webp"></div>`);
  await expect.poll(() => look(page, "a")).toMatchObject({ width: 84, height: 122, padding: "0px", fit: "contain" });
});

test("a database without the cover data leaves the covers as they are", async ({ page }) => {
  await open(page, `<div class="frame"><img id="a" src="${COVERS}wide/c.webp"></div>`, 404);
  await page.waitForTimeout(400);
  expect(await look(page, "a")).toMatchObject({ fit: "contain", bands: "none" });
});

test("the 3% limit and the edge colors", () => {
  expect(api.COVER_STRETCH_TOLERANCE).toBe(0.03);
  expect(api.fitFor(meta(1029, 1000), 100, 100).fit).toBe("fill");
  expect(api.fitFor(meta(1031, 1000), 100, 100).fit).toBe("contain");
  expect(api.fitFor(meta(971, 1000), 100, 100).fit).toBe("fill");
  expect(api.fitFor(meta(969, 1000), 100, 100).fit).toBe("contain");
  expect(api.fitFor(null, 100, 100)).toBeNull();

  const pixels = new Uint8ClampedArray(100 * 100 * 4);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) pixels.set([x < 2 ? 255 : 0, x > 97 ? 255 : 0, 0, 255], (y * 100 + x) * 4);
  expect(api.metaFromPixels(pixels, 100, 100, 1000, 1000)).toMatchObject({ w: 1000, h: 1000, l: "#ff0000", r: "#00ff00" });
});

test("no book cover style cuts the picture", () => {
  const rules = {
    "kt-home.css": [".kt-cover img", ".kt-fly img"],
    "kt-book.css": [".book-cover-box img", ".kt-interior-thumb img", ".kt-buy-thumb img"],
    "kt-cart.css": [".cart-item-cover img"],
    "kt-tote.css": [".kt-tote-cover img"],
    "kt-pages.css": [".favorite-cover img"],
    "kt-scan.css": [".kt-scan-list img"],
    "kt-ai-search.css": [".ai-search-cover img"]
  };
  for (const [file, selectors] of Object.entries(rules)) {
    const blocks = [...read(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    for (const selector of selectors) {
      const own = blocks.filter((block) => block[1].includes(selector));
      expect(own.length, file + " " + selector).toBeGreaterThan(0);
      for (const block of own) expect(block[2], file + " " + selector).not.toMatch(/object-fit:\s*cover/);
    }
  }
});
