#!/usr/bin/env node
"use strict";
/**
 * A small stand-in for Supabase, used only by the browser tests, so that no test run reads or writes the live database.
 * It serves a sample of the public shop catalogue (catalog.json, store.json) and answers the requests the website makes
 * as a signed-out visitor. Signing in always fails and every write is refused, as the live database does for a visitor.
 *
 * HTTP  127.0.0.1:4178  for Node (the preview server's own lookups, see guard.js), and as the test browser's proxy
 * HTTPS 127.0.0.1:4179  where that proxy sends *.supabase.co and kutadgubilik.com; every other address is refused
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const https = require("https");
const { execFileSync } = require("child_process");
const { URL } = require("url");

const HTTP_PORT = Number(process.env.KUTADGU_FAKE_HTTP_PORT || 4178);
const HTTPS_PORT = Number(process.env.KUTADGU_FAKE_HTTPS_PORT || 4179);

const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, "catalog.json"), "utf8"));
const store = JSON.parse(fs.readFileSync(path.join(__dirname, "store.json"), "utf8"));
const PIXEL = fs.readFileSync(path.join(__dirname, "..", "fixtures", "ci-book-cover-stub.png"));

const TABLES = Object.assign({
  books: catalog.books.filter((book) => book.is_active !== false && book.submission_status === "approved"),
  book_credits: catalog.book_credits,
  catalog_identities: catalog.catalog_identities
}, store);
// The live database refuses these to a signed-out visitor; so does this one.
const PRIVATE_TABLES = new Set([
  "store_shop_hours", "book_reviews", "book_review_replies", "book_view_stats", "book_volume_groups",
  "book_volume_group_members", "profiles", "orders", "member_cart_items", "member_volume_set_cart_items",
  "member_favorites", "admin_users", "book_staff_users", "analytics_events", "shared_cart_links", "gift_book_offers",
  "book_price_history", "book_price_batches"
]);

/* ---------------- the catalogue: single books and volume sets ---------------- */

const booksById = new Map(TABLES.books.map((book) => [Number(book.id), book]));
const groups = catalog.book_volume_groups
  .filter((group) => group.is_public && group.is_active && group.slug)
  .map((group) => {
    const rows = catalog.book_volume_group_members
      .filter((member) => Number(member.group_id) === Number(group.id))
      .sort((a, b) => a.position - b.position);
    const books = rows.map((member) => booksById.get(Number(member.book_id)));
    if (books.length < 2 || books.some((book) => !book)) return null;
    const prices = books.map((book) => Number(book.price));
    const sum = Math.round(prices.reduce((total, price) => total + price, 0) * 100) / 100;
    const complete = group.complete_set_price == null ? null : Number(group.complete_set_price);
    const representative = booksById.get(Number(group.representative_book_id)) || books[0];
    return {
      group, rows, books, prices,
      unit: {
        unit_id: `group:${group.id}`, kind: "group", book_id: null, group_id: group.id, slug: group.slug,
        title: group.title, author: group.author, category: group.category, source: group.source,
        description: group.description, price: Math.min(...prices), complete_set_price: complete,
        set_price: complete == null ? sum : complete, image_url: representative.image_url, stock: null,
        stock_status: null, representative_book_id: representative.id, member_count: books.length,
        member_book_ids: books.map((book) => book.id), is_new: books.some((book) => book.is_new),
        is_featured: books.some((book) => book.is_featured), is_recommended: books.some((book) => book.is_recommended),
        is_bestseller: books.some((book) => book.is_bestseller),
        sales_count: books.reduce((total, book) => total + Number(book.sales_count || 0), 0),
        created_at: [group.created_at].concat(books.map((book) => book.created_at)).sort().pop(),
        updated_at: [group.updated_at].concat(books.map((book) => book.updated_at)).sort().pop()
      }
    };
  })
  .filter(Boolean);
const groupOfBook = new Map();
for (const entry of groups) for (const book of entry.books) groupOfBook.set(Number(book.id), entry);

