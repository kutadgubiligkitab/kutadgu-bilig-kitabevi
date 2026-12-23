const { test, expect } = require("./playwright-test");
const H = require("./helpers");

const TITLE = "ئىخچام بەت سىناق كىتابى";

const BOOK = {
  id: 91001,
  title: TITLE,
  author: "ھاجى مىرزاھىد كېرىمى، ساۋۇت داۋۇت",
  translator: "ئابدۇرەھىم ئۆتكۈر",
  publisher: "شىنجاڭ خەلق نەشرىياتى",
  isbn: "9787537244503",
  pages: 462,
  price: 435.4,
  source: "romanlar.html",
  category: "رومانلار",
  image_url: "/kutadgu-logo.png",
  gallery_images: ["/hero-brand-logo.png"],
  is_active: true,
  stock: 5,
  stock_status: "in_stock",
  created_at: "2026-08-01T00:00:00Z"
};

const person = (role, position, id, name) => ({ role, position, identity_id: id, catalog_identities: { id, display_name: name } });
const CREDITS = [
  person("author", 1, "11111111-1111-4111-8111-111111111111", "ھاجى مىرزاھىد كېرىمى"),
  person("translator", 1, "22222222-2222-4222-8222-222222222222", "ئابدۇرەھىم ئۆتكۈر"),
  person("translator", 2, "33333333-3333-4333-8333-333333333333", "مۇھەممەت تۇرسۇن ئابدۇرېھىم"),
  person("publisher", 1, "44444444-4444-4444-8444-444444444444", "شىنجاڭ خەلق نەشرىياتى")
];

/* One entry per info row: whether it holds names, and where it sits. */
function infoRows(page) {
  return page.evaluate(() => {
    const list = document.querySelector(".book-meta");
    const inner = list.clientWidth - parseFloat(getComputedStyle(list).paddingLeft) - parseFloat(getComputedStyle(list).paddingRight);
    return [...list.children].map((row) => {
      const box = row.getBoundingClientRect();
      const pills = [...row.querySelectorAll(".book-credit-person")].map((person) => {
        const name = person.querySelector(".book-credit-name").getBoundingClientRect();
        const all = person.querySelector(".book-credit-all");
        if (!all) return null;
        const pill = all.getBoundingClientRect();
        return { beside: pill.right <= name.left + 1 && pill.top < name.bottom && pill.bottom > name.top, under: pill.top >= name.bottom - 1 };
      }).filter(Boolean);
      return { people: !!row.querySelector(".book-credit-name"), left: box.left, right: box.right, top: box.top, full: box.width >= inner - 1, pills };
    });
  });
}

async function serve(page, book, credits = CREDITS) {
  const json = (route, body) => route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "content-range": "0-0/1", "access-control-allow-origin": "*", "access-control-expose-headers": "content-range" },
    body: JSON.stringify(body)
  });
  await page.route("**/rest/v1/books**", (route) => json(route, [book]));
  await page.route("**/rest/v1/book_credits**", (route) => json(route, credits));
}

async function openBook(page, width) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/book/91001", { waitUntil: "domcontentloaded" });
  await H.waitForDetailTitle(page, TITLE);
  await page.locator(".kt-interior-thumb").first().waitFor({ state: "attached" });
  await page.locator(".book-meta-row").first().waitFor({ state: "visible" });
}

test.describe("compact book page", () => {
  test.beforeEach(async ({ page }) => {
    await H.installReadSafeNetwork(page);
    await H.stubNumericBookDocuments(page, ["91001"]);
    await serve(page, BOOK);
  });

  for (const width of [320, 390]) {
    test(`label and value share a row, nothing on the cover, no overflow at ${width}px`, async ({ page }) => {
      await openBook(page, width);
      await expect(page.locator("#ktCoverPeek")).toHaveCount(0);
      const geo = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".book-meta-row")]
          .filter((row) => row.getClientRects().length)
          .map((row) => {
            const label = row.firstElementChild.getBoundingClientRect();
            const value = row.querySelector(".book-meta-value").getBoundingClientRect();
            /* right-to-left: the label sits to the right of the value, on the same line */
            return { beside: label.left >= value.right - 1, sameLine: value.top < label.bottom };
          });
        return { rows, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      expect(geo.rows.length).toBeGreaterThan(2);
      expect(geo.rows.filter((row) => !row.beside || !row.sameLine)).toEqual([]);
      expect(geo.overflow).toBeLessThanOrEqual(0);
    });
  }

  for (const width of [768, 1024, 1440]) {
    test(`names on the right, particulars on the left at ${width}px`, async ({ page }) => {
      await openBook(page, width);
      await expect(page.locator(".book-meta .book-credit-all")).toHaveCount(4);
      const rows = await infoRows(page);
      const people = rows.filter((row) => row.people);
      const others = rows.filter((row) => !row.people);
      expect(people.length).toBe(3);
      expect(others.length).toBeGreaterThan(1);
      expect(Math.min(...people.map((row) => row.left))).toBeGreaterThanOrEqual(Math.max(...others.map((row) => row.right)) - 1);
      expect(Math.abs(people[0].top - others[0].top)).toBeLessThanOrEqual(1);
      /* every «بارلىق كىتابلىرى» pill is beside its name or wrapped under it, never on top of it */
      const pills = people.flatMap((row) => row.pills);
      expect(pills.length).toBe(4);
      expect(pills.filter((pill) => !pill.beside && !pill.under)).toEqual([]);
      expect(pills.some((pill) => pill.beside)).toBe(true);
    });
  }

  test("phones keep one column", async ({ page }) => {
    await openBook(page, 390);
    const rows = await infoRows(page);
    expect(rows.filter((row) => !row.full)).toEqual([]);
  });

  for (const [name, fields] of [
    ["no names", { author: "", translator: "", publisher: "" }],
    ["names only", { isbn: "", pages: null, category: "", source: "" }]
  ]) {
    test(`a book with ${name} uses the full width`, async ({ page }) => {
      await serve(page, Object.assign({}, BOOK, fields), name === "no names" ? [] : CREDITS);
      await openBook(page, 1440);
      const rows = await infoRows(page);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((row) => !row.full)).toEqual([]);
    });
  }

  test("the sample pages still open the viewer from a thumbnail", async ({ page }) => {
    await openBook(page, 390);
    await page.locator(".kt-interior-thumb").last().click();
    await expect(page.locator(".kt-interior-thumb").last()).toHaveClass(/is-active/);
  });
});
