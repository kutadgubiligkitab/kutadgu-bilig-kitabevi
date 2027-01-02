import publicBook from "../kutadgu-public-book.js";
import publicVolumeGroup from "../kutadgu-public-volume-group.js";
import listing from "../kutadgu-category-listing.js";
import sitemap from "../kutadgu-sitemap.js";
import seo from "../kutadgu-book-seo.js";
import aiSearch from "../kutadgu-ai-search.js";
import preview from "./preview-dispatch.js";
import currency from "./currency.js";
import reading from "./reading-api.js";
import searchMiss from "./search-miss.js";
// The page-signing meter (Durable Object class named in wrangler.jsonc).
import { ReadingMeter } from "./page-meter.js";
export { ReadingMeter };

export default {
  // Every hour: remove uploaded reading covers that no book came to use, and old no-result searches and their counts.
  // Every 6 hours: also refresh the exchange rates kept
  // in KV (used only to show an estimate next to the lira price), and finish removing the files of deleted reading books.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(reading.sweepUnusedCovers(env, { fetchImpl: globalThis.fetch.bind(globalThis) }).catch(() => null));
    ctx.waitUntil(searchMiss.sweep(env, { fetchImpl: globalThis.fetch.bind(globalThis) }).catch(() => null));
    if (new Date((event && event.scheduledTime) || Date.now()).getUTCHours() % 6 !== 0) return;
    ctx.waitUntil(currency.refresh(env, globalThis.fetch.bind(globalThis), Date.now()).catch(() => null));
    ctx.waitUntil(reading.sweepDeletedBooks(env, { fetchImpl: globalThis.fetch.bind(globalThis) }).catch(() => null));
  },
  async fetch(request, env) {
    try {
      return await preview.dispatch(request, env, {
        publicBook,
        publicVolumeGroup,
        listing,
        sitemap,
        seo,
        aiSearch,
        fetchImpl: globalThis.fetch.bind(globalThis)
      });
    } catch (err) {
      return new Response("preview failed", {
        status: 503,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store"
        }
      });
    }
  }
};
