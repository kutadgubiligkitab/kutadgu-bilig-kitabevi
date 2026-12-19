/*
  Author / publisher links on the book page and the catalog name filter.
  Usage: BASE=http://127.0.0.1:8765 node scripts/catalog-name-filter-check.js
  Mocks Supabase so it can filter by an exact name (with the same in.(...) query shape the
  catalog sends). Checks, at 1440 and 390 px in day and night:
  - the book page author and publisher links point to books.html?author= / ?publisher=
  - following the link lists exactly the matching books (a stray space in the stored name still matches)
    under the heading «<name> نىڭ كىتابلىرى» with the count and a «بارلىق كىتابلار» link
  - a name with no books shows the Uyghur empty message, not a 404
  - the book page search and «ھەممىسىنى كۆرۈش» links use books.html on the preview host
  Exits 1 on any failure.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const AUTHOR = 'نۇرمۇھەممەد ئۆمەر ئۇچقۇن';
const PUBLISHER = 'شىنجاڭ خەلق سەھىيە نەشرىياتى';
const BOOKS = [
  { id: 1, title: 'كىتاب 1', author: AUTHOR, publisher: PUBLISHER, translator: '', price: 100, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'x', gallery_images: [] },
  { id: 2, title: 'كىتاب 2', author: ' ' + AUTHOR + ' ', publisher: PUBLISHER, translator: '', price: 110, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'x', gallery_images: [] },
  { id: 3, title: 'كىتاب 3', author: AUTHOR + ' ۋە باشقىلار', publisher: PUBLISHER, translator: '', price: 120, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'x', gallery_images: [] },
  { id: 4, title: 'كىتاب 4', author: 'باشقا ئاپتور', publisher: 'باشقا نەشرىيات', translator: '', price: 130, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: 'x', gallery_images: [] }
];

// Exact match on the stored value, as PostgREST would do for author=in.("a","b").
function parseIn(value) {
  const body = value.replace(/^in\.\(/, '').replace(/\)$/, '');
  const out = []; const re = /"((?:[^"\\]|\\.)*)"/g; let m;
  while ((m = re.exec(body))) out.push(m[1].replace(/\\(.)/g, '$1'));
  return out;
}
function query(u) {
  const url = new URL(u);
  const id = url.searchParams.get('id');
  if (id && /^eq\./.test(id)) return BOOKS.filter(b => 'eq.' + b.id === id);
  if (id && /^in\./.test(id)) return BOOKS.filter(b => parseIn(id.replace(/^in\./, '').replace(/^\(/, '("').replace(/\)$/, '")').replace(/,/g, '","')).includes(String(b.id)) || id.includes('(' + b.id + ')'));
  const author = url.searchParams.get('author');
  const publisher = url.searchParams.get('publisher');
  const translator = url.searchParams.get('translator');
  return BOOKS.filter(b =>
    (!author || parseIn(author).includes(b.author)) &&
    (!publisher || parseIn(publisher).includes(b.publisher)) &&
    (!translator || parseIn(translator).includes(b.translator)));
}

async function context(browser, width, mode) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500 });
  await ctx.addInitScript(m => localStorage.setItem('kutadgu-theme', m), mode);
  await ctx.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith(BASE)) return r.continue();
    if (u.includes('supabase.co')) {
      if (r.request().method() === 'HEAD') return r.fulfill({ status: 200, headers: { 'content-range': '0-0/1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: '' });
      if (u.includes('catalog_identities')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '[]' });
      if (u.includes('/rpc/')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: 'null' });
      const rows = query(u);
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-' + Math.max(0, rows.length - 1) + '/' + rows.length, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: JSON.stringify(rows) });
    }
    return r.abort();
  });
  return ctx;
}

async function run(browser, width, mode) {
  const fails = [];
  const tag = `${width}px ${mode}`;
  const ctx = await context(browser, width, mode);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);

  // 1. book page links
  await page.goto(BASE + '/book-shell.html?id=1', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.book-detail-info h1')?.textContent.trim() !== 'كىتاب', null, { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('.book-credit-all').length >= 2, null, { timeout: 8000 }).catch(() => {});
  const links = await page.evaluate(() => [...document.querySelectorAll('.book-credit-all')].map(a => a.getAttribute('href')));
  const wantAuthor = '/books.html?author=' + encodeURIComponent(AUTHOR);
  const wantPublisher = '/books.html?publisher=' + encodeURIComponent(PUBLISHER);
  if (!links.includes(wantAuthor)) fails.push(`${tag}: author pill href is ${JSON.stringify(links)}, expected ${wantAuthor}`);
  if (!links.includes(wantPublisher)) fails.push(`${tag}: publisher pill href missing (${JSON.stringify(links)})`);
  const crumb = await page.getAttribute('#ktCrumbCategory', 'href');
  const searchAction = await page.getAttribute('form.kt-search', 'action');
  const related = await page.getAttribute('#ktRelatedAll', 'href');
  if (searchAction !== '/books.html') fails.push(`${tag}: search action is ${searchAction}`);
  if (crumb !== '/romanlar.html' && crumb !== '/books.html') fails.push(`${tag}: breadcrumb is ${crumb}`);
  if (related && related !== '/books.html' && !related.endsWith('.html')) fails.push(`${tag}: related all link is ${related}`);

  // 2. follow the author link
  await page.goto(BASE + wantAuthor, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('a[href*="book-shell.html?id="]').length > 0 || /ھېچ|تاپالمىدۇق|يوق/.test(document.querySelector('#catList')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const heading = await page.textContent('#catTitle');
  if (heading.trim() !== AUTHOR + ' نىڭ كىتابلىرى') fails.push(`${tag}: heading is "${heading}"`);
  const ids = await page.$$eval('a[href*="book-shell.html?id="]', as => as.map(a => (a.getAttribute('href').match(/id=(\d+)/) || [])[1]).filter(Boolean));
  const idSet = [...new Set(ids)].sort();
  if (JSON.stringify(idSet) !== JSON.stringify(['1', '2'])) fails.push(`${tag}: listed ids ${JSON.stringify(idSet)}, expected 1,2 (book 3 is "X and others", not an exact match)`);
  const sub = await page.textContent('#catSub');
  if (!/2 كىتاب/.test(sub)) fails.push(`${tag}: count line is "${sub}"`);
  const clearVisible = await page.isVisible('.kt-cat-clear');
  if (!clearVisible) fails.push(`${tag}: «بارلىق كىتابلار» link not visible`);
  const clearHref = await page.getAttribute('.kt-cat-clear', 'href');
  if (!/(^|\/)books\.html$/.test(clearHref || '')) fails.push(`${tag}: clear link href ${clearHref}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) fails.push(`${tag}: overflow ${overflow}px`);

  // 3. category pill keeps the name filter
  const pill = await page.$('#catPills a[href*="category="]');
  if (pill) {
    const href = await pill.getAttribute('href');
    if (!href.includes('author=')) fails.push(`${tag}: category pill drops the author filter (${href})`);
  }

  // 4. a publisher with no books: empty message
  await page.goto(BASE + '/books.html?publisher=' + encodeURIComponent('نامەلۇم نەشرىيات'), { waitUntil: 'load' });
  await page.waitForSelector('.kt-cat-state', { timeout: 8000 }).catch(() => fails.push(`${tag}: no empty message for an unknown publisher`));
  const empty = await page.textContent('.kt-cat-state').catch(() => '');
  if (empty && !/تېپىلمىدى|يوق/.test(empty)) fails.push(`${tag}: empty message is "${empty}"`);
  const status = await page.evaluate(() => document.title);
  if (/404|Not Found/i.test(status)) fails.push(`${tag}: page title looks like a 404`);

  await ctx.close();
  return fails;
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  let runs = 0;
  for (const mode of ['day', 'night']) for (const w of [1440, 390]) { runs++; all.push(...await run(browser, w, mode)); }
  await browser.close();
  console.log(`catalog name-filter checks: ${runs} runs, ${all.length} failures`);
  all.forEach(f => console.log('FAIL ' + f));
  process.exit(all.length ? 1 : 0);
})();
