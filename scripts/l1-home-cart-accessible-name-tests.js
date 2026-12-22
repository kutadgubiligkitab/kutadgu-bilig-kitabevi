#!/usr/bin/env node
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const shop = fs.readFileSync(path.join(root, "shop.js"), "utf8");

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
function sliceBetween(src, startNeedle, endNeedle) {
  const start = src.indexOf(startNeedle);
  const end = src.indexOf(endNeedle, start + 1);
  assert.ok(start >= 0 && end > start, `${startNeedle} .. ${endNeedle}`);
  return src.slice(start, end);
}

const cartSrc = sliceBetween(shop, "function cartButton(book,label=", "function cart(){");
const homeSrc = sliceBetween(shop, "function homeFeatureCard(b){", "let homeFeaturedRequestId=0;");
const carouselSrc = sliceBetween(shop, "function homeCarouselCard(b,i=0){", "async function setupHomeCarousel(){");

test("homepage featured and carousel pass a visible سېۋەتكە cart label", () => {
  assert.match(homeSrc, /cartButton\(b,"سېۋەتكە","add-to-cart home-feature-cart"\)/);
  assert.match(carouselSrc, /cartButton\(b,"سېۋەتكە","home-carousel-cart add-to-cart"\)/);
});

function loadCartButton() {
  return new Function(`
    function escapeHtml(v){
      return String(v??"").replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
    }
    function escapeAttr(v){ return escapeHtml(v); }
    function isStorefrontVisible(){ return true; }
    function setOnlyInfo(){ return null; } // no set sold only as a whole here
    function stockInfo(book){
      if (book && book.stock === 0) return { canBuy: false };
      return { canBuy: true };
    }
    ${cartSrc}
    return { cartButton };
  `)();
}

const api = loadCartButton();
const featured = api.cartButton({ id: "101", title: "ئىسكەندەرنامە", stock: 4 }, "سېۋەتكە", "add-to-cart home-feature-cart");
const carousel = api.cartButton({ id: "101", title: "ئىسكەندەرنامە", stock: 4 }, "سېۋەتكە", "home-carousel-cart add-to-cart");
const quoted = api.cartButton({ id: "7", title: 'Kitap "A"', stock: 4 }, "", "add-to-cart home-feature-cart");
const textBtn = api.cartButton({ id: "2", title: "نورمال", stock: 4 });
const detailBtn = api.cartButton({ id: "3", title: "نورمال", stock: 4 }, "سېۋەتكە قوشۇش", "add-to-cart detail-cart");
const outLabeled = api.cartButton({ id: "0", title: "تۈگەپ", stock: 0 }, "سېۋەتكە", "home-carousel-cart add-to-cart");
const outText = api.cartButton({ id: "0", title: "تۈگەپ", stock: 0 });
const outCompact = api.cartButton({ id: "0", title: "تۈگەپ", stock: 0 }, "", "home-carousel-cart add-to-cart");

test("visible featured and carousel labels include سېۋەتكە and keep data-cart-id", () => {
  assert.match(featured, />سېۋەتكە<\/button>/);
  assert.match(carousel, />سېۋەتكە<\/button>/);
  assert.match(featured, /data-cart-id="101"/);
  assert.match(carousel, /data-cart-id="101"/);
  assert.doesNotMatch(featured, /aria-label=/);
  assert.doesNotMatch(carousel, /aria-label=/);
});

test("compact icon-only cartButton path remains available for narrow callers", () => {
  assert.match(quoted, /class="add-to-cart home-feature-cart" data-cart-id="7" aria-label=/);
  assert.match(quoted, /aria-label="Kitap &quot;A&quot; — سېۋەتكە سېلىش"/);
});

test("normal text cart buttons stay unchanged", () => {
  assert.match(textBtn, />سېۋەتكە سېلىش<\/button>/);
  assert.doesNotMatch(textBtn, /aria-label=/);
  assert.match(detailBtn, />سېۋەتكە قوشۇش<\/button>/);
  assert.doesNotMatch(detailBtn, /aria-label=/);
});

test("out-of-stock accessible labeling remains تۈگەپ كەتتى", () => {
  assert.match(outLabeled, /aria-label="تۈگەپ كەتتى"/);
  assert.match(outCompact, /aria-label="تۈگەپ كەتتى"/);
  assert.match(outText, /aria-label="تۈگەپ كەتتى"/);
  assert.match(outCompact, /<span class="cart-blocked-mark" aria-hidden="true">×<\/span></);
  assert.match(outLabeled, /disabled aria-disabled="true"/);
  assert.doesNotMatch(outLabeled, /ئىسكەندەرنامە — سېۋەتكە سېلىش/);
  assert.doesNotMatch(outText, /سېۋەتكە سېلىش"/);
});

if (failed) {
  console.error("\n" + failed + " l1 home cart accessible-name test(s) failed");
  process.exit(1);
}
console.log("l1-home-cart-accessible-name-tests ok");
