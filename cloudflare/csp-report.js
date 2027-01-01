"use strict";

/* Counts what the browser security policy blocked, or would have blocked. Only the kind of rule, the outside
 * address without its path, and the page without its query or any id are kept: no reader details.
 * Anyone can post here, so the size, the values and the write rate are all limited. */

const MAX_BODY = 8192;
const WRITES_PER_MINUTE = 30;
const DIRECTIVES = new Set([
  "default-src", "script-src", "script-src-elem", "script-src-attr", "style-src", "style-src-elem", "style-src-attr",
  "img-src", "font-src", "connect-src", "frame-src", "worker-src", "manifest-src", "media-src", "object-src",
  "base-uri", "form-action"
]);
const KEYWORDS = new Set(["inline", "eval", "wasm-eval", "data", "blob"]);
// The part after these words names one thing (a book, a post, a shared cart), so it is not kept.
const ID_PARENTS = new Set(["book", "post", "read", "c", "v", "s", "author", "translator", "publisher"]);

let minute = 0;
let written = 0;

function blockedOf(value) {
  const raw = String(value || "").trim();
  if (KEYWORDS.has(raw)) return raw;
  let url;
  try { url = new URL(raw); } catch (err) { return ""; }
  // Browser extensions and other local things are not the website's.
  if (url.protocol !== "https:" && url.protocol !== "http:" && url.protocol !== "wss:" && url.protocol !== "ws:") return "";
  return url.origin.slice(0, 100);
}

function pageOf(value, host) {
  let url;
  try { url = new URL(String(value || "")); } catch (err) { return ""; }
  if (url.host !== host) return "";
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.length) return "/";
  if (parts.length > 1 && ID_PARENTS.has(parts[0].toLowerCase())) return "/" + parts[0].toLowerCase() + "/:id";
  return ("/" + parts[0].replace(/[^A-Za-z0-9._-]/g, "")).slice(0, 80);
}

/** One report, reduced to the three values that are kept, or null. */
function parseReport(text, host) {
  let report;
  try { report = JSON.parse(text)["csp-report"]; } catch (err) { return null; }
  if (!report || typeof report !== "object") return null;
  const directive = String(report["effective-directive"] || report["violated-directive"] || "").split(/\s+/)[0];
  const blocked = blockedOf(report["blocked-uri"]);
  const page = pageOf(report["document-uri"], host);
  if (!DIRECTIVES.has(directive) || !blocked || !page) return null;
  return { directive, blocked, page };
}

async function readBounded(request) {
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return "";
  if (!request.body || !request.body.getReader) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    size += step.value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); return ""; }
    chunks.push(step.value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  chunks.forEach((chunk) => { all.set(chunk, at); at += chunk.byteLength; });
  return new TextDecoder().decode(all);
}

/** Reads one report and hands it to `save`. The browser ignores the answer, so it is always the same. */
async function receive(request, save, now) {
  const done = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  try {
    if (!/^application\/(csp-report|json)\b/i.test(request.headers.get("content-type") || "")) return done;
    const found = parseReport(await readBounded(request), new URL(request.url).host);
    if (!found || !save) return done;
    const current = Math.floor((now || Date.now()) / 60000);
    if (current !== minute) { minute = current; written = 0; }
    if (written >= WRITES_PER_MINUTE) return done;
    written += 1;
    await save(found);
  } catch (err) {
    console.warn(JSON.stringify({ event: "csp_report_not_counted" }));
  }
  return done;
}

module.exports = { MAX_BODY, WRITES_PER_MINUTE, parseReport, receive };
