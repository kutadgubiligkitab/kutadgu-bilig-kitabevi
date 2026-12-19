/*
  my-books.html: the favorites count updates at once, without a reload, after a removal from the
  favorites tab and after an addition from the newest tab.
  Usage: BASE=http://127.0.0.1:8765 node scripts/my-books-favorites-count-check.js
  Only Supabase is mocked. Guest favorites are seeded in localStorage (kutadgu-favorites-v1).
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const fails = [];
const ok = [];
const check = (cond, msg) => (cond ? ok : fails).push(msg);

function book(id) {
  return { id, title: 'كىتاب ' + id, author: 'ئاپتور ' + id, price: 100 + (id % 50), image_url: '/assets/shelf-walnut.webp',
    source: 'romanlar.html', category: 'رومانلار', stock: 5, stock_status: 'in_stock', is_active: true, submission_status: 'approved',
    description: 'تەسۋىر', publisher: '', translator: '', publish_year: '', isbn: '', pages: '', gallery_images: [] };
}
const LIST = Array.from({ length: 8 }, (_, i) => book(800 + i));

async function mockAll(ctx) {
  await ctx.route((url) => url.hostname.endsWith('supabase.co'), async (route) => {
    const url = route.request().url();
    const decoded = decodeURIComponent(url);
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json',
      headers: { 'content-range': '0-' + (LIST.length - 1) + '/' + LIST.length, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' },
      body: JSON.stringify(body) });
    if (url.includes('query_public_book_catalog')) {
      const items = LIST.map((b) => ({ kind: 'book', id: b.id, title: b.title, author: b.author, price: b.price, category: b.category, source: b.source,
        image_url: b.image_url, gallery_images: [], is_active: true, stock: 5, stock_status: 'in_stock', submission_status: 'approved', unit_key: 'book:' + b.id, href: '/book/' + b.id }));
      return json({ items, total: items.length, has_more: false });
    }
    if (/\/rest\/v1\/books/.test(decoded)) {
      const eq = /id=eq\.(\d+)/.exec(decoded);
      if (eq) return json([book(Number(eq[1]))]);
      const inList = /id=in\.\(([^)]*)\)/.exec(decoded);
      if (inList) return json(inList[1].split(',').map((x) => book(Number(x))));
      return json(LIST);
    }
    return json([]);
  });
}

const favCount = (page) => page.evaluate(() => {
  const tab = document.querySelector('[data-mybooks-tab="favorites"] [data-mybooks-count="favorites"]');
  const card = document.querySelector('[data-mybooks-count="favorites"]:not(b)');
  return { tab: tab ? tab.textContent.trim() : null, card: card ? card.textContent.trim() : null };
});

async function run(browser, width) {
  const tag = width + 'px';
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await mockAll(ctx);
  await ctx.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('kutadgu-favorites-v1', JSON.stringify(['800', '801', '802']));
    }
    window.__loadMarker = (window.__loadMarker || 0) + 1;
  });
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.goto(BASE + '/my-books.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-mybooks-tab="favorites"]', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('[data-mybooks-count="favorites"]') && document.querySelector('[data-mybooks-count="favorites"]').textContent.trim() === '3', null, { timeout: 15000 });
  let c = await favCount(page);
  check(c.card === '3' && c.tab === '3', tag + ': starts at 3 favorites (card ' + c.card + ', tab ' + c.tab + ')');

  // Removal on the favorites tab.
  await page.click('[data-mybooks-tab="favorites"]');
  await page.waitForSelector('button[data-shelf-fav="800"]', { timeout: 15000 });
  await page.click('button[data-shelf-fav="800"]', { force: true });
  await page.waitForFunction(() => {
    const t = document.querySelector('[data-mybooks-tab="favorites"] [data-mybooks-count="favorites"]');
    return t && t.textContent.trim() === '2';
  }, null, { timeout: 5000 }).catch(() => {});
  c = await favCount(page);
  check(c.card === '2' && c.tab === '2', tag + ': removal from the favorites tab updates the count at once (card ' + c.card + ', tab ' + c.tab + ')');

  // Addition from the newest tab.
  await page.click('[data-mybooks-tab="newest"]');
  await page.waitForSelector('button[data-shelf-fav="805"]', { timeout: 15000 });
  await page.click('button[data-shelf-fav="805"]', { force: true });
  await page.waitForFunction(() => {
    const t = document.querySelector('[data-mybooks-tab="favorites"] [data-mybooks-count="favorites"]');
    return t && t.textContent.trim() === '3';
  }, null, { timeout: 5000 }).catch(() => {});
  c = await favCount(page);
  check(c.card === '3' && c.tab === '3', tag + ': addition from the newest tab updates the count at once (card ' + c.card + ', tab ' + c.tab + ')');

  const loads = await page.evaluate(() => window.__loadMarker);
  check(loads === 1, tag + ': no reload happened during the changes (page loads: ' + loads + ')');
  check(errors.length === 0, tag + ': no page errors: ' + errors.join(' | '));
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  for (const width of [1440, 390]) await run(browser, width);
  await browser.close();
  console.log('my-books favorites count checks: ' + ok.length + ' passed, ' + fails.length + ' failed');
  ok.forEach((m) => console.log('  ok   ' + m));
  fails.forEach((m) => console.log('  FAIL ' + m));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
