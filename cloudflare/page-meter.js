// Page-signing meter for the preview reading Worker. One Durable Object per device and one per IP keeps the counters.
// Refused requests consume nothing. Only pages not yet counted count (a page signed again, or an overlap of two windows, is free):
//   minute:  distinct pages signed per minute, across editions (device 60, IP 120)
//   hour:    distinct pages per edition per hour (device 200, IP 300)
// A normal reader turns about one page every 2-3 seconds (20-30 new pages a minute) and stays under both minute limits; the
// hour caps stop a script that reads a whole book.
//
// A request needs both the device and the IP. The device is counted first; if the IP then refuses, the device's count is given
// back with `releasePages`, so a refused (429) request never uses up quota for pages that were not delivered.

const METER_LIMITS = { devicePagesPerMinute: 60, ipPagesPerMinute: 120, devicePagesPerEditionHour: 200, ipPagesPerEditionHour: 300 };

/** Pure decision, used by the Durable Object and by the tests. `state` is what was stored last time. */
function takePages(state, input) {
  const s = state && typeof state === "object" ? state : {};
  const minute = Math.floor(input.now / 60000);
  const hour = Math.floor(input.now / 3600000);
  const minuteSeen = new Set(s.minute === minute && Array.isArray(s.mseen) ? s.mseen : []);
  const freshMinute = input.pages.filter((p) => !minuteSeen.has(input.edition + "|" + p));
  const editions = s.hour === hour && s.editions && typeof s.editions === "object" ? s.editions : {};
  const seen = new Set(editions[input.edition] || []);
  const fresh = input.pages.filter((p) => !seen.has(p));
  if (minuteSeen.size + freshMinute.length > input.minuteLimit) return { ok: false, scope: "minute", state: s, counted: null };
  if (seen.size + fresh.length > input.hourLimit) return { ok: false, scope: "hour", state: s, counted: null };
  for (const p of freshMinute) minuteSeen.add(input.edition + "|" + p);
  for (const p of fresh) seen.add(p);
  return {
    ok: true,
    scope: null,
    // What this call added, so that it can be given back: the same minute and hour it was counted in.
    counted: { edition: input.edition, minute, hour, minutePages: freshMinute, hourPages: fresh },
    state: { minute, mseen: [...minuteSeen], hour, editions: Object.assign({}, editions, { [input.edition]: [...seen] }) },
  };
}

/** Gives back what `takePages` counted (`counted`), if its minute and hour are still the stored ones. Pure. */
function releasePages(state, counted) {
  const s = state && typeof state === "object" ? state : {};
  if (!counted || typeof counted !== "object") return s;
  const out = Object.assign({}, s);
  if (s.minute === counted.minute && Array.isArray(s.mseen)) {
    const drop = new Set((counted.minutePages || []).map((p) => counted.edition + "|" + p));
    out.mseen = s.mseen.filter((k) => !drop.has(k));
  }
  if (s.hour === counted.hour && s.editions && typeof s.editions === "object") {
    const list = Array.isArray(s.editions[counted.edition]) ? s.editions[counted.edition] : [];
    const drop = new Set(counted.hourPages || []);
    out.editions = Object.assign({}, s.editions, { [counted.edition]: list.filter((p) => !drop.has(p)) });
  }
  return out;
}

const isPageList = (v) => Array.isArray(v) && v.length <= 11 && v.every((p) => typeof p === "string" && p.length <= 200);
const isCounted = (c) => !!c && typeof c === "object" && typeof c.edition === "string" && c.edition.length <= 200 && Number.isInteger(c.minute) && Number.isInteger(c.hour) &&
  isPageList(c.minutePages) && isPageList(c.hourPages);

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
    const valid = body && typeof body.edition === "string" && body.edition.length <= 200 && isPageList(body.pages) &&
      Number.isInteger(body.minuteLimit) && Number.isInteger(body.hourLimit);
    if (!valid) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
    const r = takePages(await this.ctx.storage.get("s"), { edition: body.edition, pages: body.pages, minuteLimit: body.minuteLimit, hourLimit: body.hourLimit, now: Date.now() });
    if (r.ok) await this.ctx.storage.put("s", r.state);
    return Response.json({ ok: r.ok, scope: r.scope, counted: r.counted }, { headers: { "cache-control": "no-store" } });
  }
}

module.exports = { METER_LIMITS, takePages, releasePages, ReadingMeter };
