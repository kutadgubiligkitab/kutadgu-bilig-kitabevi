// node scripts/admin-authors-tests.mjs — which author names are suggested as two spellings of one person.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { suspected, alike } = createRequire(import.meta.url)("../admin-authors-core.js");

assert.ok(alike("زوردۇن سابىر", "زۇردۇن سابىر"), "one vowel apart");
assert.ok(alike("ئابدۇرېھىم  ئۆتكۈر", "ئابدۇرېھىم ئۆتكۈر"), "a double space");
assert.ok(alike("ئەختەم ئۆمەر", "ئۆمەر ئەختەم"), "the two names swapped");
assert.ok(alike("ئا. ئۆتكۈر", "ئابدۇرېھىم ئۆتكۈر"), "a shortened first name");
assert.ok(alike("چىڭغىز ئايتماتوۋ", "چىڭغىز ئايتماتوۋ (قىرغىزىستان)"), "with and without the country");
assert.ok(alike("ئابلەت جۈمە", "ئابلەت جۈمە تۇپراق"), "a pen name added");
assert.ok(alike("دوكتور ئابدۇرراھمان رەئفەت باشا", "ئابدۇراھمان رەئفەت پاشا"), "a title in front");
assert.ok(!alike("مەھمۇد (تۈركىيە)", "مەھمۇد سىددىق"), "one name is not enough");
assert.ok(!alike("ئەخمەت ئىمىن", "مەمتىمىن ھوشۇر"), "different people");
assert.ok(!alike("ئەلى", "ئەزى"), "very short names are left alone");
assert.ok(!alike("ئابدۇللا تالىپ", "ئابدۇللا سادىق"), "same first name only");

const groups = suspected([
  { id: 1, name: "زۇردۇن سابىر", books: 1 }, { id: 2, name: "زوردۇن سابىر", books: 9 },
  { id: 3, name: "مەمتىمىن ھوشۇر", books: 3 }, { id: 4, name: "", books: 0 },
]);
assert.deepEqual(groups.map((g) => g.map((a) => a.id)), [[2, 1]]);
console.log("admin-authors: PASS");
