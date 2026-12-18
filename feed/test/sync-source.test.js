'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sync = require('../sync');

const OLD_PAGE = `<p>1 properties found</p><a href="results-gallery.php?section=sales&page=1">1</a>
  <div class="col-xl-3 col-lg-4"><a href="property-details.php?section=sales&amp;id=abc123"><img src="https://media2.jupix.co.uk/x.jpg" alt="photo of property"></a>
  <h3 class="address">1 Park Road, Darlington</h3><p class="bedrooms">3 bedroom house</p><p class="price">&pound;150,000</p></div>`;

async function withFetch(pages, fn) {
  const real = global.fetch, seen = [];
  global.fetch = async url => { seen.push(String(url)); const body = pages(String(url)); return { ok: true, status: 200, text: async () => body }; };
  try { return await fn(seen); } finally { global.fetch = real; }
}
async function withEnv(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, 'FEED_SOURCE_URL'), old = process.env.FEED_SOURCE_URL;
  if (value === undefined) delete process.env.FEED_SOURCE_URL; else process.env.FEED_SOURCE_URL = value;
  try { return await fn(); } finally { if (had) process.env.FEED_SOURCE_URL = old; else delete process.env.FEED_SOURCE_URL; }
}

test('the listings source defaults to the public site and can be pointed elsewhere', () => {
  assert.equal(sync.sourceBase(''), 'https://www.mypropertybox.co.uk');
  assert.equal(sync.sourceBase(undefined), 'https://www.mypropertybox.co.uk');
  assert.equal(sync.sourceBase(' https://old.mypropertybox.co.uk/ '), 'https://old.mypropertybox.co.uk');
  assert.throws(() => sync.sourceBase('old.mypropertybox.co.uk'), /FEED_SOURCE_URL/);
  assert.throws(() => sync.sourceBase('ftp://old.example'), /FEED_SOURCE_URL/);
});

test('a source that is not the old site is refused instead of publishing an empty feed', async () => {
  assert.doesNotThrow(() => sync.assertOldSitePage(OLD_PAGE, 'https://x'));
  assert.throws(() => sync.assertOldSitePage('<html><title>Properties | My Property Box</title></html>', 'https://x'), /FEED_SOURCE_URL/);
  await withEnv('https://old.example.test', () => withFetch(() => '<html>the new site</html>', async () => {
    await assert.rejects(sync.ADAPTERS.site(), /FEED_SOURCE_URL/);
  }));
});

test('listings are read from the configured source but keep public links', async () => {
  const EMPTY = '<p>0 properties found</p><a href="results-gallery.php?section=lets&page=1">1</a>';
  const pages = url => (/results-gallery/.test(url) ? (/section=sales/.test(url) ? OLD_PAGE : EMPTY) : /results-map/.test(url) ? '' : '<div id="details"><ul><li>Garden</li></ul></div>');
  await withEnv('https://old.example.test', () => withFetch(pages, async seen => {
    const { list, detail } = await sync.ADAPTERS.site();
    assert.ok(seen.length && seen.every(u => u.startsWith('https://old.example.test/')), seen.join('\n'));
    assert.equal(list.length, 1);
    assert.equal(list[0].url, 'https://www.mypropertybox.co.uk/property-details.php?section=sales&id=abc123');
    seen.length = 0;
    await detail(list[0]);
    assert.deepEqual(seen, ['https://old.example.test/property-details.php?section=sales&id=abc123']);
  }));
});

