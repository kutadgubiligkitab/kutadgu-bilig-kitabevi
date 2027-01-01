"use strict";
// node scripts/forum-api-tests.js — the picture check for posts and the shared-post page, with a fake Supabase and a fake Vision.

const assert = require("node:assert/strict");
const api = require("../cloudflare/reading-api.js");
const forum = require("../cloudflare/forum-api.js");
const dispatch = require("../cloudflare/preview-dispatch.js");

const ENV = { GOOGLE_VISION_API_KEY: "vision-key", SUPABASE_SECRET_KEY: "service-key" };
const PATH = "p/11111111-1111-4111-8111-111111111111.jpg";
const POST = "22222222-2222-4222-8222-222222222222";

// the smallest thing with a JPEG header and a size: SOI, an APP0 segment, a baseline frame 40 x 30, EOI
const jpeg = (width = 40, height = 30) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0,
  0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9]);

const CLEAN = { adult: "VERY_UNLIKELY", violence: "UNLIKELY", racy: "POSSIBLE", medical: "UNLIKELY", spoof: "UNLIKELY" };

function world(options = {}) {
  const calls = [];
  const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.includes("/rpc/reading_post_image_begin")) return options.begin ? reply(options.begin.body, options.begin.status) : reply({ path: PATH });
    if (url.includes("vision.googleapis.com")) {
      if (options.visionDown) throw new Error("network");
      return reply(options.vision || { responses: [{ safeSearchAnnotation: options.safe || CLEAN }] }, options.visionStatus || 200);
    }
    if (url.includes("/storage/v1/object/reading-post-images/")) return reply({}, options.storageStatus || 200);
    if (url.includes("/rpc/reading_post_image_approve")) return reply({ result: "ok" });
    if (url.includes("/rest/v1/store_app_banner")) return reply(options.banner ? [options.banner] : [], options.bannerStatus || 200);
    if (url.includes("/rpc/reading_post_get")) return reply(options.post === undefined ? { found: false } : options.post, options.postStatus || 200);
    throw new Error("unexpected " + url);
  };
  const to = (part) => calls.filter((c) => c.url.includes(part));
  return { calls, to, fetchImpl };
}

const upload = async (w, body = jpeg(), { env = ENV, token = "member-token", method = "POST", headers = {} } = {}) => {
  const init = { method, headers: Object.assign(token ? { authorization: "Bearer " + token } : {}, headers) };
  if (method === "POST") init.body = body;
  const res = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/post-image", init), env, { fetchImpl: w.fetchImpl });
  return { status: res.status, body: await res.json() };
};

const open = async (w, id = POST) => {
  const res = await api.handlePostShare(new Request("https://www.kutadgubilik.com/post/" + id), ENV, { fetchImpl: w.fetchImpl });
  return { status: res.status, html: res.body, headers: res.headers };
};

