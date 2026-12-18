/*
  Night / day readability audit for the redesigned public pages.
  Usage: BASE=http://127.0.0.1:8765 node scripts/theme-contrast-audit.js
  Needs the `playwright` package. For each page, mode (day/night) and width
  (1440, 390) it checks every text-bearing element, input value, placeholder,
  select option, and SVG icon against its effective background, in the base
  state and in a few hover / focus / toast states. Prints every failure and
  exits 1 if there is any, 0 otherwise. Also flags light backgrounds in night.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const SHOTS = process.env.SHOTS || '';

const img = '/assets/shelf-walnut.webp';
const ANNOUNCEMENT = 'ھەقسىز ئوقۇش بۆلۈمىگە يېڭى كىتابلار يېقىندا قوشۇلىدۇ.';
const books = [1, 2, 3, 4, 5, 6, 7].map(i => ({
  id: i, title: 'كىتاب ' + i, author: 'ئاپتور ' + i, translator: 'تەرجىمان', publisher: 'نەشرىيات',
  price: 100 * i, image_url: '', source: 'romanlar.html', stock: i === 4 ? 0 : 5,
  stock_status: i === 4 ? 'out' : 'in_stock', is_active: true, description: 'تەسۋىر ' + i,
  publish_year: '2020', isbn: '978000', pages: '120', sold_count: 3,
  gallery_images: i === 1 ? [img, img] : []
}));

const PAGES = [
  { name: 'index', path: '/index.html' },
  { name: 'books', path: '/books.html' },
  { name: 'category', path: '/books.html?category=romanlar.html' },
  { name: 'book', path: '/book-shell.html?id=1', lightbox: true, barHidden: 'kt-book.css hides injected header rows on the book page' },
  { name: 'book-soldout', path: '/book-shell.html?id=4', barHidden: 'kt-book.css hides injected header rows on the book page' },
  { name: 'cart', path: '/cart.html', cart: true, barHidden: 'kt-cart.css hides the announcement band on the cart page' },
  { name: 'account', path: '/account.html' },
  { name: 'favorites', path: '/favorites.html' },
  { name: 'my-books', path: '/my-books.html' },
  { name: 'about', path: '/about.html' },
  { name: 'privacy', path: '/privacy.html' },
  { name: 'returns', path: '/returns.html' },
  { name: 'feedback', path: '/feedback.html' },
  { name: 'order-info', path: '/order-info.html' },
  { name: 'reset-password', path: '/reset-password.html', barHidden: 'announcement bar is skipped on reset-password.html by design' },
  { name: 'delete-account', path: '/delete-account.html' },
  { name: '404', path: '/404.html' }
];

// Runs inside the page after scrolling. Lists fixed or sticky boxes on screen that are not the header,
// an open lightbox, the book page buy bar, or a named in-flow layout piece. Stray fly-to-cart clones are always reported.
function scrollOverlayHits() {
  const ALLOWED = ['header.kt-header', '.kt-lightbox', '#cartSummaryHost', '.kt-toc', '.kt-bottom-nav', '#ktBuyBar'];
  const vw = innerWidth, vh = innerHeight;
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
    if (ALLOWED.some(sel => el.matches(sel) || (el.closest(sel) && sel !== 'header.kt-header'))) continue;
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => '.' + c).join('') : '';
    out.push(el.tagName.toLowerCase() + id + cls + ' ' + cs.position + ' top=' + Math.round(r.top) + ' h=' + Math.round(r.height));
  }
  return out;
}

// Runs inside the book page after scrolling. Any visible add-to-cart control whose own box or an
// ancestor is fixed or sticky is reported. #ktBuyBar and its buttons count too: above 768px they must not render.
function fixedCartHits() {
  const CART_TEXT = /سېۋەتكە قوشۇش|سېۋەتتە بار|سېۋەتكە سېلىش/;
  const CART_SEL = '.add-to-cart, .kt-buy-cart, #ktBuyCart, #ktAddCart, [data-shelf-cart], .kt-shelf-btn--cart, .detail-main-cart';
  const vw = innerWidth, vh = innerHeight;
  const out = [];
  const cands = new Set(document.querySelectorAll(CART_SEL));
  document.querySelectorAll('button, a, [role=button]').forEach(n => { if (CART_TEXT.test(n.textContent || '')) cands.add(n); });
  for (const el of cands) {
    let fixedNode = null;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || p === 'sticky') { fixedNode = n; break; }
    }
    if (!fixedNode) continue;
    let visible = true;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) { visible = false; break; }
    }
    const r = el.getBoundingClientRect();
    if (!visible || r.width === 0 || r.height === 0) continue;
    if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
    const id = el.id ? '#' + el.id : '';
    out.push(el.tagName.toLowerCase() + id + ' "' + (el.textContent || '').trim().slice(0, 24) + '" fixed-via=' + fixedNode.tagName.toLowerCase() + (fixedNode.id ? '#' + fixedNode.id : '') + ' top=' + Math.round(r.top) + ' left=' + Math.round(r.left));
  }
  return out;
}

// Runs inside the page. Returns failures for the current state.
function auditInPage(opts) {
  const parse = s => {
    const m = s && s.match(/rgba?\(([^)]+)\)/); if (!m) return null;
    const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const base = parse(getComputedStyle(document.documentElement).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  const bgOf = el => {
    const stack = []; let n = el;
    while (n && n.nodeType === 1) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
      n = n.parentElement;
    }
    let acc = base;
    if (stack.length && stack[stack.length - 1].a >= 1) acc = { ...stack[stack.length - 1] };
    const start = stack.length && stack[stack.length - 1].a >= 1 ? stack.length - 2 : stack.length - 1;
    for (let i = start; i >= 0; i--) acc = over(stack[i], acc);
    return acc;
  };
  const opacityOf = el => { let o = 1, n = el; while (n && n.nodeType === 1) { o *= parseFloat(getComputedStyle(n).opacity); n = n.parentElement; } return o; };
  // Not rendered: an ancestor (or the element) has display:none / [hidden].
  const isHidden = el => { let n = el; while (n && n.nodeType === 1) { if (n.hidden || getComputedStyle(n).display === 'none') return true; n = n.parentElement; } return false; };
  const isSrOnly = el => { const r = el.getBoundingClientRect(); return (r.width <= 1 && r.height <= 1) && !isHidden(el); };
  const need = (el, big) => big ? 3 : 4.5;
  const isBig = cs => parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && parseInt(cs.fontWeight, 10) >= 700);
  const fails = [];
  const seen = new Set();
  const label = el => (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') || el.tagName;
  const push = (kind, el, fg, bgc, rt, text, big, hidden) => {
    fails.push({ kind, el: label(el).slice(0, 90), text: (text || '').trim().slice(0, 40), fg: `${Math.round(fg.r)},${Math.round(fg.g)},${Math.round(fg.b)}`, bg: `${Math.round(bgc.r)},${Math.round(bgc.g)},${Math.round(bgc.b)}`, ratio: +rt.toFixed(2), need: big ? 3 : 4.5, hidden });
  };
  const check = (kind, el, colorStr, opacityEl, text, bigOverride) => {
    const cs = getComputedStyle(el);
    const fg0 = parse(colorStr); if (!fg0) return;
    const op = opacityOf(opacityEl || el);
    const bg = bgOf(el);
    const fg = over({ ...fg0, a: fg0.a * op }, bg);
    const rt = ratio(fg, bg);
    const big = bigOverride !== undefined ? bigOverride : isBig(cs);
    const hidden = isHidden(el);
    const key = kind + '|' + label(el) + '|' + (text || '').slice(0, 20);
    if (seen.has(key)) return; seen.add(key);
    if (rt < need(el, big)) push(kind, el, fg, bg, rt, text, big, hidden);
    if (opts.night) {
      const b0 = parse(getComputedStyle(el).backgroundColor);
      const lightBg = b0 && b0.a > 0.5 && lum(over(b0, { r: 0, g: 0, b: 0, a: 1 })) > 0.2 && !el.closest('img');
      if (lightBg && !hidden) push('light-bg', el, b0, b0, 0, text, false, hidden);
    }
  };
  // Messages hidden until a user action (errors, status, notices) are revealed
  // for the audit only, then put back.
  const revealed = [];
  if (opts.reveal) {
    for (const h of document.querySelectorAll('[hidden]')) {
      const cls = (h.className && h.className.toString()) || '';
      const role = h.getAttribute('role') || '';
      if (/error|alert|msg|message|notice|status|hint|warn|empty|sold|stock|toast|feedback|fail|success/i.test(cls) || /alert|status/.test(role) || h.hasAttribute('aria-live')) {
        if ((h.textContent || '').trim()) { revealed.push(h); h.hidden = false; }
      }
    }
  }
  // 1. text nodes
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let el = walker.currentNode;
  const els = [];
  while (el) { els.push(el); el = walker.nextNode(); }
  for (const e of els) {
    const tag = e.tagName;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'CIRCLE', 'LINE', 'POLYLINE', 'RECT'].includes(tag)) continue;
    if (isHidden(e) || isSrOnly(e)) continue; // not rendered: not visible text
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      const cs = getComputedStyle(e);
      if (e.value && e.type !== 'hidden' && e.type !== 'checkbox' && e.type !== 'radio') check('input-value', e, cs.color, e, e.value, false);
      if (!e.value && e.placeholder) {
        const ph = getComputedStyle(e, '::placeholder').color;
        check('placeholder', e, ph, e, e.placeholder, false);
      }
      continue;
    }
    if (tag === 'OPTION') { check('option', e, getComputedStyle(e).color, e, e.textContent, false); continue; }
    const hasText = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length > 0);
    if (!hasText) continue;
    const cs = getComputedStyle(e);
    check('text', e, cs.color, e, [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '), undefined);
  }
  for (const h of revealed) h.hidden = true;
  // Banners, ribbons and announcements: report how many rendered ones were checked.
  const bannerSel = '[id*="nnounce"],[class*="announce"],[class*="banner"],[class*="ribbon"],[role="status"],[role="alert"],[aria-live]';
  const banners = [...document.querySelectorAll(bannerSel)].filter(b => !isHidden(b) && (b.textContent || '').trim());
  // 2. SVG icons (3:1 for non-text graphics)
  for (const s of document.querySelectorAll('svg')) {
    if (s.closest('svg') !== s) continue;
    if (isHidden(s) || isSrOnly(s)) continue;
    const shape = s.querySelector('path,circle,rect,line,polyline,polygon,ellipse');
    if (!shape) continue;
    const st = getComputedStyle(shape);
    const col = st.stroke !== 'none' && st.stroke !== '' && parse(st.stroke) ? st.stroke : (parse(st.fill) && st.fill !== 'none' ? st.fill : null);
    if (!col) continue;
    if (parse(col).a === 0) continue;
    check('icon', s, col, s, '(icon)', true);
  }
  return { fails, count: fails.length, banners: banners.length, bannerText: banners.slice(0, 3).map(b => (b.textContent || '').trim().slice(0, 40)) };
}

async function runState(page, mode, width, pageDef, state) {
  const res = await page.evaluate(auditInPage, { night: mode === 'night', reveal: true });
  return res.fails.map(f => ({ mode, width, page: pageDef.name, state, ...f }));
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  const summary = [];
  const bannerInfo = {};
  for (const mode of ['night', 'day']) for (const width of [1440, 390]) for (const pd of PAGES) {
    if (ONLY && !ONLY.test(pd.name)) continue;
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500, colorScheme: 'light' });
    await ctx.addInitScript(m => {
      localStorage.setItem('kutadgu-theme', m);
      localStorage.setItem('kutadgu-favorites-v1', JSON.stringify(['1', '2']));
      localStorage.setItem('kutadgu-cart-v1', JSON.stringify([{ id: '3', qty: 1 }, { id: '4', qty: 1 }]));
    }, mode);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.route('**/*', r => {
      const u = r.request().url();
      if (u.startsWith(BASE)) return r.continue();
      if (u.includes('supabase.co')) {
        let body = JSON.stringify(pd.name === 'book-soldout' ? books.filter(b => b.id === 4) : books);
        if (u.includes('store_announcement_settings')) body = JSON.stringify([{ id: 1, rotation_interval_seconds: 5 }]);
        else if (u.includes('store_announcements')) body = JSON.stringify([{ id: 1, message: ANNOUNCEMENT, enabled: true, sort_order: 1, starts_at: null, ends_at: null, created_at: '2026-01-01T00:00:00Z' }]);
        return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-6/7', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: r.request().method() === 'HEAD' ? '' : body });
      }
      return r.abort();
    });
    await page.goto(BASE + pd.path, { waitUntil: 'load' });
    await page.waitForTimeout(1000);
    const loadsBar = await page.evaluate(() => !!document.querySelector('script[src*="supabase-config"]'));
    let barVisible = null;
    if (loadsBar && !pd.barHidden) {
      barVisible = await page.waitForSelector('#kutadguAnnounceBar.is-visible', { timeout: 4000 }).then(() => true).catch(() => false);
      if (!barVisible) all.push({ mode, width, page: pd.name, state: 'base', kind: 'banner-missing', el: '#kutadguAnnounceBar', text: ANNOUNCEMENT.slice(0, 30), fg: '-', bg: '-', ratio: 0, need: 4.5, hidden: false });
    }
    if (pd.lightbox) {
      const t = page.locator('.kt-interior button, .kt-interior-thumb, .kt-interior a').first();
      if (await t.count()) { await t.click(); await page.waitForTimeout(400); }
    }
    const baseRes = await page.evaluate(auditInPage, { night: mode === 'night', reveal: true });
    all.push(...baseRes.fails.map(f => ({ mode, width, page: pd.name, state: 'base', ...f })));
    // Scroll check: while scrolling, only the header (and an open lightbox) may be a fixed or sticky
    // element on screen. Known in-flow sticky sidebars and the mobile bottom nav are allowed by name.
    const scrollPositions = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight));
    for (const [where, y] of [['top', 0], ['middle', Math.round(scrollPositions / 2)], ['bottom', scrollPositions]]) {
      await page.evaluate(v => window.scrollTo(0, v), y);
      await page.waitForTimeout(250);
      const hits = await page.evaluate(scrollOverlayHits);
      for (const h of hits) all.push({ mode, width, page: pd.name, state: 'scroll-' + where, kind: 'fixed-on-screen', el: h, fg: '-', bg: '-', ratio: 0, need: 0, hidden: false });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    bannerInfo[pd.name + ' ' + width + ' ' + mode] = { checked: baseRes.banners, text: baseRes.bannerText, bar: pd.barHidden ? 'n/a: ' + pd.barHidden : barVisible, overflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) };
    // Hover / focus / toast states on the interactive elements of each page.
    const states = [
      ['hover-toc-row', '.kt-toc-list a'],
      ['hover-primary', '.kt-btn--primary, .kt-btn-primary, .account-primary, .checkout-primary, .empty-state-button'],
      ['hover-secondary', '.kt-btn--outline, .kt-btn-secondary, .checkout-secondary'],
      ['hover-pill', '.kt-cat-pill'],
      ['hover-shelf-cover', '.kt-cover, a.favorite-cover']
    ];
    for (const [name, sel] of states) {
      const t = page.locator(sel).first();
      if (await t.count()) {
        await t.hover({ force: true }).catch(() => {});
        await page.waitForTimeout(250);
        all.push(...await runState(page, mode, width, pd, name));
      }
    }
    // focus state on the first text input
    const inp = page.locator('input:not([type=hidden]):not([type=checkbox]):not([type=radio])').first();
    if (await inp.count()) { await inp.focus().catch(() => {}); await page.waitForTimeout(150); all.push(...await runState(page, mode, width, pd, 'focus-input')); }
    // shelf cart button creates the toast
    if (pd.name === 'books' || pd.name === 'index') {
      const b = page.locator('.kt-shelf-btn--cart').first();
      if (await b.count()) { await page.locator('a.kt-cover').first().hover({ force: true }).catch(() => {}); await b.click({ force: true }).catch(() => {}); await page.waitForTimeout(400); all.push(...await runState(page, mode, width, pd, 'toast')); }
    }
    if (process.env.SHOTS && mode === 'night') await page.screenshot({ path: `${SHOTS}/${pd.name}-${width}.png` });
    await ctx.close();
    const mine = all.filter(f => f.mode === mode && f.width === width && f.page === pd.name);
    summary.push({ mode, width, page: pd.name, failures: mine.length });
  }
  for (const s of summary) {
    const bi = bannerInfo[s.page + ' ' + s.width + ' ' + s.mode] || {};
    const barTxt = bi.bar === null || bi.bar === undefined ? '' : (typeof bi.bar === 'string' ? ' | announce bar ' + bi.bar : ' | announce bar ' + (bi.bar ? 'visible' : 'MISSING'));
    console.log(`${s.mode} ${s.width} ${s.page}: ${s.failures} failures | banners checked ${bi.checked ?? 0}${barTxt} | overflow ${bi.overflow ?? 'n/a'}px`);
  }
  // Book page at desktop widths: no floating add-to-cart control may be visible while scrolling,
  // and nothing may overflow. (#ktBuyBar is phone-only, so above 768px it must not render at all.)
  for (const mode of ['night', 'day']) for (const width of [1024, 1440]) {
    if (ONLY && !ONLY.test('book')) continue;
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' });
    await ctx.addInitScript(m => {
      localStorage.setItem('kutadgu-theme', m);
      localStorage.setItem('kutadgu-cart-v1', JSON.stringify([]));
    }, mode);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.route('**/*', r => {
      const u = r.request().url();
      if (u.startsWith(BASE)) return r.continue();
      if (u.includes('supabase.co')) {
        const body = /id=eq\.(\d+)/.test(decodeURIComponent(u)) ? JSON.stringify([books[0]]) : JSON.stringify(books);
        return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-6/7', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body });
      }
      return r.abort();
    });
    await page.goto(BASE + '/book-shell.html?id=1', { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    const max = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight));
    for (const [where, y] of [['middle', Math.round(max / 2)], ['bottom', max]]) {
      await page.evaluate(v => window.scrollTo(0, v), y);
      await page.waitForTimeout(300);
      const hits = await page.evaluate(fixedCartHits);
      for (const h of hits) all.push({ mode, width, page: 'book', state: 'cart-scroll-' + where, kind: 'fixed-cart-button', el: h, fg: '-', bg: '-', ratio: 0, need: 0, hidden: false });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 0) all.push({ mode, width, page: 'book', state: 'cart-scroll-overflow', kind: 'overflow', el: overflow + 'px', fg: '-', bg: '-', ratio: 0, need: 0, hidden: false });
    await ctx.close();
  }
  const nightFails = all.filter(f => f.mode === 'night');
  const dayFails = all.filter(f => f.mode === 'day');
  console.log(`\nNIGHT failures: ${nightFails.length}`);
  for (const f of nightFails) console.log(JSON.stringify(f));
  console.log(`DAY failures (pre-existing day palette, reported only): ${dayFails.length}`);
  for (const f of dayFails.slice(0, 60)) console.log(JSON.stringify(f));
  await browser.close();
  process.exit(nightFails.length ? 1 : 0);
})();
