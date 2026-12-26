"use strict";
// The admin's smallest app build (admin-min-version.js, table app_min_version).
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const Min = require("../admin-min-version.js");

assert.strictEqual(Min.build("0"), 0);
assert.strictEqual(Min.build(" 31 "), 31);
for (const bad of ["", "-1", "3.5", "1.2.0", "abc", "1000001", null]) assert.strictEqual(Min.build(bad), null, String(bad));

const html = read("admin-new.html");
for (const piece of ["ئەڭ تۆۋەن نەشرى (iPhone)", "ئەڭ تۆۋەن نەشرى (Android)", 'id="minVersionSave"', 'id="minVersionCancel"']) assert.ok(html.includes(piece), piece);
assert.ok(html.indexOf("admin-min-version.js?v=") < html.indexOf("admin.js?v="), "loaded before admin.js binds it");

const sql = read("STAGE191_APP_MIN_VERSION.sql");
assert.ok(/enable row level security/.test(sql));
assert.ok(/as restrictive for update[\s\S]*aal2/.test(sql), "the second sign-in step is required");
assert.ok(/revoke all on public\.app_min_version from public, anon, authenticated/.test(sql));
assert.ok(!/grant (insert|delete)/i.test(sql));

console.log("admin minimum version tests passed");