function bookUnit(book) {
  return {
    unit_id: `book:${book.id}`, kind: "book", book_id: book.id, group_id: null, slug: book.legacy_id || null,
    title: book.title, author: book.author, category: book.category, source: book.source, description: book.description,
    price: Number(book.price), complete_set_price: null, set_price: Number(book.price), image_url: book.image_url,
    stock: book.stock, stock_status: book.stock_status, representative_book_id: book.id, member_count: 1,
    member_book_ids: [book.id], is_new: book.is_new, is_featured: book.is_featured,
    is_recommended: book.is_recommended, is_bestseller: book.is_bestseller, sales_count: Number(book.sales_count || 0),
    created_at: book.created_at, updated_at: book.updated_at
  };
}

const units = TABLES.books.filter((book) => !groupOfBook.has(Number(book.id))).map(bookUnit)
  .concat(groups.map((entry) => entry.unit));

function catalogItem(unit) {
  const entry = unit.group_id ? groups.find((g) => g.group.id === unit.group_id) : null;
  return Object.assign({}, unit, {
    name_hit: false, unit_key: unit.unit_id, id: unit.book_id || unit.representative_book_id,
    group_slug: unit.kind === "group" ? unit.slug : null, effective_set_price: unit.set_price,
    sold_as_set_only: !!(entry && entry.group.sold_as_set_only), is_active: true
  });
}

/* The shop list the way the database answers it, without its spelling forgiveness. */
function queryCatalog(query) {
  const q = query || {};
  const search = String(q.search || "").trim().toLowerCase();
  const sort = String(q.sort || "new").toLowerCase();
  const offset = Math.max(0, Number(q.offset) || 0);
  const limit = Math.max(1, Math.min(100, Number(q.limit) || 24));
  const ids = Array.isArray(q.ids) ? q.ids.map(String) : null;
  let rows = units.filter((unit) => {
    if (search) {
      const members = unit.member_book_ids.map((id) => booksById.get(Number(id)) || {});
      const hay = [unit.title, unit.author, unit.category, unit.source]
        .concat(members.map((b) => [b.title, b.author, b.isbn, b.translator, b.publisher].join(" ")))
        .join(" ").toLowerCase();
      // the site sends the words joined with "%"
      if (!search.split(/[\s%]+/).filter(Boolean).every((word) => hay.includes(word))) return false;
    }
    if (q.category && unit.category !== q.category) return false;
    if (q.source && unit.source !== q.source) return false;
    if (Array.isArray(q.sources) && !q.sources.includes(unit.source)) return false;
    if (q.min_price != null && q.min_price !== "" && unit.price < Number(q.min_price)) return false;
    if (q.max_price != null && q.max_price !== "" && unit.price > Number(q.max_price)) return false;
    if (q.recommended && !unit.is_recommended) return false;
    if (q.bestseller && !unit.is_bestseller) return false;
    if (q.new_only && !unit.is_new) return false;
    if (ids && !ids.includes(unit.unit_id) && !ids.includes(String(unit.book_id || unit.representative_book_id))) return false;
    if (q.credit_id) {
      const wanted = catalog.book_credits.some((credit) => credit.identity_id === q.credit_id
        && (!q.credit_role || credit.role === q.credit_role) && unit.member_book_ids.includes(credit.book_id));
      if (!wanted) return false;
    }
    return true;
  });
  const text = (value) => String(value || "").toLowerCase();
  const newest = (a, b) => String(b.created_at).localeCompare(String(a.created_at));
  const by = {
    pricelow: (a, b) => a.price - b.price, price_low: (a, b) => a.price - b.price,
    pricehigh: (a, b) => b.price - a.price, price_high: (a, b) => b.price - a.price,
    title: (a, b) => text(a.title).localeCompare(text(b.title), "en-US"),
    author: (a, b) => text(a.author).localeCompare(text(b.author), "en-US"),
    bestseller: (a, b) => b.sales_count - a.sales_count || newest(a, b),
    recommended: (a, b) => Number(b.is_recommended) - Number(a.is_recommended) || newest(a, b)
  }[sort] || newest;
  const rank = (unit) => {
    if (sort !== "relevance" || !search) return 0;
    const title = text(unit.title);
    const plain = title.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const wanted = search.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return plain === wanted ? 0 : plain.startsWith(wanted) ? 1 : plain.includes(wanted) ? 2 : 3;
  };
  const place = (unit) => (ids ? Math.min(...[unit.unit_id, String(unit.book_id || unit.representative_book_id)]
    .map((key) => { const at = ids.indexOf(key); return at < 0 ? Infinity : at; })) : 0);
  rows = rows.slice().sort((a, b) => place(a) - place(b) || rank(a) - rank(b) || by(a, b) || a.unit_id.localeCompare(b.unit_id));
  const items = rows.slice(offset, offset + limit).map(catalogItem);
  return { total: rows.length, near: false, offset, limit, has_more: offset + items.length < rows.length, items };
}

