const { test, expect, devices } = require("./playwright-test");

const APP_STORE_URL = "https://apps.apple.com/app/id6836555580";
const KEY = "kutadgu-app-promo-dismissed-v1";
const DAY = 24 * 60 * 60 * 1000;

// Device emulation in Chromium: user agent, viewport and touch. It is NOT a real iPhone/iPad/Android and not WebKit.
function emulate(name) {
  const { defaultBrowserType, ...rest } = devices[name];
  return rest;
}
const IPHONE = emulate("iPhone 15");
const IPAD = emulate("iPad (gen 7)"); // iPadOS Safari reports a Mac user agent
const PIXEL = emulate("Pixel 7");

const banner = (page) => page.locator("#appPromoBanner");
const section = (page) => page.locator("#appPromo");
const storeLinks = (page) => page.locator(`a[href="${APP_STORE_URL}"]`);

async function boxes(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const visible = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height, visible };
    };
    const header = document.querySelector("header");
    const hero = document.querySelector("#home");
    const bar = document.querySelector("#kutadguAnnounceBar");
    const nav = document.querySelector(".mobile-bottom-nav");
    return {
      header: rect(header),
      banner: rect(document.querySelector("#appPromoBanner")),
      hero: rect(hero),
      announce: rect(bar),
      bottomNav: rect(nav),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      bannerPosition: getComputedStyle(document.querySelector("#appPromoBanner")).position
    };
  });
}

