const assert = require("assert");
const C = require("../kutadgu-barcode-core.js");
let failed = 0;
const pending = [];
function test(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === "function") pending.push(r.then(() => console.log("ok - " + name), (e) => { failed++; console.log("not ok - " + name); console.log(e.stack); }));
    else console.log("ok - " + name);
  } catch (e) { failed++; console.log("not ok - " + name); console.log(e.stack); }
}

test("check digits", () => {
  assert.ok(C.ean13Ok("9787563121069"));
  assert.ok(!C.ean13Ok("9787563121068"));
  assert.ok(C.isbn10Ok("7563121064"));
});
test("ISBN-10 and ISBN-13 convert both ways", () => {
  assert.strictEqual(C.isbn10to13("7563121064"), "9787563121069");
  assert.strictEqual(C.isbn13to10("9787563121069"), "7563121064");
  assert.strictEqual(C.isbn13to10("9791234567896"), "");
  assert.deepStrictEqual(C.lookupForms("9787563121069"), ["9787563121069", "7563121064"]);
  assert.deepStrictEqual(C.lookupForms("9791234567896"), ["9791234567896"]);
});
test("only a valid 978/979 EAN-13 is an ISBN", () => {
  assert.strictEqual(C.classify("9787563121069").kind, "isbn");
  assert.strictEqual(C.classify("9787563121068").kind, "bad");
  assert.strictEqual(C.classify("9771234567003").kind, "issn");
  assert.strictEqual(C.classify("12345").kind, "addon");
  assert.strictEqual(C.classify("50").kind, "addon");
  assert.strictEqual(C.classify("4006381333931").kind, "other");
  assert.strictEqual(C.classify("ABC").kind, "other");
  assert.strictEqual(C.classify("9787563121069").isbn13, "9787563121069");
});
test("three identical reads in a row are needed", () => {
  const c = C.createConsensus();
  assert.strictEqual(c.push("9787563121069", 0), "");
  assert.strictEqual(c.push("9787563121069", 100), "");
  assert.strictEqual(c.push("9787563121069", 200), "9787563121069");
});
test("a different number starts the count again", () => {
  const c = C.createConsensus();
  c.push("9787563121069", 0); c.push("9787563121069", 100);
  assert.strictEqual(c.push("9787546906034", 200), "");
  assert.strictEqual(c.push("9787563121069", 300), "");
  assert.strictEqual(c.push("9787563121069", 400), "");
  assert.strictEqual(c.push("9787563121069", 500), "9787563121069");
});
test("a long silence starts the count again; empty frames neither count nor reset", () => {
  const c = C.createConsensus();
  c.push("9787563121069", 0); c.push("", 100); c.push("9787563121069", 200);
  assert.strictEqual(c.streak(), 2);
  assert.strictEqual(c.push("9787563121069", 3000), "");
  assert.strictEqual(c.streak(), 1);
});
test("the crop follows the scan box on a cover-fitted video", () => {
  const box = { l: 0.1, t: 0.34, r: 0.9, b: 0.66 };
  // landscape video on a portrait screen: only the middle of the frame is visible
  const r = C.cropForBox(1280, 720, 390, 800, box);
  const scale = 800 / 720;
  assert.ok(Math.abs(r.h - Math.round(0.32 * 800 / scale)) <= 2);
  assert.ok(r.x > 0 && r.x + r.w < 1280, "inside the visible middle");
  // same aspect: plain fractions
  const s = C.cropForBox(800, 600, 400, 300, box);
  assert.deepStrictEqual([s.x, s.y, s.w, s.h], [80, 204, 640, 192]);
});
test("lookup searches both forms and merges without repeats", async () => {
  const L = require("../kutadgu-scan-lookup.js");
  const asked = [];
  const items = await L.lookup("9787563121069", async (q) => {
    asked.push(q.search);
    return { items: q.search === "7563121064" ? [{ kind: "book", id: 5 }, { kind: "group", group_id: 9 }] : [{ kind: "book", id: 5 }] };
  });
  assert.deepStrictEqual(asked, ["9787563121069", "7563121064"]);
  assert.strictEqual(items.length, 2);
});
test("the camera is allowed only by the scan page and the new admin page", () => {
  const H = require("../cloudflare/security-headers.js");
  assert.match(H.securityHeaders({}, "/scan.html")["Permissions-Policy"], /^camera=\(self\)/);
  assert.match(H.securityHeaders({}, "/admin-new.html")["Permissions-Policy"], /^camera=\(self\)/);
  ["/admin.html", "/books.html", "/index.html", "/cart.html", "", undefined].forEach((p) => assert.match(H.securityHeaders({}, p)["Permissions-Policy"], /^camera=\(\), /));
  assert.strictEqual(H.securityHeaders({}, "/scan.html")["X-Frame-Options"], "DENY");
});
Promise.all(pending).then(() => {
  if (failed) { console.log(failed + " barcode core test(s) failed"); process.exit(1); }
  console.log("barcode core tests passed");
});
