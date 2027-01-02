// Page-signing meter for the reading Worker. One Durable Object per device and one per IP keeps the counters.
// Refused requests consume nothing. Only pages not yet counted count (a page signed again, or an overlap of two windows, is free):
//   minute:  distinct pages signed per minute, across editions (device 60, IP 120)
//   hour:    distinct pages per edition per hour (device 200, IP 300)
// A normal reader turns about one page every 2-3 seconds (20-30 new pages a minute) and stays under both minute limits; the
// hour caps stop a script that reads a whole book.
//
// Each request has an owner (a random id). A page is counted once. While a request may still be refunded, it is recorded as a pending
// owner of each page; after OWNER_GRACE_MS its ownership collapses into one committed marker per page. A refund (`releasePages`)
// removes only the refunding request's pending ownership, and a page stays counted while any owner or committed marker remains.
// So a refund can never remove pages another request received, and the stored record stays bounded.
//
// A request needs both the device and the IP. The device is counted first; if the IP then refuses (or fails), the device's
// ownership is given back with `releasePages`, so a refused (429) request never uses up quota for pages that were not delivered.

const METER_LIMITS = { devicePagesPerMinute: 60, ipPagesPerMinute: 120, devicePagesPerEditionHour: 200, ipPagesPerEditionHour: 300 };

// A request keeps its ownership of a page only while it may still be refunded (the same request, seconds at most).
// After this grace window its ownership is collapsed into one committed marker for the page, so the stored record stays bounded
// no matter how many times a page is signed again.
const OWNER_GRACE_MS = 30000;

// One page's record: { c: committed (already delivered, cannot be refunded), o: [{ id, t }] pending owners }.
// A plain list of owner ids (the older format) is read as pending owners from long ago, so they collapse on the next take.
function entryOf(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) return { c: !!v.c, o: Array.isArray(v.o) ? v.o : [] };
  return { c: false, o: Array.isArray(v) ? v.map((id) => ({ id: String(id), t: 0 })) : [] };
}

/** Collapses owners older than the grace window into the committed marker. Pure. */
function collapse(entry, now) {
  let committed = entry.c;
  const pending = [];
  for (const x of entry.o) {
    if (now - x.t > OWNER_GRACE_MS) committed = true; else pending.push(x);
  }
  return { c: committed, o: pending };
}

/** Adds `owner` as a pending owner of a page (after collapsing). Each owner is listed once. */
function addOwner(entry, owner, now) {
  const e = collapse(entry, now);
  return { c: e.c, o: e.o.filter((x) => x.id !== owner).concat([{ id: owner, t: now }]) };
}

/** Removes one request's ownership. Returns the new entry, or null when the page is no longer counted (nothing owns it, nothing committed). */
function dropOwner(entry, owner) {
  const o = entry.o.filter((x) => x.id !== owner);
  if (o.length === 0 && !entry.c) return null;
  return { c: entry.c, o: o };
}

