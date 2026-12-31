"use strict";
/**
 * Loaded into every Node process of a test run (the Playwright workers and the preview server), so that none of them
 * can reach the live database or website:
 *   - fetch() calls for the Supabase project go to the fake database on this machine;
 *   - any other way of connecting to *.supabase.co or kutadgubilik.com resolves to this machine and fails.
 * The test browser gets the same rule through --host-resolver-rules in playwright.config.js.
 */
const dns = require("dns");

const FAKE = `http://127.0.0.1:${Number(process.env.KUTADGU_FAKE_HTTP_PORT || 4178)}`;
const LIVE_HOST = /(^|\.)(supabase\.co|supabase\.in|kutadgubilik\.com)\.?$/i;

function isLiveHost(host) {
  return LIVE_HOST.test(String(host || ""));
}

// The fake address for a live database URL, or "" for any other URL.
function toFake(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch (err) { return ""; }
  if (!/(^|\.)supabase\.(co|in)\.?$/i.test(parsed.hostname)) return "";
  return FAKE + parsed.pathname + parsed.search;
}

if (!global.__kutadguLiveGuard) {
  global.__kutadguLiveGuard = true;

  const realFetch = global.fetch;
  if (typeof realFetch === "function") {
    global.fetch = function guardedFetch(input, init) {
      const url = typeof input === "string" || input instanceof URL ? String(input) : input && input.url;
      const fake = toFake(url);
      if (!fake) return realFetch.call(this, input, init);
      if (typeof input === "string" || input instanceof URL) return realFetch.call(this, fake, init);
      return realFetch.call(this, new Request(fake, input), init);
    };
  }

  const realLookup = dns.lookup;
  dns.lookup = function guardedLookup(hostname, options, callback) {
    return realLookup.call(this, isLiveHost(hostname) ? "127.0.0.1" : hostname, options, callback);
  };
  const realPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = function guardedPromiseLookup(hostname, options) {
    return realPromiseLookup.call(this, isLiveHost(hostname) ? "127.0.0.1" : hostname, options);
  };
}

module.exports = { toFake, isLiveHost };
