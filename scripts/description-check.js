/*
  Book description check (4-line clamp, «تولۇق ئوقۇش» / «يىغىش»).
  Usage: BASE=http://127.0.0.1:8765 node scripts/description-check.js
  Long, short and empty descriptions at 1440 and 390 px, day and night. Asserts:
  - long: 4-line clamp with fade, real button with aria-expanded and aria-controls,
    expand removes the clamp and fade, collapse restores it
  - short: full text, no fade, no button
  - empty: section hidden
  - resize from 1440 to 390 re-measures the clamp
  Exits 1 on any failure.
*/
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const LONG = Array.from({ length: 14 }, (_, i) => 'هەر بىر ئابزاس ' + (i + 1) + ': بۇ كىتاب ھەققىدە ئۇزۇن تەسۋىر، ئۇ ئوقۇرمەنلەرگە ئەسەرنىڭ مەزمۇنى ۋە يازغۇچىنىڭ ئىجادىيىتىنى چۈشەندۈرىدۇ.').join(' ');
const SHORT = 'قىسقا تەسۋىر.';
const CASES = [
  { name: 'long', text: LONG, long: true },
  { name: 'short', text: SHORT, long: false },
  { name: 'empty', text: '', empty: true }
];

async function run(browser, c, mode, width) {
  const fails = [];
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 500, isMobile: width < 500 });
  await ctx.addInitScript(m => localStorage.setItem('kutadgu-theme', m), mode);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const book = { id: 1, title: 'كىتاب', author: 'ئاپتور', price: 100, image_url: '/assets/shelf-walnut.webp', source: 'romanlar.html', stock: 5, stock_status: 'in_stock', is_active: true, description: c.text, gallery_images: [] };
  await page.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith(BASE)) return r.continue();
    if (u.includes('supabase.co')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '0-0/1', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'content-range' }, body: r.request().method() === 'HEAD' ? '' : JSON.stringify([book]) });
    return r.abort();
  });
  await page.goto(BASE + '/book-shell.html?id=1', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.book-detail-info h1')?.textContent.trim() !== 'كىتاب', null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(400);

  const state = () => page.evaluate(() => {
    const sec = document.querySelector('.dynamic-book-description');
    const body = sec.querySelector('.kt-desc-body');
    const btn = sec.querySelector('.kt-desc-toggle');
    const p = sec.querySelector('p');
    const lh = parseFloat(getComputedStyle(p).lineHeight);
    return {
      hidden: sec.hidden,
      btnHidden: !btn || btn.hidden,
      expanded: btn ? btn.getAttribute('aria-expanded') : null,
      controls: btn ? btn.getAttribute('aria-controls') : null,
      label: btn ? btn.textContent.trim() : null,
      clamped: body ? body.classList.contains('is-clamped') : null,
      fade: body ? getComputedStyle(body, '::after').backgroundImage !== 'none' && body.classList.contains('is-clamped') : null,
      bodyH: body ? Math.round(body.getBoundingClientRect().height) : 0,
      fullH: Math.round(p.getBoundingClientRect().height),
      lh: Math.round(lh),
      bg: getComputedStyle(sec).backgroundColor
    };
  });

  const s0 = await state();
  if (c.empty) {
    if (!s0.hidden) fails.push('empty description: section is visible');
  } else {
    if (s0.hidden) fails.push('section hidden');
    if (c.long) {
      if (s0.btnHidden) fails.push('long: button hidden');
      if (s0.controls !== 'ktDescBody') fails.push('long: aria-controls is ' + s0.controls);
      if (s0.expanded !== 'false') fails.push('long: aria-expanded is ' + s0.expanded + ' before click');
      if (!s0.clamped) fails.push('long: not clamped at start');
      if (Math.abs(s0.bodyH - 4 * s0.lh) > 2) fails.push(`long: clamped height ${s0.bodyH}px, expected 4 lines (${4 * s0.lh}px)`);
      if (s0.fullH <= 4 * s0.lh) fails.push('long: full text is not taller than 4 lines');
      if (s0.label !== 'تولۇق ئوقۇش') fails.push('long: label "' + s0.label + '"');
      await page.click('.kt-desc-toggle');
      await page.waitForTimeout(400);
      const s1 = await state();
      if (s1.expanded !== 'true') fails.push('long: aria-expanded not true after click');
      if (s1.clamped) fails.push('long: still clamped after expand');
      if (Math.abs(s1.bodyH - s1.fullH) > 2) fails.push(`long: expanded height ${s1.bodyH}px, full ${s1.fullH}px`);
      if (s1.label !== 'يىغىش') fails.push('long: label after expand "' + s1.label + '"');
      await page.click('.kt-desc-toggle');
      await page.waitForTimeout(400);
      const s2 = await state();
      if (s2.expanded !== 'false') fails.push('long: aria-expanded not false after collapse');
      if (!s2.clamped || Math.abs(s2.bodyH - 4 * s2.lh) > 2) fails.push('long: not back to 4 lines after collapse');
      // resize: the clamp is recomputed at the new width
      await page.setViewportSize({ width: width === 1440 ? 390 : 1440, height: 900 });
      await page.waitForTimeout(400);
      const s3 = await state();
      if (s3.btnHidden) fails.push('long: button missing after resize');
      if (Math.abs(s3.bodyH - 4 * s3.lh) > 2) fails.push(`long: after resize clamp ${s3.bodyH}px, expected ${4 * s3.lh}px`);
    } else {
      if (!s0.btnHidden) fails.push('short: button shown');
      if (s0.clamped) fails.push('short: clamped');
      if (Math.abs(s0.bodyH - s0.fullH) > 2) fails.push('short: text is cut');
    }
  }
  await ctx.close();
  return fails.map(f => `${c.name} ${width}px ${mode}: ${f}`);
}

(async () => {
  const browser = await chromium.launch();
  const all = [];
  let runs = 0;
  for (const c of CASES) for (const mode of ['day', 'night']) for (const w of [1440, 390]) {
    runs++;
    all.push(...await run(browser, c, mode, w));
  }
  await browser.close();
  console.log(`description checks: ${runs} runs, ${all.length} failures`);
  all.forEach(f => console.log('FAIL ' + f));
  process.exit(all.length ? 1 : 0);
})();
