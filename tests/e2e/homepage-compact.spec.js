const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const LEGACY_CATEGORY_HREFS = ["/adabiyat", "/universal", "/tibb", "/derslik", "/terbiye", "/dini", "/children", "/dictionary", "/grammar", "/iqtisad", "/taamlar"];
const LITERATURE_SOURCES = ["romanlar.html", "tarikhiy-romanlar.html", "sheirlar.html", "hekayiler.html", "dastanlar.html", "dunya-edebiyati.html", "adabiyat-roman.html", "uyghur-adabiyati.html"];

function directoryRows(visibleCount) {
  const rows = [{
    slug: "romanlar",
    source: "romanlar.html",
    label: "رومانلار يېڭى",
    summary: "رومان",
    icon: "📖",
    sort_order: 1
  }];
  for (let index = 2; index <= visibleCount; index += 1) {
    rows.push({
      slug: "tur-" + index,
      source: "tur-" + index + ".html",
      label: "تۈر " + index,
      summary: "قىسقىچە " + index,
      icon: "📚",
      sort_order: index
    });
  }
  return rows;
}

function expectedDirectoryCards(rows) {
  const visible = rows.filter((row) => !row.is_hidden && !row.retired);
  const cards = visible.map((row) => ({ href: "/" + row.slug, label: row.label }));
  if (visible.some((row) => LITERATURE_SOURCES.includes(row.source))) {
    cards.unshift({ href: "/adabiyat", label: "ئەدەبىيات" });
  }
  return cards;
}

function installCategoryDirectory(page, response) {
  return page.route("**/rpc/list_public_book_categories**", async (route) => {
    if (response === "unavailable") {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ code: "PGRST202", message: "Could not find the function public.list_public_book_categories" })
      });
    }
    if (typeof response === "function") return response(route);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ categories: response, direct: response, redirects: [] })
    });
  });
}

function contrastRatio(foreground, background) {
  const parse = (color) => {
    const match = String(color).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
  };
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb) => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
  const left = luminance(parse(foreground));
  const right = luminance(parse(background));
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

async function waitForSettledCarousel(page) {
  const track = page.locator("#homeCarouselTrack");
  await expect(track.locator(".home-carousel-card:not(.is-skeleton)").first()).toBeVisible();
  await expect(track).not.toHaveAttribute("aria-busy", "true");
}

