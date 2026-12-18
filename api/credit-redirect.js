"use strict";

/*
  /author/<id>, /publisher/<id>, /translator/<id> (production, via vercel.json).
  Looks up the stored name of the credit identity and sends a 301 to the catalog
  name filter: /books.html?<role>=<name>. Unknown or unreadable IDs go to /books.html.
*/

const SUPABASE_URL = "https://fxlojnqwyojqjskfggmh.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_lqxWeLH9m7hGbPMUfVY0pA_bdcK-PzE";
const ROLES = ["author", "publisher", "translator"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function queryParam(req, name) {
  const url = String((req && req.url) || "");
  const q = url.indexOf("?") >= 0 ? url.slice(url.indexOf("?") + 1) : "";
  const found = new URLSearchParams(q).get(name);
  return found == null ? "" : String(found);
}

function send(res, status, location, cache) {
  res.statusCode = status;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", cache);
  res.end();
}

async function storedName(id) {
  const url = SUPABASE_URL + "/rest/v1/catalog_identities?select=display_name&id=eq." + encodeURIComponent(id) + "&limit=1";
  const res = await fetch(url, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + SUPABASE_ANON_KEY }
  });
  if (!res.ok) throw new Error("status " + res.status);
  const rows = await res.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  return row && row.display_name ? String(row.display_name).replace(/\s+/g, " ").trim() : "";
}

module.exports = async function creditRedirect(req, res) {
  const role = String(queryParam(req, "role")).toLowerCase();
  const id = String(queryParam(req, "id")).toLowerCase();
  if (!ROLES.includes(role) || !UUID_RE.test(id)) {
    send(res, 302, "/books.html", "no-store");
    return;
  }
  let name = "";
  try {
    name = await storedName(id);
  } catch (err) {
    /* Temporary failure: send to the catalog without caching the answer. */
    send(res, 302, "/books.html", "no-store");
    return;
  }
  if (!name) {
    send(res, 301, "/books.html", "public, max-age=3600");
    return;
  }
  send(res, 301, "/books.html?" + role + "=" + encodeURIComponent(name), "public, max-age=3600");
};