function memberRow(entry, row, index) {
  const book = entry.books[index];
  return {
    book_id: book.id, position: row.position, volume_label: row.volume_label, title: book.title, author: book.author,
    price: Number(book.price), pages: book.pages, stock: book.stock, stock_status: book.stock_status,
    image_url: book.image_url, is_active: true
  };
}

function storefrontGroup(entry) {
  return Object.assign({}, entry.unit, {
    id: entry.group.id, members: entry.rows.map((row, index) => memberRow(entry, row, index)),
    sold_as_set_only: !!entry.group.sold_as_set_only, effective_set_price: entry.unit.set_price,
    lowest_member_price: entry.unit.price, revision: entry.group.revision, quote_revision: `test-${entry.group.id}`
  });
}

function findGroup(args) {
  return groups.find((entry) => (args.p_group_id != null && Number(args.p_group_id) === Number(entry.group.id))
    || (args.p_slug && [entry.group.slug, entry.group.public_slug].includes(args.p_slug))
    || (args.p_child_book_id != null && entry.books.some((book) => Number(book.id) === Number(args.p_child_book_id))));
}

class Refused extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function quoteCart(args) {
  const lines = args.p_items;
  if (!Array.isArray(lines)) throw new Refused(400, "22023", "invalid_items");
  if (!lines.length) throw new Refused(400, "22023", "empty_items");
  const now = Date.now();
  const items = lines.map((line) => {
    const kind = String((line && line.kind) || "book");
    const qty = Number(line && line.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new Refused(400, "22023", "invalid_quantity");
    if (kind === "book") {
      const book = booksById.get(Number(line.book_id || line.id));
      if (!book) throw new Refused(500, "P0002", "book_not_found");
      const set = groupOfBook.get(Number(book.id));
      if (set && set.group.sold_as_set_only) throw new Refused(500, "55000", "volume_sold_as_set_only");
      return { kind: "book", schema_version: 1, book_id: book.id, title: book.title || "", author: book.author || "",
        price: Number(book.price), qty, physical_qty: qty, line_total: Math.round(book.price * qty * 100) / 100 };
    }
    if (kind !== "set") throw new Refused(400, "22023", "unsupported_item_kind");
    const entry = findGroup({ p_group_id: line.group_id });
    if (!entry) throw new Refused(500, "P0002", "volume_group_not_found");
    const price = entry.unit.set_price;
    return { kind: "set", schema_version: 1, group_id: entry.group.id, group_revision: entry.group.revision,
      quote_revision: `test-${entry.group.id}`, title: entry.group.title, author: entry.group.author, price,
      price_source: entry.unit.complete_set_price == null ? "sum" : "explicit", qty,
      physical_qty: entry.books.length * qty, line_total: Math.round(price * qty * 100) / 100,
      components: entry.rows.map((row, index) => Object.assign(memberRow(entry, row, index), { qty })) };
  });
  const total = Math.round(items.reduce((sum, item) => sum + item.line_total, 0) * 100) / 100;
  return { items, total, schema_version: 1, total_qty: items.reduce((sum, item) => sum + item.physical_qty, 0),
    fingerprint: items.map((item) => `${item.kind}:${item.book_id || item.group_id}:${item.qty}:${item.price}`).join("|"),
    quoted_at: new Date(now).toISOString(), expires_at: new Date(now + 5 * 60 * 1000).toISOString() };
}

const identityByName = new Map(catalog.catalog_identities.map((identity) => [identity.display_name, identity]));

/* The functions a signed-out visitor may call. Anything else is "not found", as for a missing function. */
const RPC = {
  list_public_book_categories: () => catalog.categories,
  list_public_set_only_volumes: () => groups.filter((entry) => entry.group.sold_as_set_only)
    .flatMap((entry) => entry.books.map((book) => ({ book_id: book.id, group_id: entry.group.id,
      title: entry.group.title, public_slug: entry.group.public_slug }))),
  list_public_book_series_routes: () => groups.map((entry) => ({ group_id: entry.group.id,
    legacy_slug: entry.group.slug, public_slug: entry.group.public_slug })),
  query_public_book_catalog: (args) => queryCatalog(args.p_query),
  list_public_book_volume_discovery_unit_ids: (args) => units.map((unit) => unit.unit_id)
    .slice(Number(args.p_offset) || 0, (Number(args.p_offset) || 0) + (Number(args.p_limit) || 5000)),
  get_public_book_volume_group_storefront: (args) => {
    const entry = findGroup(args);
    return entry ? storefrontGroup(entry) : null;
  },
  resolve_public_book_volume_context: (args) => {
    const book = booksById.get(Number(args.p_book_id));
    if (!book) return null;
    const entry = groupOfBook.get(Number(book.id));
    const one = { book_id: book.id, title: book.title, author: book.author, price: Number(book.price), stock: book.stock,
      stock_status: book.stock_status, image_url: book.image_url, source: book.source, category: book.category,
      description: book.description };
    if (!entry) return { kind: "book", book: one, book_id: book.id, group_id: null, unit_id: `book:${book.id}` };
    const index = entry.books.indexOf(book);
    return { kind: "group_child", book: memberRow(entry, entry.rows[index], index), book_id: book.id,
      group: storefrontGroup(entry), group_id: entry.group.id, unit_id: entry.unit.unit_id };
  },
  map_public_books_to_catalog_units: (args) => {
    const found = new Map();
    for (const id of args.p_book_ids || []) {
      const entry = groupOfBook.get(Number(id));
      const book = booksById.get(Number(id));
      const unit = entry ? entry.unit : book && bookUnit(book);
      if (!unit) continue;
      if (!found.has(unit.unit_id)) found.set(unit.unit_id, Object.assign(catalogItem(unit), { matched_book_ids: [] }));
      found.get(unit.unit_id).matched_book_ids.push(Number(id));
    }
    return [...found.values()];
  },
  list_public_book_volume_part_prices: (args) => groups
    .filter((entry) => (args.p_group_ids || []).map(Number).includes(Number(entry.group.id)))
    .map((entry) => ({ group_id: entry.group.id, prices: entry.prices,
      complete_set_price: entry.unit.complete_set_price, effective_set_price: entry.unit.set_price })),
  list_public_book_volume_sitemap_entries: (args) => {
    const offset = Number(args.p_offset) || 0;
    const limit = Number(args.p_limit) || 1000;
    const items = units.slice(offset, offset + limit).map((unit) => ({ kind: unit.kind, slug: unit.kind === "group" ? unit.slug : null,
      book_id: unit.book_id, unit_id: unit.unit_id, group_id: unit.group_id, updated_at: unit.updated_at }));
    return { items, offset, limit, total: units.length, has_more: offset + items.length < units.length };
  },
  find_public_credit: (args) => {
    const found = catalog.catalog_identities.find((identity) => identity.web_slug === args.p_slug || identity.id === args.p_id);
    return found ? { id: found.id, name: found.display_name, slug: found.web_slug } : null;
  },
  find_public_credit_slugs: (args) => Object.fromEntries((args.p_names || [])
    .filter((name) => identityByName.has(name)).map((name) => [name, identityByName.get(name).web_slug])),
  quote_book_volume_cart: quoteCart,
  book_review_heart_summary: () => []
};

/* ---------------- the small part of PostgREST the website uses ---------------- */

function splitTop(text) {
  const parts = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const ch of String(text)) {
    if (ch === "\"") quoted = !quoted;
    if (!quoted && ch === "(") depth += 1;
    if (!quoted && ch === ")") depth -= 1;
    if (!quoted && depth === 0 && ch === ",") { parts.push(current); current = ""; continue; }
    current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

const unquote = (value) => String(value).replace(/^"([\s\S]*)"$/, "$1");

function likeRegex(pattern, flags) {
  const body = String(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[*%]/g, "[\\s\\S]*");
  return new RegExp(`^${body}$`, flags);
}

function compare(a, b) {
  if (typeof a === "number" || typeof b === "number") return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

function test(value, operator) {
  const dot = operator.indexOf(".");
  const op = dot < 0 ? operator : operator.slice(0, dot);
  const arg = dot < 0 ? "" : operator.slice(dot + 1);
  if (op === "not") return !test(value, arg);
  if (op === "is") return arg === "null" ? value == null : value === (arg === "true");
  if (value == null) return false;
  if (op === "in") return splitTop(arg.replace(/^\(|\)$/g, "")).map(unquote).includes(String(value));
  const wanted = unquote(arg);
  if (op === "eq") return String(value) === wanted || (typeof value === "number" && value === Number(wanted));
  if (op === "neq") return String(value) !== wanted;
  if (op === "gt") return compare(value, wanted) > 0;
  if (op === "gte") return compare(value, wanted) >= 0;
  if (op === "lt") return compare(value, wanted) < 0;
  if (op === "lte") return compare(value, wanted) <= 0;
  if (op === "like") return likeRegex(wanted, "").test(String(value));
  if (op === "ilike") return likeRegex(wanted, "i").test(String(value));
  throw new Refused(400, "PGRST100", `unsupported filter ${op}`);
}

// "or=(a.ilike.x,and(b.eq.1,c.eq.2))"
function condition(row, text) {
  const nested = /^(not\.)?(and|or)\(([\s\S]*)\)$/.exec(text);
  if (nested) {
    const parts = splitTop(nested[3]);
    const hit = nested[2] === "and" ? parts.every((part) => condition(row, part)) : parts.some((part) => condition(row, part));
    return nested[1] ? !hit : hit;
  }
  const dot = text.indexOf(".");
  return test(row[text.slice(0, dot)], text.slice(dot + 1));
}

function readTable(table, params, headers) {
  let rows = TABLES[table];
  const select = splitTop(params.get("select") || "*");
  const embeds = [];
  const columns = [];
  for (const part of select) {
    const embed = /^(?:([a-z_]+):)?([a-z_]+)(!inner)?\(([\s\S]*)\)$/.exec(part.trim());
    if (embed) embeds.push({ name: embed[1] || embed[2], table: embed[2], inner: !!embed[3], columns: splitTop(embed[4]) });
    else columns.push(part.trim());
  }
  const embedFilters = new Map();
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(key)) continue;
    if (key.includes(".")) {
      const [relation, column] = key.split(".");
      if (!embedFilters.has(relation)) embedFilters.set(relation, []);
      embedFilters.get(relation).push([column, value]);
      continue;
    }
    if (key === "or" || key === "and") rows = rows.filter((row) => condition(row, key + value));
    else rows = rows.filter((row) => test(row[key], value));
  }
  const related = (row, embed) => {
    // the two relations the website reads: a book's credits, and a credit's name
    let found = [];
    if (table === "books" && embed.table === "book_credits") found = catalog.book_credits.filter((c) => c.book_id === row.id);
    else if (table === "book_credits" && embed.table === "catalog_identities") found = catalog.catalog_identities.filter((i) => i.id === row.identity_id);
    for (const [column, value] of embedFilters.get(embed.name) || []) found = found.filter((entry) => test(entry[column], value));
    return found;
  };
  for (const embed of embeds) if (embed.inner) rows = rows.filter((row) => related(row, embed).length);
  const order = (params.get("order") || "").split(",").filter(Boolean).map((part) => part.split("."));
  if (order.length) {
    rows = rows.slice().sort((a, b) => {
      for (const [column, ...flags] of order) {
        const direction = flags.includes("desc") ? -1 : 1;
        const nullsFirst = flags.includes("nullsfirst") || (flags.includes("desc") && !flags.includes("nullslast"));
        const x = a[column];
        const y = b[column];
        if (x == null && y == null) continue;
        if (x == null) return nullsFirst ? -1 : 1;
        if (y == null) return nullsFirst ? 1 : -1;
        const result = typeof x === "boolean" ? Number(x) - Number(y) : compare(x, y);
        if (result) return result * direction;
      }
      return 0;
    });
  }
  const total = rows.length;
  let from = Number(params.get("offset") || 0);
  let to = params.has("limit") ? from + Number(params.get("limit")) - 1 : total - 1;
  const range = /^(\d+)-(\d*)$/.exec(String(headers.range || ""));
  if (range) {
    from = Number(range[1]);
    to = range[2] ? Number(range[2]) : total - 1;
  }
  const counted = /count=(exact|planned|estimated)/.test(String(headers.prefer || ""));
  const slice = rows.slice(from, to + 1);
  const body = slice.map((row) => {
    const out = {};
    for (const column of columns) {
      if (column === "*") Object.assign(out, row);
      else {
        const [alias, source] = column.includes(":") ? column.split(":") : [column, column];
        out[alias] = row[source] === undefined ? null : row[source];
      }
    }
    for (const embed of embeds) {
      const found = related(row, embed).map((entry) => (embed.columns.includes("*") ? entry
        : Object.fromEntries(embed.columns.map((column) => [column, entry[column]]))));
      out[embed.name] = table === "book_credits" ? found[0] || null : found;
    }
    return out;
  });
  const span = slice.length ? `${from}-${from + slice.length - 1}` : "*";
  return { body, total, from, counted, contentRange: `${span}/${counted ? total : "*"}` };
}

/* ---------------- the server ---------------- */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "*, authorization, apikey, content-type",
  "Access-Control-Expose-Headers": "Content-Range, Range-Unit",
  "Access-Control-Max-Age": "600",
  "Cache-Control": "no-store",
  "X-Kutadgu-Fake-Backend": "1"
};

