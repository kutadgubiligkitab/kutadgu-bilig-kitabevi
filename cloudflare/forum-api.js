"use strict";

// «سۆھبەت»: the automatic picture check for posts, and the public page of a shared post.
//
// A picture reaches storage only through this Worker. The member's own token asks the database for a path (which checks the
// rules, a stop and the daily limit), Google Vision SafeSearch looks at the bytes, and only an accepted picture is written
// with the server key and marked as checked. Storage has no rule that lets a member write there. Anything that goes wrong
// refuses the picture.

const images = require("../kutadgu-image-storage.js");

const BUCKET = "reading-post-images";
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4096;
const VISION_URL = "https://vision.googleapis.com/v1/images:annotate";
const CHECK_TIMEOUT_MS = 15 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE = "https://www.kutadgubilik.com";
const SITE_NAME = "قۇتادغۇبىلىك كىتابخانىسى";
const TOPICS = {
  books: "كىتاب ھەققىدە", history: "تارىخ", language: "تىل ۋە ئەدەبىيات", other: "باشقا",
  verse: "ئايەت ۋە ھەدىس", sayings: "پايدىلىق سۆزلەر",
  poem: "شېئىر", article: "ماقالە", review: "ئوبزور", opinion: "كۆز قاراش", creative: "ئەدەبىي ئىجادىيەت",
  recommend: "كىتاب تەۋسىيەسى", free: "ئىختىيارىي يازما"
};

const configured = (env) => !!(env && env.GOOGLE_VISION_API_KEY && env.SUPABASE_SECRET_KEY);

/* The width and height written in a JPEG, or null when the bytes are not a JPEG with a readable size. */
function jpegSize(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) return null;
    // start of frame: every C0..CF except the table markers C4, C8 and CC
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6], width = (bytes[i + 7] << 8) | bytes[i + 8];
      return width > 0 && height > 0 ? { width: width, height: height } : null;
    }
    i += 2 + length;
  }
  return null;
}

const SERIOUS = { LIKELY: true, VERY_LIKELY: true };

/** What SafeSearch said, as "ok" or "rejected". Nudity and gore are refused from «likely»; merely suggestive only when certain. */
function verdict(safe) {
  return SERIOUS[safe.adult] || SERIOUS[safe.violence] || safe.racy === "VERY_LIKELY" ? "rejected" : "ok";
}

/** "ok", "rejected", or "failed" when the check could not be done. */
async function checkPicture(fetchImpl, key, bytes) {
  try {
    const res = await fetchImpl(VISION_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
      body: JSON.stringify({ requests: [{ image: { content: Buffer.from(bytes).toString("base64") }, features: [{ type: "SAFE_SEARCH_DETECTION" }] }] }),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
    });
    if (!res.ok) return "failed";
    const body = await res.json();
    const answer = body && Array.isArray(body.responses) ? body.responses[0] : null;
    const safe = answer && !answer.error ? answer.safeSearchAnnotation : null;
    if (!safe || !safe.adult || !safe.violence || !safe.racy) return "failed";
    return verdict(safe);
  } catch (err) {
    return "failed";
  }
}

const BEGIN_ERRORS = { P0601: [403, "rules"], P0602: [403, "banned"], P0605: [429, "limit"], 42501: [403, "forbidden"] };

/**
 * GET  /api/reading/post-image  -> { enabled }   (the app shows the picture button only when the check is set up)
 * POST /api/reading/post-image  -> the body is one JPEG; answers { path, width, height } for reading_post_add.
 */
async function handlePostImage(request, env, deps, helpers) {
  return handlePicture(request, env, deps, helpers, POST_PICTURE);
}

/* The photo of a requested book's cover: the same checks and the same bucket, under r/. */
async function handleRequestImage(request, env, deps, helpers) {
  return handlePicture(request, env, deps, helpers, REQUEST_PICTURE);
}

const POST_PICTURE = { begin: "reading_post_image_begin", approve: "reading_post_image_approve", path: /^p\/[0-9a-f-]{36}\.jpg$/,
  sized: true };
const REQUEST_PICTURE = { begin: "reading_request_image_begin", approve: "reading_request_image_approve", path: /^r\/[0-9a-f-]{36}\.jpg$/,
  sized: false };

