const fs = require("fs");
const path = require("path");
const { test, expect } = require("./playwright-test");

// The old members-only gift books feature is not offered any more: no tab, shelf, card, button or note for it.
const root = path.join(__dirname, "../..");
const words = /سوۋغا|ھەدىيە|ھەقسىز قەغەز|bookIsGift|bookGiftStatus|gift_book_offers/;

test("no page and no storefront script mentions gift books", () => {
  // admin.js keeps the old save code, which does nothing without the removed checkbox (see admin-new-editor.spec.js)
  const files = fs.readdirSync(root).filter((name) => /\.(html|css|js)$/.test(name) && name !== "admin.js");
  expect(files).toContain("shop.js");
  expect(files).toContain("admin-new.html");
  expect(files.filter((name) => words.test(fs.readFileSync(path.join(root, name), "utf8")))).toEqual([]);
});
