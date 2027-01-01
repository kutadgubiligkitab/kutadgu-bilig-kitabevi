"use strict";
// LOCAL ONLY. Serves the real Worker code (cloudflare/preview-dispatch.js -> reading-api.js) against a local PostgREST
// and a filesystem-backed stand-in for the private R2 bucket, plus a harness page that hosts the real admin reading UI.
// Never used in production; it has no access to live services.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Readable } = require("stream");
const dispatch = require("../cloudflare/preview-dispatch.js");
const images = require("../kutadgu-image-storage.js");

const ROOT = path.join(__dirname, "..");
const JWT_SECRET = "01234567890123456789012345678901";

function b64(o) { return Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url"); }
function jwt(claims) {
  const head = b64({ alg: "HS256", typ: "JWT" }), body = b64(Object.assign({ exp: Math.floor(Date.now() / 1000) + 3600 }, claims));
  return head + "." + body + "." + crypto.createHmac("sha256", JWT_SECRET).update(head + "." + body).digest("base64url");
}

function fsBucket(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const uploads = new Map();
  const file = (key) => { const p = path.join(dir, key); if (!p.startsWith(dir + path.sep)) throw new Error("bad key"); return p; };
  return {
    dir,
    async get(key, opts) {
      const p = file(key); if (!fs.existsSync(p)) return null;
      let buf = fs.readFileSync(p);
      if (opts && opts.range) buf = buf.subarray(opts.range.offset, opts.range.offset + opts.range.length);
      return { body: buf, size: buf.length, httpEtag: '"' + crypto.createHash("md5").update(buf).digest("hex") + '"', arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
    },
    async head(key) { const p = file(key); return fs.existsSync(p) ? { size: fs.statSync(p).size, body: null } : null; },
    async delete(key) { try { fs.unlinkSync(file(key)); } catch (e) { /* gone */ } },
    async createMultipartUpload(key) {
      const id = "mp-" + crypto.randomUUID(); uploads.set(id, { key, parts: new Map() });
      return { uploadId: id, abort: async () => uploads.delete(id) };
    },
    resumeMultipartUpload(key, id) {
      const u = uploads.get(id) || (uploads.set(id, { key, parts: new Map() }), uploads.get(id));
      return {
        async uploadPart(n, body) {
          const chunks = []; for await (const c of body) chunks.push(Buffer.from(c));
          const buf = Buffer.concat(chunks); u.parts.set(n, buf);
          return { partNumber: n, etag: crypto.createHash("md5").update(buf).digest("hex") };
        },
        async complete(list) {
          const out = file(key); fs.mkdirSync(path.dirname(out), { recursive: true });
          const buf = Buffer.concat(list.map((p) => u.parts.get(p.partNumber))); fs.writeFileSync(out, buf);
          return { size: buf.length };
        },
        async abort() { uploads.delete(id); }
      };
    }
  };
}

function harnessPage() {
  const html = fs.readFileSync(path.join(ROOT, "admin-new.html"), "utf8");
  const card = html.match(/<section class="admin-card" id="readingCard"[\s\S]*?<\/section>\s*(?=<section class="admin-card" id="bookReviewsCard")/)[0];
  const sec = html.match(/<section class="admin-book-section" data-book-section="reading"[\s\S]*?<\/section>/)[0];
  return `<!doctype html><html lang="ug" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>reading admin harness</title>
<link rel="stylesheet" href="/admin.css"></head><body><main style="max-width:980px;margin:16px auto;padding:0 16px">${card.replace(' hidden>', '>')}
<form class="admin-form"><div class="admin-book-form-scroll">${sec}</div></form></main>
<script src="/kutadgu-safe-url.js"></script><script src="/kutadgu-reading-admin-core.js"></script><script src="/kutadgu-search-rank.js"></script><script src="/kutadgu-reading-cover.js"></script><script src="/admin-reading-flow.js"></script><script src="/admin-reading.js"></script>
<script>
const params=new URLSearchParams(location.search);const tok=params.get("token")||"";
const db={rpc:async(name,args)=>{const r=await fetch("/__pgrst/rpc/"+name,{method:"POST",headers:{Authorization:"Bearer "+tok,"Content-Type":"application/json"},body:JSON.stringify(args||{})});
 let b=null;try{b=await r.json()}catch(e){} return r.ok?{data:b,error:null}:{data:null,error:{message:b&&b.message,code:b&&b.code}}},
 from:(table)=>{const q=new URLSearchParams();const b={select(c){q.set("select",c);return b},eq(k,v){q.set(k,"eq."+v);return b},or(e){q.set("or","("+e+")");return b},limit(n){q.set("limit",String(n));return b},
  then(res,rej){return fetch("/__pgrst/"+table+"?"+q.toString(),{headers:{Authorization:"Bearer "+tok}}).then(async r=>{let d=null;try{d=await r.json()}catch(e){}return r.ok?{data:d,error:null}:{data:null,error:{message:d&&d.message,code:d&&d.code}}}).then(res,rej)}};return b},
 auth:{getSession:async()=>({data:{session:{access_token:tok}}})}};
KutadguAdminReading.init({db});window.__db=db;
if(params.get("book"))KutadguAdminReading.mountBook({id:Number(params.get("book")),submission_status:"approved"});
if(params.get("list")!==null)KutadguAdminReading.load();
</script></body></html>`;
}

function start({ port, pgrst, bucketDir, previewKey, dispatchEnv }) {
  const bucket = fsBucket(bucketDir);
  const fetchImpl = (url, init) => {
    const u = String(url);
    if (u.startsWith(images.SUPABASE_ORIGIN + "/rest/v1/")) {
      // Supabase accepts its publishable key as a bearer; local PostgREST only knows JWTs, so the key means "anonymous" here.
      const headers = Object.assign({}, init.headers);
      if (/^Bearer sb_publishable_/.test(headers.Authorization || "")) delete headers.Authorization;
      init = Object.assign({}, init, { headers });
    }
    if (u.startsWith(images.SUPABASE_ORIGIN + "/rest/v1/")) return fetch(pgrst + u.slice((images.SUPABASE_ORIGIN + "/rest/v1").length), init);
    if (dispatchEnv && u.startsWith(dispatchEnv.api)) return fetch(url, init);
    throw new Error("unexpected outbound fetch: " + u.split("?")[0]);
  };
  const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png" };
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/__e2e/token") {
        const claims = { sub: url.searchParams.get("sub"), role: "authenticated", aal: url.searchParams.get("aal") || "aal2" };
        res.writeHead(200, { "content-type": "text/plain" }); return res.end(jwt(claims));
      }
      if (url.pathname === "/__harness") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(harnessPage()); }
      if (url.pathname.startsWith("/__pgrst/")) {
        const r = await fetch(pgrst + "/" + url.pathname.slice("/__pgrst/".length) + url.search, { method: req.method, headers: { authorization: req.headers.authorization || "", "content-type": "application/json" }, body: req.method === "POST" ? Buffer.concat(await (async () => { const a = []; for await (const c of req) a.push(c); return a; })()) : undefined });
        res.writeHead(r.status, { "content-type": "application/json" }); return res.end(Buffer.from(await r.arrayBuffer()));
      }
      if (url.pathname.startsWith("/api/reading/")) {
        // The Worker sees the production host name, as it would at the edge, so manifest URLs are https like the app requires.
        const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "host") headers.set(k, v);
        const init = { method: req.method, headers };
        if (req.method !== "GET" && req.method !== "HEAD") { init.body = Readable.toWeb(req); init.duplex = "half"; }
        const request = new Request("https://www.kutadgubilik.com" + req.url, init);
        const response = await dispatch.dispatch(request, Object.assign({ KUTADGU_HOST_MODE: "production", READING: bucket }, process.env.READING_E2E_URL_SECRET ? { READING_URL_SECRET: process.env.READING_E2E_URL_SECRET } : {}, previewKey ? { READING_PREVIEW_KEY: previewKey } : {}, dispatchEnv ? { READING_DISPATCH_TOKEN: dispatchEnv.token, READING_DISPATCH_API: dispatchEnv.api } : {}), { fetchImpl });
        const out = {}; response.headers.forEach((v, k) => { out[k] = v; });
        res.writeHead(response.status, out); return res.end(Buffer.from(await response.arrayBuffer()));
      }
      if (url.pathname.startsWith("/covers/")) { res.writeHead(200, { "content-type": "image/svg+xml" }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="84"><rect width="60" height="84" fill="#c9b79c"/><rect x="8" y="10" width="44" height="6" fill="#6f4e37"/><rect x="8" y="22" width="30" height="4" fill="#6f4e37"/></svg>'); }
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      const file = path.join(ROOT, rel);
      if (rel && file.startsWith(ROOT + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile() && /\.(js|css|png)$/.test(file)) {
        res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" }); return res.end(fs.readFileSync(file));
      }
      res.writeHead(404); res.end("not found");
    } catch (err) { res.writeHead(500); res.end(String(err && err.message)); }
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, bucket, jwt })));
}

module.exports = { start, jwt, fsBucket };
if (require.main === module) {
  start({ port: Number(process.env.PORT || 3042), pgrst: process.env.PGRST || "http://127.0.0.1:3041", bucketDir: process.env.BUCKET_DIR || "/tmp/reading-e2e-bucket" })
    .then(() => console.log("local reading server ready"));
}
