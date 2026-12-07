// Page-signing meter for the preview reading Worker. Every signed window page counts (a window of 11 pages is 11 pages).
// One Durable Object per device and one per IP keeps the counters. Refused requests consume nothing.
//   minute:  pages signed per minute (device 30, IP 60)
//   hour:    distinct pages per edition per hour (device 200, IP 300): refreshing a page's URL does not count twice
// A normal reader (2-3 pages a minute, a window around the page) stays far below all four.

const METER_LIMITS = { devicePagesPerMinute: 30, ipPagesPerMinute: 60, devicePagesPerEditionHour: 200, ipPagesPerEditionHour: 300 };

/** Pure decision, used by the Durable Object and by the tests. `state` is what was stored last time. */
function takePages(state, input) {
  const s = state && typeof state === "object" ? state : {};
  const minute = Math.floor(input.now / 60000);
  const hour = Math.floor(input.now / 3600000);
  const count = s.minute === minute ? s.count || 0 : 0;
  const editions = s.hour === hour && s.editions && typeof s.editions === "object" ? s.editions : {};
  const seen = new Set(editions[input.edition] || []);
  const fresh = input.pages.filter((p) => !seen.has(p));
  if (count + input.pages.length > input.minuteLimit) return { ok: false, scope: "minute", state: s };
  if (seen.size + fresh.length > input.hourLimit) return { ok: false, scope: "hour", state: s };
  for (const p of fresh) seen.add(p);
  return { ok: true, scope: null, state: { minute, count: count + input.pages.length, hour, editions: Object.assign({}, editions, { [input.edition]: [...seen] }) } };
}

class ReadingMeter {
  constructor(ctx) {
    this.ctx = ctx;
    this.queue = Promise.resolve();
  }
  // Requests are handled one at a time, so the read-decide-write below cannot interleave with another request.
  fetch(request) {
    const run = this.queue.then(() => this.take(request));
    this.queue = run.catch(() => undefined);
    return run;
  }
  async take(request) {
    const body = await request.json().catch(() => null);
    const valid = body && typeof body.edition === "string" && body.edition.length <= 200 && Array.isArray(body.pages) && body.pages.length <= 11 &&
      body.pages.every((p) => typeof p === "string" && p.length <= 200) && Number.isInteger(body.minuteLimit) && Number.isInteger(body.hourLimit);
    if (!valid) return Response.json({ ok: false, scope: "invalid" }, { status: 400, headers: { "cache-control": "no-store" } });
    const r = takePages(await this.ctx.storage.get("s"), { edition: body.edition, pages: body.pages, minuteLimit: body.minuteLimit, hourLimit: body.hourLimit, now: Date.now() });
    if (r.ok) await this.ctx.storage.put("s", r.state);
    return Response.json({ ok: r.ok, scope: r.scope }, { headers: { "cache-control": "no-store" } });
  }
}

module.exports = { METER_LIMITS, takePages, ReadingMeter };