test.describe("iPhone", () => {
  test.use({ ...IPHONE });

  test("compact banner sits in normal flow right after the header and scrolls away", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeVisible();
    const order = await page.evaluate(() => {
      const header = document.querySelector("header");
      const b = document.querySelector("#appPromoBanner");
      const hero = document.querySelector("#home");
      return header.nextElementSibling === b && b.nextElementSibling === hero;
    });
    expect(order, "header, then banner, then hero").toBe(true);
    const first = await boxes(page);
    expect(["static", "relative"]).toContain(await banner(page).evaluate((el) => getComputedStyle(el).position));
    expect(first.banner.top).toBeGreaterThanOrEqual(first.header.bottom - 0.5);
    expect(first.banner.bottom).toBeLessThanOrEqual(first.hero.top + 0.5);
    // never on top of the fixed bottom navigation or the announcement bar
    if (first.bottomNav && first.bottomNav.visible) expect(first.banner.bottom).toBeLessThanOrEqual(first.bottomNav.top);
    if (first.announce && first.announce.visible) expect(first.banner.top).toBeGreaterThanOrEqual(first.announce.bottom - 0.5);
    expect(first.overflowX).toBeLessThanOrEqual(0);
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(250);
    const scrolled = await boxes(page);
    expect(scrolled.banner.bottom, "the banner scrolls with the page").toBeLessThan(0);
    expect(scrolled.header.visible, "the fixed header stays").toBe(true);
  });

  test("banner links to the App Store, is right-to-left, has the agreed copy and a 44px close target", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const link = banner(page).locator("a.app-promo-cta");
    await expect(link).toHaveAttribute("href", APP_STORE_URL);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    await expect(link).toContainText("دىن چۈشۈرۈش");
    await expect(link.locator("bdi")).toHaveAttribute("dir", "ltr");
    await expect(banner(page).locator(".app-promo-title")).toHaveText("قۇتادغۇبىلىك ئەپى ئېلان قىلىندى");
    const geometry = await page.evaluate(() => {
      const b = document.querySelector("#appPromoBanner");
      const icon = b.querySelector(".app-promo-icon").getBoundingClientRect();
      const title = b.querySelector(".app-promo-title").getBoundingClientRect();
      const close = b.querySelector("#appPromoClose").getBoundingClientRect();
      return { dir: getComputedStyle(b).direction, iconRight: icon.right, titleRight: title.right, closeLeft: close.left, titleLeft: title.left, closeW: close.width, closeH: close.height };
    });
    expect(geometry.dir).toBe("rtl");
    expect(geometry.iconRight, "icon at the start (right) edge").toBeGreaterThan(geometry.titleRight - 1);
    expect(geometry.closeLeft, "close at the end (left) edge").toBeLessThan(geometry.titleLeft + 1);
    expect(geometry.closeW).toBeGreaterThanOrEqual(44);
    expect(geometry.closeH).toBeGreaterThanOrEqual(44);
  });

  test("the desktop section, the QR and any Smart App Banner meta are absent on iPhone", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(section(page)).toBeHidden();
    await expect(page.locator(".app-promo-qr")).toBeHidden();
    await expect(page.locator('meta[name="apple-itunes-app"]')).toHaveCount(0);
  });

  test("dismissal hides the banner, persists across reloads, and expires after 30 days", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeVisible();
    await page.locator("#appPromoClose").click();
    await expect(banner(page)).toBeHidden();
    const stored = await page.evaluate((k) => localStorage.getItem(k), KEY);
    expect(Number(stored)).toBeGreaterThan(Date.now() - 60 * 1000);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeHidden();
    await page.evaluate(([k, v]) => localStorage.setItem(k, String(v)), [KEY, Date.now() - 29 * DAY]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(banner(page), "still dismissed on day 29").toBeHidden();
    await page.evaluate(([k, v]) => localStorage.setItem(k, String(v)), [KEY, Date.now() - 31 * DAY]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(banner(page), "reappears after 30 days").toBeVisible();
    await page.evaluate((k) => localStorage.setItem(k, "garbage"), KEY);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(banner(page), "a corrupt value never hides it").toBeVisible();
  });

  test("blocked or throwing storage never breaks the promo or the page; the banner still closes for this view", async ({ page }, testInfo) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.stack || e)));
    await page.addInitScript(() => {
      const fail = () => { throw new DOMException("blocked", "SecurityError"); };
      Object.defineProperty(window, "localStorage", { configurable: true, get: fail });
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeVisible();
    await page.locator("#appPromoClose").click();
    await expect(banner(page)).toBeHidden();
    await expect(page.locator("#home")).toBeVisible();
    // Other, existing site scripts read localStorage unguarded and report their own errors when it is blocked (they do so without
    // this feature too). The promo script must contribute none.
    const fromPromo = errors.filter((e) => /app-promo\.js/.test(e));
    testInfo.annotations.push({ type: "note", description: `page errors from pre-existing scripts with blocked storage: ${errors.length - fromPromo.length}; from app-promo.js: ${fromPromo.length}` });
    expect(fromPromo).toEqual([]);
  });

  test("with an announcement bar (header grows) the banner still sits below the header and overlaps nothing", async ({ page }, testInfo) => {
    const cors = { "access-control-allow-origin": "*", "content-type": "application/json" };
    const long = "ئاگاھلاندۇرۇش: بۇ ئېلان ئۇزۇن بولۇپ ھېدېر ئېگىزلىكىنى ئۆزگەرتىدۇ. ".repeat(4);
    await page.route("**/rest/v1/store_announcements*", (route) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify([{ id: 1, message: long, enabled: true, sort_order: 1, created_at: "2026-01-01T00:00:00Z" }]) }));
    await page.route("**/rest/v1/store_announcement_settings*", (route) => route.fulfill({ status: 200, headers: cors, body: JSON.stringify([{ id: 1, rotation_interval_seconds: 5 }]) }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#kutadguAnnounceBar")).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(800);
    const b = await boxes(page);
    expect(b.announce.visible).toBe(true);
    expect(b.banner.top).toBeGreaterThanOrEqual(b.header.bottom - 0.5);
    expect(b.banner.top).toBeGreaterThanOrEqual(b.announce.bottom - 0.5);
    expect(b.banner.bottom).toBeLessThanOrEqual(b.hero.top + 0.5);
    testInfo.annotations.push({ type: "measured", description: `with announcement bar: header ${Math.round(b.header.height)}px tall, banner top ${Math.round(b.banner.top)}px, no overlap` });
  });

  test("standalone (home-screen) mode shows no banner", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true }));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeHidden();
  });

  test("layout is stable: the banner is in the first layout and does not move afterwards (measured)", async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      window.__shifts = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__shifts.push({ value: entry.value, hadInput: entry.hadRecentInput, sources: (entry.sources || []).map((s) => s.node && (s.node.id || s.node.className || s.node.nodeName)) });
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const early = await boxes(page);
    await page.waitForTimeout(2500);
    const late = await boxes(page);
    expect(Math.abs(late.banner.top - early.banner.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(late.banner.height - early.banner.height)).toBeLessThanOrEqual(1);
    const shifts = await page.evaluate(() => window.__shifts);
    const involvingBanner = shifts.filter((s) => s.sources.some((n) => /appPromo|app-promo/.test(String(n))));
    testInfo.annotations.push({ type: "measured", description: `banner height ${Math.round(late.banner.height)}px; layout shifts total ${shifts.reduce((a, s) => a + s.value, 0).toFixed(4)}; shifts attributed to the banner ${involvingBanner.length}` });
    expect(involvingBanner.length, "no layout shift is attributed to the banner").toBe(0);
  });

  test("the compact banner stays small on common iPhone widths", async ({ page }, testInfo) => {
    const heights = {};
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const b = await boxes(page);
      heights[width] = Math.round(b.banner.height);
      expect(b.overflowX, `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
      await expect(storeLinks(page).first()).toBeVisible();
    }
    testInfo.annotations.push({ type: "measured", description: `banner height by width: ${JSON.stringify(heights)}` });
    for (const h of Object.values(heights)) expect(h).toBeLessThanOrEqual(110);
  });
});

test.describe("iPad (tablet)", () => {
  test.use({ ...IPAD });

  test("no banner; the section shows the screenshot and download link but no QR", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeHidden();
    await section(page).scrollIntoViewIfNeeded();
    await expect(section(page)).toBeVisible();
    await expect(section(page).locator("a.app-promo-cta")).toHaveAttribute("href", APP_STORE_URL);
    await expect(section(page).locator(".app-promo-qr")).toBeHidden();
    const shot = section(page).locator(".app-promo-shot img");
    await expect(shot).toBeVisible();
    expect(await shot.evaluate((img) => img.complete && img.naturalWidth)).toBe(707);
  });
});

test.describe("Android phone", () => {
  test.use({ ...PIXEL });

  test("no iOS promotion at all", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeHidden();
    await expect(section(page)).toBeHidden();
    await page.mouse.wheel(0, 4000);
    expect(await storeLinks(page).evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0).length)).toBe(0);
    await expect(page.locator('a[href*="play.google.com"]')).toHaveCount(0);
  });
});

test.describe("Desktop", () => {
  test.use({ viewport: { width: 1366, height: 900 } });

  test("section sits between #orderProcess and #about with the real screenshot, link and a self-hosted QR", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(banner(page)).toBeHidden();
    const order = await page.evaluate(() => {
      const trust = document.querySelector("#orderProcess").closest("section.home-trust-order") || document.querySelector("#orderProcess");
      const promo = document.querySelector("#appPromo");
      const about = document.querySelector("#about");
      return { before: trust.nextElementSibling === promo, after: promo.nextElementSibling === about };
    });
    expect(order, "between #orderProcess and #about").toEqual({ before: true, after: true });
    await section(page).scrollIntoViewIfNeeded();
    await expect(section(page)).toBeVisible();
    await expect(section(page).locator("h2")).toHaveText("قۇتادغۇبىلىك ئەپى ئېلان قىلىندى");
    await expect(section(page).locator(".app-promo-text")).toHaveText("كىتابلارنى ئىزدەڭ، ياقتۇرغانلىرىڭىزنى ساقلاڭ ۋە ئاسان زاكاز قىلىڭ.");
    const cta = section(page).locator("a.app-promo-cta");
    await expect(cta).toHaveAttribute("href", APP_STORE_URL);
    await expect(cta).toContainText("دىن چۈشۈرۈش");
    const qr = section(page).locator(".app-promo-qr img");
    await expect(qr).toBeVisible();
    await expect(qr).toHaveAttribute("src", "/assets/app/app-store-qr.svg");
    expect(await qr.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    const alt = await qr.getAttribute("alt");
    expect(alt && alt.length).toBeGreaterThan(10);
    const shot = section(page).locator(".app-promo-shot img");
    expect(await shot.evaluate((img) => [img.complete, img.naturalWidth, img.naturalHeight])).toEqual([true, 707, 1536]);
    const ratio = await shot.evaluate((img) => img.getBoundingClientRect().width / img.getBoundingClientRect().height);
    expect(Math.abs(ratio - 707 / 1536)).toBeLessThan(0.01);
    // the visible text download link sits beside the QR code
    const rows = await page.evaluate(() => {
      const a = document.querySelector("#appPromo a.app-promo-cta").getBoundingClientRect();
      const q = document.querySelector("#appPromo .app-promo-qr").getBoundingClientRect();
      return { sameRow: a.top < q.bottom && q.top < a.bottom };
    });
    expect(rows.sameRow).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  test("below the fold images are lazy and the section adds no script or foreign origin", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const facts = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll("#appPromo img")];
      return {
        lazy: imgs.every((i) => i.loading === "lazy"),
        sameOrigin: imgs.every((i) => new URL(i.currentSrc || i.src, location.href).origin === location.origin),
        dims: imgs.every((i) => i.getAttribute("width") && i.getAttribute("height")),
        inlineScripts: [...document.scripts].filter((s) => !s.src && !s.type && /app-promo|kutadgu-app/i.test(s.textContent)).length
      };
    });
    expect(facts).toEqual({ lazy: true, sameOrigin: true, dims: true, inlineScripts: 0 });
  });

  test("a narrow desktop window drops the QR but keeps the download link", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await section(page).scrollIntoViewIfNeeded();
    await expect(section(page).locator(".app-promo-qr")).toBeHidden();
    await expect(section(page).locator("a.app-promo-cta")).toBeVisible();
  });

  test("dark mode keeps the section readable and the QR on white", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => document.body.classList.add("dark-mode"));
    await section(page).scrollIntoViewIfNeeded();
    const colors = await page.evaluate(() => {
      const card = getComputedStyle(document.querySelector("#appPromo .app-promo-card")).backgroundColor;
      const qr = getComputedStyle(document.querySelector("#appPromo .app-promo-qr img")).backgroundColor;
      return { card, qr };
    });
    expect(colors.qr).toBe("rgb(255, 255, 255)");
    expect(colors.card).not.toBe("rgb(255, 255, 255)");
  });
});
