"use strict";
/* Made-up data for the shared post (/post/<id>) and shared book (/read/<id>) pages, for the policy tests. */

const POST_ID = "11111111-2222-4333-8444-555555555555";
const PICTURE = "p/66666666-7777-4888-9999-000000000000.jpg";
const SUPABASE = "https://fxlojnqwyojqjskfggmh.supabase.co";

const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

async function fetchImpl(url, init) {
  const address = String(url);
  const args = init && init.body ? JSON.parse(init.body) : {};
  if (address.endsWith("/rpc/reading_post_get")) {
    if (args.p_post_id !== POST_ID) return reply({ found: false });
    return reply({ found: true, post: { id: POST_ID, author: { name: "Test Writer" }, title: "Test title", body: "Test body",
      image: { path: PICTURE }, style: { font: "calligraphy", color: "green", topic: "poem" } } });
  }
  if (address.endsWith("/rpc/reading_public_edition")) {
    return reply(args.p_edition_key === "bk-1" ? { title: "Test Book", author: "Test Author", cover: "", bookId: 7 } : null);
  }
  if (address.includes("/rest/v1/books?")) return reply([{ image_url: "https://www.kutadgubilik.com/test-cover.png", stock: 3, stock_status: "in_stock" }]);
  if (address.includes("/rest/v1/store_app_banner")) {
    return reply([{ enabled: true, ios_url: "https://apps.apple.com/app/id1", android_url: "https://play.google.com/store/apps/details?id=x" }]);
  }
  return new Response("unexpected " + address, { status: 500 });
}

const pages = [
  { path: "/post/" + POST_ID, status: 200, cache: "public, max-age=60", contains: ['property="og:title"', 'property="og:description"',
    'property="og:image" content="' + SUPABASE + "/storage/v1/object/public/", 'href="kutadgubilig://reading-post/' + POST_ID + '"', "https://apps.apple.com/app/id1"] },
  { path: "/post/99999999-2222-4333-8444-555555555555", status: 404, cache: "no-store", contains: ["<title>"] },
  { path: "/read/bk-1", status: 200, cache: "public, max-age=60", contains: ['property="og:title" content="Test Book"',
    'property="og:image" content="https://www.kutadgubilik.com/test-cover.png"', 'property="og:url" content="https://www.kutadgubilik.com/read/bk-1"',
    "https://apps.apple.com/app/id1", 'href="/book/7"'] },
  { path: "/read/gone-book", status: 404, cache: "no-store", contains: ["<title>"] }
];

module.exports = { POST_ID, PICTURE, SUPABASE, fetchImpl, pages };
