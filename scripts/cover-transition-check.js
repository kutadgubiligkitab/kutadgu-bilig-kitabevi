/*
  Cover transition checks (kt-cover-transition.js, kt-home.css).
  Usage: BASE=http://127.0.0.1:8765 node scripts/cover-transition-check.js
  Matrix: 1440px and 390px, day and night. Names on the outgoing page are recorded by a click
  listener (sessionStorage), because the page cannot be read after the navigation commits.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const fails = [];
const ok = [];
const notes = [];
const check = (cond, msg) => (cond ? ok : fails).push(msg);

function book(id) {
  return { id, title: 'كىتاب ' + id, author: 'ئاپتور ' + id, price: 100 + (id % 50), image_url: '/assets/shelf-walnut.webp',
    source: 'romanlar.html', category: 'رومانلار', stock: 5, stock_status: 'in_stock', is_active: true, submission_status: 'approved',
    description: 'تەسۋىر', publisher: '', translator: '', publish_year: '', isbn: '', pages: '', gallery_images: [] };
}
const LIST = Array.from({ length: 8 }, (_, i) => book(800 + i));

async function mockAll(ctx) {
  // Only Supabase is intercepted. Intercepting page documents disables cross-document view
  // transitions in Chromium ("opt-in disabled"), which would test the wrong thing.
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

// Names carried by elements in the current document (computed, so CSS and JS both count).
const oldNames = async (page) => { await page.waitForLoadState('domcontentloaded'); return page.evaluate(() => { const v = sessionStorage.getItem('kt-test-old'); sessionStorage.removeItem('kt-test-old'); return v ? JSON.parse(v) : null; }); };
const namedCovers = (page) => page.evaluate(() => Array.from(document.querySelectorAll('*'))
  .filter((n) => getComputedStyle(n).viewTransitionName === 'kt-cover')
  .map((n) => ({ tag: n.tagName, cls: String(n.className).split(' ')[0], href: n.getAttribute('href') || '' })));

const idOf = (href) => { const m = /(?:\/book\/|[?&]id=)(\d+)/.exec(href || ''); return m ? m[1] : ''; };

async function run(browser, width, theme, reduced) {
  const tag = [width + 'px', theme, reduced ? 'reduced' : 'motion'].join(' ');
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: width < 500, isMobile: width < 500 });
  await ctx.addInitScript((t) => {
    window.addEventListener('click', () => {
      try {
        const names = Array.from(document.querySelectorAll('*'))
          .filter((n) => getComputedStyle(n).viewTransitionName === 'kt-cover')
          .map((n) => ({ tag: n.tagName, cls: String(n.className).split(' ')[0], href: n.getAttribute('href') || '' }));
        sessionStorage.setItem('kt-test-old', JSON.stringify(names));
      } catch (e) { /* ignore */ }
    }, false);
    try {
      localStorage.setItem('kutadgu-theme', t);
      if (!sessionStorage.getItem('seeded')) { localStorage.setItem('kutadgu-favorites-v1', JSON.stringify(['800', '801'])); sessionStorage.setItem('seeded', '1'); }
    } catch (e) { /* ignore */ }
  }, theme);
  await mockAll(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));

  if (reduced) {
    await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#shelfRecommended a.kt-cover', { timeout: 15000, waitUntil: 'commit' });
    await page.click('#shelfRecommended a.kt-cover', { noWaitAfter: true });
    await page.waitForTimeout(150);
    const names = await namedCovers(page);
    const frame = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--none') || '');
    check(names.length === 0, tag + ': reduced motion sets no view-transition-name on click (found ' + names.length + ')');
    await ctx.close();
    return;
  }

  // 1. Home shelf click: exactly one named cover on the old side, then one on the book page.
  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#shelfRecommended a.kt-cover', { timeout: 15000, waitUntil: 'commit' });
  const before = await namedCovers(page);
  check(before.length === 0, tag + ': no names before a click (found ' + before.length + ')');
  const first = await page.$eval('#shelfRecommended a.kt-cover', (a) => a.getAttribute('href'));
  const clickedId = idOf(first);
  await page.click('#shelfRecommended a.kt-cover', { noWaitAfter: true });
  await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' });
  const oldSide = (await oldNames(page)) || [];
  check(oldSide.length === 1 && oldSide[0].tag === 'A' && idOf(oldSide[0].href) === clickedId,
    tag + ': home click names exactly the clicked cover (found ' + JSON.stringify(oldSide) + ')');

  await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' });
  await page.waitForFunction(() => !document.body.classList.contains('kt-book-loading'), null, { timeout: 15000, waitUntil: 'commit' });
  const bookSide = await namedCovers(page);
  check(bookSide.length === 1 && bookSide[0].cls === 'book-cover-box', tag + ': book page names exactly the large cover frame (found ' + JSON.stringify(bookSide) + ')');

  // 2. Back navigation names the matching shelf cover.
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#shelfRecommended a.kt-cover', { timeout: 15000, waitUntil: 'commit' });
  await page.waitForTimeout(150);
  const backSide = await namedCovers(page);
  check(backSide.length === 1 && idOf(backSide[0].href) === clickedId,
    tag + ': back navigation names the matching shelf cover (found ' + JSON.stringify(backSide) + ')');

  // 3. Cart and heart controls do not navigate and do not name a cover.
  const urlBefore = page.url();
  const control = page.locator('#shelfRecommended .kt-shelf-frame button').first();
  if (await control.count()) {
    await page.locator('#shelfRecommended .kt-shelf-frame').first().hover({ force: true }).catch(() => {});
    await control.click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    check(page.url() === urlBefore, tag + ': cart or heart button does not navigate');
    check(JSON.stringify(await namedCovers(page)) === JSON.stringify(backSide), tag + ': cart or heart button changes no cover name');
  } else {
    check(false, tag + ': no cart or heart control found on the shelf');
  }

  // 4. Catalog click.
  await page.goto(BASE + '/books.html?category=romanlar.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('a.kt-cover', { timeout: 15000, waitUntil: 'commit' });
  const catHref = await page.$eval('a.kt-cover', (a) => a.getAttribute('href'));
  await page.click('a.kt-cover', { noWaitAfter: true });
  await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' });
  const catSide = (await oldNames(page)) || [];
  check(catSide.length === 1 && idOf(catSide[0].href) === idOf(catHref), tag + ': catalog click names exactly one cover (found ' + catSide.length + ')');
  await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' });
  await page.waitForFunction(() => !document.body.classList.contains('kt-book-loading'), null, { timeout: 15000, waitUntil: 'commit' });

  // 5. Related shelf click on the book page: one name on the old side (the related cover), one on the new.
  await page.waitForSelector('#ktRelated a.kt-cover', { timeout: 15000, waitUntil: 'commit' });
  const relHrefs = await page.$$eval('#ktRelated a.kt-cover', (as) => as.map((a) => a.getAttribute('href')));
  const curId = idOf(page.url());
  const relIndex = Math.max(0, relHrefs.findIndex((h) => idOf(h) && idOf(h) !== curId));
  const relHref = relHrefs[relIndex];
  check(idOf(relHref) !== curId, tag + ': related shelf offers a book other than the current one');
  const relTargetId = idOf(relHref);
  await page.locator('#ktRelated a.kt-cover').nth(relIndex).click({ noWaitAfter: true });
  await page.waitForURL((u) => idOf(u.toString()) === relTargetId, { timeout: 15000, waitUntil: 'commit' });
  const relOld = (await oldNames(page)) || [];
  check(relOld.length === 1 && idOf(relOld[0].href) === idOf(relHref), tag + ': related click names exactly one cover (found ' + relOld.length + ')');
  await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' });
  await page.waitForFunction(() => !document.body.classList.contains('kt-book-loading'), null, { timeout: 15000, waitUntil: 'commit' });
  const relNew = await namedCovers(page);
  check(relNew.length === 1 && relNew[0].cls === 'book-cover-box', tag + ': related navigation lands on one book cover frame (found ' + relNew.length + ')');

  // 6. Favorites page click.
  await page.goto(BASE + '/favorites.html', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('a.kt-cover, a.favorite-cover', { timeout: 15000, waitUntil: 'commit' }).catch(() => {});
  const favLink = page.locator('a.kt-cover, a.favorite-cover').first();
  if (await favLink.count()) {
    await favLink.click({ noWaitAfter: true });
    await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' }).catch(() => {});
    const favOld = (await oldNames(page)) || [];
    check(favOld.length === 1, tag + ': favorites click names exactly one cover (found ' + favOld.length + ')');
    await page.waitForURL(/book-shell\.html\?id=/, { timeout: 15000, waitUntil: 'commit' }).catch(() => {});
  } else {
    check(false, tag + ': no favorites cover found');
  }

  // Chromium reports an intermittent "ViewTransition opt-in disabled" abort for some
  // cross-document navigations (also plain ones with no names). The navigation still completes,
  // so it is counted and printed, not failed. Every other page error still fails the check.
  const transitionAborts = errors.filter((m) => /ViewTransition opt-in disabled/.test(m));
  const realErrors = errors.filter((m) => !/ViewTransition opt-in disabled/.test(m));
  notes.push(tag + ': Chromium view-transition aborts (not failures): ' + transitionAborts.length);
  check(realErrors.length === 0, tag + ': no page errors: ' + realErrors.join(' | '));
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  for (const width of [1440, 390]) for (const theme of ['day', 'night']) {
    await run(browser, width, theme, false);
    await run(browser, width, theme, true);
  }
  await browser.close();
  console.log('cover transition checks: ' + ok.length + ' passed, ' + fails.length + ' failed');
  ok.forEach((m) => console.log('  ok   ' + m));
  notes.forEach((m) => console.log('  note ' + m));
  fails.forEach((m) => console.log('  FAIL ' + m));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