test('FEED_SOURCE_IP must be an address, and only the source site\'s own pages are pinned to it', async () => {
  assert.equal(sync.sourceIp(''), '');
  assert.equal(sync.sourceIp(undefined), '');
  assert.equal(sync.sourceIp(' 91.103.191.151 '), '91.103.191.151');
  assert.equal(sync.sourceIp('2001:db8::1'), '2001:db8::1');
  assert.throws(() => sync.sourceIp('old.mypropertybox.co.uk'), /FEED_SOURCE_IP/);
  assert.throws(() => sync.sourceIp('91.103.191'), /FEED_SOURCE_IP/);

  const https = require('node:https');
  const { EventEmitter } = require('node:events');
  const realRequest = https.request, realFetch = global.fetch, calls = [];
  https.request = (url, opts, cb) => {
    const req = new EventEmitter();
    req.end = () => setImmediate(() => {
      const res = new EventEmitter();
      res.statusCode = 200; res.headers = {}; res.resume = () => {};
      cb(res);
      res.emit('data', Buffer.from('<p>old site pa')); res.emit('data', Buffer.from('ge</p>')); res.emit('end');
    });
    req.destroy = e => req.emit('error', e);
    calls.push({ host: new URL(url).hostname, address: (() => { let a; opts.lookup('www.mypropertybox.co.uk', {}, (e, ip) => { a = ip; }); return a; })() });
    return req;
  };
  const fetched = [];
  global.fetch = async url => { fetched.push(String(url)); return { ok: true, status: 200, text: async () => 'plain fetch' }; };
  const had = process.env.FEED_SOURCE_IP, hadUrl = process.env.FEED_SOURCE_URL;
  process.env.FEED_SOURCE_IP = '91.103.191.151'; process.env.FEED_SOURCE_URL = 'https://www.mypropertybox.co.uk';
  try {
    const { get } = sync;
    assert.equal(await get('https://www.mypropertybox.co.uk/results-gallery.php?section=sales'), '<p>old site page</p>');
    assert.deepEqual(calls, [{ host: 'www.mypropertybox.co.uk', address: '91.103.191.151' }]);
    assert.equal(await get('https://media2.jupix.co.uk/x.html'), 'plain fetch');
    assert.deepEqual(fetched, ['https://media2.jupix.co.uk/x.html']);
  } finally {
    https.request = realRequest; global.fetch = realFetch;
    if (had === undefined) delete process.env.FEED_SOURCE_IP; else process.env.FEED_SOURCE_IP = had;
    if (hadUrl === undefined) delete process.env.FEED_SOURCE_URL; else process.env.FEED_SOURCE_URL = hadUrl;
  }
});

test('cached listing details are refetched when changed, expired, forced, or never cached, and reused otherwise', () => {
  const HOUR = 3600000, now = Date.UTC(2026, 10, 27, 12);
  const l = { id: 'rm-1' };
  const fresh = { sig: 's', at: now - 2 * HOUR };
  const opts = { now, maxAgeMs: 24 * HOUR };
  assert.equal(sync.needsDetail(l, fresh, 's', opts), false, 'unchanged and recent: reuse');
  assert.equal(sync.needsDetail(l, undefined, 's', opts), true, 'never cached');
  assert.equal(sync.needsDetail(l, fresh, 'changed', opts), true, 'listing changed');
  assert.equal(sync.needsDetail(l, { sig: 's', at: now - 24 * HOUR }, 's', opts), true, 'a day old');
  assert.equal(sync.needsDetail(l, { sig: 's', at: now - 23 * HOUR }, 's', opts), false, 'under a day old');
  assert.equal(sync.needsDetail(l, { sig: 's' }, 's', opts), true, 'entries from before the timestamp existed are refreshed once');
  assert.equal(sync.needsDetail(l, fresh, 's', { ...opts, full: true }), true, '--full ignores the cache');
  assert.equal(sync.needsDetail({ ...l, _keep: true }, undefined, 's', { ...opts, full: true }), false, 'listings kept from a failed source are never fetched');
});

test('the detail max age and full-refresh switches read their settings safely', () => {
  assert.equal(sync.detailMaxAgeMs(undefined), 24 * 3600000);
  assert.equal(sync.detailMaxAgeMs(''), 24 * 3600000);
  assert.equal(sync.detailMaxAgeMs('abc'), 24 * 3600000);
  assert.equal(sync.detailMaxAgeMs('-3'), 24 * 3600000);
  assert.equal(sync.detailMaxAgeMs('6'), 6 * 3600000);
  assert.equal(sync.wantsFull(true, undefined), true);
  assert.equal(sync.wantsFull(undefined, '1'), true);
  assert.equal(sync.wantsFull(undefined, 'true'), true);
  assert.equal(sync.wantsFull(undefined, 'false'), false);
  assert.equal(sync.wantsFull(undefined, undefined), false);
});