async function handlePicture(request, env, deps, helpers, kind) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const { json, fail, rpc, serviceRpc, bearer } = helpers;
  const method = String(request.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return json(200, { enabled: configured(env) }, { "Cache-Control": "private, max-age=60" });
  if (method !== "POST") return fail(405, "method_not_allowed");
  const token = bearer(request);
  if (!token) return fail(401, "unauthorized");
  if (!configured(env)) return fail(503, "image_unconfigured");
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return fail(413, "too_large");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > MAX_BYTES) return fail(413, "too_large");
  const size = jpegSize(bytes);
  if (!size || size.width > MAX_SIDE || size.height > MAX_SIDE) return fail(415, "invalid_image");

  // the member, the community rules, a stop and the daily limit are all checked before the picture is looked at
  const begin = await rpc(fetchImpl, kind.begin, {}, token);
  if (!begin.ok) {
    if (begin.status === 401) return fail(401, "unauthorized");
    const known = BEGIN_ERRORS[begin.body && begin.body.code];
    return known ? fail(known[0], known[1]) : fail(502, "backend_error");
  }
  const path = begin.body && begin.body.path;
  if (!kind.path.test(String(path))) return fail(502, "backend_error");

  const checked = await checkPicture(fetchImpl, env.GOOGLE_VISION_API_KEY, bytes);
  if (checked === "rejected") return fail(422, "image_rejected");
  if (checked !== "ok") return fail(502, "check_failed");

  const key = env.SUPABASE_SECRET_KEY;
  let stored;
  try {
    stored = await fetchImpl(images.SUPABASE_ORIGIN + "/storage/v1/object/" + BUCKET + "/" + path, {
      method: "POST",
      headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "image/jpeg", "x-upsert": "false", "Cache-Control": "max-age=31536000" },
      body: bytes
    });
  } catch (err) {
    return fail(502, "storage_error");
  }
  if (!stored.ok) return fail(502, "storage_error");
  const approved = await serviceRpc(fetchImpl, kind.approve, kind.sized ? { p_path: path, p_width: size.width, p_height: size.height } : { p_path: path }, key);
  // a stored picture that was never approved cannot be posted, and the minute job removes it
  if (!approved.ok || !approved.body || approved.body.result !== "ok") return fail(502, "backend_error");
  return json(200, { path: path, width: size.width, height: size.height });
}

// ---- the page of a shared post: /post/<id> -------------------------------------------------------------------------------
// Only what a signed-out visitor may see in the app: the post itself, not its replies. A hidden or deleted post is gone.

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const STYLE = "body{font-family:system-ui,sans-serif;margin:0;padding:24px 16px;background:#faf7f2;color:#222}"
  + "main{max-width:560px;margin:0 auto}article{background:#fffdf8;border:1px solid #e6dcc6;border-radius:14px;padding:20px}"
  + ".who{font-weight:700;margin:0}.topic{color:#8a6a1f;font-size:14px;margin:2px 0 14px}"
  + ".text{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.9;font-size:17px;margin:0}.lead{font-weight:700;display:block}"
  + ".source{color:#6b645a;font-size:14px;margin:12px 0 0}img.picture{display:block;max-width:100%;height:auto;border-radius:10px;margin:14px 0 0}"
  + ".open{display:block;text-align:center;margin:20px 0 12px;padding:12px;border-radius:12px;background:#1f4d3a;color:#f7e7b4;text-decoration:none;font-weight:700}"
  + ".stores{text-align:center}.badge{display:inline-block;margin:0 4px}.badge img{height:40px;width:auto}"
  + ".store{display:inline-block;margin:0 4px;padding:9px 16px;border-radius:8px;background:#1f5a45;color:#fbf8f0;font-size:14px;text-decoration:none;vertical-align:top}.home{display:block;text-align:center;margin-top:18px;color:#8a6a1f;text-decoration:none}";

// A writer's own font and paper colour (Stage 181). The database sends them only when the choice is open to everyone.
const FONTS = { normal: '"UKIJ CJK",system-ui,sans-serif', book: '"KT Nasq","UKIJ CJK",serif', calligraphy: '"KT Ruqi","UKIJ CJK",serif' };
const PAPERS = { white: "#fffdf8", green: "#eef6ea", gold: "#fcf2d4", blue: "#ebf4fa", rose: "#fcf0ed" };
const FONT_FILES = { normal: ["UKIJ CJK", "/UKIJCJK-primary.woff2", "woff2"], book: ["KT Nasq", "/assets/fonts/UKIJNasq.ttf", "truetype"],
  calligraphy: ["KT Ruqi", "/assets/fonts/UKIJRuqi.ttf", "truetype"] };

/** The extra rules of one page, or nothing: every value comes from the lists above, never from the post itself. */
function postLook(style) {
  if (!style) return "";
  const own = Object.prototype.hasOwnProperty;
  const font = own.call(FONTS, style.font) ? style.font : style.topic === "poem" ? "calligraphy" : style.topic === "verse" ? "book" : "normal";
  const paper = own.call(PAPERS, style.color) ? PAPERS[style.color] : PAPERS.white;
  const file = FONT_FILES[font];
  return '<style>@font-face{font-family:"' + file[0] + '";src:url("' + file[1] + '") format("' + file[2] + '");font-display:swap}'
    + "article{background:" + paper + "}.text{font-family:" + FONTS[font] + (font === "normal" ? "" : ";font-size:19px;line-height:2")
    + (style.topic === "poem" ? ";text-align:center" : "") + "}</style>";
}