function reply(res, status, body, headers) {
  const data = body === undefined ? "" : Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, Object.assign({}, CORS, body === undefined || Buffer.isBuffer(body) ? {} : { "Content-Type": "application/json; charset=utf-8" }, headers));
  res.end(res.req.method === "HEAD" ? undefined : data);
}

const error = (code, message) => ({ code, message, details: null, hint: null });

function handle(req, res, raw) {
  const url = new URL(req.url, "http://fake.invalid");
  const route = url.pathname;
  const method = req.method;
  if (method === "OPTIONS") return reply(res, 204);
  if (route === "/health") return reply(res, 200, { ok: true });
  // The test browser is also told that the live website is here: pictures get the stand-in picture, nothing else exists.
  if (/(^|\.)kutadgubilik\.com(:\d+)?$/i.test(String(req.headers.host || ""))) {
    if (route.startsWith("/__r2/") || /\.(webp|png|jpe?g|gif|avif)$/i.test(route)) return reply(res, 200, PIXEL, { "Content-Type": "image/png", "Content-Length": String(PIXEL.length) });
    return reply(res, 404, error("404", "not found"));
  }
  if (route.startsWith("/storage/v1/")) {
    if (method === "GET" || method === "HEAD") return reply(res, 200, PIXEL, { "Content-Type": "image/png", "Content-Length": String(PIXEL.length) });
    return reply(res, 403, error("403", "new row violates row-level security policy"));
  }
  if (route.startsWith("/auth/v1/")) {
    if (route === "/auth/v1/logout") return reply(res, 204);
    if (route === "/auth/v1/user") return reply(res, 401, error("401", "invalid JWT"));
    if (route === "/auth/v1/settings") return reply(res, 200, { external: { google: true, email: true } });
    return reply(res, 400, { code: 400, error: "invalid_grant", error_code: "invalid_credentials", msg: "Invalid login credentials" });
  }
  if (route.startsWith("/functions/v1/")) return reply(res, 404, error("404", "not found"));

  const rpc = /^\/rest\/v1\/rpc\/([a-z0-9_]+)$/.exec(route);
  if (rpc) {
    const fn = RPC[rpc[1]];
    if (!fn) return reply(res, 404, error("PGRST202", `Could not find the function public.${rpc[1]} in the schema cache`));
    const args = method === "POST" ? JSON.parse(raw || "{}") : Object.fromEntries(url.searchParams);
    return reply(res, 200, fn(args));
  }

  const rest = /^\/rest\/v1\/([a-z0-9_]+)$/.exec(route);
  if (!rest) return reply(res, 404, error("404", "not found"));
  const table = rest[1];
  if (PRIVATE_TABLES.has(table)) return reply(res, 401, error("42501", `permission denied for table ${table}`));
  if (!TABLES[table]) return reply(res, 404, error("PGRST205", `Could not find the table public.${table} in the schema cache`));
  if (method !== "GET" && method !== "HEAD") return reply(res, 401, error("42501", `permission denied for table ${table}`));
  const result = readTable(table, url.searchParams, req.headers);
  if (result.counted && result.from > 0 && result.from >= result.total) {
    return reply(res, 416, error("PGRST103", "Requested range not satisfiable"), { "Content-Range": `*/${result.total}` });
  }
  const partial = result.counted && result.body.length < result.total;
  if (String(req.headers.accept || "").includes("vnd.pgrst.object")) {
    if (result.body.length !== 1) return reply(res, 406, error("PGRST116", "JSON object requested, multiple (or no) rows returned"));
    return reply(res, 200, result.body[0]);
  }
  return reply(res, partial ? 206 : 200, result.body, { "Content-Range": result.contentRange, "Range-Unit": "items" });
}

