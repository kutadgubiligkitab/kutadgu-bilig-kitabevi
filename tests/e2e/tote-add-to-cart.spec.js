const { test, expect } = require("./playwright-test");
const H = require("./helpers");

/*
  The add-to-cart tote (kt-tote.js). A successful add shows the bag, drops the cover in, and removes
  the bag after the animation. The cart badge still updates. Reduced motion shows no bag, just the badge.
  The bag image is requested on the first add, never on page load.
*/

const ROWS = [
  { id: 201, title: "ئانا تۈنجى", author: "A", isbn: "9780000000201", category: "رومانلار", price: 10, is_active: true, stock: 5, stock_status: "in_stock", image_url: "/covers/201.jpg", source: "romanlar.html", created_at: "2026-01-01T00:00:00Z" },
  { id: 202, title: "ئانا تۈگىگەن", author: "B", isbn: "9780000000202", category: "رومانلار", price: 11, is_active: true, stock: 0, stock_status: "out_of_stock", image_url: "/covers/202.jpg", source: "romanlar.html", created_at: "2026-01-02T00:00:00Z" }
];

async function mockCatalog(page) {
  await H.installReadSafeNetwork(page);
  await H.installCategoryDirectoryFixture(page);
  await page.route("**/app-config.js*", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("multiVolumeBooks:true", "multiVolumeBooks:false");
    return route.fulfill({ status: 200, contentType: "application/javascript; charset=utf-8", body });
  });
  await page.route("**/rest/v1/books**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": "0-1/2", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
      body: JSON.stringify(ROWS)
    });
  });
}

async function openCatalog(page) {
  await H.openFresh(page, "/books.html?q=" + encodeURIComponent("ئانا"));
  await expect(page.locator("#catList .kt-meta-title").first()).toBeVisible({ timeout: 45_000 });
  await expect(page.locator("[data-shelf-cart=\"201\"]").first()).toBeAttached({ timeout: 15_000 });
  await page.waitForFunction(() => !!(window.kutadguShop && window.kutadguShop.find && window.kutadguShop.find("201")), null, { timeout: 20_000 });
}

function cartButton(page, id) {
  return page.locator(`[data-shelf-cart="${id}"]:visible`).first();
}

async function watchTote(page) {
  await page.evaluate(() => {
    window.__toteSeen = 0;
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType === 1 && (n.classList.contains("kt-tote") || (n.querySelector && n.querySelector(".kt-tote")))) window.__toteSeen += 1;
    }))).observe(document.body, { childList: true, subtree: true });
  });
}

