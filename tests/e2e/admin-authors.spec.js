const { test, expect } = require("./playwright-test");
const { installAdmin } = require("./admin-reading-mock");

const AUTHORS = [
  { id: "a1", name: "زوردۇن سابىر", bio: "", photo: null, books: 9, merged: [] },
  { id: "a2", name: "زۇردۇن سابىر", bio: "", photo: null, books: 1, merged: [] },
  { id: "a3", name: "مەمتىمىن ھوشۇر", bio: "كونا تەرجىمىھال", photo: "authors/abcdefgh.jpg", books: 3, merged: [{ id: "a4", name: "م. ھوشۇر" }] }
];
const called = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c.name === n).map((c) => c.args), name);
const open = async (page) => {
  await installAdmin(page, { answers: { reading_admin_authors: AUTHORS, reading_admin_author_merge: { merged: 1 }, reading_admin_author_save: { result: "ok" }, reading_admin_author_unmerge: { result: "ok" } } });
  await page.goto("/admin-new.html#authors", { waitUntil: "domcontentloaded" });
};
const dialog = (page) => page.locator("#knDialog");

test.describe("new admin: authors", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("look-alike names are only suggested; merging needs ticks and a confirmation", async ({ page }) => {
    await open(page);
    const host = page.locator("#knAuthorsHost");
    await expect(host.locator("[data-au-list] [data-author]")).toHaveCount(3);
    await host.locator("[data-au-fold] summary").click();
    const card = host.locator("[data-au-groups] [data-au-merge-card]");
    await expect(card).toHaveCount(1);
    await expect(card.locator("[data-au-include]:checked")).toHaveCount(0);
    await card.getByRole("button", { name: "بىرلەشتۈرۈش", exact: true }).click();
    await expect(host.locator("[data-au-status]")).toContainText("تاللاڭ");
    await card.locator("[data-au-include]").nth(1).check();
    await card.getByRole("button", { name: "بىرلەشتۈرۈش", exact: true }).click();
    await dialog(page).getByRole("button", { name: "بىكار قىلىش" }).click();
    expect(await called(page, "reading_admin_author_merge")).toEqual([]);
    await card.getByRole("button", { name: "بىرلەشتۈرۈش", exact: true }).click();
    await dialog(page).getByRole("button", { name: "بىرلەشتۈرۈش", exact: true }).click();
    await expect.poll(() => called(page, "reading_admin_author_merge")).toEqual([{ p_keep: "a1", p_others: ["a2"] }]);
  });

  test("picking names by hand has its own «بىكار قىلىش»", async ({ page }) => {
    await open(page);
    const host = page.locator("#knAuthorsHost");
    await host.locator('[data-author="a1"] [data-au-pick]').check();
    await host.locator('[data-author="a3"] [data-au-pick]').check();
    const card = host.locator("[data-au-merge] [data-au-merge-card]");
    await expect(card.locator("[data-au-include]:checked")).toHaveCount(2);
    await card.getByRole("button", { name: "بىكار قىلىش" }).click();
    await expect(card).toHaveCount(0);
    await expect(host.locator("[data-au-pick]:checked")).toHaveCount(0);
    expect(await called(page, "reading_admin_author_merge")).toEqual([]);
  });

  test("biography and photo: cancel saves nothing, save sends what was typed", async ({ page }) => {
    await open(page);
    const row = page.locator('#knAuthorsHost [data-author="a3"]');
    await row.locator('[data-au="edit"]').click();
    await row.locator('textarea[name="bio"]').fill("يېڭى تەرجىمىھال");
    await row.getByRole("button", { name: "بىكار قىلىش" }).click();
    await expect(row.locator("textarea")).toHaveCount(0);
    expect(await called(page, "reading_admin_author_save")).toEqual([]);
    await row.locator('[data-au="edit"]').click();
    await expect(row.locator("textarea")).toHaveValue("كونا تەرجىمىھال");
    await row.locator('[data-au="remove-photo"]').click();
    await row.locator('textarea[name="bio"]').fill("يېڭى تەرجىمىھال");
    await row.getByRole("button", { name: "ساقلاش" }).click();
    await expect.poll(() => called(page, "reading_admin_author_save")).toEqual([{ p_author_id: "a3", p_bio: "يېڭى تەرجىمىھال", p_photo_path: "" }]);
  });

  test("a chosen photo is made small and uploaded only on save", async ({ page }) => {
    await open(page);
    const row = page.locator('#knAuthorsHost [data-author="a1"]');
    await row.locator('[data-au="edit"]').click();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await row.locator("[data-au-file]").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
    expect(await called(page, "reading_admin_author_save")).toEqual([]);
    await row.getByRole("button", { name: "ساقلاش" }).click();
    await expect.poll(async () => (await called(page, "reading_admin_author_save")).length).toBe(1);
    expect((await called(page, "reading_admin_author_save"))[0].p_photo_path).toMatch(/^authors\/[0-9a-f-]{36}\.jpg$/);
  });

  test("a merged spelling can be taken apart again", async ({ page }) => {
    await open(page);
    const row = page.locator('#knAuthorsHost [data-author="a3"]');
    await row.locator('[data-au="edit"]').click();
    await row.locator('[data-au="unmerge"]').click();
    await dialog(page).getByRole("button", { name: "ئايرىۋېتىش" }).click();
    await expect.poll(() => called(page, "reading_admin_author_unmerge")).toEqual([{ p_id: "a4" }]);
  });
});
