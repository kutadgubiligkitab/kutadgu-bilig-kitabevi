/*
  Tests api/credit-redirect.js (the production /author, /publisher, /translator routes).
  Usage: node scripts/credit-redirect-test.js
  Stubs fetch so no network is used. Exits 1 on any failure.
*/
const handler = require('../api/credit-redirect.js');
const KNOWN = '11111111-2222-3333-4444-555555555555';
const NAMED_TABLE = { [KNOWN]: '  شىنجاڭ خەلق سەھىيە نەشرىياتى ' };
const NAME = 'شىنجاڭ خەلق سەھىيە نەشرىياتى';

function fakeFetch(mode) {
  return async (url) => {
    if (mode === 'down') throw new Error('network');
    const m = String(url).match(/id=eq\.([^&]+)/);
    const id = m ? decodeURIComponent(m[1]) : '';
    const name = NAMED_TABLE[id];
    return { ok: true, json: async () => (name ? [{ display_name: name }] : []) };
  };
}
function call(url, mode) {
  return new Promise(async (resolve) => {
    global.fetch = fakeFetch(mode);
    const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end() { resolve(this); } };
    await handler({ url }, res);
  });
}

(async () => {
  const cases = [
    { name: 'publisher with a stored name', url: '/api/credit-redirect?role=publisher&id=' + KNOWN, want: { status: 301, location: '/books.html?publisher=' + encodeURIComponent(NAME) } },
    { name: 'author with unknown id', url: '/api/credit-redirect?role=author&id=99999999-2222-3333-4444-555555555555', want: { status: 301, location: '/books.html' } },
    { name: 'translator with a stored name', url: '/api/credit-redirect?role=translator&id=' + KNOWN, want: { status: 301, location: '/books.html?translator=' + encodeURIComponent(NAME) } },
    { name: 'bad id', url: '/api/credit-redirect?role=author&id=not-a-uuid', want: { status: 302, location: '/books.html' } },
    { name: 'bad role', url: '/api/credit-redirect?role=editor&id=' + KNOWN, want: { status: 302, location: '/books.html' } },
    { name: 'lookup fails', url: '/api/credit-redirect?role=author&id=' + KNOWN, mode: 'down', want: { status: 302, location: '/books.html' } }
  ];
  let failures = 0;
  for (const c of cases) {
    const res = await call(c.url, c.mode);
    const ok = res.statusCode === c.want.status && res.headers.location === c.want.location;
    if (!ok) failures++;
    console.log((ok ? 'ok   ' : 'FAIL ') + c.name + ' -> ' + res.statusCode + ' ' + res.headers.location);
  }
  console.log(failures ? failures + ' failure(s)' : 'all redirect cases passed');
  process.exit(failures ? 1 : 0);
})();