(async function () {
  // ---- the picture button exists only when the check is set up ----
  for (const [env, enabled] of [[ENV, true], [{ SUPABASE_SECRET_KEY: "k" }, false], [{ GOOGLE_VISION_API_KEY: "k" }, false], [{}, false]]) {
    const r = await upload(world(), undefined, { env, method: "GET", token: "" });
    assert.deepEqual([r.status, r.body], [200, { enabled }]);
  }

  // ---- an accepted picture: asked, checked, stored with the server key, then approved ----
  let w = world();
  let r = await upload(w);
  assert.deepEqual([r.status, r.body], [200, { path: PATH, width: 40, height: 30 }]);
  assert.deepEqual(w.calls.map((c) => c.url.replace(/^.*\/(rpc\/|object\/|v1\/)/, "")),
    ["reading_post_image_begin", "images:annotate", "reading-post-images/" + PATH, "reading_post_image_approve"]);
  assert.equal(w.to("image_begin")[0].init.headers.Authorization, "Bearer member-token", "the rules are checked as the member");
  assert.equal(w.to("vision")[0].init.headers["X-Goog-Api-Key"], "vision-key");
  assert.ok(!w.to("vision")[0].url.includes("vision-key"), "the key is not in the address");
  assert.equal(JSON.parse(w.to("vision")[0].init.body).requests[0].features[0].type, "SAFE_SEARCH_DETECTION");
  assert.equal(w.to("/storage/")[0].init.headers.apikey, "service-key");
  assert.equal(w.to("/storage/")[0].init.headers["Content-Type"], "image/jpeg");
  assert.equal(w.to("/storage/")[0].init.headers["Cache-Control"], "max-age=3600", "a removed picture does not stay in browsers for long");
  assert.deepEqual(JSON.parse(w.to("image_approve")[0].init.body), { p_path: PATH, p_width: 40, p_height: 30 });

  // ---- refused pictures are never stored ----
  for (const safe of [{ ...CLEAN, adult: "LIKELY" }, { ...CLEAN, adult: "VERY_LIKELY" }, { ...CLEAN, violence: "LIKELY" }, { ...CLEAN, racy: "VERY_LIKELY" }]) {
    w = world({ safe });
    r = await upload(w);
    assert.deepEqual([r.status, r.body], [422, { error: "image_rejected" }], JSON.stringify(safe));
    assert.equal(w.to("/storage/").length, 0);
    assert.equal(w.to("image_approve").length, 0);
  }
  assert.equal(forum.verdict({ ...CLEAN, racy: "LIKELY", adult: "POSSIBLE" }), "ok", "only suggestive is allowed");

  // ---- when the check cannot be done, the picture is refused ----
  for (const options of [{ visionDown: true }, { visionStatus: 403 }, { vision: { responses: [{ error: { code: 3 } }] } }, { vision: { responses: [{}] } }, { vision: {} }]) {
    w = world(options);
    r = await upload(w);
    assert.deepEqual([r.status, r.body], [502, { error: "check_failed" }], JSON.stringify(options));
    assert.equal(w.to("/storage/").length, 0);
  }

  // ---- nothing is checked or stored for someone who may not post ----
  for (const [code, status, error] of [["P0601", 403, "rules"], ["P0602", 403, "banned"], ["P0605", 429, "limit"]]) {
    w = world({ begin: { status: 400, body: { code } } });
    r = await upload(w);
    assert.deepEqual([r.status, r.body], [status, { error }]);
    assert.equal(w.to("vision").length, 0);
  }
  w = world();
  assert.equal((await upload(w, jpeg(), { token: "" })).status, 401);
  assert.equal((await upload(w, jpeg(), { env: {} })).body.error, "image_unconfigured");
  assert.equal((await upload(w, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]))).status, 415, "not a JPEG");
  assert.equal((await upload(w, jpeg(5000, 30))).status, 415, "too many pixels");
  assert.equal((await upload(w, new Uint8Array(2 * 1024 * 1024 + 1))).status, 413);
  assert.equal(w.calls.length, 0, "none of these reaches the database, Google or storage");
  r = await upload(world({ storageStatus: 500 }));
  assert.equal(r.body.error, "storage_error");

  assert.deepEqual(forum.jpegSize(jpeg(1600, 1200)), { width: 1600, height: 1200 });
  assert.equal(forum.jpegSize(Uint8Array.from([0xff, 0xd8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), null);

  // ---- the shared post page ----
  const post = { id: POST, author: { name: "تۇرسۇن <b>" }, topic: "verse", title: "", body: "بىرىنچى قۇر\nئىككىنچى <script>", source: "بۇخارى",
    image: { path: PATH }, book: { title: "قۇتادغۇبىلىك" }, question: true, hidden: false };
  w = world({ post: { found: true, post, replies: [{ body: "مەخپىي ئىنكاس" }] } });
  let p = await open(w);
  assert.equal(p.status, 200);
  assert.ok(p.html.includes('<span class="lead">بىرىنچى قۇر</span>ئىككىنچى &lt;script&gt;'), "first line bold, text escaped");
  assert.ok(p.html.includes("تۇرسۇن &lt;b&gt;") && !p.html.includes("<script>"));
  assert.ok(p.html.includes("مەنبەسى: بۇخارى") && p.html.includes("ئايەت ۋە ھەدىس") && p.html.includes("سوئال"));
  assert.ok(p.html.includes("/storage/v1/object/public/reading-post-images/" + PATH));
  assert.ok(p.html.includes("kutadgubilig://reading-post/" + POST));
  assert.ok(!p.html.includes("مەخپىي ئىنكاس"), "replies are not on the page");
  assert.equal(p.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(JSON.parse(w.calls[0].init.body).p_post_id, POST);
  assert.equal(w.calls[0].init.headers.Authorization.includes("member"), false, "read as a visitor");

  // the App Store badge follows the app bar's switch in the admin: none while it is off, unreadable or without an address
  assert.ok(!p.html.includes("app-store-badge") && !p.html.includes("apps.apple.com"), "off by default");
  const IOS = "https://apps.apple.com/app/id6836555580";
  p = await open(world({ post: { found: true, post }, banner: { enabled: true, ios_url: IOS, android_url: "" } }));
  assert.ok(p.html.includes('<a class="badge" href="' + IOS + '">') && p.html.includes("app-store-badge"));
  assert.ok(p.html.includes("kutadgubilig://reading-post/" + POST));
  for (const options of [{ banner: { enabled: false, ios_url: IOS, android_url: "" } }, { banner: { enabled: true, ios_url: "", android_url: "" } },
    { banner: { enabled: true, ios_url: "https://example.com/x", android_url: "" } }, { banner: { enabled: true, ios_url: IOS }, bannerStatus: 500 }]) {
    p = await open(world({ post: { found: true, post }, ...options }));
    assert.equal(p.status, 200);
    assert.ok(!p.html.includes("app-store-badge"), JSON.stringify(options));
  }

  // Google Play follows the same switch: a link only once the admin has saved a Play address
  const PLAY = "https://play.google.com/store/apps/details?id=com.kutadgubilig.kitabevi";
  p = await open(world({ post: { found: true, post }, banner: { enabled: true, ios_url: "", android_url: PLAY } }));
  assert.ok(p.html.includes('<a class="store" href="' + PLAY + '">Google Play</a>') && !p.html.includes("app-store-badge"));
  for (const banner of [{ enabled: false, ios_url: "", android_url: PLAY }, { enabled: true, ios_url: IOS, android_url: "" },
    { enabled: true, ios_url: "", android_url: "https://example.com/x" }]) {
    p = await open(world({ post: { found: true, post }, banner }));
    assert.ok(!p.html.includes('class="store"'), JSON.stringify(banner));
  }

  // a recommendation names its book once, and the new kinds are named
  p = await open(world({ post: { found: true, post: { ...post, topic: "recommend", book: null, recommendation: { kind: "photo", title: "يىراق <يول>", author: "يازغۇچى" } } } }));
  assert.ok(p.html.includes("كىتاب تەۋسىيەسى") && p.html.includes("كىتاب: يىراق &lt;يول&gt; — يازغۇچى"));
  assert.equal(forum.TOPICS.free, "ئىختىيارىي يازما");

  // a writer's own font and paper (Stage 181): only when the database sends them, and only from the known lists
  p = await open(world({ post: { found: true, post } }));
  assert.ok(!p.html.includes("@font-face") && !p.html.includes("article{background:#eef"), "without a style the page is as it was");
  p = await open(world({ post: { found: true, post: { ...post, topic: "poem", style: { font: null, color: "green", topic: "poem" } } } }));
  assert.ok(p.html.includes('url("/assets/fonts/UKIJRuqi.ttf")') && p.html.includes("article{background:#eef6ea}") && p.html.includes("text-align:center"), "a poem: its own hand, centred");
  p = await open(world({ post: { found: true, post: { ...post, style: { font: null, color: null, topic: "verse" } } } }));
  assert.ok(p.html.includes('url("/assets/fonts/UKIJNasq.ttf")') && p.html.includes("article{background:#fffdf8}") && !p.html.includes("text-align:center}.text"));
  p = await open(world({ post: { found: true, post: { ...post, style: { font: "x}</style><script>", color: "constructor", topic: "article" } } } }));
  assert.ok(!p.html.includes("<script>") && p.html.includes("article{background:#fffdf8}") && p.html.includes('url("/UKIJCJK-primary.woff2")'), "unknown values fall back");

  for (const answer of [{ found: false }, { found: true, post: { ...post, hidden: true } }]) {
    p = await open(world({ post: answer }));
    assert.equal(p.status, 404);
    assert.ok(p.html.includes("بۇ يازما ئەمدى يوق") && !p.html.includes("بىرىنچى"));
  }
  assert.equal((await open(world(), "not-a-post")).status, 404);
  assert.equal((await open(world({ postStatus: 500, post: {} }))).status, 502);

  assert.equal(dispatch.classifyPath("/post/" + POST, "").kind, "post-share");
  assert.equal(dispatch.methodAllowed("post-share", "POST"), false);
  assert.equal(dispatch.classifyPath("/api/reading/post-image", "").kind, "reading");

  // ---- the cover photo of a requested book: the same checks, its own names and its own database steps ----
  const COVER = "r/33333333-3333-4333-8333-333333333333.jpg";
  const cover = async (safe, path = COVER) => {
    const seen = [];
    const fetchImpl = async (url, init = {}) => {
      seen.push({ url, init });
      const reply = (body) => ({ ok: true, status: 200, json: async () => body });
      if (url.includes("/rpc/reading_request_image_begin")) return reply({ path });
      if (url.includes("vision.googleapis.com")) return reply({ responses: [{ safeSearchAnnotation: safe }] });
      if (url.includes("/storage/v1/object/reading-post-images/")) return reply({});
      if (url.includes("/rpc/reading_request_image_approve")) return reply({ result: "ok" });
      throw new Error("unexpected " + url);
    };
    const res = await api.handleReading(new Request("https://www.kutadgubilik.com/api/reading/request-image",
      { method: "POST", headers: { authorization: "Bearer member-token" }, body: jpeg() }), ENV, { fetchImpl });
    return { status: res.status, body: await res.json(), seen };
  };
  let c = await cover(CLEAN);
  assert.deepEqual([c.status, c.body.path], [200, COVER]);
  assert.deepEqual(c.seen.map((x) => x.url.replace(/^.*\/(rpc\/|object\/|v1\/)/, "")),
    ["reading_request_image_begin", "images:annotate", "reading-post-images/" + COVER, "reading_request_image_approve"]);
  assert.deepEqual(JSON.parse(c.seen[3].init.body), { p_path: COVER });
  c = await cover({ ...CLEAN, adult: "LIKELY" });
  assert.deepEqual([c.status, c.body, c.seen.length], [422, { error: "image_rejected" }, 2]);
  assert.equal((await cover(CLEAN, PATH)).status, 502, "a post's name is not accepted for a cover");
  assert.equal(dispatch.classifyPath("/api/reading/request-image", "").kind, "reading");

  console.log("forum api tests: PASS");
})().catch((error) => { console.error(error); process.exit(1); });
