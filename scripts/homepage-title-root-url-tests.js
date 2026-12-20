#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log("PASS", name);
  } catch (err) {
    failed++;
    console.error("FAIL", name, err.message);
  }
}

const HOME_TITLE = "قۇتادغۇبىلىك كىتابخانىسى";

test("homepage <title> is exactly the store name", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const match = html.match(/<title>([^<]*)<\/title>/);
  assert.ok(match, "missing title tag");
  assert.strictEqual(match[1], HOME_TITLE);
  assert.doesNotMatch(html, /<title>[^<]*—/);
});

test("homepage canonical and og:url are custom-domain root, not index.html", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.kutadgubilik\.com\/">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/www\.kutadgubilik\.com\/">/);
  assert.doesNotMatch(html, /kutadgubilik\.com\/index\.html/);
  assert.doesNotMatch(html, /kutadgubilig\.com/);
  assert.doesNotMatch(html, /rel="canonical" href="https:\/\/kutadgu-bilig-kitab\.vercel\.app\/"/);
});

test("homepage Google snippet description and logo alts are cleaned", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const snippet = "قۇتادغۇبىلىك كىتابخانىسى — ئۇيغۇرچە كىتابلار، ئەدەبىيات، تارىخ، دىن، تەربىيە ۋە پەن-مائارىپقا دائىر نادىر ئەسەرلەرنى بىر يەردىن تېپىش ۋە زاكاز قىلىشقا بولىدىغان ئىشەنچلىك كىتابخانا.";
  const occurrences = html.split(snippet).length - 1;
  assert.strictEqual(occurrences, 3);
  assert.match(html, new RegExp(`<meta name="description" content="${snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
  assert.match(html, new RegExp(`<meta property="og:description" content="${snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
  assert.match(html, new RegExp(`<meta name="twitter:description" content="${snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
  assert.match(html, /<meta property="og:image:alt" content="قۇتادغۇبىلىك كىتابخانىسى">/);
  // Redesigned header: the logo image is decorative (alt=""); the brand link carries the accessible name.
  assert.match(html, /<img class="kt-logo" src="\/kutadgu-logo-128\.png" alt="" width="44" height="44"/);
  assert.match(html, /<a class="kt-brand-link" href="\/" aria-label="قۇتادغۇبىلىك كىتابخانىسى — باش بەت">/);
  assert.match(html, /assets\/store\/shop-interior-main\.webp/);
  assert.doesNotMatch(html, /class="hero-scene-logo"/);
  assert.doesNotMatch(html, /قۇتادغۇبىلىك لوگوسى/);
  assert.doesNotMatch(html, /كىتابخانىسى لوگوسى/);
  assert.match(html, /<meta name="robots" content="index, follow">/);
  assert.match(html, /<meta property="og:title" content="قۇتادغۇبىلىك كىتابخانىسى">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/www\.kutadgubilik\.com\/kutadgu-logo\.png">/);
  assert.match(html, /<meta name="twitter:title" content="قۇتادغۇبىلىك كىتابخانىسى">/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/www\.kutadgubilik\.com\/kutadgu-logo\.png">/);
  const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(jsonLd, "JSON-LD missing");
  const data = JSON.parse(jsonLd[1]);
  assert.ok(Array.isArray(data["@graph"]));
  assert.ok(data["@graph"].some((n) => n["@type"] === "BookStore"));
  assert.ok(data["@graph"].some((n) => n["@type"] === "WebSite"));
  const store = data["@graph"].find((n) => n["@type"] === "BookStore");
  const site = data["@graph"].find((n) => n["@type"] === "WebSite");
  assert.strictEqual(store.name, "قۇتادغۇبىلىك كىتابخانىسى");
  assert.strictEqual(store.url, "https://www.kutadgubilik.com/");
  assert.strictEqual(store.telephone, "+905368999888");
  assert.strictEqual(store.foundingDate, "2013");
  assert.deepStrictEqual(store.openingHours, ["Mo-Sa 08:30-20:00", "Su 10:30-18:00"]);
  assert.ok(store.openingHours.includes("Mo-Sa 08:30-20:00"));
  assert.ok(store.openingHours.includes("Su 10:30-18:00"));
  assert.ok(!store.openingHours.includes("Mo-Su 08:30-20:00"));
  assert.ok(!JSON.stringify(store.openingHours).includes("Mo-Su"));
  assert.strictEqual(store.logo, "https://www.kutadgubilik.com/kutadgu-logo.png");
  assert.ok(Array.isArray(store.image) && store.image.includes("https://www.kutadgubilik.com/assets/store/shop-interior-main.webp"));
  assert.ok(store.image.includes("https://www.kutadgubilik.com/kutadgu-logo.png"));
  assert.strictEqual(store.address["@type"], "PostalAddress");
  assert.strictEqual(store.address.streetAddress, "KEMALPAŞA MAH. 1. TURNA SK. AKPINAR APT. NO: 25/C, KAPI NO: K");
  assert.strictEqual(store.address.addressLocality, "Küçükçekmece");
  assert.strictEqual(store.address.addressRegion, "Istanbul");
  assert.strictEqual(store.address.addressCountry, "TR");
  assert.deepStrictEqual(store.sameAs, ["https://www.instagram.com/kutadgu_bilig_kitabhanisi/"]);
  assert.strictEqual(site.name, "قۇتادغۇبىلىك كىتابخانىسى");
  assert.strictEqual(site.url, "https://www.kutadgubilik.com/");
  assert.strictEqual(site.inLanguage, "ug");
  assert.deepStrictEqual(site.publisher, { "@id": "https://www.kutadgubilik.com/#store" });
  assert.doesNotMatch(html, /postalCode|geoCoordinates|priceRange|aggregateRating/);
  assert.doesNotMatch(html, /kutadgubilig\.com/);
});

test("visible Contact hours match JSON-LD Monday-Saturday and Sunday windows", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const cfg = fs.readFileSync(path.join(root, "supabase-config.js"), "utf8");
  const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(jsonLd, "JSON-LD missing");
  const store = JSON.parse(jsonLd[1])["@graph"].find((n) => n["@type"] === "BookStore");
  assert.deepStrictEqual(store.openingHours, ["Mo-Sa 08:30-20:00", "Su 10:30-18:00"]);
  // The visible hours moved to the About page (the redesigned homepage has no contact block).
  const about = fs.readFileSync(path.join(root, "about.html"), "utf8");
  assert.match(about, /خىزمەت ۋاقتى<\/strong>\s*<small[^>]*>دۈشەنبە–شەنبە 08:30–20:00<br>يەكشەنبە 10:30–18:00<\/small>/);
  assert.doesNotMatch(about, /ھەپتىنىڭ 7 كۈنى تولۇق ئېچىلىدۇ/);
  assert.match(cfg, /hours: "دۈشەنبە–شەنبە\\n08:30–20:00\\nيەكشەنبە\\n10:30–18:00"/);
  assert.doesNotMatch(cfg, /ھەپتىنىڭ 7 كۈنى تولۇق ئېچىلىدۇ/);
  assert.match(html, /supabase-config\.js\?v=22/);
});

test("homepage logo points to /", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /<a class="kt-brand-link" href="\/"/);
  assert.doesNotMatch(html, /href="index\.html"/);
});

test("book detail brand/home links point to / not index.html", () => {
  const html = fs.readFileSync(path.join(root, "book-shell.html"), "utf8");
  assert.match(html, /class="kt-brand-link" href="\/"/);
  // The redesigned book page has no back-link; its breadcrumb points to the catalog instead.
  assert.match(html, /<a id="ktCrumbCategory" href="\/books">/);
  assert.doesNotMatch(html, /href="index\.html/);
});

test("vercel permanently redirects /index.html to / once", () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8"));
  const redirects = vercel.redirects || [];
  const home = redirects.filter((r) => r.source === "/index.html");
  assert.strictEqual(home.length, 1);
  assert.strictEqual(home[0].destination, "/");
  assert.strictEqual(home[0].permanent, true);
  assert.ok(!redirects.some((r) => r.source === "/" && r.destination === "/index.html"));
  assert.ok(!redirects.some((r) => r.source === "/" && r.destination === "/"));
  assert.ok(!vercel.cleanUrls);
  // Legacy category pages redirect to the catalog category (destination changed on purpose).
  assert.ok(redirects.some((r) => r.source === "/universal.html" && r.destination === "/books?category=universal.html" && r.permanent === true));
});

test("shop.js resets homepage title and only sets book titles on detail pages", () => {
  const src = fs.readFileSync(path.join(root, "shop.js"), "utf8");
  assert.match(src, /const HOMEPAGE_DOCUMENT_TITLE="قۇتادغۇبىلىك كىتابخانىسى"/);
  assert.match(src, /function applyHomepageDocumentTitle\(\)/);
  assert.match(src, /if\(isStorefrontHomepage\(\)\)\{\s*applyHomepageDocumentTitle\(\);\s*return;/);
  assert.match(src, /if\(!book\|\|!isBookDetailDocument\(\)\)return;/);
  assert.match(src, /pageshow/);
});

test("mobile home navigation uses / not index.html", () => {
  const src = fs.readFileSync(path.join(root, "mobile.js"), "utf8");
  assert.match(src, /\["باش بەت", "\/"/);
  assert.match(src, /brand\.href = "\/"/);
  assert.doesNotMatch(src, /\["باش بەت", "index\.html"/);
  assert.doesNotMatch(src, /brand\.href = "index\.html"/);
});

test("admin storefront shortcut still uses relative index.html", () => {
  const html = fs.readFileSync(path.join(root, "admin-new.html"), "utf8");
  assert.match(html, /href="index\.html"/);
});

test("robots and sitemap origin strategy unchanged", () => {
  const robots = fs.readFileSync(path.join(root, "robots.txt"), "utf8");
  assert.match(robots, /Sitemap: https:\/\/www\.kutadgubilik\.com\/sitemap\.xml/);
  const sitemap = fs.readFileSync(path.join(root, "kutadgu-sitemap.js"), "utf8");
  assert.match(sitemap, /const SITE_ORIGIN = "https:\/\/www\.kutadgubilik\.com"/);
  assert.doesNotMatch(robots, /kutadgu-bilig-kitab\.vercel\.app/);
  assert.doesNotMatch(robots, /kutadgubilig\.com/);
  assert.doesNotMatch(sitemap, /kutadgubilig\.com/);
});

if (failed) process.exit(1);
console.log("homepage-title-root-url tests passed");
