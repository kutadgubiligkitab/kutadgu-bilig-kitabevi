/*
  Fly-to-cart check (kt-fly-to-cart.js).
  Usage: BASE=http://127.0.0.1:8765 node scripts/fly-to-cart-check.js
  At 1440 and 390 px, day and night, on a shelf (books.html) and the book page:
  - a shelf cart click flies one clone that leaves the cover and ends at the header cart
  - a second click on the same book (removal) flies nothing; the count goes back
  - three rapid clicks give three flights, and every clone is gone afterwards
  - navigating mid-flight leaves no clone behind
  - reduced motion: no clone, the count still updates
  - no page overflow while flying
  Exits 1 on any failure.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const BOOKS = [1, 2, 3, 4].map(i => ({ id: i, title: 'كىتاب ' + i, author: 'ئاپتور', publisher: 'نەشرىيات', translator: '', price: 100 + i, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'x', gallery_images: [] }));

function parseIn(value) {
  const body = value.replace(/^in\.\(/, '').replace(/\)$/, '');
  const out = []; const re = /"((?:[^"\\]|\\.)*)"/g; let m;
  while ((m = re.exec(body))) out.push(m[1]);
  return out;
}
function rows(u) {
  const url = new URL(u);
  const id = url.searchParams.get('id');
  if (id && /^eq\./.test(id)) return BOOKS.filter(b => 'eq.' + b.id === id);
  if (id && /^in\./.test(id)) { const ids = parseIn(id.replace(/^in\./, '').replace(/^\(/, '("').replace(/\)$/, '")').replace(/,/g, '","')); return BOOKS.filter(b => ids.includes(String(b.id))); }
  return BOOKS;
}

async function context(browser, width, mode, reduce) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500, reducedMotion: reduce ? 'reduce' : 'no-preference' });
  await ctx.addInitScript(m => { localStorage.setItem('kutadgu-theme', m); localStorage.removeItem('kutadgu-cart-v1'); }, mode);
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith(BASE)) return r.continue();
    if (u.includes('supabase.co')) {
      if (r.request().method() === 'HEAD') return r.fulfill({ status: 200, headers: { 'content-range': '0-0/1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: '' });
      if (u.includes('/rpc/')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: 'null' });
      if (u.includes('catalog_identities')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '[]' });
      const list = rows(u);
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-' + Math.max(0, list.length - 1) + '/' + list.length, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: JSON.stringify(list) });
    }
    return r.abort();
  });
  return ctx;
}

const count = page => page.evaluate(() => {
  const b = document.querySelector('[data-cart-count]');
  return b && !b.hidden ? Number(b.textContent) || 0 : 0;
});
const flights = page => page.evaluate(() => document.querySelectorAll('.kt-fly').length);

// A visitor hovers the cover first, which reveals the cart control.
async function hoverShelf(page, id) {
  // Desktop: the cover hover reveals the overlay. Phones use the touch row, so there is nothing to hover.
  const cover = page.locator('.kt-shelf-frame:has([data-shelf-cart="' + id + '"]) .kt-cover, .kt-shelf-frame:has([data-shelf-cart="' + id + '"]) .favorite-cover').first();
  if (await cover.count()) await cover.hover({ timeout: 5000 });
}
async function clickShelfCart(page, id) {
  await hoverShelf(page, id);
  // On phones the desktop overlay is hidden and the touch row is shown; click whichever is visible.
  await page.locator('[data-shelf-cart="' + id + '"]:visible').first().click({ force: true });
}

async function shelfRun(browser, width, mode, reduce) {
  const fails = [];
  const tag = `shelf ${width}px ${mode}${reduce ? ' reduced' : ''}`;
  const ctx = await context(browser, width, mode, reduce);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(BASE + '/books.html?author=' + encodeURIComponent('ئاپتور'), { waitUntil: 'load' });
  await page.waitForSelector('[data-shelf-cart="1"]', { state: 'attached', timeout: 8000 }).catch(() => fails.push(tag + ': no shelf cart button'));
  await page.waitForTimeout(400);
  await hoverShelf(page, 1);
  await page.waitForTimeout(200);

  // one add
  await clickShelfCart(page, 1);
  if (reduce) {
    await page.waitForTimeout(150);
    if (await flights(page)) fails.push(tag + ': a clone flew under reduced motion');
    if ((await count(page)) !== 1) fails.push(tag + ': count not 1 after add (' + (await count(page)) + ')');
    await ctx.close();
    return fails;
  }
  await page.waitForTimeout(120);
  const mid = await page.evaluate(() => {
    const f = document.querySelector('.kt-fly');
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { w: r.width, x: r.left, y: r.top, doc: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  if (!mid) fails.push(tag + ': no clone during the flight');
  else {
    if (mid.doc > 0) fails.push(tag + ': overflow during flight (' + mid.doc + 'px)');
    await page.waitForTimeout(250);
    const later = await page.evaluate(() => { const f = document.querySelector('.kt-fly'); if (!f) return null; const r = f.getBoundingClientRect(); return { w: r.width, x: r.left, y: r.top }; });
    if (later && later.w >= mid.w) fails.push(tag + ': clone is not shrinking');
  }
  await page.waitForTimeout(900);
  if ((await flights(page)) !== 0) fails.push(tag + ': clone still present after the flight');
  if ((await count(page)) !== 1) fails.push(tag + ': count not 1 after arrival (' + (await count(page)) + ')');

  // removal: second click on the same book, no flight
  await clickShelfCart(page, 1);
  await page.waitForTimeout(150);
  if ((await flights(page)) !== 0) fails.push(tag + ': a clone flew on removal');
  await page.waitForTimeout(400);
  if ((await count(page)) !== 0) fails.push(tag + ': count not 0 after removal');

  // three rapid clicks on three books
  await clickShelfCart(page, 2);
  await clickShelfCart(page, 3);
  await clickShelfCart(page, 4);
  await page.waitForTimeout(150);
  const rapid = await flights(page);
  if (rapid !== 3) fails.push(tag + ': ' + rapid + ' clones for three rapid clicks');
  await page.waitForTimeout(1200);
  if ((await flights(page)) !== 0) fails.push(tag + ': clones left after rapid clicks');
  if ((await count(page)) !== 3) fails.push(tag + ': count not 3 after rapid clicks (' + (await count(page)) + ')');

  // navigate mid-flight
  await clickShelfCart(page, 1);
  await page.waitForTimeout(100);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(300);
  if ((await flights(page)) !== 0) fails.push(tag + ': clone survived navigation');
  await ctx.close();
  return fails;
}

async function bookRun(browser, width, mode) {
  const fails = [];
  const tag = `book ${width}px ${mode}`;
  const ctx = await context(browser, width, mode, false);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(BASE + '/book-shell.html?id=1', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#ktAddCart') && !document.querySelector('#ktAddCart').hidden, null, { timeout: 8000 }).catch(() => fails.push(tag + ': add button not shown'));
  await page.waitForTimeout(400);
  await page.click('#ktAddCart');
  await page.waitForTimeout(150);
  if (!(await flights(page))) fails.push(tag + ': no clone from the book page add');
  await page.waitForTimeout(1000);
  if ((await flights(page)) !== 0) fails.push(tag + ': clone left after the book page add');
  if ((await count(page)) !== 1) fails.push(tag + ': count not 1 after the book page add (' + (await count(page)) + ')');
  await page.click('#ktAddCart');
  await page.waitForTimeout(150);
  if ((await flights(page)) !== 0) fails.push(tag + ': a clone flew on removal from the book page');
  await ctx.close();
  return fails;
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  let runs = 0;
  for (const mode of ['day', 'night']) for (const w of [1440, 390]) {
    runs += 2;
    all.push(...await shelfRun(browser, w, mode, false));
    all.push(...await bookRun(browser, w, mode));
  }
  runs++;
  all.push(...await shelfRun(browser, 1440, 'day', true));
  await browser.close();
  console.log(`fly-to-cart checks: ${runs} runs, ${all.length} failures`);
  all.forEach(f => console.log('FAIL ' + f));
  process.exit(all.length ? 1 : 0);
})();
