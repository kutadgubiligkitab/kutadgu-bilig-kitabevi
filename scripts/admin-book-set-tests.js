"use strict";

// The rules of the multi-volume book screen, and its wiring. The database side is tested by
// scripts/stage158-isolated-run.sh and the screen itself by tests/e2e/admin-new-sets.spec.js.

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Core = require("../admin-new-sets-core.js");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log("  ok " + name);
}

const categoryOf = (source) => ({ "history.html": "تارىخ", "universal.html": "ئۇنىۋېرسال" })[source] || source;

function newVolume(extra) {
  return Object.assign({ bookId: null, attached: false, over: {}, customTitle: "", titleTemplate: "", labelTemplate: "",
    fixedTitle: "", fixedLabel: "", price: "100", pages: "", stock: "2", isbn: "",
    cover: { url: "https://www.kutadgubilik.com/__r2/book-covers/a.webp", sha: "a".repeat(64), dhash: "", changed: true },
    gallery: [], galleryChanged: false, original: null }, extra || {});
}
function newSet() {
  const shared = Object.assign(Core.emptyShared(), { title: "ئويغانغان زېمىن", authors: ["ئابدۇرېھىم ئۆتكۈر", ""], source: "history.html" });
  return { groupId: null, revision: null, original: null, visible: true, shared, volumes: [newVolume(), newVolume(), newVolume({ price: "300,5" })] };
}

// a saved set as the screen holds it after opening
function savedSet() {
  const books = [1, 2, 3].map((n) => ({ id: 100 + n, title: "ئويغانغان زېمىن " + n + ". قىسىم", author: "ئاپتور", price: 100 * n, stock: 4, pages: 200,
    isbn: "", source: "history.html", publisher: n === 2 ? "باشقا نەشرىيات" : "تەكلىماكان", publish_year: 2020, description: "رومان" }));
  const values = books.map((b) => Core.bookValues(b, []));
  const split = Core.splitShared(values, "ئويغانغان زېمىن");
  const volumes = books.map((b, i) => newVolume({ bookId: b.id, over: split.overs[i],
    titleTemplate: Core.titleTemplate(b.title, "ئويغانغان زېمىن", i + 1), labelTemplate: Core.labelTemplate((i + 1) + "-قىسىم", i + 1),
    price: String(b.price), stock: "4", pages: "200", cover: { url: "x", changed: false },
    original: { title: b.title, price: b.price, stock: b.stock, pages: b.pages, isbn: "", values: values[i] } }));
  return { groupId: 7, revision: 3, visible: true, shared: split.shared, volumes,
    original: { isPublic: true, memberIds: [101, 102, 103], labels: ["1-قىسىم", "2-قىسىم", "3-قىسىم"],
      group: { title: "ئويغانغان زېمىن", author: "ئاپتور", source: "history.html", description: "رومان" } } };
}

test("volume titles follow the set title, the number and the style the set already has", () => {
  assert.strictEqual(Core.volumeTitle(newVolume(), "ئويغانغان زېمىن", 2), "ئويغانغان زېمىن 2. قىسىم");
  assert.strictEqual(Core.volumeLabel(newVolume(), 3), "3-قىسىم");
  assert.strictEqual(Core.titleTemplate("ئىز 1. قىسىم", "ئىز", 1), "{t} {n}. قىسىم");
  assert.strictEqual(Core.titleTemplate("ئىز 2-قىسىم", "ئىز", 2), "{t} {n}-قىسىم");
  assert.strictEqual(Core.titleTemplate("ئىز 3.كىتاب", "ئىز", 3), "{t} {n}.كىتاب");
  assert.strictEqual(Core.titleTemplate("باشقىچە نام", "ئىز", 1), "");
  assert.strictEqual(Core.titleTemplate("ئىز 2. قىسىم", "ئىز", 1), "", "a title with another number is left alone");
  assert.strictEqual(Core.setTemplate([{ titleTemplate: "{t} {n}-قىسىم" }, { titleTemplate: "" }]), "{t} {n}-قىسىم");
  assert.strictEqual(Core.volumeTitle({ customTitle: " ئۆز نامى " }, "ئىز", 1), "ئۆز نامى");
});

test("a new set sends every volume complete, with no set price anywhere", () => {
  const payload = Core.buildPayload(newSet(), categoryOf);
  assert.strictEqual(payload.volumes.length, 3);
  assert.deepStrictEqual(payload.volumes.map((v) => v.fields.title), [1, 2, 3].map((n) => "ئويغانغان زېمىن " + n + ". قىسىم"));
  assert.deepStrictEqual(payload.volumes.map((v) => v.fields.price), [100, 100, 300.5]);
  assert.deepStrictEqual(payload.volumes[0].credits.authors, ["ئابدۇرېھىم ئۆتكۈر"]);
  assert.strictEqual(payload.volumes[2].fields.category, "تارىخ");
  assert.strictEqual(payload.group.category, "تارىخ");
  assert.ok(!JSON.stringify(payload).includes("set_price"));
  assert.strictEqual(Core.totalPrice(newSet().volumes), 500.5);
});

