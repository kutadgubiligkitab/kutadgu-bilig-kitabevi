/*
  Phone line test for the WhatsApp order message.
  Usage: node scripts/order-phone-test.js
  Extracts the ORDER-PHONE block from shop.js and checks each input normalises to one
  continuous + number, then prints the phone line as it appears in the message
  (wrapped in LRI / PDI isolates). Exits 1 on any mismatch.
*/
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'shop.js'), 'utf8');
const begin = src.indexOf('// ORDER-PHONE-BEGIN');
const end = src.indexOf('// ORDER-PHONE-END');
if (begin < 0 || end < 0) { console.error('ORDER-PHONE block not found in shop.js'); process.exit(1); }
const api = new Function(src.slice(begin, end) + '\nreturn { normalizeOrderPhone, orderPhoneError, orderLtr };')();

const CASES = [
  ['+32 467 65 59 89', '+32467655989'],
  ['0032 467 65 59 89', '+32467655989'],
  ['0532 123 45 67', '+905321234567'],
  ['532 123 45 67', '+905321234567'],
  ['+90 (532) 123-45-67', '+905321234567'],
  ['+49 1512 3456789', '+4915123456789']
];

let failures = 0;
for (const [input, expected] of CASES) {
  const got = api.normalizeOrderPhone(input);
  const ok = got === expected && /^\+\d+$/.test(got);
  if (!ok) failures++;
  const line = '        تېلېفون: ' + api.orderLtr(got);
  console.log((ok ? 'ok   ' : 'FAIL ') + JSON.stringify(input).padEnd(24) + ' -> ' + got.padEnd(16) + ' line: ' + JSON.stringify(line));
  if (!ok) console.log('     expected ' + expected);
}
const short = api.orderPhoneError('+32 46');
const shortOk = short === 'تېلېفون نومۇرىنى تولۇق يېزىڭ' && api.orderPhoneError('+32 467 65 59 89') === '';
if (!shortOk) failures++;
console.log((shortOk ? 'ok   ' : 'FAIL ') + 'validation: short number shows the Uyghur error, full number passes');
console.log(failures ? `${failures} failure(s)` : 'all phone checks passed');
process.exit(failures ? 1 : 0);