test.describe("homepage compact first-view", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    H.allowLiveCatalogReads(page);
    await page.addInitScript(() => sessionStorage.removeItem("kutadgu-book-categories-v1"));
    await installCategoryDirectory(page, "unavailable");
  });

  test("idle #searchResults does not consume vertical space", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#searchResults .advanced-search-hint")).toHaveCount(0);
    const box = await page.locator("#searchResults").boundingBox();
    const height = box ? box.height : 0;
    expect(height).toBeLessThan(8);
  });

  test("homepage category filter includes Dictionary and Grammar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect.poll(async () => page.locator("#searchCategory").count()).toBeGreaterThan(0);
    const values = await page.locator("#searchCategory option").evaluateAll((opts) => opts.map((o) => o.value));
    expect(values[0]).toBe("");
    expect(values).toContain("رومانلار");
    expect(values).toContain("دىنىي كىتابلار");
    expect(values).toContain("لۇغەت");
    expect(values).toContain("گرامماتىكا");

    async function setFilter(selector, value) {
      await page.locator(selector).evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    }

    await setFilter("#searchCategory", "رومانلار");
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary, .search-empty", { timeout: 45_000 });
    const romanHits = page.locator("#searchResults .advanced-search-result");
    if (await romanHits.count()) {
      await expect(romanHits.first()).toBeVisible();
      const metas = await page.locator("#searchResults .advanced-search-meta").allTextContents();
      expect(metas.some((text) => text.includes("رومانلار"))).toBeTruthy();
    }

    await setFilter("#searchCategory", "لۇغەت");
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary, .search-empty", { timeout: 45_000 });
    const dictHits = page.locator("#searchResults .advanced-search-result");
    const dictCount = await dictHits.count();
    if (dictCount) {
      const metas = await page.locator("#searchResults .advanced-search-meta").allTextContents();
      expect(metas.filter((text) => text.includes("لۇغەت")).length).toBeGreaterThan(0);
    }

    await setFilter("#searchCategory", "گرامماتىكا");
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary, .search-empty", { timeout: 45_000 });
    const grammarHits = page.locator("#searchResults .advanced-search-result");
    if (await grammarHits.count()) {
      const metas = await page.locator("#searchResults .advanced-search-meta").allTextContents();
      expect(metas.filter((text) => text.includes("گرامماتىكا")).length).toBeGreaterThan(0);
    }

    await setFilter("#searchSort", "title");
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary, .search-empty", { timeout: 45_000 });
    await expect(page.locator("#searchSort")).toHaveValue("title");

    await page.locator("#searchInput").fill("لۇغەت");
    await page.locator("#searchButton").click();
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary, .search-empty", { timeout: 45_000 });

    await page.locator("#searchReset").evaluate((el) => el.click());
    await expect.poll(async () => page.locator("#searchCategory").inputValue()).toBe("");
    await expect.poll(async () => page.locator("#searchInput").inputValue()).toBe("");
    await expect.poll(async () => page.locator("#searchResults .advanced-search-result").count()).toBe(0);
  });

  test("search still returns results after typing", async ({ page }) => {
    const book = await H.discoverLiveBook(page);
    await H.openFresh(page, "/");
    await page.locator("#searchInput").fill(book.searchToken);
    await page.locator("#searchButton").click();
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary", { timeout: 45_000 });
    await expect(page.locator("#searchResults")).toContainText("كىتاب تېپىلدى");
    await expect(page.locator(`.advanced-search-result[data-live-book-id="${book.id}"]`)).toBeVisible();
    const box = await page.locator("#searchResults").boundingBox();
    expect(box && box.height).toBeGreaterThan(40);
  });

  test("id=books search section stays below the sticky header", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/#books");
    await expect.poll(async () => new URL(page.url()).hash).toBe("#books");
    const gap = await page.evaluate(() => {
      const header = document.querySelector("header");
      const books = document.querySelector("#books");
      if (!header || !books) return -1;
      return books.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
  });

  test("homepage carousel remains visible on desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#newBooksCarousel")).toBeVisible();
    await expect(page.locator("#homeCarouselTrack, .home-carousel-card").first()).toBeVisible();
  });

  test("recommended empty + new books → newest tab opens", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: false, newest: true, bestseller: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('[data-carousel-mode="newest"]')).toHaveClass(/is-active/);
    await expect(page.locator('[data-carousel-mode="recommended"]')).toBeVisible();
    await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
    await expect(page.locator("#homeCarouselTrack")).not.toContainText("بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى");
  });

  test("recommended books + new empty → recommended tab opens", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('[data-carousel-mode="recommended"]')).toHaveClass(/is-active/);
    await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
    await page.locator('[data-carousel-mode="newest"]').click();
    await expect(page.locator("#homeCarouselTrack")).toContainText("بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى");
  });

  test("both recommended and new books keep both tabs usable", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: true, bestseller: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('[data-carousel-mode="recommended"]')).toHaveClass(/is-active/);
    await expect(page.locator('[data-carousel-mode="newest"]')).toBeVisible();
    await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
    await page.locator('[data-carousel-mode="newest"]').click();
    await expect(page.locator('[data-carousel-mode="newest"]')).toHaveClass(/is-active/);
    await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
  });

  test("all carousel modes empty keep the existing empty state", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: false, newest: false, bestseller: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#newBooksCarousel")).toBeVisible();
    await expect(page.locator('[data-carousel-mode="recommended"]')).toHaveClass(/is-active/);
    await expect(page.locator("#homeCarouselTrack .home-carousel-card")).toHaveCount(0);
    await expect(page.locator("#homeCarouselTrack")).toContainText("بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى");
    await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
    await expect(page.locator("#homeCarouselTrack .home-carousel-card.is-skeleton")).toHaveCount(0);
    await expect(page.locator("#homeCarouselDots .home-carousel-dot")).toHaveCount(0);
    const before = await page.locator("#homeCarouselTrack").innerHTML();
    await page.waitForTimeout(1600);
    await expect(page.locator("#homeCarouselTrack")).toContainText("بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى");
    expect(await page.locator("#homeCarouselTrack").innerHTML()).toBe(before);
  });

  test("featured query failure clears busy skeleton and marquee flags", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, failFeatured: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    const grid = page.locator("#homeFeaturedBooks .home-featured-grid");
    await expect(grid).toContainText("يېقىندا قوشۇلغان كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى");
    await expect(grid).not.toHaveAttribute("aria-busy", "true");
    await expect(grid).not.toHaveClass(/is-skeleton-grid/);
    await expect(grid).not.toHaveClass(/is-marquee/);
    await expect(page.locator("#homeFeaturedBooks .home-feature-card.is-skeleton")).toHaveCount(0);
    await expect(page.locator("#homeFeaturedBooks .home-feature-card")).toHaveCount(0);
  });

  test("carousel query error clears busy, skeletons, dots, and autoplay", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, failNewest: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
    await page.locator('[data-carousel-mode="newest"]').click();
    await expect(page.locator("#homeCarouselTrack")).toContainText("كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى");
    await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
    await expect(page.locator("#homeCarouselTrack .home-carousel-card")).toHaveCount(0);
    await expect(page.locator("#homeCarouselDots .home-carousel-dot")).toHaveCount(0);
    const before = await page.locator("#homeCarouselTrack").innerHTML();
    await page.waitForTimeout(1600);
    expect(await page.locator("#homeCarouselTrack").innerHTML()).toBe(before);
  });

  test("carousel mode loading sets aria-busy then clears after success", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: true, bestseller: false, holdNewest: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeCarouselTrack .home-carousel-card:not(.is-skeleton)").first()).toBeVisible();
    await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
    await page.locator('[data-carousel-mode="newest"]').click();
    await expect(page.locator("#homeCarouselTrack .home-carousel-card.is-skeleton").first()).toBeVisible();
    await expect(page.locator("#homeCarouselTrack")).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.__releaseCarouselNewest && window.__releaseCarouselNewest());
    await expect(page.locator("#homeCarouselTrack .home-carousel-card:not(.is-skeleton)").first()).toBeVisible();
    await expect(page.locator("#homeCarouselTrack")).toContainText("Newest Stub");
    await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
  });

  test("stale carousel mode request does not overwrite the current mode", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: true, bestseller: false, holdNewest: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeCarouselTrack")).toContainText("Recommended Stub");
    await page.locator('[data-carousel-mode="newest"]').click();
    await expect(page.locator("#homeCarouselTrack .home-carousel-card.is-skeleton").first()).toBeVisible();
    await page.locator('[data-carousel-mode="recommended"]').click();
    await expect(page.locator("#homeCarouselTrack")).toContainText("Recommended Stub");
    await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.__releaseCarouselNewest && window.__releaseCarouselNewest());
    await page.waitForTimeout(400);
    await expect(page.locator("#homeCarouselTrack")).toContainText("Recommended Stub");
    await expect(page.locator("#homeCarouselTrack")).not.toContainText("Newest Stub");
    await expect(page.locator("#homeCarouselTrack")).not.toContainText("كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى");
    await expect(page.locator('[data-carousel-mode="recommended"]')).toHaveClass(/is-active/);
  });

  for (const width of [390, 430, 768, 1366]) {
    test(`empty and error homepage states fit at ${width}px`, async ({ page }) => {
      await H.installCarouselCatalogStub(page, {
        recommended: false,
        newest: false,
        bestseller: false,
        failFeatured: true
      });
      await page.setViewportSize({ width, height: 900 });
      await H.openFresh(page, "/");
      await expect(page.locator("#homeCarouselTrack")).toContainText("بۇ بۆلۈمگە تېخى كىتاب تاللانمىدى");
      await expect(page.locator("#homeCarouselTrack")).not.toHaveAttribute("aria-busy", "true");
      await expect(page.locator("#homeFeaturedBooks .home-featured-grid")).toContainText("يېقىندا قوشۇلغان كىتابلارنى يۈكلەش ۋاقىتلىق مۇمكىن بولمىدى");
      await expect(page.locator("#homeFeaturedBooks .home-featured-grid")).not.toHaveClass(/is-skeleton-grid/);
      const metrics = await page.evaluate(() => {
        const carousel = document.querySelector("#newBooksCarousel");
        const featured = document.querySelector("#homeFeaturedBooks");
        const track = document.querySelector("#homeCarouselTrack");
        const grid = document.querySelector("#homeFeaturedBooks .home-featured-grid");
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          carouselH: carousel ? carousel.getBoundingClientRect().height : 0,
          featuredH: featured ? featured.getBoundingClientRect().height : 0,
          trackBusy: track ? track.getAttribute("aria-busy") : "missing",
          gridBusy: grid ? grid.getAttribute("aria-busy") : "missing"
        };
      });
      expect(metrics.overflow).toBeLessThanOrEqual(4);
      expect(metrics.carouselH).toBeGreaterThan(80);
      expect(metrics.featuredH).toBeGreaterThan(80);
      expect(metrics.trackBusy).not.toBe("true");
      expect(metrics.gridBusy).not.toBe("true");
    });
  }

  test("more than 4 books auto-advance by one book", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 6 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    const before = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await expect.poll(async () => page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform), { timeout: 8_000 }).not.toBe(before);
  });

  test("4 or fewer books do not auto-advance", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 4 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    const before = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.waitForTimeout(5200);
    const after = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    expect(after).toBe(before);
  });

  test("hover pauses auto-slide and mouse leave resumes it", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 6 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    await page.locator("#newBooksCarousel").hover();
    const paused = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.waitForTimeout(5200);
    const still = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    expect(still).toBe(paused);
    await page.locator("header").hover();
    await expect.poll(async () => page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform), { timeout: 8_000 }).not.toBe(paused);
  });

  test("manual carousel arrows still move books", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 6 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    const before = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.locator("#carouselNext").click();
    await expect.poll(async () => page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform)).not.toBe(before);
    const afterNext = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.locator("#carouselPrev").click();
    await expect.poll(async () => page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform)).not.toBe(afterNext);
  });

  test("reduced motion disables automatic carousel animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 6 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    const before = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.waitForTimeout(5200);
    const after = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    expect(after).toBe(before);
  });

  test("mobile carousel has no horizontal overflow and swipe still moves", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 6 });
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    await waitForSettledCarousel(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(4);
    const swipeReady = await page.locator("#homeCarouselViewport").evaluate((el) => el.dataset.mobileSwipe === "1");
    expect(swipeReady).toBe(true);
    const before = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
    await page.evaluate(() => {
      const viewport = document.querySelector("#homeCarouselViewport");
      const TouchCls = window.Touch;
      const fire = (type, x) => {
        if (typeof TouchCls === "function") {
          const t = new TouchCls({ identifier: 1, target: viewport, clientX: x, clientY: 80, radiusX: 2, radiusY: 2, rotationAngle: 0, force: 1 });
          viewport.dispatchEvent(new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: type === "touchend" ? [] : [t],
            targetTouches: type === "touchend" ? [] : [t],
            changedTouches: [t]
          }));
          return;
        }
        document.querySelector("#carouselNext")?.click();
      };
      fire("touchstart", 280);
      fire("touchend", 160);
    });
    await expect.poll(async () => page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform)).not.toBe(before);
  });

  test("mobile homepage search tap target is not cramped", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    const metrics = await page.evaluate(() => {
      const btn = document.querySelector("#searchButton");
      const input = document.querySelector("#searchInput");
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      return {
        buttonHeight: btn ? btn.getBoundingClientRect().height : 0,
        inputHeight: input ? input.getBoundingClientRect().height : 0,
        overflow
      };
    });
    expect(metrics.buttonHeight).toBeGreaterThanOrEqual(44);
    expect(metrics.inputHeight).toBeGreaterThanOrEqual(44);
    expect(metrics.overflow).toBeLessThanOrEqual(4);
  });

  test("homepage section order puts search, categories, then books", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#books")).toHaveCount(1);
    await expect(page.locator("#newBooksCarousel")).toHaveCount(1);
    await expect(page.locator("#homeFeaturedBooks")).toHaveCount(1);
    await expect(page.locator("#bookCategories")).toHaveCount(1);
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
    await expect.poll(async () => page.locator("#bookCategories [data-category-group]").count()).toBeGreaterThan(0);
    const ordered = await page.evaluate(() => {
      const ids = ["books", "bookCategories", "newBooksCarousel", "homeFeaturedBooks", "orderProcess"];
      const nodes = ids.map((id) => document.getElementById(id));
      if (nodes.some((node) => !node)) return { missing: ids.filter((id, index) => !nodes[index]) };
      const ok = nodes.every((node, index) => index === 0 || !!(nodes[index - 1].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
      return { ok };
    });
    expect(ordered.missing || []).toEqual([]);
    expect(ordered.ok).toBe(true);
    const book = await H.discoverLiveBook(page);
    await page.locator("#searchInput").fill(book.searchToken);
    await page.locator("#searchButton").click();
    await page.waitForSelector(".advanced-search-result, .advanced-search-summary", { timeout: 45_000 });
    await expect(page.locator("#searchResults")).toContainText("كىتاب تېپىلدى");
    await expect(page.locator("#searchSort")).toBeVisible();
    await expect(page.locator("#searchCategory")).toBeHidden();
    await page.locator(".category-filter-toggle").click();
    await expect(page.locator("#searchCategory")).toBeVisible();
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
  });

  test("mobile homepage category control has no overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    await expect(page.locator("#newBooksCarousel")).toBeVisible();
    await expect(page.locator(".category-nav-toggle")).toBeVisible();
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(4);
    const tops = await page.evaluate(() => {
      const ids = ["books", "bookCategories", "newBooksCarousel", "homeFeaturedBooks"];
      return Object.fromEntries(ids.map((id) => {
        const el = document.getElementById(id);
        return [id, el ? el.getBoundingClientRect().top : null];
      }));
    });
    expect(tops.books).toBeLessThan(tops.bookCategories);
    expect(tops.bookCategories).toBeLessThan(tops.newBooksCarousel);
    expect(tops.newBooksCarousel).toBeLessThan(tops.homeFeaturedBooks);
  });

  test("compact categories keep public leaves and exclude hidden rows", async ({ page }) => {
    const rows = directoryRows(3).concat([
      { slug: "yoshurun", source: "yoshurun.html", label: "يوشۇرۇن تۈر", summary: "يوشۇرۇن", icon: "🙈", is_hidden: true, sort_order: 90 },
      { slug: "eski", source: "eski.html", label: "كونا تۈر", summary: "كونا", icon: "📕", retired: true, sort_order: 91 }
    ]);
    await installCategoryDirectory(page, rows);
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('#bookCategories [data-category-group="literature"]')).toBeVisible();
    await page.locator('#bookCategories [data-category-group="literature"]').click();
    await expect(page.locator('#bookCategories a[href="/romanlar"]')).toBeVisible();
    await page.locator("#bookCategories [data-category-all]").click();
    await expect(page.locator('#bookCategories a[href="/tur-2"]')).toBeVisible();
    await expect(page.locator('#bookCategories a[href="/tur-3"]')).toBeVisible();
    await expect(page.locator('#bookCategories a[href="/yoshurun"]')).toHaveCount(0);
    await expect(page.locator('#bookCategories a[href="/eski"]')).toHaveCount(0);
    await expect(page.locator('#bookCategories a[href="/adabiyat"]')).toHaveCount(0);
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
  });

  test("a delayed directory response keeps unmapped public categories in all", async ({ page }) => {
    const rows = directoryRows(4);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await installCategoryDirectory(page, async (route) => {
      await Promise.race([gate, new Promise((r) => setTimeout(r, 20000))]);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ categories: rows, direct: rows, redirects: [] })
      });
    });
    await page.setViewportSize({ width: 390, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator(".category-nav-toggle")).toBeVisible();
    release();
    await page.locator(".category-nav-toggle").click();
    await page.locator("#bookCategories [data-category-all]").click();
    await expect.poll(async () => page.locator('#bookCategories a[href="/tur-4"]').count()).toBe(1);
    await expect(page.locator("#premiumDiscovery")).toHaveCount(0);
  });

  test("featured desktop marquee shows two visible rows without page overflow", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 20 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeFeaturedBooks [data-featured-row]")).toHaveCount(2);
    await expect(page.locator('[data-featured-row="top"]')).toBeVisible();
    await expect(page.locator('[data-featured-row="bottom"]')).toBeVisible();
    const metrics = await page.evaluate(() => {
      const top = document.querySelector('[data-featured-row="top"]');
      const bottom = document.querySelector('[data-featured-row="bottom"]');
      const topBox = top ? top.getBoundingClientRect() : null;
      const bottomBox = bottom ? bottom.getBoundingClientRect() : null;
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const display = getComputedStyle(document.querySelector("#homeFeaturedBooks .home-featured-grid.is-marquee")).display;
      const maskOf = (el) => {
        const style = el ? getComputedStyle(el) : null;
        return style ? `${style.maskImage || ""} ${style.webkitMaskImage || ""}` : "";
      };
      const filled = (rowEl) => {
        if (!rowEl) return { full: 0, lead: 99, trail: 99, half: 99 };
        const rowBox = rowEl.getBoundingClientRect();
        const cards = [...rowEl.querySelectorAll(".home-feature-card")].map((el) => el.getBoundingClientRect());
        const full = cards.filter((box) => box.left >= rowBox.left - 2 && box.right <= rowBox.right + 2);
        const overlapping = cards.filter((box) => box.right > rowBox.left + 2 && box.left < rowBox.right - 2);
        const half = overlapping.length - full.length;
        const lead = full.length ? Math.abs(full[0].left - rowBox.left) : 99;
        const trail = full.length ? Math.abs(rowBox.right - full[full.length - 1].right) : 99;
        return { full: full.length, lead, trail, half };
      };
      return {
        overflow,
        display,
        clones: document.querySelectorAll("#homeFeaturedBooks [data-featured-clone]").length,
        overlays: document.querySelectorAll("#homeFeaturedBooks [data-edge-fade], #homeFeaturedBooks .featured-edge-fade").length,
        topMask: maskOf(top),
        bottomMask: maskOf(bottom),
        topFill: filled(top),
        bottomFill: filled(bottom),
        topH: topBox ? topBox.height : 0,
        bottomH: bottomBox ? bottomBox.height : 0,
        stacked: !!(topBox && bottomBox && bottomBox.top >= topBox.bottom - 1)
      };
    });
    expect(metrics.display).toBe("flex");
    expect(metrics.clones).toBe(0);
    expect(metrics.overlays).toBe(0);
    expect(metrics.topMask.replace(/\s+/g, " ").trim()).toMatch(/^(none none|none)$/i);
    expect(metrics.bottomMask.replace(/\s+/g, " ").trim()).toMatch(/^(none none|none)$/i);
    expect(metrics.topFill.full).toBe(5);
    expect(metrics.bottomFill.full).toBe(5);
    expect(metrics.topFill.half).toBe(0);
    expect(metrics.bottomFill.half).toBe(0);
    expect(metrics.topFill.lead).toBeLessThan(3);
    expect(metrics.bottomFill.lead).toBeLessThan(3);
    expect(metrics.topFill.trail).toBeLessThan(3);
    expect(metrics.bottomFill.trail).toBeLessThan(3);
    expect(metrics.topH).toBeGreaterThan(40);
    expect(metrics.bottomH).toBeGreaterThan(40);
    expect(metrics.stacked).toBe(true);
    expect(metrics.overflow).toBeLessThanOrEqual(4);
  });

  test("featured top and bottom rows move in opposite directions", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 12 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-direction", "rtl");
    await expect(page.locator('[data-featured-row="bottom"]')).toHaveAttribute("data-direction", "ltr");
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-autoplay", "1");
    await expect(page.locator('[data-featured-row="bottom"]')).toHaveAttribute("data-autoplay", "1");
    const before = await page.evaluate(() => {
      const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
      return { top: ids("top"), bottom: ids("bottom") };
    });
    await expect.poll(async () => page.evaluate(() => {
      const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
      return { top: ids("top"), bottom: ids("bottom") };
    }), { timeout: 9_000 }).not.toEqual(before);
    await expect.poll(async () => {
      const now = await page.evaluate(() => {
        const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
        return { top: ids("top"), bottom: ids("bottom") };
      });
      return now.top[0] !== before.top[0] && now.bottom[0] !== before.bottom[0];
    }, { timeout: 9_000 }).toBe(true);
    const after = await page.evaluate(() => {
      const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
      return { top: ids("top"), bottom: ids("bottom") };
    });
    expect(after.top[0]).toBe(before.top[1]);
    expect(after.top[after.top.length - 1]).toBe(before.top[0]);
    expect(after.bottom[0]).toBe(before.bottom[before.bottom.length - 1]);
    expect(after.bottom[1]).toBe(before.bottom[0]);
    expect(new Set(after.top).size).toBe(after.top.length);
    expect(new Set(after.bottom).size).toBe(after.bottom.length);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(4);
  });

  test("featured marquee recycles original cards without clones or gaps", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 20 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeFeaturedBooks [data-featured-clone]")).toHaveCount(0);
    const before = await page.evaluate(() => {
      const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
      return {
        top: ids("top"),
        bottom: ids("bottom"),
        topCount: document.querySelectorAll('[data-featured-row="top"] .home-feature-card').length,
        bottomCount: document.querySelectorAll('[data-featured-row="bottom"] .home-feature-card').length
      };
    });
    expect(before.topCount).toBe(10);
    expect(before.bottomCount).toBe(10);
    expect(new Set(before.top).size).toBe(before.top.length);
    expect(new Set(before.bottom).size).toBe(before.bottom.length);
    await expect.poll(async () => {
      const now = await page.evaluate(() => {
        const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
        return { top: ids("top"), bottom: ids("bottom") };
      });
      return now.top[0] !== before.top[0] && now.bottom[0] !== before.bottom[0];
    }, { timeout: 9_000 }).toBe(true);
    const after = await page.evaluate(() => {
      const ids = (which) => [...document.querySelectorAll(`[data-featured-row="${which}"] .home-feature-card [data-fav-id]`)].map((el) => el.getAttribute("data-fav-id"));
      const gaps = (which) => {
        const row = document.querySelector(`[data-featured-row="${which}"]`);
        const rowBox = row.getBoundingClientRect();
        const cards = [...row.querySelectorAll(".home-feature-card")]
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.right > rowBox.left + 2 && box.left < rowBox.right - 2)
          .sort((a, b) => a.left - b.left);
        let maxGap = 0;
        for (let i = 1; i < cards.length; i++) maxGap = Math.max(maxGap, cards[i].left - cards[i - 1].right);
        const trailing = cards.length ? rowBox.right - cards[cards.length - 1].right : rowBox.width;
        const full = cards.filter((box) => box.left >= rowBox.left - 2 && box.right <= rowBox.right + 2);
        return { maxGap, trailing, visible: cards.length, full: full.length, half: cards.length - full.length };
      };
      return {
        top: ids("top"),
        bottom: ids("bottom"),
        clones: document.querySelectorAll("#homeFeaturedBooks [data-featured-clone]").length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        topCount: document.querySelectorAll('[data-featured-row="top"] .home-feature-card').length,
        bottomCount: document.querySelectorAll('[data-featured-row="bottom"] .home-feature-card').length,
        topGaps: gaps("top"),
        bottomGaps: gaps("bottom")
      };
    });
    expect(after.clones).toBe(0);
    expect(after.topCount).toBe(before.topCount);
    expect(after.bottomCount).toBe(before.bottomCount);
    expect(new Set(after.top).size).toBe(after.top.length);
    expect(new Set(after.bottom).size).toBe(after.bottom.length);
    expect(after.top[0]).toBe(before.top[1]);
    expect(after.bottom[0]).toBe(before.bottom[before.bottom.length - 1]);
    expect(after.topGaps.visible).toBe(5);
    expect(after.bottomGaps.visible).toBe(5);
    expect(after.topGaps.full).toBe(5);
    expect(after.bottomGaps.full).toBe(5);
    expect(after.topGaps.half).toBe(0);
    expect(after.bottomGaps.half).toBe(0);
    expect(after.topGaps.maxGap).toBeLessThan(24);
    expect(after.bottomGaps.maxGap).toBeLessThan(24);
    expect(after.topGaps.trailing).toBeLessThan(4);
    expect(after.bottomGaps.trailing).toBeLessThan(4);
    expect(after.overflow).toBeLessThanOrEqual(4);
  });

  test("featured controls still work after a rotation", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 20 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    const beforeFirst = await page.locator('[data-featured-row="top"] .home-feature-card [data-fav-id]').first().getAttribute("data-fav-id");
    await expect.poll(async () => page.locator('[data-featured-row="top"] .home-feature-card [data-fav-id]').first().getAttribute("data-fav-id"), { timeout: 9_000 }).not.toBe(beforeFirst);
    const card = page.locator('[data-featured-row="top"] .home-feature-card').first();
    await expect(card).toBeVisible();
    const href = await card.locator("a").first().getAttribute("href");
    expect(href).toMatch(/\/book\/\d+/);
    expect(href).not.toMatch(/book\.html/);
    await card.locator(".home-feature-heart").click();
    await expect(card.locator(".home-feature-heart")).toHaveAttribute("aria-pressed", "true");
    const beforeCart = await H.badgeCount(page);
    await card.locator("[data-cart-id]").click();
    await expect.poll(async () => H.badgeCount(page)).toBeGreaterThan(beforeCart);
  });

  test("featured rows with too few books do not autoplay", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 4 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeFeaturedBooks .home-feature-card").first()).toBeVisible();
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-autoplay", "0");
    await expect(page.locator('[data-featured-row="bottom"]')).toHaveAttribute("data-autoplay", "0");
    const before = await page.evaluate(() => ({
      top: document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "",
      bottom: document.querySelector('[data-featured-row="bottom"] .home-featured-track')?.style.transform || ""
    }));
    await page.waitForTimeout(5800);
    const after = await page.evaluate(() => ({
      top: document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "",
      bottom: document.querySelector('[data-featured-row="bottom"] .home-featured-track')?.style.transform || ""
    }));
    expect(after).toEqual(before);
  });

  test("recently-added title and author are RTL and right-aligned; price row stays space-between", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 8 });
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width >= 1000 ? 900 : 844 });
      await H.openFresh(page, "/");
      await expect(page.locator("#homeFeaturedBooks .home-featured-all")).toBeVisible();
      await expect.poll(async () => page.locator("#homeFeaturedBooks .home-feature-card:not(.is-skeleton) .home-feature-title").count()).toBeGreaterThan(0);
      const geo = await page.evaluate(() => {
        const card = document.querySelector("#homeFeaturedBooks .home-feature-card:not(.is-skeleton)");
        if (!card) return { missing: true };
        const title = card.querySelector(".home-feature-title");
        const author = card.querySelector(".home-feature-author");
        const price = card.querySelector(".home-feature-price");
        const bottom = card.querySelector(".home-feature-bottom");
        const cart = card.querySelector(".home-feature-cart");
        const titleStyle = title ? getComputedStyle(title) : null;
        const authorStyle = author ? getComputedStyle(author) : null;
        return {
          missing: false,
          titleDirection: titleStyle ? titleStyle.direction : "",
          titleAlign: titleStyle ? titleStyle.textAlign : "",
          authorDirection: authorStyle ? authorStyle.direction : "",
          authorAlign: authorStyle ? authorStyle.textAlign : "",
          bottomJustify: bottom ? getComputedStyle(bottom).justifyContent : "",
          hasPrice: !!price,
          hasCart: !!cart
        };
      });
      expect(geo.missing, String(width)).toBeFalsy();
      expect(geo.titleDirection, String(width)).toBe("rtl");
      expect(geo.titleAlign, String(width)).toBe("right");
      expect(geo.authorDirection, String(width)).toBe("rtl");
      expect(geo.authorAlign, String(width)).toBe("right");
      expect(geo.bottomJustify, String(width)).toBe("space-between");
      expect(geo.hasPrice, String(width)).toBeTruthy();
      expect(geo.hasCart, String(width)).toBeTruthy();
    }
  });

  test("featured hover pauses both rows and mouse leave resumes", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 12 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-autoplay", "1");
    await page.locator("#homeFeaturedBooks .home-featured-section").hover();
    const paused = await page.evaluate(() => ({
      top: document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "",
      bottom: document.querySelector('[data-featured-row="bottom"] .home-featured-track')?.style.transform || ""
    }));
    await page.waitForTimeout(5800);
    const still = await page.evaluate(() => ({
      top: document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "",
      bottom: document.querySelector('[data-featured-row="bottom"] .home-featured-track')?.style.transform || ""
    }));
    expect(still).toEqual(paused);
    await page.locator("header").hover();
    await expect.poll(async () => page.evaluate(() => ({
      top: document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "",
      bottom: document.querySelector('[data-featured-row="bottom"] .home-featured-track')?.style.transform || ""
    })), { timeout: 8_000 }).not.toEqual(paused);
  });

  test("reduced motion disables featured autoplay", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 12 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeFeaturedBooks .home-feature-card").first()).toBeVisible();
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-autoplay", "0");
    const before = await page.evaluate(() => document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "");
    await page.waitForTimeout(5800);
    const after = await page.evaluate(() => document.querySelector('[data-featured-row="top"] .home-featured-track')?.style.transform || "");
    expect(after).toBe(before);
  });

  test("mobile featured has no forced autoplay or horizontal overflow", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 12 });
    await page.setViewportSize({ width: 390, height: 844 });
    await H.openFresh(page, "/");
    await expect(page.locator("#homeFeaturedBooks .home-feature-card").first()).toBeVisible();
    await expect(page.locator('[data-featured-row="top"]')).toHaveAttribute("data-autoplay", "0");
    const metrics = await page.evaluate(() => {
      const row = document.querySelector('[data-featured-row="top"]');
      const track = document.querySelector('[data-featured-row="top"] .home-featured-track');
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const display = track ? getComputedStyle(track).display : "";
      const transform = track ? track.style.transform : "";
      const style = row ? getComputedStyle(row) : null;
      const mask = style ? `${style.maskImage || ""} ${style.webkitMaskImage || ""}` : "";
      return { overflow, display, transform, mask };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(4);
    expect(metrics.display).toBe("contents");
    expect(!metrics.transform || metrics.transform === "none" || metrics.transform === "").toBeTruthy();
    expect(metrics.mask.replace(/\s+/g, " ").trim()).toMatch(/^(none none|none)$/i);
  });

  test("featured card heart, cart, and links stay usable", async ({ page }) => {
    await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, featuredCount: 12 });
    await page.setViewportSize({ width: 1280, height: 900 });
    await H.openFresh(page, "/");
    const card = page.locator('[data-featured-row="top"] .home-feature-card').first();
    await expect(card).toBeVisible();
    await expect(card.locator(".home-feature-price")).toBeVisible();
    await expect(card.locator(".home-feature-author")).toBeVisible();
    const href = await card.locator("a").first().getAttribute("href");
    expect(href).toMatch(/\/book\/\d+/);
    expect(href).not.toMatch(/book\.html/);
    await card.locator(".home-feature-heart").click();
    await expect(card.locator(".home-feature-heart")).toHaveAttribute("aria-pressed", "true");
    const beforeCart = await H.badgeCount(page);
    await card.locator("[data-cart-id]").click();
    await expect.poll(async () => H.badgeCount(page)).toBeGreaterThan(beforeCart);
  });

  for (const width of [360, 390, 430]) {
    test(`mobile P1 homepage UX at ${width}px`, async ({ page }) => {
      await H.installCarouselCatalogStub(page, { recommended: true, newest: false, bestseller: false, bookCount: 4, featuredCount: 4 });
      await page.setViewportSize({ width, height: 844 });
      await H.openFresh(page, "/");
      await expect(page.locator("#homeCarouselTrack .home-carousel-card").first()).toBeVisible();
      await expect(page.locator(".home-search-card .category-filter-toggle")).toBeVisible();
      await expect(page.locator("#homeFeaturedBooks .home-feature-card, #homeFeaturedBooks .empty-state").first()).toBeVisible();
      await page.waitForTimeout(800);

      await expect(page.locator(".home-search-card .category-filter-toggle")).toBeVisible();
      const visibleCount = await page.locator(".home-search-card .category-filter-toggle, .home-search-card .mobile-filter-toggle, .home-search-card .premium-filter-toggle").evaluateAll((els) => els.filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== "none" && style.visibility !== "hidden" && !el.hidden && el.getClientRects().length > 0;
      }).length);
      expect(visibleCount).toBe(1);

      const panel = page.locator("#advancedSearchPanel, .home-search-card .advanced-search-panel").first();
      await expect(panel).toHaveClass(/is-collapsed/);
      await page.locator(".home-search-card .category-filter-toggle").click();
      await expect(panel).not.toHaveClass(/is-collapsed/);
      await expect.poll(async () => panel.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(20);
      await expect(page.locator("#searchCategory, .advanced-search-panel select, .advanced-search-panel input").first()).toBeVisible();
      await page.locator(".home-search-card .category-filter-toggle").click();
      await expect(panel).toHaveClass(/is-collapsed/);

      const metrics = await page.evaluate(() => {
        const tab = [...document.querySelectorAll("#newBooksCarousel .home-carousel-tab")].find((el) => !el.hidden);
        const arrow = document.querySelector("#newBooksCarousel .home-carousel-arrow");
        const input = document.querySelector("#searchInput");
        const button = document.querySelector("#searchButton");
        const track = document.querySelector("#homeCarouselTrack");
        const featured = document.querySelector('[data-featured-row="top"]');
        const featuredTrack = document.querySelector('[data-featured-row="top"] .home-featured-track');
        const featuredStyle = featured ? getComputedStyle(featured) : null;
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          tabH: tab ? tab.getBoundingClientRect().height : 0,
          arrowW: arrow ? arrow.getBoundingClientRect().width : 0,
          arrowH: arrow ? arrow.getBoundingClientRect().height : 0,
          inputH: input ? input.getBoundingClientRect().height : 0,
          buttonH: button ? button.getBoundingClientRect().height : 0,
          carouselTransform: track ? track.style.transform : "",
          featuredAutoplay: featured ? featured.dataset.autoplay : "",
          featuredDisplay: featuredTrack ? getComputedStyle(featuredTrack).display : "",
          featuredMask: featuredStyle ? `${featuredStyle.maskImage || ""} ${featuredStyle.webkitMaskImage || ""}` : "",
          clones: document.querySelectorAll("#homeFeaturedBooks [data-featured-clone]").length
        };
      });
      expect(metrics.overflow).toBeLessThanOrEqual(4);
      expect(metrics.tabH).toBeGreaterThanOrEqual(44);
      expect(metrics.arrowW).toBeGreaterThanOrEqual(44);
      expect(metrics.arrowH).toBeGreaterThanOrEqual(44);
      expect(metrics.inputH).toBeGreaterThanOrEqual(44);
      expect(metrics.buttonH).toBeGreaterThanOrEqual(44);
      expect(metrics.featuredAutoplay).toBe("0");
      expect(metrics.featuredDisplay).toBe("contents");
      expect(metrics.featuredMask.replace(/\s+/g, " ").trim()).toMatch(/^(none none|none)$/i);
      expect(metrics.clones).toBe(0);
      await page.waitForTimeout(2200);
      const afterCarousel = await page.locator("#homeCarouselTrack").evaluate((el) => el.style.transform);
      expect(afterCarousel).toBe(metrics.carouselTransform);
    });
  }
});
