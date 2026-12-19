/*
  Recently viewed shelf checks (kt-recent.js, kt-home.js, kt-book.js).
  Usage: BASE=http://127.0.0.1:8765 node scripts/recent-check.js
  Supabase is mocked: books 1..20 are published (titles "كىتاب N"), 99 is unpublished,
  and any other id does not exist.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const PUBLISHED = Array.from({ length: 20 }, (_, i) => i + 1);
const fails = [];
const ok = [];
const check = (cond, msg) => (cond ? ok : fails).push(msg);

function bookRow(id) {
  return { id, title: 'كىتاب ' + id, author: 'ئاپتور ' + id, price: 100 + id, image_url: null,
    source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'تەسۋىر',
    publisher: '', translator: '', publish_year: '', isbn: '', pages: '', gallery_images: [] };
}

async function routeSupabase(ctx) {
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(BASE)) return route.continue();
    if (!url.includes('supabase.co')) return route.abort();
    const decoded = decodeURIComponent(url);
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json',
      headers: { 'content-range': '0-0/1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' },
      body: JSON.stringify(body) });
    const inList = /id=in\.\(([^)]*)\)/.exec(decoded);
    if (inList && /\/rest\/v1\/books/.test(decoded)) {
      const wanted = inList[1].split(',').map(s => s.trim());
      return json(wanted.filter(id => PUBLISHED.includes(Number(id))).map(id => bookRow(Number(id))));
    }
    const eq = /id=eq\.(\d+)/.exec(decoded);
    if (eq && /\/rest\/v1\/books/.test(decoded)) {
      const id = Number(eq[1]);
      return json(PUBLISHED.includes(id) ? [bookRow(id)] : []);
    }
    return json([]);
  });
}

async function newCtx(browser, width, init) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await routeSupabase(ctx);
  if (init) await ctx.addInitScript(init);
  return ctx;
}

async function viewBook(ctx, id) {
  const page = await ctx.newPage();
  await page.goto(BASE + '/book-shell.html?id=' + id, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.body.classList.contains('kt-book-loading'), null, { timeout: 15000 });
  await page.waitForTimeout(150);
  await page.close();
}

async function homeShelf(ctx) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const r = document.getElementById('shelfRecent');
    return r && (r.hidden || r.querySelector('.kt-meta-item'));
  }, null, { timeout: 15000 });
  await page.waitForTimeout(250);
  const state = await page.evaluate(() => {
    const r = document.getElementById('shelfRecent');
    const titles = Array.from(r.querySelectorAll('.kt-meta-title')).map(n => n.textContent.trim());
    return { hidden: r.hidden, titles, afterRecommended: r.previousElementSibling && r.previousElementSibling.id === 'shelfRecommended', heading: (r.querySelector('h2') || {}).textContent };
  });
  return { page, state, errors };
}

const ids = (titles) => titles.map(t => t.replace('كىتاب ', ''));
const stored = (page) => page.evaluate(() => localStorage.getItem('kutadgu-recent'));

(async () => {
  const browser = await chromium.launch();

  /* 1. Views recorded, newest first, moved to front on revisit */
  {
    const ctx = await newCtx(browser, 1440);
    for (const id of [1, 2, 3]) await viewBook(ctx, id);
    let h = await homeShelf(ctx);
    check(JSON.stringify(ids(h.state.titles)) === JSON.stringify(['3', '2', '1']), 'views 1,2,3 show newest first: ' + JSON.stringify(ids(h.state.titles)));
    check(h.state.afterRecommended, 'recent shelf sits directly after the first main shelf');
    check(h.state.heading === 'يېقىندا كۆرگەنلىرىم', 'heading text is correct');
    await viewBook(ctx, 1);
    const s = await stored(h.page);
    check(s === JSON.stringify(['1', '3', '2']), 'revisiting 1 moves it to the front without duplicates: ' + s);
    h.page.on('pageerror', () => {});
    await h.page.close();
    h = await homeShelf(ctx);
    check(JSON.stringify(ids(h.state.titles)) === JSON.stringify(['1', '3', '2']), 'shelf order after revisit: ' + JSON.stringify(ids(h.state.titles)));
    check(h.errors.length === 0, 'home page has no page errors');
    await ctx.close();
  }

  /* 2. Thirteen views keep twelve, newest first */
  {
    const ctx = await newCtx(browser, 1440);
    for (let id = 1; id <= 13; id++) await viewBook(ctx, id);
    const page = await ctx.newPage();
    await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
    const s = JSON.parse(await stored(page));
    check(s.length === 12, '13 views keep 12 ids (got ' + s.length + ')');
    check(s[0] === '13' && !s.includes('1'), 'the oldest view (1) is dropped and 13 is first');
    await ctx.close();
  }

  /* 3. Deleted and unpublished ids are dropped from the shelf and from storage */
  {
    const ctx = await newCtx(browser, 1440, () => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('kutadgu-recent', JSON.stringify(['5', '999', '99', '4'])); sessionStorage.setItem('seeded', '1'); } } catch (e) {} });
    const h = await homeShelf(ctx);
    check(JSON.stringify(ids(h.state.titles)) === JSON.stringify(['5', '4']), 'deleted (999) and unpublished (99) ids are dropped: ' + JSON.stringify(ids(h.state.titles)));
    check(JSON.parse(await stored(h.page)).join() === '5,4', 'dead ids removed from storage: ' + (await stored(h.page)));
    await ctx.close();
  }

  /* 4. Clear hides the shelf, it stays hidden after reload, no confirm dialog */
  {
    const ctx = await newCtx(browser, 1440, () => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('kutadgu-recent', JSON.stringify(['2', '1'])); sessionStorage.setItem('seeded', '1'); } } catch (e) {} });
    const h = await homeShelf(ctx);
    let dialogs = 0;
    h.page.on('dialog', (d) => { dialogs++; d.dismiss(); });
    await h.page.click('#shelfRecentClear');
    await h.page.waitForFunction(() => document.getElementById('shelfRecent').hidden === true, null, { timeout: 3000 });
    check(dialogs === 0, 'clear shows no confirm dialog');
    check((await stored(h.page)) === null, 'clear removes the stored list');
    await h.page.reload({ waitUntil: 'domcontentloaded' });
    await h.page.waitForTimeout(400);
    check(await h.page.evaluate(() => document.getElementById('shelfRecent').hidden), 'shelf stays hidden after reload');
    await ctx.close();
  }

  /* 5. Empty storage: no shelf, no heading, no message */
  {
    const ctx = await newCtx(browser, 1440);
    const h = await homeShelf(ctx);
    check(h.state.hidden === true, 'empty storage hides the shelf');
    await ctx.close();
  }

  /* 6. Storage throwing does not break the book page or the home page */
  {
    const throwing = () => {
      const boom = () => { throw new Error('storage blocked'); };
      Object.defineProperty(window, 'localStorage', { get() { return { getItem: boom, setItem: boom, removeItem: boom, clear: boom, key: boom, length: 0 }; } });
    };
    const ctx = await newCtx(browser, 1440, throwing);
    const errors = [];
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    await page.goto(BASE + '/book-shell.html?id=2', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.body.classList.contains('kt-book-loading'), null, { timeout: 15000 });
    const title = await page.evaluate(() => (document.querySelector('h1') || {}).textContent || '');
    check(title.includes('كىتاب 2'), 'book page renders with storage throwing');
    await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    const homeOk = await page.evaluate(() => !!document.getElementById('shelfRecent') && document.getElementById('shelfRecent').hidden === true);
    check(homeOk, 'home page loads with storage throwing and hides the shelf');
    check(errors.length === 0, 'no page errors with storage throwing: ' + errors.join(' | '));
    await ctx.close();
  }

  /* 7. Layout: no overflow, shelf rows fit, at 1440px and 390px */
  for (const width of [1440, 390]) {
    const ctx = await newCtx(browser, width, () => { try { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('kutadgu-recent', JSON.stringify(['1','2','3','4','5','6','7','8','9','10','11','12'])); sessionStorage.setItem('seeded', '1'); } } catch (e) {} });
    const h = await homeShelf(ctx);
    const overflow = await h.page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
    check(overflow === 0, width + 'px home overflow ' + overflow + 'px');
    check(h.state.titles.length === 12, width + 'px shows 12 recent books');
    await ctx.close();
  }

  await browser.close();
  console.log('recent checks: ' + ok.length + ' passed, ' + fails.length + ' failed');
  ok.forEach(m => console.log('  ok   ' + m));
  fails.forEach(m => console.log('  FAIL ' + m));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