function listener(req, res) {
  res.req = req;
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    try {
      handle(req, res, Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      if (err instanceof Refused) return reply(res, err.status, error(err.code, err.message));
      process.stderr.write(`[fake-backend] ${req.method} ${req.url}: ${err.stack || err}\n`);
      reply(res, 500, error("XX000", String(err.message || err)));
    }
  });
}

/* As the browser's proxy: the live database and website are answered here; nothing else leaves this machine. */
const STAND_IN_HOSTS = /(^|\.)(supabase\.co|supabase\.in|kutadgubilik\.com)$/i;

function tunnel(req, client, head) {
  const host = String(req.url || "").replace(/:\d+$/, "").replace(/\.$/, "");
  client.on("error", () => {});
  if (!STAND_IN_HOSTS.test(host)) {
    client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  const server = net.connect(HTTPS_PORT, "127.0.0.1", () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length) server.write(head);
    server.pipe(client);
    client.pipe(server);
  });
  server.on("error", () => client.destroy());
  client.on("close", () => server.destroy());
}

function proxied(req, res) {
  // a proxy request names the whole address ("GET http://host/path"); a direct one only the path
  if (/^https?:\/\//i.test(req.url)) {
    const target = new URL(req.url);
    if (!STAND_IN_HOSTS.test(target.hostname)) {
      res.writeHead(403, { "Content-Length": "0" });
      return res.end();
    }
    req.headers.host = target.host;
    req.url = target.pathname + target.search;
  }
  listener(req, res);
}

/* A throwaway certificate, made on the test machine each time; the test browser is told to accept it. */
function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kutadgu-fake-"));
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const made = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return made;
}

function start() {
  https.createServer(certificate(), listener).listen(HTTPS_PORT, "127.0.0.1");
  http.createServer(proxied).on("connect", tunnel).listen(HTTP_PORT, "127.0.0.1", () => {
    process.stdout.write(`[fake-backend] http ${HTTP_PORT}, https ${HTTPS_PORT}: ${TABLES.books.length} books, ${groups.length} sets\n`);
  });
}

if (require.main === module) start();
module.exports = { queryCatalog, quoteCart, readTable };