/** Pure decision, used by the Durable Object and by the tests. `state` is what was stored last time. */
function takePages(state, input) {
  const s = state && typeof state === "object" ? state : {};
  const owner = String(input.owner || "");
  const now = input.now;
  const minute = Math.floor(now / 60000);
  const hour = Math.floor(now / 3600000);
  const minuteOn = s.minute === minute;
  const hourOn = s.hour === hour;
  const mseen = new Set(minuteOn && Array.isArray(s.mseen) ? s.mseen : []);
  const mownIn = minuteOn && s.mown && typeof s.mown === "object" ? s.mown : {};
  const editions = hourOn && s.editions && typeof s.editions === "object" ? s.editions : {};
  const hownIn = hourOn && s.hown && typeof s.hown === "object" ? s.hown : {};
  const seen = new Set(editions[input.edition] || []);
  const minuteKeys = input.pages.map((p) => input.edition + "|" + p);
  const freshMinute = minuteKeys.filter((k) => !mseen.has(k));
  const fresh = input.pages.filter((p) => !seen.has(p));
  if (mseen.size + freshMinute.length > input.minuteLimit) return { ok: false, scope: "minute", state: s, counted: null };
  if (seen.size + fresh.length > input.hourLimit) return { ok: false, scope: "hour", state: s, counted: null };

  const nextMown = {};
  for (const k of Object.keys(mownIn)) nextMown[k] = collapse(entryOf(mownIn[k]), now);
  for (const k of minuteKeys) { mseen.add(k); nextMown[k] = addOwner(nextMown[k] || { c: false, o: [] }, owner, now); }
  const nextHownEdition = {};
  const ehIn = hownIn[input.edition] && typeof hownIn[input.edition] === "object" ? hownIn[input.edition] : {};
  for (const p of Object.keys(ehIn)) nextHownEdition[p] = collapse(entryOf(ehIn[p]), now);
  for (const p of input.pages) { seen.add(p); nextHownEdition[p] = addOwner(nextHownEdition[p] || { c: false, o: [] }, owner, now); }
  const nextHown = Object.assign({}, hownIn, { [input.edition]: nextHownEdition });

  return {
    ok: true,
    scope: null,
    // What this request was given, so that its ownership can be given back: the same minute and hour it was counted in.
    counted: { edition: input.edition, owner: owner, minute: minute, hour: hour, pages: input.pages.slice() },
    state: {
      minute: minute, mseen: [...mseen], mown: nextMown,
      hour: hour, editions: Object.assign({}, editions, { [input.edition]: [...seen] }), hown: nextHown
    },
  };
}

/** Gives back one request's ownership of the pages it was counted for (`counted`). A page is removed once nothing owns it. Pure. */
function releasePages(state, counted) {
  const s = state && typeof state === "object" ? state : {};
  if (!counted || typeof counted !== "object" || !counted.owner) return s;
  const owner = counted.owner;
  const out = Object.assign({}, s);
  if (s.minute === counted.minute && s.mown && typeof s.mown === "object") {
    const mown = Object.assign({}, s.mown);
    const mseen = new Set(Array.isArray(s.mseen) ? s.mseen : []);
    for (const p of counted.pages) {
      const k = counted.edition + "|" + p;
      if (!mown[k]) continue;
      const next = dropOwner(entryOf(mown[k]), owner);
      if (next) mown[k] = next; else { delete mown[k]; mseen.delete(k); }
    }
    out.mown = mown;
    out.mseen = [...mseen];
  }
  if (s.hour === counted.hour && s.hown && typeof s.hown === "object" && s.hown[counted.edition]) {
    const eh = Object.assign({}, s.hown[counted.edition]);
    const list = new Set(Array.isArray(s.editions && s.editions[counted.edition]) ? s.editions[counted.edition] : []);
    for (const p of counted.pages) {
      if (!eh[p]) continue;
      const next = dropOwner(entryOf(eh[p]), owner);
      if (next) eh[p] = next; else { delete eh[p]; list.delete(p); }
    }
    out.hown = Object.assign({}, s.hown, { [counted.edition]: eh });
    out.editions = Object.assign({}, s.editions, { [counted.edition]: [...list] });
  }
  return out;
}

/**
 * A day's distinct keys, at most `limit` of them. A key already counted that day stays allowed. Pure; `state` is what was
 * stored last time, and a new day starts empty.
 */
function takeDaily(state, input) {
  const s = state && state.day === input.day && Array.isArray(state.seen) ? state : { day: input.day, seen: [] };
  if (s.seen.includes(input.key)) return { ok: true, state: s };
  if (s.seen.length >= input.limit) return { ok: false, state: s };
  return { ok: true, state: { day: input.day, seen: s.seen.concat([input.key]) } };
}

/* Searches with no results (search-miss.js). One object, named SEARCH_METER_NAME, counts everyone, so these limits hold
 * across all of Cloudflare's locations. Only accepted searches are kept, as [time, caller]; the caller is a keyed hash. */
const SEARCH_METER_NAME = "search-miss:all";
const SEARCH_LIMITS = { perMinute: 60, perDay: 3000, callerPerDay: 100 };   // "day" is the 24 hours before the request
const DAY_MS = 86400000;

