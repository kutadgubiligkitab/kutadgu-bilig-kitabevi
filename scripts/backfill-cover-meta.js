#!/usr/bin/env node
"use strict";
/*
  One-time fill of cover shape and edge colors (Stage 192) for pictures uploaded before it.

    npm install --no-save sharp
    node scripts/backfill-cover-meta.js                      dry run: measures every picture and prints counts, writes nothing
    node scripts/backfill-cover-meta.js --out meta.json      dry run, keeping the measurements
    node scripts/backfill-cover-meta.js --apply [--from meta.json]
        writes through the temporary door of STAGE192_COVER_META_BACKFILL.sql (COVER_BACKFILL_TOKEN holds its token)

  It reads the public catalogue with the publishable key. Only cover_image_meta and books.cover_meta are written.
  Behind a proxy, run with NODE_USE_ENV_PROXY=1.
*/
const fs = require("fs");
const path = require("path");
const api = require("../kutadgu-cover-meta.js");

const SUPABASE_URL = "https://fxlojnqwyojqjskfggmh.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE";
const PICTURE_PREFIX = "https://www.kutadgubilik.com/__r2/book-covers/";
const DOWNLOADS_AT_ONCE = 4;
const PAGE = 1000;
const BATCH = 200;
/* The app's and the website's main frame (1 : 1.45), used only for the fill/contain counts of the report. */
const FRAME = [1, 1.45];

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const value = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : ""; };
const headers = { apikey: PUBLISHABLE_KEY, Authorization: "Bearer " + PUBLISHABLE_KEY };

async function rows(columns){
  const all = [];
  for (let from = 0; ; from += PAGE) {
    const response = await fetch(SUPABASE_URL + "/rest/v1/books?select=" + columns + "&order=id.asc&offset=" + from + "&limit=" + PAGE, { headers });
    if (!response.ok) { const error = new Error("catalogue read failed: HTTP " + response.status + " " + await response.text()); error.status = response.status; throw error; }
    const page = await response.json();
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

async function readBooks(){
  try { return { books: await rows("id,image_url,gallery_images,cover_meta"), column: true }; }
  catch (error) {
    if (error.status !== 400) throw error;
    return { books: await rows("id,image_url,gallery_images"), column: false };
  }
}

async function measure(sharp, url){
  const response = await fetch(url);
  if (!response.ok) throw new Error("HTTP " + response.status);
  const input = Buffer.from(await response.arrayBuffer());
  const info = await sharp(input).metadata();
  const turned = (info.orientation || 1) >= 5;
  const width = turned ? info.height : info.width;
  const height = turned ? info.width : info.height;
  const size = api.sampleSize(width, height);
  const { data } = await sharp(input).rotate().resize(size.width, size.height, { fit: "fill" }).toColorspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return api.metaFromPixels(data, size.width, size.height, width, height);
}

async function pool(items, size, work){
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const at = next++; await work(items[at], at); }
  }));
}

async function main(){
  const { books, column } = await readBooks();
  const covers = new Set();
  const inner = new Set();
  let other = 0;
  for (const book of books) {
    const have = book.cover_meta || {};
    const add = (url, set) => {
      const text = String(url || "").trim();
      if (!text) return;
      if (!text.startsWith(PICTURE_PREFIX)) { other++; return; }
      if (!api.validMeta(have[text])) set.add(text);
    };
    add(book.image_url, covers);
    (Array.isArray(book.gallery_images) ? book.gallery_images : []).forEach((url) => add(url, inner));
  }
  covers.forEach((url) => inner.delete(url));

  console.log("books read: " + books.length + (column ? "" : "  (cover_meta column not there yet)"));
  console.log("covers without data: " + covers.size);
  console.log("inner pages without data: " + inner.size);
  if (other) console.log("pictures outside the shop's storage (skipped): " + other);

  let measured = [];
  const from = value("--from");
  if (from) {
    const wanted = new Set([...covers, ...inner]);
    measured = JSON.parse(fs.readFileSync(from, "utf8")).filter((row) => wanted.has(row.url));
    console.log("measurements taken from " + from + ": " + measured.length);
  } else {
    let sharp;
    try { sharp = require(require.resolve("sharp", { paths: [process.cwd(), path.join(__dirname, "..")] })); }
    catch (error) { throw new Error("sharp is not installed: npm install --no-save sharp"); }
    const list = [...covers, ...inner];
    const failed = [];
    let done = 0;
    await pool(list, DOWNLOADS_AT_ONCE, async (url) => {
      try { measured.push({ url, meta: await measure(sharp, url) }); }
      catch (error) { failed.push(url + "  " + error.message); }
      if (++done % 250 === 0) console.log("  " + done + " / " + list.length);
    });
    console.log("measured: " + measured.length + ", failed: " + failed.length);
    failed.slice(0, 20).forEach((line) => console.log("  failed: " + line));
  }

  const measuredCovers = measured.filter((row) => covers.has(row.url));
  const stretched = measuredCovers.filter((row) => api.fitFor(row.meta, FRAME[0], FRAME[1]).fit === "fill").length;
  console.log("covers measured: " + measuredCovers.length + " (in a 1:1.45 frame: " + stretched + " fill it, " + (measuredCovers.length - stretched) + " get colored bands)");
  console.log("inner pages measured: " + (measured.length - measuredCovers.length));
  if (value("--out")) fs.writeFileSync(value("--out"), JSON.stringify(measured));

  if (!apply) { console.log("DRY RUN: nothing was written."); return; }
  const token = process.env.COVER_BACKFILL_TOKEN;
  if (!token) throw new Error("COVER_BACKFILL_TOKEN is not set (see STAGE192_COVER_META_BACKFILL.sql)");
  let saved = 0;
  let touched = 0;
  for (let at = 0; at < measured.length; at += BATCH) {
    const response = await fetch(SUPABASE_URL + "/rest/v1/rpc/backfill_cover_meta", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ p_token: token, p_rows: measured.slice(at, at + BATCH) })
    });
    if (!response.ok) throw new Error("write failed: HTTP " + response.status + " " + await response.text() + " (written so far: " + saved + ")");
    const result = await response.json();
    saved += result.saved;
    touched += result.books;
  }
  console.log("written: " + saved + " pictures; book rows filled (counted once per batch): " + touched);
}

main().catch((error) => { console.error(error.message); process.exit(1); });
