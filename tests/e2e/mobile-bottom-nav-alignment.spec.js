// Bottom navigation contract for the redesigned public pages (.kt-bottom-nav in kt-home.css).
// The old mobile.js nav is gone; these checks keep the intent of the earlier alignment checks:
// one fixed position on every page, light and dark, touch targets of at least 44px,
// safe-area padding, hidden on desktop, and the book page buy bar sits above it.
const { test, expect } = require("./playwright-test");

const PAGES = ["/", "/books.html", "/book-shell.html?id=1", "/cart.html", "/favorites.html", "/account.html"];

async function readNav(page) {
  await page.waitForSelector(".kt-bottom-nav", { state: "attached" });
  return page.evaluate(() => {
    const nav = document.querySelector(".kt-bottom-nav");
    const style = getComputedStyle(nav);
    const box = nav.getBoundingClientRect();
    const links = [...nav.querySelectorAll("a")].map((link) => {
      const r = link.getBoundingClientRect();
      return { href: link.getAttribute("href"), height: Math.round(r.height), center: Math.round(r.top + r.height / 2) };
    });
    return {
      display: style.display,
      position: style.position,
      paddingBottom: style.paddingBottom,
      bottom: Math.round(box.bottom),
      height: Math.round(box.height),
      links,
      viewportHeight: window.innerHeight,
      overflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    };
  });
}

async function setTheme(page, dark) {
  await page.evaluate((d) => {
    document.documentElement.setAttribute("data-theme", d ? "night" : "day");
  }, dark);
  await page.waitForTimeout(150);
}

test.describe("shared bottom navigation (kt-bottom-nav)", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = request.url();
      if (request.method() !== "GET" && request.method() !== "HEAD") return route.abort();
      if (/supabase\.co|analytics|posthog|cdn-cgi/.test(url)) return route.abort();
      return route.continue();
    });
  });

  for (const size of [{ width: 390, height: 844, name: "portrait" }, { width: 667, height: 375, name: "landscape" }, { width: 768, height: 1024, name: "tablet edge" }]) {
    test(`${size.name} keeps one fixed nav position on every page, light and dark`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      const readings = [];
      for (const path of PAGES) {
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await setTheme(page, false);
        const light = await readNav(page);
        await page.evaluate(() => window.scrollTo(0, 600));
        const scrolled = await readNav(page);
        await setTheme(page, true);
        const dark = await readNav(page);
        readings.push({ path, light, scrolled, dark });
      }
      const first = readings[0].light;
      expect(first.display).not.toBe("none");
      expect(first.position).toBe("fixed");
      expect(first.bottom).toBe(first.viewportHeight);
      expect(first.links.length).toBe(6);
      // Six links: home, categories, search, cart, favorites, account (favorites was added to the phone nav).
      for (const reading of readings) {
        for (const mode of ["light", "scrolled", "dark"]) {
          const nav = reading[mode];
          expect(nav.display, `${reading.path} ${mode}`).not.toBe("none");
          expect(nav.position, reading.path).toBe("fixed");
          expect(nav.bottom, `${reading.path} ${mode}`).toBe(nav.viewportHeight);
          expect(nav.height, reading.path).toBe(first.height);
          expect(nav.links.map((l) => l.center), reading.path).toEqual(first.links.map((l) => l.center));
          expect(nav.overflow, reading.path).toBe(true);
          for (const link of nav.links) expect(link.height, `${reading.path} ${link.href}`).toBeGreaterThanOrEqual(44);
        }
      }
    });
  }

  test("safe-area padding is part of the nav rule", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const rule = await page.evaluate(async () => {
      const link = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.href).find((h) => /kt-home\.css/.test(h));
      const css = link ? await (await fetch(link)).text() : "";
      return (css.match(/\.kt-bottom-nav\s*\{[^}]+\}/) || [""])[0];
    });
    expect(rule).toContain("env(safe-area-inset-bottom)");
    const nav = await readNav(page);
    expect(parseFloat(nav.paddingBottom)).toBeGreaterThanOrEqual(4);
  });

  test("the nav is hidden on desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".kt-bottom-nav")).toBeHidden();
  });

  test("the book page buy bar sits above the nav", async ({ page }) => {
    // The offset is set from the nav height once a book loads (live data); this check reads the
    // shared rule so it does not depend on the backend: the bar must be offset by the variable.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/book-shell.html?id=1", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".kt-bottom-nav")).toBeVisible();
    const rule = await page.evaluate(async () => {
      const href = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.href).find((h) => /kt-book\.css/.test(h));
      const css = href ? await (await fetch(href)).text() : "";
      return css;
    });
    expect(rule).toMatch(/\.kt-buy-bar[^}]*bottom:\s*var\(--kt-buy-offset/);
  });
});
