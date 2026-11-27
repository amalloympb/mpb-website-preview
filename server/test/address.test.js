'use strict';
// Address picker: postcode handling, Land Registry result parsing and the pages that load it. Offline: no network is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const addr = require('../../address');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const lit = value => ({ type: 'literal', value });
const fixture = { head: { vars: ['paon', 'saon', 'street', 'locality', 'town'] }, results: { bindings: [
  { paon: lit('46'), street: lit('COOPER LANE'), locality: lit('POTTO'), town: lit('NORTHALLERTON') },
  { paon: lit('HARTSHEAD, 44'), street: lit('COOPER LANE'), locality: lit('POTTO'), town: lit('NORTHALLERTON') },
  { paon: lit('9'), street: lit('COOPER LANE'), locality: lit('POTTO'), town: lit('NORTHALLERTON') },
  { paon: lit('10'), street: lit('COOPER LANE'), locality: lit('POTTO'), town: lit('NORTHALLERTON') },
  { paon: lit('46'), street: lit('COOPER LANE'), locality: lit('POTTO'), town: lit('NORTHALLERTON') },
  { paon: lit('14'), saon: lit('FLAT 2'), street: lit('HIGH STREET'), town: lit('NORTHALLERTON') },
  { paon: lit('EWOOD'), locality: lit('MELKINTHORPE'), town: lit('PENRITH') },
  { paon: lit(' '), town: lit('PENRITH') }
] } };

test('normalisePostcode accepts only a full UK postcode and formats it as OUT IN', () => {
  assert.equal(addr.normalisePostcode('DL6 3HA'), 'DL6 3HA');
  assert.equal(addr.normalisePostcode(' dl63ha '), 'DL6 3HA');
  assert.equal(addr.normalisePostcode('ca10  2dr'), 'CA10 2DR');
  assert.equal(addr.normalisePostcode('DL15NA'), 'DL1 5NA');
  assert.equal(addr.normalisePostcode('W1A 1AA'), 'W1A 1AA');
  for (const bad of ['', 'DL6', 'DL6 3', 'Darlington', 'DL6 3HA Northallerton', '12 High Street', 'DL6 3HAA', null, undefined]) assert.equal(addr.normalisePostcode(bad), '', String(bad));
});

test('titleCase tidies Land Registry capitals without mangling outcodes, ordinals or names', () => {
  const t = addr.titleCase;
  assert.equal(t('HIGH STREET'), 'High Street');
  assert.equal(t("ST. MARY'S ROAD"), "St. Mary's Road");
  assert.equal(t("O'NEILL CLOSE"), "O'Neill Close");
  assert.equal(t('MCDONALD ROAD'), 'McDonald Road');
  assert.equal(t('12A'), '12A');
  assert.equal(t('1ST AVENUE'), '1st Avenue');
  assert.equal(t('DL1 5NA'), 'DL1 5NA');
  assert.equal(t('STOCKTON-ON-TEES'), 'Stockton-on-Tees');
  assert.equal(t(undefined), '');
});

test('formatAddress joins saon, paon and street sensibly', () => {
  const f = addr.formatAddress;
  assert.equal(f({ paon: '14', street: 'HIGH STREET' }), '14 High Street');
  assert.equal(f({ saon: 'FLAT 2', paon: '14', street: 'HIGH STREET' }), 'Flat 2, 14 High Street');
  assert.equal(f({ paon: 'HARTSHEAD, 44', street: 'COOPER LANE' }), 'Hartshead, 44 Cooper Lane');
  assert.equal(f({ paon: 'PENNINE VIEW', saon: '2', locality: 'MELKINTHORPE' }), '2, Pennine View, Melkinthorpe');
  assert.equal(f({ paon: 'THE OLD MILL', street: 'MILL LANE' }), 'The Old Mill, Mill Lane');
  assert.equal(f({}), '');
});

test('parseResults dedupes, drops empties and sorts naturally by street then house number', () => {
  const list = addr.parseResults(fixture);
  assert.deepEqual(list.map(a => a.label), [
    'Ewood, Melkinthorpe',
    '9 Cooper Lane',
    '10 Cooper Lane',
    'Hartshead, 44 Cooper Lane',
    '46 Cooper Lane',
    'Flat 2, 14 High Street'
  ]);
  const labels = list.map(a => a.label);
  assert.equal(labels.length, 6, 'the duplicate 46 Cooper Lane and the blank row are dropped');
  assert.ok(labels.indexOf('9 Cooper Lane') < labels.indexOf('10 Cooper Lane'), '9 sorts before 10');
  assert.equal(list.find(a => a.label === 'Ewood, Melkinthorpe').town, 'Penrith');
  assert.deepEqual(addr.parseResults({ results: { bindings: [] } }), []);
  assert.deepEqual(addr.parseResults(null), []);
});

test('lookup sends an exact-format postcode query with the SPARQL JSON Accept header, and never reaches the network without a full postcode', async () => {
  const calls = [];
  const fake = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => fixture }; };
  const list = await addr.lookup('dl63ha', { fetch: fake });
  assert.equal(list.length, 6);
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, 'https://landregistry.data.gov.uk/landregistry/query');
  assert.match(u.searchParams.get('query'), /lrcommon:postcode "DL6 3HA"\^\^<http:\/\/www\.w3\.org\/2001\/XMLSchema#string>/);
  assert.equal(calls[0].init.headers.Accept, 'application/sparql-results+json');
  await assert.rejects(() => addr.lookup('Darlington', { fetch: fake }));
  await assert.rejects(() => addr.lookup('DL6 3HA', { fetch: async () => ({ ok: false, status: 503 }) }), /503/);
  assert.equal(calls.length, 1);
});

test('getAddresses caches per postcode and never caches a failure', async () => {
  let n = 0;
  const ok = async () => { n++; return [{ label: '1 Test Road', town: 'Testville' }]; };
  const a = await addr.getAddresses('ZZ9 9ZZ', { lookup: ok });
  const b = await addr.getAddresses('zz99zz', { lookup: ok });
  assert.deepEqual(a, b);
  assert.equal(n, 1);
  await assert.rejects(() => addr.getAddresses('ZZ8 8ZZ', { lookup: async () => { throw new Error('down'); } }));
  assert.deepEqual(await addr.getAddresses('ZZ8 8ZZ', { lookup: ok }), [{ label: '1 Test Road', town: 'Testville' }]);
});

test('every page with a postcode form loads address.js after common.js', () => {
  const generated = fs.readdirSync(ROOT).filter(f => /^estate-agents-.*\.html$/.test(f)).concat(['hmo.html', 'student.html', 'vendors.html']);
  const pages = ['index.html', 'sell.html', 'let.html', 'landlords.html', ...generated];
  assert.ok(generated.length >= 19);
  for (const f of pages) {
    const html = read(f);
    const at = n => html.indexOf(`<script src="${n}"></script>`);
    assert.ok(at('address.js') > at('common.js') && at('common.js') > 0, `${f} loads address.js after common.js`);
    assert.match(html, /name="location"/, f);
  }
  assert.equal(read('contact.html').includes('address.js'), false, 'the contact form is left alone');
});

test('the Open Government Licence attribution is shown by the picker and the privacy page says what is sent', () => {
  assert.match(addr.ATTRIBUTION, /contains HM Land Registry data &copy; Crown copyright and database right\. Licensed under the Open Government Licence v3\.0\./);
  assert.match(read('address.js'), /Open Government Licence v3\.0/);
  const privacy = read('privacy.html');
  assert.match(privacy, /full postcode[^<]*sent to the HM Land Registry open data service/);
  assert.match(privacy, /No other personal data is sent/);
});
