const { test, expect } = require("./playwright-test");
const H = require("./helpers");
const fs = require("fs");

const LONG_TITLE = "سوغۇق يۈكلەش ئۈچۈن بەك ئۇزۇن ئۇيغۇرچە كىتاب نامى بولۇپ قېلىش ۋە قىسقارتماسلىق سىنىقى ئۈچۈن يەنە بىر قۇر تېكىست قوشۇلدى";

function bookRow(overrides) {
  return {
    id: 91001,
    title: LONG_TITLE,
    author: "سىناق ئاپتور",
    price: 128,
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

function parseSourceFilter(raw) {
  const value = String(raw || "");
  if (value.startsWith("eq.")) return { eq: value.slice(3) };
  const match = value.match(/^in\.\((.*)\)$/);
  if (!match) return {};
  const list = match[1].split(",").map((part) => part.trim().replace(/^"|"$/g, ""));
  return { in: list };
}

async function mockHomepageBooks(page, books) {
  const catalog = books;
  await page.route("**/rest/v1/books**", async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    if (url.includes("is_active=eq.false")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "content-range": "*/0" },
        body: "[]"
      });
    }
    const parsed = new URL(url);
    let filtered = catalog.filter((row) => row.is_active !== false);
    const wanted = [];
    const collect = (raw) => {
      const text = decodeURIComponent(String(raw || ""));
      const inMatch = text.match(/in\.\(([^)]*)\)/i);
      if (inMatch) {
        inMatch[1].split(",").forEach((part) => {
          const id = part.replace(/^"+|"+$/g, "").trim();
          if (id) wanted.push(id);
        });
      }
      const eqMatch = text.match(/eq\.([^,&)]+)/i);
      if (eqMatch) wanted.push(eqMatch[1].replace(/^"+|"+$/g, "").trim());
    };
    collect(parsed.searchParams.get("id") || "");
    collect(parsed.searchParams.get("legacy_id") || "");
    collect(parsed.searchParams.get("or") || "");
    if (wanted.length) {
      const set = new Set(wanted.map(String));
      filtered = catalog.filter((row) => set.has(String(row.id)) || set.has(String(row.legacy_id || "")));
    }
    const sourceFilter = parseSourceFilter(parsed.searchParams.get("source") || "");
    if (sourceFilter.eq) filtered = filtered.filter((row) => row.source === sourceFilter.eq);
    if (sourceFilter.in) filtered = filtered.filter((row) => sourceFilter.in.includes(row.source));
    const category = parsed.searchParams.get("category");
    if (category && category.startsWith("eq.")) {
      filtered = filtered.filter((row) => row.category === category.slice(3));
    }
    if (parsed.searchParams.get("is_recommended") === "eq.true") {
      filtered = filtered.filter((row) => row.is_recommended);
    }
    if (parsed.searchParams.get("is_new") === "eq.true") {
      filtered = filtered.filter((row) => row.is_new);
    }
    if (method === "HEAD") {
      return route.fulfill({
        status: 206,
        contentType: "application/json",
        headers: { "content-range": `0-0/${filtered.length}` },
        body: ""
      });
    }
    const range = String(req.headers()["range"] || "0-23");
    const [from, to] = range.split("-").map(Number);
    const slice = filtered.slice(from || 0, (to || 23) + 1);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "content-range": `${from || 0}-${(from || 0) + Math.max(slice.length - 1, 0)}/${filtered.length}` },
      body: JSON.stringify(slice)
    });
  });
}

function tokenProbe() {
  return () => {
    const tokenColor = (name) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).color.replace(/\s+/g, "");
      probe.remove();
      return value;
    };
    const tokenSize = (name) => {
      const probe = document.createElement("span");
      probe.style.fontSize = `var(${name})`;
      document.body.appendChild(probe);
      const value = Number.parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return value;
    };
    return {
      siteText: tokenColor("--site-text"),
      siteTextSoft: tokenColor("--site-text-soft"),
      md: tokenSize("--font-size-md"),
      xs: tokenSize("--font-size-xs")
    };
  };
}

