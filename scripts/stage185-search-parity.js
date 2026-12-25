"use strict";
// Compares kutadgu-search-rank.js with the SQL functions on one set of strings. Called by stage185-search-run.sh,
// which passes the psql command of its throwaway database as arguments.
const { spawnSync } = require("child_process");
const Rank = require("../kutadgu-search-rank.js");

const [psql, ...args] = process.argv.slice(2);
const words = ["ئانا", "يۇرت", "انا", "يورت", "ئېلى", "ەلى", "ئىلى", "تارىخىي", "تاريخي", "رەشىدىي", "رەشدىي", "قۇتادغۇبىلىك", "قۇتادغۇبلىك",
  "قۇتادغۇ", "بىلىك", "أنا", "ﺋﺎﻧﺎ", "كىتاب", "ڭىتاب", "كتابخانا", "ھەسەن", "هەسەن", "مەدرىسە", "مەدرىسة", "مۇئمىن", "مۇمىن", "١٢٣", "۱۲۳",
  "سەنئەت-ئەدەبىيات", "نېمە؟", "يۇ\u200bرت", "Kitab", "ISBN 978-7", "ئە", "ي", "  ", "%_", "زوردۇن", "سابىر", "سابىز", "ئۆتكۈر", "ئوتكور", "ھېكايلىرى", "ھېكايىلىرى"];
const texts = [];
for (let i = 0; i < words.length; i++) texts.push(words[i], words[i] + " " + words[(i + 7) % words.length]);
const pairs = [];
texts.forEach((a, i) => { for (let j = 0; j < words.length; j += 1) pairs.push([a, words[j]]); pairs.push([a, texts[(i + 3) % texts.length]]); });

const q = (s) => "E'" + Array.from(s).map((c) => "\\U" + c.codePointAt(0).toString(16).padStart(8, "0")).join("") + "'";
const sql = "SELECT json_agg(json_build_array(private.kutadgu_search_key(a), private.kutadgu_search_match(a, b), private.kutadgu_search_near(a, b)) ORDER BY n) FROM (VALUES\n"
  + pairs.map(([a, b], n) => `(${n},${q(a)},${q(b)})`).join(",\n") + ") v(n, a, b);\n";
const run = spawnSync(psql, args, { input: sql, encoding: "utf8", maxBuffer: 1 << 26 });
if (run.status !== 0) { console.error(run.stderr); process.exit(1); }
const rows = JSON.parse(run.stdout);
const bad = [];
pairs.forEach(([a, b], n) => {
  const got = [Rank.searchKey(a), Rank.variantMatch(a, b), Rank.nearMatch(a, b)];
  if (JSON.stringify(got) !== JSON.stringify(rows[n])) bad.push(`«${a}» / «${b}»: js ${JSON.stringify(got)} sql ${JSON.stringify(rows[n])}`);
});
if (bad.length) { console.error(bad.slice(0, 20).join("\n")); console.error(`FAIL ${bad.length} of ${pairs.length} differ`); process.exit(1); }
console.log(`PASS website rules agree with the database on ${pairs.length} pairs`);