function page(status, head, body, cacheControl, look) {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow"
  });
  const html = '<!doctype html><html lang="ug" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="robots" content="noindex">' + head + "<style>" + STYLE + "</style>" + (look || "") + "</head><body><main>" + body + "</main></body></html>";
  return { status: status, headers: headers, body: html };
}

const homeLink = '<a class="home" href="' + SITE + '/">' + SITE_NAME + "</a>";

function gone() {
  return page(404, "<title>بۇ يازما ئەمدى يوق</title>",
    "<article><p class=\"who\">بۇ يازما ئەمدى يوق</p><p class=\"topic\">ئۇ ئۆچۈرۈلگەن ياكى ھازىر ئوچۇق ئەمەس.</p></article>" + homeLink, "no-store");
}

// links: the store addresses of the website's app bar; empty while the bar is off.
function postPage(post, links) {
  const name = String((post.author && post.author.name) || "ئەزا");
  const title = String(post.title || "").trim(), body = String(post.body || "");
  const excerpt = (title || body).replace(/\s+/g, " ").trim().slice(0, 160);
  const picture = post.image && /^p\/[0-9a-f-]{36}\.jpg$/.test(String(post.image.path))
    ? images.SUPABASE_ORIGIN + "/storage/v1/object/public/" + BUCKET + "/" + post.image.path : "";
  const url = SITE + "/post/" + post.id;
  const meta = (kind, key, value) => "<meta " + kind + '="' + key + '" content="' + escapeHtml(value) + '">';
  const head = "<title>" + escapeHtml(name + " · سۆھبەت") + "</title>"
    + meta("property", "og:site_name", SITE_NAME) + meta("property", "og:type", "article")
    + meta("property", "og:title", name + " · سۆھبەت") + meta("property", "og:description", excerpt)
    + meta("property", "og:url", url) + meta("property", "og:image", picture || SITE + "/kutadgu-logo.png")
    + meta("name", "twitter:card", picture ? "summary_large_image" : "summary");
  // without a title the first line stands out instead, as in the app
  let text;
  if (title) text = '<span class="lead">' + escapeHtml(title) + "</span>" + escapeHtml(body);
  else {
    const cut = body.indexOf("\n");
    text = cut < 0 ? '<span class="lead">' + escapeHtml(body) + "</span>"
      : '<span class="lead">' + escapeHtml(body.slice(0, cut)) + "</span>" + escapeHtml(body.slice(cut + 1));
  }
  const article = "<article><p class=\"who\">" + escapeHtml(name) + "</p><p class=\"topic\">" + escapeHtml(TOPICS[post.topic] || "")
    + (post.question ? " · سوئال" : "") + "</p><p class=\"text\">" + text + "</p>"
    + (post.source ? '<p class="source">مەنبەسى: ' + escapeHtml(post.source) + "</p>" : "")
    + (picture ? '<img class="picture" src="' + escapeHtml(picture) + '" alt="">' : "")
    + (post.recommendation && post.recommendation.title
      ? '<p class="source">كىتاب: ' + escapeHtml(post.recommendation.title + (post.recommendation.author ? " — " + post.recommendation.author : "")) + "</p>"
      : post.book && post.book.title ? '<p class="source">كىتاب: ' + escapeHtml(post.book.title) + "</p>" : "")
    + "</article>"
    + '<a class="open" href="kutadgubilig://reading-post/' + escapeHtml(post.id) + '">دېتالدا ئېچىش</a>'
    + (links.ios || links.android ? '<div class="stores">'
      + (links.ios ? '<a class="badge" href="' + escapeHtml(links.ios) + '"><img src="/assets/app/app-store-badge.svg" alt="Download on the App Store" width="120" height="40"></a>' : "")
      + (links.android ? '<a class="store" href="' + escapeHtml(links.android) + '">Google Play</a>' : "")
      + "</div>" : "")
    + homeLink;
  return page(200, head, article, "public, max-age=60", postLook(post.style));
}

async function handlePostShare(request, env, deps, helpers) {
  const fetchImpl = (deps && deps.fetchImpl) || fetch;
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return { status: 405, headers: new Headers({ "Cache-Control": "no-store" }), body: "" };
  const id = new URL(request.url).pathname.replace(/^\/post\//, "").replace(/\/$/, "");
  if (!UUID_RE.test(id)) return gone();
  const r = await helpers.rpc(fetchImpl, "reading_post_get", { p_post_id: id.toLowerCase() }, null);
  if (!r.ok) return page(502, "<title>" + SITE_NAME + "</title>", homeLink, "no-store");
  const post = r.body && r.body.found ? r.body.post : null;
  if (!post || post.hidden) return gone();
  return postPage(post, await helpers.storeLinks(fetchImpl));
}

module.exports = { handlePostImage, handleRequestImage, handlePostShare, jpegSize, verdict, TOPICS };