test.describe("add-to-cart tote", () => {
  test("an add updates the badge, shows the printed store logo on the bag, and removes the bag after the animation", async ({ page }) => {
    await mockCatalog(page);
    await openCatalog(page);
    await watchTote(page);
    const toteRequests = [];
    page.on("request", (req) => { if (/cart-tote-(back|front)\.webp/.test(req.url())) toteRequests.push(req.url()); });
    expect(toteRequests).toHaveLength(0);

    const btn = cartButton(page, 201);
    await btn.click({ force: true });
    await expect(btn).toHaveClass(/is-on/, { timeout: 10_000 });
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(true);
    await expect(page.locator("[data-cart-count]").filter({ hasText: "1" }).first()).toBeAttached({ timeout: 10_000 });

    /* The store's logo is printed into the bag's front image: lapis ink on the canvas, no text laid over the bag. */
    await expect(page.locator(".kt-tote-front-img")).toBeAttached({ timeout: 5_000 });
    const print = await page.evaluate(async () => {
      const shown = document.querySelector(".kt-tote-front-img");
      const text = document.querySelector(".kt-tote").textContent.trim();
      const img = new Image();
      img.src = shown.src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const box = { left: c.width, right: 0, top: c.height, bottom: 0, count: 0 };
      for (let y = 280; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          if (d[i + 3] < 250 || d[i + 2] < d[i] + 25) continue; /* ink: clearly bluer than the cream canvas */
          box.count++;
          box.left = Math.min(box.left, x);
          box.right = Math.max(box.right, x);
          box.top = Math.min(box.top, y);
          box.bottom = Math.max(box.bottom, y);
        }
      }
      return { text, w: c.width, h: c.height, box };
    });
    expect(print.text).toBe("");
    expect([print.w, print.h]).toEqual([489, 720]);
    expect(print.box.count).toBeGreaterThan(5000);
    /* The frame is 65-70% of the front's width (about 430px here) and inside the front panel, above its middle. */
    expect(print.box.right - print.box.left).toBeGreaterThan(275);
    expect(print.box.right - print.box.left).toBeLessThan(305);
    expect(print.box.top).toBeGreaterThan(330);
    expect((print.box.top + print.box.bottom) / 2).toBeLessThan(485);
    expect(await page.evaluate(() => window.__toteSeen)).toBeGreaterThan(0);
    expect(toteRequests.filter((u) => u.includes("cart-tote-back.webp"))).toHaveLength(1);
    expect(toteRequests.filter((u) => u.includes("cart-tote-front.webp"))).toHaveLength(1);

    /* Layering: back layer, then the book's slot, then the front layer. */
    const order = await page.evaluate(() => {
      const body = document.querySelector(".kt-tote-body");
      return body ? Array.from(body.children).map((n) => n.className) : [];
    });
    expect(order.length).toBeGreaterThan(0);
    expect(order[0]).toContain("kt-tote-back");
    expect(order[order.length - 1]).toContain("kt-tote-front");
    /* The bag is 200px tall on desktop. */
    const height = await page.evaluate(() => Math.round(document.querySelector(".kt-tote").getBoundingClientRect().height));
    expect(height).toBe(200);
    expect(await page.evaluate(() => document.querySelector(".kt-tote-mask") === null)).toBe(true);

    await expect(page.locator(".kt-tote")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator(".kt-tote-cover")).toHaveCount(0);
    expect(await page.evaluate(() => window.kutadguShop.cartHas("201"))).toBe(true);
  });

  test("reduced motion: no bag, the badge still updates", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockCatalog(page);
    await openCatalog(page);
    await watchTote(page);
    const btn = cartButton(page, 201);
    await btn.click({ force: true });
    await expect(btn).toHaveClass(/is-on/, { timeout: 10_000 });
    await expect(page.locator("[data-cart-count]").filter({ hasText: "1" }).first()).toBeAttached({ timeout: 10_000 });
    expect(await page.evaluate(() => window.__toteSeen)).toBe(0);
    await expect(page.locator(".kt-tote")).toHaveCount(0);
  });
});

/* Measured on the bag images (489 x 720), the same values kt-tote.js uses. */
const HANDLE_LEFT = 161.9 / 489;
const HANDLE_RIGHT = 347.4 / 489;
const RIM = [[0, 271], [210, 272], [300, 270], [345, 264], [440, 252], [489, 250]];

