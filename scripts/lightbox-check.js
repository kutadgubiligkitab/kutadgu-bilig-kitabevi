/*
  Lightbox check for the book detail page.
  Usage: BASE=http://127.0.0.1:8765 node scripts/lightbox-check.js
  Opens the cover on book-shell.html (a book with interior pages and one without)
  at 1440, 1024 and 390 px in day and night, then asserts:
  - the overlay is position: fixed and covers the whole viewport
  - the image is fully inside the viewport, with a counter below it
  - the page does not scroll while the overlay is open
  - Escape closes it and focus returns to the cover
  Exits 1 on any failure.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const IMG = '/assets/shelf-walnut.webp';

function book(id, gallery) {
  return { id, title: 'كىتاب ' + id, author: 'ئاپتور', translator: 'تەرجىمان', publisher: 'نەشرىيات',
    price: 100, image_url: IMG, source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true,
    description: 'تەسۋىر', publish_year: '2020', isbn: '978000', pages: '120', gallery_images: gallery };
}
const CASES = [
  { name: 'with interior pages', id: 1, gallery: ['/assets/a.webp', '/assets/b.webp', '/assets/c.webp', '/assets/d.webp'], expectCount: '1 / 5' },
  { name: 'no interior pages', id: 2, gallery: [], expectCount: null }
];
const WIDTHS = [1440, 1024, 390];
const MODES = ['day', 'night'];

async function run(browser, c, width, mode) {
  const fails = [];
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500 });
  await ctx.addInitScript(m => localStorage.setItem('kutadgu-theme', m), mode);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await page.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith(BASE)) return r.continue();
    if (u.includes('supabase.co')) {
      const body = r.request().method() === 'HEAD' ? '' : JSON.stringify([book(c.id, c.gallery)]);
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body });
    }
    return r.abort();
  });
  await page.goto(BASE + '/book-shell.html?id=' + c.id, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.book-detail-info h1')?.textContent.trim() !== 'كىتاب', null, { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(() => { const i = document.querySelector('.book-cover-box img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 8000 }).catch(() => fails.push('cover image did not load'));
  if (c.gallery.length) await page.waitForSelector('#ktInterior:not([hidden])', { timeout: 8000 }).catch(() => fails.push('interior section did not show'));

  // Scroll down a little first, so a page scroll would be visible.
  await page.evaluate(() => window.scrollTo(0, 200));
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await page.locator('.book-cover-box img').click();
  await page.waitForSelector('.kt-lightbox', { timeout: 4000 }).catch(() => fails.push('no .kt-lightbox opened on cover click'));
  await page.waitForFunction(() => { const i = document.querySelector('.kt-lb-img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 4000 }).catch(() => fails.push('lightbox image did not load'));

  const m = await page.evaluate(() => {
    const root = document.querySelector('.kt-lightbox');
    if (!root) return null;
    const img = root.querySelector('.kt-lb-img');
    const count = root.querySelector('.kt-lb-count');
    const cs = getComputedStyle(root);
    const r = root.getBoundingClientRect();
    const ir = img.getBoundingClientRect();
    const cr = count && !count.hidden ? count.getBoundingClientRect() : null;
    return {
      position: cs.position, bg: cs.backgroundColor,
      root: [r.left, r.top, r.width, r.height], img: [ir.left, ir.top, ir.right, ir.bottom],
      vw: innerWidth, vh: innerHeight,
      bodyOverflow: getComputedStyle(document.body).overflow,
      countText: count ? count.textContent : null,
      countShown: !!count && !count.hidden,
      countBelowImage: cr ? cr.top >= ir.bottom - 1 : null
    };
  });
  if (!m) return fails;
  if (m.position !== 'fixed') fails.push('overlay position is ' + m.position + ', expected fixed');
  if (m.bg !== 'rgba(27, 23, 20, 0.95)') fails.push('overlay background is ' + m.bg);
  const cov = m.root;
  if (Math.abs(cov[0]) > 1 || Math.abs(cov[1]) > 1 || Math.abs(cov[2] - m.vw) > 1 || Math.abs(cov[3] - m.vh) > 1) fails.push('overlay does not cover the viewport: ' + JSON.stringify(cov));
  const [l, t, rr, b] = m.img;
  if (l < 0 || t < 0 || rr > m.vw + 0.5 || b > m.vh + 0.5) fails.push('image is not fully inside the viewport: ' + JSON.stringify(m.img));
  if (m.countBelowImage === false) fails.push('counter is not below the image');
  if (m.bodyOverflow !== 'hidden') fails.push('body overflow is ' + m.bodyOverflow + ', expected hidden');
  if (c.expectCount && m.countText !== c.expectCount) fails.push('counter reads "' + m.countText + '", expected "' + c.expectCount + '"');
  if (!c.expectCount && m.countShown) fails.push('counter shown for a single image');

  // While open, the page must not scroll.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.wheel(0, 400).catch(() => {});
  const scrollWhileOpen = await page.evaluate(() => window.scrollY);
  if (scrollWhileOpen !== 0) fails.push('page scrolled while the lightbox was open (scrollY ' + scrollWhileOpen + ')');
  void scrollBefore;

  if (c.expectCount) {
    await page.keyboard.press('ArrowLeft');
    const after = await page.locator('.kt-lb-count').textContent().catch(() => '');
    if (after !== '2 / 5') fails.push('ArrowLeft did not go to the next image (counter "' + after + '")');
    await page.keyboard.press('ArrowRight');
  }

  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  const closed = await page.locator('.kt-lightbox').count();
  if (closed) fails.push('Escape did not close the lightbox');
  const focusOk = await page.evaluate(() => document.activeElement && document.activeElement.matches('.book-cover-box img'));
  if (!focusOk) fails.push('focus did not return to the cover on close');

  await ctx.close();
  return fails.map(f => `${c.name} ${width}px ${mode}: ${f}`);
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  let checks = 0;
  for (const c of CASES) for (const mode of MODES) for (const w of WIDTHS) {
    checks++;
    all.push(...await run(browser, c, w, mode));
  }
  await browser.close();
  console.log(`lightbox checks: ${checks} runs, ${all.length} failures`);
  all.forEach(f => console.log('FAIL ' + f));
  process.exit(all.length ? 1 : 0);
})();
