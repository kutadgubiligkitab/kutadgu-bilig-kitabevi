"use strict";

const SUPABASE_ORIGIN = "https://fxlojnqwyojqjskfggmh.supabase.co";

const SITE_ORIGIN = "https://www.kutadgubilik.com";
// Cloudflare adds its visitor counter to live pages; Turnstile checks visitors.
const ANALYTICS_ORIGIN = "https://static.cloudflareinsights.com";
const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";
// The one outside library the admin page loads. Only this file is allowed, not the whole library host.
const XLSX_SCRIPT = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
const REPORT_PATH = "/api/csp-report";

const ADMIN_FILES = Object.freeze(["/admin.html", "/admin-new.html"]);
// The barcode reader is WebAssembly, and only these pages use it.
const WASM_FILES = Object.freeze(["/scan.html", "/admin-new.html"]);

/* Which pages BLOCK what the policy forbids; every other page only reports it.
 * Raise by one per release: 0 none, 1 information pages, 2 also the staff pages, 3 every page.
 * To stop all blocking at once without a release, set the variable KUTADGU_CSP_ENFORCE to "off". */
const ENFORCE_STAGE = 0;
const STAGE_FILES = Object.freeze({
  1: Object.freeze(["/about.html", "/privacy.html", "/returns.html", "/order-info.html", "/delete-account.html"]),
  2: Object.freeze(["/admin.html", "/admin-new.html", "/book-staff.html", "/scan.html"])
});

function pagePolicy(filePath, extraImageOrigin) {
  const path = String(filePath || "").split("?")[0];
  const scripts = ["'self'", ANALYTICS_ORIGIN, TURNSTILE_ORIGIN];
  if (ADMIN_FILES.indexOf(path) >= 0) scripts.push(XLSX_SCRIPT);
  if (WASM_FILES.indexOf(path) >= 0) scripts.push("'wasm-unsafe-eval'");
  const images = ["'self'", SUPABASE_ORIGIN, SITE_ORIGIN];
  if (extraImageOrigin) images.push(extraImageOrigin);
  return [
    "default-src 'self'",
    "script-src " + scripts.join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src " + images.join(" ") + " blob: data:",
    "font-src 'self'",
    "connect-src 'self' " + SUPABASE_ORIGIN + " " + TURNSTILE_ORIGIN,
    "frame-src " + TURNSTILE_ORIGIN,
    "worker-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "report-uri " + REPORT_PATH
  ].join("; ");
}

const PRODUCTION_CSP_REPORT_ONLY = pagePolicy("", "");
// Blocked on every page already: nothing on the site uses what these forbid.
const ENFORCED_CSP = "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; report-uri " + REPORT_PATH;
const OFF_CSP = "frame-ancestors 'none'";

function enforcedAt(stage, filePath) {
  if (stage >= 3) return true;
  const path = String(filePath || "").split("?")[0];
  for (let level = 1; level <= stage; level++) {
    if (STAGE_FILES[level].indexOf(path) >= 0) return true;
  }
  return false;
}

/** The policy headers for one page at a rollout stage. An empty report-only value means: send none. */
function cspForStage(env, filePath, stage) {
  const policy = pagePolicy(filePath, r2PublicOrigin(env));
  if (String((env && env.KUTADGU_CSP_ENFORCE) || "").trim().toLowerCase() === "off") {
    return { enforced: OFF_CSP, reportOnly: policy };
  }
  if (enforcedAt(stage, filePath)) return { enforced: policy, reportOnly: "" };
  return { enforced: ENFORCED_CSP, reportOnly: policy };
}

const HSTS_VALUE = "max-age=63072000";

const BASE_SECURITY = Object.freeze({
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "X-Frame-Options": "DENY"
});

// The camera is allowed only on the pages that scan barcodes: the scan page and the new admin page.
// /admin and /admin.html are served from admin-new.html; every other page keeps camera=().
const CAMERA_POLICY = "camera=(self), microphone=(), geolocation=(), payment=(), usb=()";
const CAMERA_FILES = Object.freeze(["/scan.html", "/admin-new.html"]);

function permissionsPolicyForFile(filePath) {
  const path = String(filePath || "").split("?")[0];
  return CAMERA_FILES.indexOf(path) >= 0 ? CAMERA_POLICY : BASE_SECURITY["Permissions-Policy"];
}

