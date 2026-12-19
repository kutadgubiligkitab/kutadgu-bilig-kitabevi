/* Unit checks for kt-related.js: slot counts per width and the fill order of the book-page related shelf. */
const assert = require("node:assert/strict");
const { slotCount, select } = require("../kt-related.js");

// Same breakpoints as the homepage shelves (kt-home.css).
assert.equal(slotCount(360), 7);
assert.equal(slotCount(768), 7);
assert.equal(slotCount(800), 6);
assert.equal(slotCount(1099), 6);
assert.equal(slotCount(1100), 4);
assert.equal(slotCount(1279), 4);
assert.equal(slotCount(1280), 5);
assert.equal(slotCount(1679), 5);
assert.equal(slotCount(1680), 6);
assert.equal(slotCount(1920), 6);

const visible = () => true;
const inStock = (item) => item.id !== "907";
const book = { id: "901", category: "A", author: "X", publisher: "P" };
const pool = [
  { id: "901", category: "A", author: "X" },          // the current book
  { id: "902", category: "A", author: "Y" },          // same category -> tier 0
  { id: "903", category: "B", author: "X" },          // same author -> tier 1
  { id: "904", category: "C", publisher: "P" },       // same publisher -> tier 2
  { id: "905", category: "D" },                       // other in-stock -> tier 3
  { id: "902", category: "A", author: "Y" },          // duplicate row
  { id: "907", category: "E", author: "X" },          // out of stock, not same category -> excluded
  { id: "906", category: "A", author: "Z" }           // same category, after 902
];
const ids = select(book, pool, 10, visible, inStock).map((item) => item.id);
assert.deepEqual(ids, ["902", "906", "903", "904", "905"]);
assert.equal(new Set(ids).size, ids.length, "no duplicates");
assert.ok(!ids.includes("901"), "never the current book");

// Limit is respected and a single match in a later tier is still returned.
assert.deepEqual(select(book, pool, 2, visible, inStock).map((item) => item.id), ["902", "906"]);
assert.deepEqual(select(book, [{ id: "904", publisher: "P" }], 5, visible, inStock).map((item) => item.id), ["904"]);

// Storefront-hidden books are skipped in every tier.
assert.deepEqual(select(book, pool, 10, (item) => item.id !== "903", inStock).map((item) => item.id), ["902", "906", "904", "905"]);

console.log("PASS related-books selection and slot counts");