test.describe("add-to-cart tote landing", () => {
  test("the book comes down upright between the handles, behind the front rim, and ends fully hidden", async ({ page }) => {
    await mockCatalog(page);
    await openCatalog(page);
    await cartButton(page, 201).click({ force: true });
    await expect(page.locator(".kt-tote")).toBeAttached({ timeout: 10_000 });

    /* During the descent: freeze it at 30% and read the book against the bag. */
    const descent = await page.evaluate(({ RIM }) => new Promise((resolve, reject) => {
      const rimAt = (fx) => {
        const x = Math.max(0, Math.min(489, fx * 489));
        for (let i = 1; i < RIM.length; i++) {
          const [ax, ay] = RIM[i - 1]; const [bx, by] = RIM[i];
          if (x <= bx) return (ay + (by - ay) * (x - ax) / (bx - ax)) / 720;
        }
        return RIM[RIM.length - 1][1] / 720;
      };
      const t0 = Date.now();
      (function poll() {
        const drop = document.getAnimations().find((a) => a.effect && a.effect.target && a.effect.target.classList
          && a.effect.target.classList.contains("kt-tote-cover") && a.effect.getTiming().duration === 320);
        if (drop) {
          drop.pause();
          drop.currentTime = 96;
          const bag = document.querySelector(".kt-tote-front-img").getBoundingClientRect();
          const cover = document.querySelector(".kt-tote-cover").getBoundingClientRect();
          const body = document.querySelector(".kt-tote-body");
          const slot = document.querySelector(".kt-tote-slot");
          const rimY = bag.top + bag.height * Math.min(rimAt((cover.left - bag.left) / bag.width), rimAt((cover.right - bag.left) / bag.width));
          const out = {
            bagLeft: bag.left, bagWidth: bag.width, bagTop: bag.top,
            coverLeft: cover.left, coverRight: cover.right, coverTop: cover.top, coverBottom: cover.bottom,
            rimY,
            order: Array.from(body.children).map((n) => n.className),
            z: Array.from(body.children).map((n) => getComputedStyle(n).zIndex),
            clip: getComputedStyle(slot).clipPath,
            transform: getComputedStyle(document.querySelector(".kt-tote-cover")).transform
          };
          drop.play();
          return resolve(out);
        }
        if (Date.now() - t0 > 8000) return reject(new Error("the descent never started"));
        setTimeout(poll, 2);
      })();
    }), { RIM });

    /* Layer order inside one container: back layer, the book's slot, front layer, with rising z-index. */
    expect(descent.order.map((c) => c.split(" ")[0])).toEqual(["kt-tote-back", "kt-tote-slot", "kt-tote-front"]);
    expect(descent.z).toEqual(["1", "2", "3"]);
    /* The book is visible above the front rim while it comes down: no top clip. */
    expect(descent.coverTop).toBeLessThan(descent.rimY - 5);
    expect(descent.clip).toContain("-3000px");
    /* Its left and right edges stay between the front handle's attachment points. */
    expect(descent.coverLeft).toBeGreaterThanOrEqual(descent.bagLeft + descent.bagWidth * HANDLE_LEFT);
    expect(descent.coverRight).toBeLessThanOrEqual(descent.bagLeft + descent.bagWidth * HANDLE_RIGHT);
    /* Upright: at most 4 degrees. */
    const m = descent.transform.match(/matrix\(([^,]+), ([^,]+)/);
    const deg = Math.abs(Math.atan2(Number(m[2]), Number(m[1])) * 180 / Math.PI);
    expect(deg).toBeLessThanOrEqual(4);

    /* The end of the descent: the book is fully hidden behind the front rim. */
    const landed = await page.evaluate(({ RIM }) => new Promise((resolve, reject) => {
      const rimAt = (fx) => {
        const x = Math.max(0, Math.min(489, fx * 489));
        for (let i = 1; i < RIM.length; i++) {
          const [ax, ay] = RIM[i - 1]; const [bx, by] = RIM[i];
          if (x <= bx) return (ay + (by - ay) * (x - ax) / (bx - ax)) / 720;
        }
        return RIM[RIM.length - 1][1] / 720;
      };
      const t0 = Date.now();
      (function poll() {
        const drop = document.getAnimations().find((a) => a.effect && a.effect.target && a.effect.target.classList
          && a.effect.target.classList.contains("kt-tote-cover") && a.effect.getTiming().duration === 320 && a.playState === "finished");
        if (drop) {
          const bag = document.querySelector(".kt-tote-front-img").getBoundingClientRect();
          const cover = document.querySelector(".kt-tote-cover").getBoundingClientRect();
          const rimLow = Math.max(rimAt((cover.left - bag.left) / bag.width), rimAt((cover.right - bag.left) / bag.width));
          return resolve({
            coverTop: cover.top,
            rimY: bag.top + bag.height * rimLow,
            scrims: document.querySelectorAll(".kt-tote-scrim").length,
            rootPointer: getComputedStyle(document.querySelector(".kt-tote")).pointerEvents
          });
        }
        if (Date.now() - t0 > 8000) return reject(new Error("the drop never finished"));
        setTimeout(poll, 5);
      })();
    }), { RIM });
    expect(landed.coverTop).toBeGreaterThanOrEqual(landed.rimY);
    /* No backdrop, and nothing is blocked. */
    expect(landed.scrims).toBe(0);
    expect(landed.rootPointer).toBe("none");

    await expect(page.locator(".kt-tote")).toHaveCount(0, { timeout: 10_000 });
  });
});

test.describe("add-to-cart tote size", () => {
  test("on a phone the bag is 150px tall and stays on screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await mockCatalog(page);
    await openCatalog(page);
    await cartButton(page, 201).click({ force: true });
    await expect(page.locator(".kt-tote")).toBeAttached({ timeout: 10_000 });
    const box = await page.locator(".kt-tote").boundingBox();
    expect(Math.round(box.height)).toBe(150);
    expect(box.y + box.height).toBeLessThanOrEqual(780);
    expect(box.y).toBeGreaterThanOrEqual(0);
    /* Its bottom edge sits 12px above the top of the bottom tab bar. */
    const navTop = await page.evaluate(() => {
      const nav = document.querySelector(".kt-bottom-nav");
      return nav && getComputedStyle(nav).display !== "none" ? nav.getBoundingClientRect().top : null;
    });
    expect(navTop).not.toBeNull();
    expect(Math.abs((box.y + box.height) - (navTop - 12))).toBeLessThanOrEqual(1);
  });
});
