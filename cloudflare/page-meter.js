// Page-signing meter for the reading Worker. One Durable Object per device and one per IP keeps the counters.
// Refused requests consume nothing. Only pages not yet counted count (a page signed again, or an overlap of two windows, is free):
//   minute:  distinct pages signed per minute, across editions (device 60, IP 120)
//   hour:    distinct pages per edition per hour (device 200, IP 300)
// A normal reader turns about one page every 2-3 seconds (20-30 new pages a minute) and stays under both minute limits; the
// hour caps stop a script that reads a whole book.
//
// Each request has an owner (a random id). A page is counted once, but every request that was given it is recorded as an owner
// of that page. A refund (`releasePages`) removes only the refunding request's ownership, and a page stays counted while any
// other request still owns it. So a refund can never remove pages another request received.
//
// A request needs both the device and the IP. The device is counted first; if the IP then refuses (or fails), the device's
// ownership is given back with `releasePages`, so a refused (429) request never uses up quota for pages that were not delivered.

const METER_LIMITS = { devicePagesPerMinute: 60, ipPagesPerMinute: 120, devicePagesPerEditionHour: 200, ipPagesPerEditionHour: 300 };

function addOwner(list, owner) {
  const cur = Array.isArray(list) ? list : [];
  return cur.includes(owner) ? cur : cur.concat([owner]);
}

function dropOwner(list, owner) {
  return (Array.isArray(list) ? list : []).filter((o) => o !== owner);
}

/** Pure decision, used by the Durable Object and by the tests. `state` is what was stored last time. */
function takePages(state, input) {
  const s = state && typeof state === "object" ? state : {};
  const owner = String(input.owner || "");
  const minute = Math.floor(input.now / 60000);
  const hour = Math.floor(input.now / 3600000);
  const minuteOn = s.minute === minute;
  const hourOn = s.hour === hour;
  const mseen = new Set(minuteOn && Array.isArray(s.mseen) ? s.mseen : []);
  const mown = minuteOn && s.mown && typeof s.mown === "object" ? s.mown : {};
  const editions = hourOn && s.editions && typeof s.editions === "object" ? s.editions : {};
  const hown = hourOn && s.hown && typeof s.hown === "object" ? s.hown : {};
  const seen = new Set(editions[input.edition] || []);
  const minuteKeys = input.pages.map((p) => input.edition + "|" + p);
  const freshMinute = minuteKeys.filter((k) => !mseen.has(k));
  const fresh = input.pages.filter((p) => !seen.has(p));
  if (mseen.size + freshMinute.length > input.minuteLimit) return { ok: false, scope: "minute", state: s, counted: null };
  if (seen.size + fresh.length > input.hourLimit) return { ok: false, scope: "hour", state: s, counted: null };

  const nextMown = Object.assign({}, mown);
  for (const k of minuteKeys) { mseen.add(k); nextMown[k] = addOwner(nextMown[k], owner); }
  const nextHownEdition = Object.assign({}, hown[input.edition] || {});
  for (const p of input.pages) { seen.add(p); nextHownEdition[p] = addOwner(nextHownEdition[p], owner); }
  const nextHown = Object.assign({}, hown, { [input.edition]: nextHownEdition });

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

/** Gives back one request's ownership of the pages it was counted for (`counted`). A page is removed once no request owns it. Pure. */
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
      const rest = dropOwner(mown[k], owner);
      if (rest.length) mown[k] = rest; else { delete mown[k]; mseen.delete(k); }
    }
    out.mown = mown;
    out.mseen = [...mseen];
  }
  if (s.hour === counted.hour && s.hown && typeof s.hown === "object" && s.hown[counted.edition]) {
    const eh = Object.assign({}, s.hown[counted.edition]);
    const list = new Set(Array.isArray(s.editions && s.editions[counted.edition]) ? s.editions[counted.edition] : []);
    for (const p of counted.pages) {
      if (!eh[p]) continue;
      const rest = dropOwner(eh[p], owner);
      if (rest.length) eh[p] = rest; else { delete eh[p]; list.delete(p); }
    }
    out.hown = Object.assign({}, s.hown, { [counted.edition]: eh });
    out.editions = Object.assign({}, s.editions, { [counted.edition]: [...list] });
  }
  return out;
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
    const valid = body && typeof body.edition === "string" && body.edition.length <= 200 && isPageList(body.pages) && isOwner(body.owner) &&
      Number.isInteger(body.minuteLimit) && Number.isInteger(body.hourLimit);
    if (!valid) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
    const r = takePages(await this.ctx.storage.get("s"), { owner: body.owner, edition: body.edition, pages: body.pages, minuteLimit: body.minuteLimit, hourLimit: body.hourLimit, now: Date.now() });
    if (r.ok) await this.ctx.storage.put("s", r.state);
    return Response.json({ ok: r.ok, scope: r.scope, counted: r.counted }, { headers: { "cache-control": "no-store" } });
  }
}

module.exports = { METER_LIMITS, takePages, releasePages, ReadingMeter };