function familyMetrics() {
  return (kind) => {
    const slack = 1.5;
    const inside = (parent, child) => {
      if (!parent || !child) return false;
      const p = parent.getBoundingClientRect();
      const c = child.getBoundingClientRect();
      return c.left >= p.left - slack && c.right <= p.right + slack && c.top >= p.top - slack && c.bottom <= p.bottom + slack;
    };
    let card;
    let title;
    let author;
    let price;
    let cart;
    let fav;
    let cover;
    if (kind === "featured") {
      card = document.querySelector("#homeFeaturedBooks .home-feature-card:not(.is-skeleton)");
      if (!card) return { missing: true };
      title = card.querySelector(".home-feature-title");
      author = card.querySelector(".home-feature-author");
      price = card.querySelector(".home-feature-price");
      cart = card.querySelector(".home-feature-cart");
      fav = card.querySelector(".home-feature-heart");
      cover = card.querySelector(".home-feature-cover");
    } else if (kind === "carousel") {
      card = document.querySelector("#newBooksCarousel .home-carousel-card:not(.is-skeleton)");
      if (!card) return { missing: true };
      title = card.querySelector(".home-carousel-title");
      author = card.querySelector(".home-carousel-author");
      price = card.querySelector(".home-carousel-price");
      cart = card.querySelector(".home-carousel-cart");
      fav = card.querySelector(".home-carousel-fav");
      cover = card.querySelector(".home-carousel-cover");
    } else {
      card = document.querySelector("#premiumDiscoveryResults .premium-book-card[data-premium-book-id]");
      if (!card) return { missing: true };
      title = card.querySelector(".premium-card-link strong");
      author = card.querySelector(".premium-card-link small");
      price = card.querySelector(".premium-card-price");
      cart = card.querySelector(".premium-card-cart");
      fav = card.querySelector(".premium-card-favorite");
      cover = card.querySelector(".premium-card-cover");
    }
    const img = cover && cover.querySelector("img");
    const coverBox = cover ? cover.getBoundingClientRect() : { bottom: 0 };
    const afterCover = (kind === "premium" && card.querySelector(".premium-card-badges")) || title;
    const nextBox = afterCover ? afterCover.getBoundingClientRect() : { top: 0 };
    const cartBox = cart ? cart.getBoundingClientRect() : { width: 0, height: 0 };
    const favBox = fav ? fav.getBoundingClientRect() : { width: 0, height: 0 };
    const cardBox = card.getBoundingClientRect();
    const text = card.innerText || "";
    return {
      missing: false,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      titleColor: title ? getComputedStyle(title).color.replace(/\s+/g, "") : "",
      authorColor: author ? getComputedStyle(author).color.replace(/\s+/g, "") : "",
      priceColor: price ? getComputedStyle(price).color.replace(/\s+/g, "") : "",
      titleSize: title ? Number.parseFloat(getComputedStyle(title).fontSize) : 0,
      authorSize: author ? Number.parseFloat(getComputedStyle(author).fontSize) : 0,
      priceSize: price ? Number.parseFloat(getComputedStyle(price).fontSize) : 0,
      cartW: cartBox.width,
      cartH: cartBox.height,
      favW: favBox.width,
      favH: favBox.height,
      cartFullWidth: cartBox.width >= cardBox.width * 0.85,
      objectFit: img ? getComputedStyle(img).objectFit : "",
      coverTitleGap: nextBox.top - coverBox.bottom,
      heightCss: getComputedStyle(card).height,
      hasInStockLabel: /ئامباردا بار/.test(text),
      exactQty: /\d+\s*دانە/.test(text) || /stock\s*[:=]\s*\d/i.test(text),
      titleInside: inside(card, title),
      cartInside: inside(card, cart),
      overlayHref: !!document.querySelector('link[data-kutadgu-stage4b2-homepage-discovery]')
    };
  };
}

const catalog = [
  bookRow({ id: 91001, title: LONG_TITLE, stock: 5, stock_status: "in_stock" }),
  bookRow({ id: 91002, title: "ئاز قالغان رومان", stock: 2, stock_status: "low_stock" }),
  bookRow({ id: 91003, title: "تۈگىگەن رومان", stock: 0, stock_status: "out_of_stock" }),
  bookRow({ id: 91004, title: "باشقا شېئىر", source: "sheirlar.html", category: "شېئىرلار", stock: 8 })
];

const alignmentCatalog = [
  ...catalog,
  bookRow({
    id: 91005,
    title: "قىسقا",
    author: "قىسقا ئاپتور",
    is_new: false,
    is_recommended: false,
    stock: 6
  }),
  bookRow({
    id: 91006,
    title: `${LONG_TITLE} يەنە ئۇزۇن قۇر`,
    author: "ئۇزۇن ئاپتور ئىسمى",
    is_new: true,
    is_recommended: true,
    stock: 1,
    stock_status: "low_stock"
  }),
  bookRow({
    id: 91007,
    title: "ئوتتۇرا ناملىق رومان",
    author: "B",
    is_new: false,
    is_recommended: true,
    stock: 4
  }),
  bookRow({
    id: 91008,
    title: "شېئىر قىسقا",
    source: "sheirlar.html",
    category: "شېئىرلار",
    is_new: false,
    is_recommended: false,
    stock: 9
  })
];