function recentSearches(state, now) {
  return Array.isArray(state) ? state.filter((hit) => hit[0] > now - DAY_MS) : [];
}

/** Pure decision. A refused search is not counted. */
function takeSearch(state, input) {
  const hits = recentSearches(state, input.now);
  const refused = (scope) => ({ ok: false, scope: scope, state: hits });
  if (hits.filter((hit) => hit[1] === input.caller).length >= SEARCH_LIMITS.callerPerDay) return refused("caller_day");
  if (hits.length >= SEARCH_LIMITS.perDay) return refused("day");
  if (hits.filter((hit) => hit[0] > input.now - 60000).length >= SEARCH_LIMITS.perMinute) return refused("minute");
  return { ok: true, scope: null, state: hits.concat([[input.now, input.caller]]) };
}

const isPageList = (v) => Array.isArray(v) && v.length <= 11 && v.every((p) => typeof p === "string" && p.length <= 200);
const isOwner = (o) => typeof o === "string" && o.length >= 8 && o.length <= 100;
const isCounted = (c) => !!c && typeof c === "object" && typeof c.edition === "string" && c.edition.length <= 200 && isOwner(c.owner) &&
  Number.isInteger(c.minute) && Number.isInteger(c.hour) && isPageList(c.pages);

class ReadingMeter {
  constructor(ctx) {
    this.ctx = ctx;
    this.queue = Promise.resolve();
  }
  // Requests are handled one at a time, so the read-decide-write below cannot interleave with another request.
  fetch(request) {
    const run = this.queue.then(() => this.handle(request));
    this.queue = run.catch(() => undefined);
    return run;
  }
  async handle(request) {
    const body = await request.json().catch(() => null);
    if (body && body.op === "release") {
      if (!isCounted(body.counted)) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
      await this.ctx.storage.put("s", releasePages(await this.ctx.storage.get("s"), body.counted));
      return Response.json({ ok: true, scope: null }, { headers: { "cache-control": "no-store" } });
    }
    if (body && body.op === "search") {
      if (typeof body.caller !== "string" || !/^[0-9a-f]{32}$/.test(body.caller)) {
        return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
      }
      const t = takeSearch(await this.ctx.storage.get("m"), { caller: body.caller, now: Date.now() });
      if (t.ok) await this.ctx.storage.put("m", t.state);
      return Response.json({ ok: t.ok, scope: t.scope }, { headers: { "cache-control": "no-store" } });
    }
    if (body && body.op === "search-purge") {
      const left = recentSearches(await this.ctx.storage.get("m"), Date.now());
      if (left.length) await this.ctx.storage.put("m", left); else await this.ctx.storage.delete("m");
      return Response.json({ ok: true, scope: null }, { headers: { "cache-control": "no-store" } });
    }
    if (body && body.op === "day") {
      const ok = typeof body.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day) && typeof body.key === "string" && body.key.length > 0 &&
        body.key.length <= 100 && Number.isInteger(body.limit) && body.limit > 0 && body.limit <= 1000;
      if (!ok) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
      const d = takeDaily(await this.ctx.storage.get("d"), body);
      if (d.ok) await this.ctx.storage.put("d", d.state);
      return Response.json({ ok: d.ok, scope: d.ok ? null : "day" }, { headers: { "cache-control": "no-store" } });
    }
    const valid = body && typeof body.edition === "string" && body.edition.length <= 200 && isPageList(body.pages) && isOwner(body.owner) &&
      Number.isInteger(body.minuteLimit) && Number.isInteger(body.hourLimit);
    if (!valid) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
    const r = takePages(await this.ctx.storage.get("s"), { owner: body.owner, edition: body.edition, pages: body.pages, minuteLimit: body.minuteLimit, hourLimit: body.hourLimit, now: Date.now() });
    if (r.ok) await this.ctx.storage.put("s", r.state);
    return Response.json({ ok: r.ok, scope: r.scope, counted: r.counted }, { headers: { "cache-control": "no-store" } });
  }
}

module.exports = { METER_LIMITS, SEARCH_LIMITS, SEARCH_METER_NAME, takePages, releasePages, takeDaily, takeSearch, ReadingMeter };