test("a volume of its own value keeps it", () => {
  const state = newSet();
  state.shared.publisher = "تەكلىماكان";
  state.volumes[1].over.publisher = "باشقا";
  const payload = Core.buildPayload(state, categoryOf);
  assert.deepStrictEqual(payload.volumes.map((v) => v.credits.publisher), ["تەكلىماكان", "باشقا", "تەكلىماكان"]);
});

test("opening a saved set and pressing save without a change sends nothing", () => {
  assert.strictEqual(Core.buildPayload(savedSet(), categoryOf), null);
});

test("editing a shared field writes only that field, and leaves volumes that differ alone", () => {
  const state = savedSet();
  assert.deepStrictEqual(state.volumes.map((v) => v.over.publisher), [undefined, "باشقا نەشرىيات", undefined]);
  state.shared.publisher = "يېڭى نەشرىيات";
  const payload = Core.buildPayload(state, categoryOf);
  assert.strictEqual(payload.expected_revision, 3);
  assert.deepStrictEqual(payload.group, {});
  assert.strictEqual(payload.visible, undefined);
  assert.deepStrictEqual(payload.volumes.map((v) => v.credits), [{ publisher: "يېڭى نەشرىيات" }, undefined, { publisher: "يېڭى نەشرىيات" }]);
  payload.volumes.forEach((v) => assert.deepStrictEqual(v.fields, {}, "no price, stock or title is rewritten"));
});

test("adding a volume to a saved set sends the new book in full and nothing for the old ones", () => {
  const state = savedSet();
  state.volumes.push(newVolume({ titleTemplate: Core.setTemplate(state.volumes), price: "400", stock: "0" }));
  const payload = Core.buildPayload(state, categoryOf);
  assert.strictEqual(payload.volumes.length, 4);
  payload.volumes.slice(0, 3).forEach((v) => {
    assert.deepStrictEqual(v.fields, {});
    assert.strictEqual(v.credits, undefined);
  });
  const added = payload.volumes[3];
  assert.strictEqual(added.book_id, undefined);
  assert.strictEqual(added.label, "4-قىسىم");
  assert.strictEqual(added.fields.title, "ئويغانغان زېمىن 4. قىسىم");
  assert.strictEqual(added.fields.stock, 0);
  assert.deepStrictEqual(added.credits.authors, ["ئاپتور"]);
});

test("problems are named in Uyghur before anything is uploaded", () => {
  assert.strictEqual(Core.problem(newSet()), "");
  const one = newSet(); one.volumes.length = 1;
  assert.ok(Core.problem(one).includes("2 قىسىم"));
  const cover = newSet(); cover.volumes[1].cover = null;
  assert.ok(Core.problem(cover).startsWith("2-قىسىم: "));
  const price = newSet(); price.volumes[2].price = "";
  assert.ok(Core.problem(price).startsWith("3-قىسىم: "));
  const title = newSet(); title.shared.title = " ";
  assert.ok(Core.problem(title));
});

test("only an answer from the database counts as a refused save", () => {
  assert.strictEqual(Core.refused({ code: "23505", message: "volume_cover_already_used" }), true);
  assert.strictEqual(Core.refused({ message: "TypeError: Load failed", code: "" }), false);
  assert.ok(Core.saveError({ code: "23505", message: "volume_cover_already_used", details: "position=2" }).startsWith("2-قىسىم: "));
});

test("the admin page loads the screen and the database file keeps to its rules", () => {
  const html = read("admin-new.html");
  assert.ok(/admin-new-sets-core\.js\?v=\d+[\s\S]*admin-new-sets\.js\?v=\d+/.test(html), "the rules load before the screen");
  const ui = read("admin-new-sets.js");
  assert.ok(ui.includes("بۇ كىتاب قىسىملىق"));
  assert.ok(ui.includes('rpc("admin_save_book_set",{p_request_id:form.requestId'));
  assert.ok(!/service_role/.test(ui));
  const sql = read("STAGE158_ADMIN_BOOK_SET.sql");
  assert.ok(!/\b(DROP|ALTER|TRUNCATE)\s+TABLE\b/i.test(sql), "no table is changed");
  assert.ok(!/DELETE\s+FROM\s+public\.books\b/i.test(sql), "no book is deleted");
  assert.ok(/REVOKE ALL ON FUNCTION public\.admin_save_book_set[^;]*anon/i.test(sql));
  const rollback = read("STAGE158_ADMIN_BOOK_SET_ROLLBACK.sql");
  assert.ok(/DROP FUNCTION IF EXISTS public\.admin_save_book_set/i.test(rollback));
});

console.log("admin book set tests passed: " + passed);