function installDiscoverySettleObserver() {
  const state = {
    premiumAt: 0,
    lastMoveAt: 0,
    lastLoadAt: 0,
    failed: false
  };
  window.__kutadguDiscoverySettle = state;
  const bound = new WeakSet();
  const linkOf = () => document.querySelector("link[data-kutadgu-stage4b2-homepage-discovery]");
  const bindLink = (link) => {
    if (!link || bound.has(link)) return;
    bound.add(link);
    link.addEventListener("load", () => { state.lastLoadAt = performance.now(); });
    link.addEventListener("error", () => {
      state.failed = true;
      state.lastLoadAt = performance.now();
    });
  };
  const noteMove = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.matches("link[data-kutadgu-stage4b2-homepage-discovery]") || node.querySelector("link[data-kutadgu-stage4b2-homepage-discovery]")) {
      state.lastMoveAt = performance.now();
    }
  };
  const bindPremium = (script) => {
    if (!script || bound.has(script)) return;
    bound.add(script);
    const mark = () => { if (!state.premiumAt) state.premiumAt = performance.now(); };
    script.addEventListener("load", mark, { once: true });
    script.addEventListener("error", mark, { once: true });
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      [...record.addedNodes, ...record.removedNodes].forEach(noteMove);
      record.addedNodes.forEach((node) => {
        if (!node || node.nodeType !== 1) return;
        if (node.id === "kutadguPremiumUxScript") bindPremium(node);
        const nested = node.querySelector && node.querySelector("#kutadguPremiumUxScript");
        if (nested) bindPremium(nested);
      });
    }
    bindLink(linkOf());
    bindPremium(document.getElementById("kutadguPremiumUxScript"));
  });
  observer.observe(document, { childList: true, subtree: true });
  bindLink(linkOf());
  bindPremium(document.getElementById("kutadguPremiumUxScript"));
}

function readSettledDiscoveryChrome(page) {
  const reader = new Function(`
    const tokenProbe = (${tokenProbe().toString()});
    const familyMetrics = (${familyMetrics().toString()});
    const state = window.__kutadguDiscoverySettle;
    if (!state) return Promise.reject(new Error("discovery stylesheet observer missing"));
    return new Promise((resolve, reject) => {
      const started = performance.now();
      let frames = 0;
      let mark = "";
      const tick = () => {
        if (performance.now() - started > 15000) {
          reject(new Error("discovery stylesheet did not settle"));
          return;
        }
        if (state.failed) {
          reject(new Error("discovery stylesheet failed to load"));
          return;
        }
        if (!state.premiumAt) {
          const premium = performance.getEntriesByType("resource").find((entry) => entry.name.includes("/premium-ux.js") && entry.responseEnd > 0);
          if (premium) state.premiumAt = premium.responseEnd;
        }
        const link = document.querySelector("link[data-kutadgu-stage4b2-homepage-discovery]");
        let rules = 0;
        try { rules = link && link.sheet ? link.sheet.cssRules.length : 0; } catch (err) { rules = 0; }
        const cssAfterPremium = performance.getEntriesByType("resource").filter((entry) => entry.name.includes("stage4b2-homepage-discovery.css") && entry.responseEnd >= state.premiumAt);
        if (cssAfterPremium.length) state.lastLoadAt = Math.max(state.lastLoadAt, cssAfterPremium[cssAfterPremium.length - 1].responseEnd);
        const quiet = state.premiumAt > 0 && rules > 0 && state.lastLoadAt >= state.premiumAt && state.lastLoadAt >= state.lastMoveAt;
        const signature = quiet ? [state.lastLoadAt, state.lastMoveAt, rules].join(":") : "";
        if (!quiet || signature !== mark) {
          frames = 0;
          mark = signature;
          requestAnimationFrame(tick);
          return;
        }
        frames += 1;
        if (frames < 2) {
          requestAnimationFrame(tick);
          return;
        }
        resolve({
          tokens: tokenProbe(),
          featured: familyMetrics("featured"),
          carousel: familyMetrics("carousel")
        });
      };
      requestAnimationFrame(tick);
    });
  `);
  return page.evaluate(reader);
}

test.describe("homepage stock states on shelves", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await H.clearShopStorage(page);
  });

  /* Rewritten for the redesign: shelves hide the cart control for sold-out books (kt-shelf.js),
     keep it for low-stock books, and mark low-stock covers with is-stock-low (shop.js applyCoverStockState). */
  test("stock states stay silent / low / unavailable (disabled) on homepage shelves", async ({ page }) => {
    await mockHomepageBooks(page, catalog);
    await page.setViewportSize({ width: 1366, height: 1100 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator('#shelfNew [data-shelf-cart="91001"]').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-shelf-cart="91001"]').first()).toBeEnabled();
    await expect(page.locator('[data-shelf-cart="91002"]').first()).toBeEnabled();
    /* Sold-out cards keep a disabled cart control labelled as sold out (kt-shelf.js). */
    await expect(page.locator('[data-shelf-cart="91003"]').first()).toBeDisabled();
    await expect(page.locator('[data-shelf-cart="91003"]').first()).toHaveAttribute("aria-label", "تۈگەپ كەتتى");
    await expect(page.locator(".is-stock-low").first()).toBeAttached();
    await expect(page.locator(".is-stock-out").first()).toBeAttached();
    await expect(page.locator(".kt-shelf-stock--low").first()).toContainText("ئاز قالدى");
    await expect(page.locator(".kt-shelf-stock--out").first()).toContainText("تۈگەپ كەتتى");
  });
});
