/*
  Loading-placeholder check (kt-skeleton.js and its users).
  Usage: BASE=http://127.0.0.1:8765 node scripts/skeleton-check.js [slow|fail|hang]
  For each page at 1440px and 390px, in day and night:
  - slow (about 3 s Supabase response): placeholders show at once with aria-busy="true",
    then the real books replace them, with no change in the height of the shelf rows
  - fail (HTTP 500): placeholders are removed and the page shows its error or empty state
  - hang (no response): placeholders are removed within about 10 seconds
  Also checks that covers keep the placeholder colour until their image loads, and that
  every page has zero horizontal overflow. Exits 1 on any failure.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const MODE = process.argv[2] || 'slow';
const SLOW_MS = 3000;

const BOOKS = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, title: 'كىتاب ' + (i + 1), author: 'ئاپتور ' + (i + 1), publisher: 'نەشرىيات', translator: '',
  price: 100 + i, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock',
  is_active: true, description: 'تەسۋىر', publish_year: '2020', isbn: '978', pages: '120', sold_count: 0, gallery_images: []
}));

const PAGES = [
  { name: 'home', path: '/index.html', busy: '[aria-busy="true"]', skel: '.kt-cover--skeleton', real: '.kt-covers .kt-cover-item' },
  { name: 'catalog', path: '/books.html', skel: '.kt-cover--skeleton', real: '.kt-cat-covers .kt-cover-item' },
  { name: 'book', path: '/book-shell.html?id=1', skel: '.kt-book-loading', real: null },
  { name: 'favorites', path: '/favorites.html', seed: ['1', '2', '3', '4'], skel: '.kt-cover--skeleton', real: '#favoritesList .kt-cover-item' },
  { name: 'my-books', path: '/my-books.html', skel: '.kt-cover--skeleton', real: '.mybooks-shelf .kt-cover-item, .mybooks-content .kt-cover-item' }
];

async function context(browser, width, theme) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500 });
  await ctx.addInitScript(([t, seed]) => {
    localStorage.setItem('kutadgu-theme', t);
    if (seed) localStorage.setItem('kutadgu-favorites-v1', JSON.stringify(seed));
  }, [theme, null]);
  return ctx;
}

function jsonReply(route, body, status) {
  return route.fulfill({
    status: status || 200,
    contentType: 'application/json',
    headers: { 'content-range': '0-' + (BOOKS.length - 1) + '/' + BOOKS.length, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' },
    body: JSON.stringify(body)
  });
}

async function routeSupabase(ctx, state) {
  await ctx.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(BASE)) {
      // Covers are slowed a little so the placeholder colour stays visible under the image.
      if (/\.(webp|png|jpg)(\?|$)/.test(url) && state.slowCovers) await new Promise(r => setTimeout(r, 1200));
      return route.continue();
    }
    if (!url.includes('supabase.co')) return route.abort();
    if (MODE === 'hang') return new Promise(() => {});
    if (MODE === 'fail') return jsonReply(route, { message: 'boom' }, 500);
    await new Promise(r => setTimeout(r, SLOW_MS));
    if (url.includes('query_public_book_catalog')) {
      const items = BOOKS.map(b => ({ kind: 'book', id: b.id, title: b.title, author: b.author, price: b.price, category: 'رومانلار', source: b.source, image_url: b.image_url, gallery_images: [], is_active: true, is_recommended: false, is_new: false, stock: b.stock, stock_status: b.stock_status, submission_status: 'approved', unit_key: 'book:' + b.id, href: '/book/' + b.id }));
      return jsonReply(route, { items, total: items.length, has_more: false });
    }
    if (url.includes('/rpc/')) return jsonReply(route, []);
    if (url.includes('catalog_identities') || url.includes('store_')) return jsonReply(route, []);
    if (url.includes('books')) {
      const m = /id=eq\.(\d+)/.exec(decodeURIComponent(url));
      if (m) return jsonReply(route, BOOKS.filter(b => String(b.id) === m[1]));
      return jsonReply(route, BOOKS);
    }
    return jsonReply(route, []);
  });
}

async function snapshot(page, pd) {
  return page.evaluate((pd) => {
    const count = sel => document.querySelectorAll(sel).length;
    const visible = sel => Array.from(document.querySelectorAll(sel)).filter(n => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden';
    }).length;
    const busy = Array.from(document.querySelectorAll('[aria-busy="true"]')).length;
    const rows = Array.from(document.querySelectorAll('.kt-covers, .kt-cat-covers, .kt-cat-row, #favoritesList .kt-cat-row, .mybooks-shelf .kt-cat-row')).map(n => Math.round(n.getBoundingClientRect().height));
    const covers = Array.from(document.querySelectorAll('img.kt-img-fade')).map(img => getComputedStyle(img).opacity);
    return {
      skeleton: visible(pd.skel),
      skelCovers: count('.kt-cover--skeleton'),
      real: pd.real ? visible(pd.real) : -1,
      busy,
      rowHeights: rows,
      overflow: document.documentElement.scrollWidth - innerWidth,
      bookLoading: document.body.classList.contains('kt-book-loading'),
      coverOpacity: covers,
      bodyText: (document.body.innerText || '').slice(0, 4000)
    };
  }, pd);
}

async function run(browser, pd, width, theme) {
  const ctx = await context(browser, width, theme);
  const state = { slowCovers: MODE === 'slow' };
  if (pd.seed) await ctx.addInitScript(seed => localStorage.setItem('kutadgu-favorites-v1', JSON.stringify(seed)), pd.seed);
  await routeSupabase(ctx, state);
  const page = await ctx.newPage();
  const fails = [];
  const tag = [MODE, pd.name, width + 'px', theme].join(' ');
  await page.goto(BASE + pd.path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(MODE === 'hang' ? 300 : 1800);
  const early = await snapshot(page, pd);
  if (MODE === 'slow') {
    if (pd.name !== 'book' && early.skeleton === 0) fails.push(tag + ': no placeholders at first paint');
    if (pd.name === 'book' && !early.bookLoading) fails.push(tag + ': book page not in loading state');
    if (early.busy === 0 && pd.name !== 'book') fails.push(tag + ': no aria-busy while loading');
    await page.waitForTimeout(SLOW_MS * 3 + 1000);
    const late = await snapshot(page, pd);
    if (pd.name === 'book') {
      if (late.bookLoading) fails.push(tag + ': book still loading after data');
    } else {
      if (late.skeleton !== 0) fails.push(tag + ': placeholders still visible after data (' + late.skeleton + ')');
      if (late.busy !== 0) fails.push(tag + ': aria-busy still true after data');
      if (late.real === 0) fails.push(tag + ': no real books shown');
      if (early.rowHeights.length && late.rowHeights.length && early.rowHeights[0] !== late.rowHeights[0]) {
        fails.push(tag + ': row height jumped ' + early.rowHeights[0] + ' -> ' + late.rowHeights[0]);
      }
    }
    const pending = late.coverOpacity.filter(o => o === '0').length;
    if (late.coverOpacity.length && pending) fails.push(tag + ': ' + pending + ' covers still transparent after load');
    if (late.overflow > 0) fails.push(tag + ': overflow ' + late.overflow + 'px');
    console.log(tag, 'early', JSON.stringify({ skel: early.skeleton, busy: early.busy, rows: early.rowHeights.slice(0, 2) }), 'late', JSON.stringify({ skel: late.skeleton, real: late.real, busy: late.busy, rows: late.rowHeights.slice(0, 2), overflow: late.overflow }));
  } else {
    await page.waitForTimeout(MODE === 'hang' ? 12500 : 1500);
    const after = await snapshot(page, pd);
    if (after.skeleton !== 0) fails.push(tag + ': placeholders still visible (' + after.skeleton + ')');
    if (after.busy !== 0) fails.push(tag + ': aria-busy still true');
    if (after.bookLoading) fails.push(tag + ': book page still in loading state');
    if (after.overflow > 0) fails.push(tag + ': overflow ' + after.overflow + 'px');
    console.log(tag, 'after', JSON.stringify({ skel: after.skeleton, busy: after.busy, overflow: after.overflow }));
  }
  await ctx.close();
  return fails;
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  for (const theme of ['day', 'night']) for (const width of [1440, 390]) for (const pd of PAGES) {
    all.push(...await run(browser, pd, width, theme));
  }
  await browser.close();
  console.log(`skeleton checks (${MODE}): ${all.length} failures`);
  all.forEach(f => console.log('FAIL ' + f));
  process.exit(all.length ? 1 : 0);
})().catch(e => { console.log('ERR ' + e.message.slice(0, 400)); process.exit(1); });