const NO_STORE = "no-store, must-revalidate";
const STOREFRONT_CODE = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
const LONG_ASSET = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

const CACHE_RULES = Object.freeze([
  { exact: "/admin.html", value: NO_STORE },
  { exact: "/admin", value: NO_STORE },
  { exact: "/admin-new.html", value: NO_STORE },
  { exact: "/book-staff.html", value: NO_STORE },
  { exact: "/book-staff.js", value: NO_STORE },
  { exact: "/admin-idle.js", value: NO_STORE },
  { exact: "/admin-hero.js", value: NO_STORE },
  { exact: "/admin-shop-hours.js", value: NO_STORE },
  { exact: "/admin-book-write.js", value: NO_STORE },
  { exact: "/admin-book-quality.js", value: NO_STORE },
  { ext: /(?:png|jpg|jpeg|webp|gif|svg|ttf|woff|woff2)$/i, value: LONG_ASSET },
  { exact: "/kutadgu-maintenance.js", value: NO_STORE },
  { exact: "/kutadgu-announcements.js", value: NO_STORE },
  { ext: /(?:css|js)$/i, value: STOREFRONT_CODE },
  { exact: "/admin.js", value: NO_STORE },
  { exact: "/catalog-bibliography.js", value: NO_STORE },
  { exact: "/supabase-config.js", value: NO_STORE }
]);

function httpsOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch (err) {
    return "";
  }
  if (url.protocol !== "https:") return "";
  if (url.username || url.password) return "";
  if (!url.hostname || url.hostname === "localhost") return "";
  return url.origin;
}

function r2PublicOrigin(env) {
  const source = env || {};
  const origin = httpsOrigin(source.KUTADGU_R2_PUBLIC_BASE_URL || source.R2_PUBLIC_BASE_URL || "");
  if (!origin || origin === SUPABASE_ORIGIN) return "";
  return origin;
}

function cspReportOnly(env) {
  return pagePolicy("", r2PublicOrigin(env));
}

function securityHeaders(env, filePath) {
  const csp = cspForStage(env, filePath, ENFORCE_STAGE);
  const out = {
    "X-Content-Type-Options": BASE_SECURITY["X-Content-Type-Options"],
    "Referrer-Policy": BASE_SECURITY["Referrer-Policy"],
    "Permissions-Policy": permissionsPolicyForFile(filePath),
    "X-Frame-Options": BASE_SECURITY["X-Frame-Options"],
    "Content-Security-Policy": csp.enforced
  };
  if (csp.reportOnly) out["Content-Security-Policy-Report-Only"] = csp.reportOnly;
  return out;
}

function cacheControlForPath(pathname) {
  const path = String(pathname || "").split("?")[0];
  let value = "";
  CACHE_RULES.forEach((rule) => {
    if (rule.exact && path === rule.exact) value = rule.value;
    else if (rule.ext && rule.ext.test(path)) value = rule.value;
  });
  return value;
}

function normalizeHost(hostname) {
  return String(hostname || "")
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
}

function shouldSendHsts(env, hostname) {
  if (String((env && env.KUTADGU_HOST_MODE) || "") !== "production") return false;
  const host = normalizeHost(hostname);
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
  return true;
}

function applySecurity(headers, env, hostname, filePath) {
  const security = securityHeaders(env, filePath);
  // A page that blocks must not keep the report-only copy that came with the file.
  headers.delete("Content-Security-Policy-Report-Only");
  Object.keys(security).forEach((key) => headers.set(key, security[key]));
  if (shouldSendHsts(env, hostname)) headers.set("Strict-Transport-Security", HSTS_VALUE);
  return headers;
}

module.exports = {
  SUPABASE_ORIGIN,
  PRODUCTION_CSP_REPORT_ONLY,
  ENFORCED_CSP,
  REPORT_PATH,
  ENFORCE_STAGE,
  STAGE_FILES,
  pagePolicy,
  cspForStage,
  HSTS_VALUE,
  NO_STORE,
  STOREFRONT_CODE,
  LONG_ASSET,
  httpsOrigin,
  r2PublicOrigin,
  cspReportOnly,
  securityHeaders,
  CAMERA_POLICY,
  CAMERA_FILES,
  permissionsPolicyForFile,
  shouldSendHsts,
  cacheControlForPath,
  applySecurity
};
