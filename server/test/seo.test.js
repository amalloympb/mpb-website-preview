'use strict';
// SEO: static audit of every page, robots.txt, sitemap.xml, property <head> tags, canonical host, compression and the 404 page.
// Run: node --test server/test
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
process.env.DIARY_MODE = 'demo';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mpb-seo-'));
delete process.env.ALLOW_INDEXING;
delete process.env.SITE_URL;
delete process.env.TRUST_PROXY;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');
const seo = require('../seo');
const { audit } = require('../../tools/seo-check');

const ROOT = path.join(__dirname, '..', '..');
const FEED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'properties.json'), 'utf8')).properties;
const LIVE = FEED.find(p => p.status === 'available' && p.section === 'sales' && p.source !== 'rightmove');
const SOLD = FEED.find(p => p.status === 'sold');
const BASE = 'https://www.mypropertybox.co.uk';

let server, base;
test.before(async () => {
  server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });
test.afterEach(() => { delete process.env.ALLOW_INDEXING; delete process.env.SITE_URL; });

const get = (p, opts) => fetch(base + p, { redirect: 'manual', ...opts });
const rawGet = (p, headers) => new Promise((resolve, reject) => {
  http.get(base + p, { headers }, res => {
    const chunks = [];
    res.on('data', c => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject);
});

test('every page passes the SEO audit', () => {
  const { problems, pages } = audit();
  assert.ok(pages >= 30, 'pages were found');
  assert.deepEqual(problems, []);
});

test('sitemap lists pages and live properties only, with escaped absolute URLs', () => {
  const xml = seo.sitemapXml({ files: ['index.html', 'sell.html'], properties: [{ id: 'a&b', status: 'available' }, { id: 'gone', status: 'sold' }, { id: 'let1', status: 'let' }, { id: 'stc', status: 'sstc' }, { id: 'la', status: 'let-agreed' }] });
  assert.match(xml, /<loc>https:\/\/www\.mypropertybox\.co\.uk\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/www\.mypropertybox\.co\.uk\/sell<\/loc>/);
  assert.match(xml, /\/property\?id=a%26b/);
  assert.match(xml, /id=stc/);
  assert.match(xml, /id=la</);
  assert.ok(!/id=gone|id=let1/.test(xml), 'sold and let properties are left out');
  assert.ok(!/\.html|\/property<|404/.test(xml), 'clean addresses only, no .html, no bare property page or 404');
});

test('private pages are noindex, have no canonical and are left out of the sitemap', async () => {
  const files = seo.pageFiles(ROOT);
  for (const f of seo.PRIVATE_PAGES) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
    assert.ok(!files.includes(f), `${f} is not listed for the sitemap`);
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.ok(!/rel="canonical"/.test(html));
    assert.equal((await get('/' + f.replace(/\.html$/, ''))).status, 200, `${f} is reachable by its address`);
  }
  const nav = fs.readFileSync(path.join(ROOT, 'sell.html'), 'utf8');
  for (const f of seo.PRIVATE_PAGES) assert.ok(!nav.includes(f.replace(/\.html$/, '')), `${f} is not linked from the header or footer`);
});

test('every page carries the shared navigation and links to the vendor guide', () => {
  const { menuHtml, ctaFor, NAV_RE } = require('../../tools/sync-nav');
  const files = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
  assert.ok(files.length >= 30 && files.includes('vendors.html'), 'pages were found');
  for (const f of files) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
    const found = html.match(NAV_RE);
    assert.ok(found, `${f} has the main navigation`);
    assert.equal(found[0], menuHtml(ctaFor(f, html)), `${f} navigation matches tools/sync-nav.js (run node tools/sync-nav.js)`);
    assert.ok(html.includes('<a href="vendors">Vendor guide</a>'), `${f} footer links to the vendor guide`);
  }
});

test('the vendor guide is a listed, indexable page with its five steps, FAQ and valuation form', () => {
  const html = fs.readFileSync(path.join(ROOT, 'vendors.html'), 'utf8');
  assert.ok(seo.pageFiles(ROOT).includes('vendors.html'), 'in the sitemap');
  assert.ok(!/content="noindex/.test(html));
  assert.match(html, /<link rel="canonical" href="https:\/\/www\.mypropertybox\.co\.uk\/vendors">/);
  assert.equal((html.match(/class="vg-step"/g) || []).length, 5);
  assert.match(html, /id="get-started"/);
  assert.match(html, /"@type":\s*"FAQPage"/);
});

test('local team cards (areas and contact pages) each have an area photo, a call link, a callback button and their town links', () => {
  for (const f of ['areas.html', 'contact.html']) {
    const cards = fs.readFileSync(path.join(ROOT, f), 'utf8').split('<article class="tn-card tn-team">').slice(1).map(c => c.split('</article>')[0]);
    assert.equal(cards.length, 6, `${f} has one card per office`);
    for (const c of cards) {
      assert.match(c, /<img [^>]*width="640" height="400" alt="[^"]{8,}"/, `${f} card has a photo with alt text and dimensions`);
      assert.match(c, /<a class="btn btn-navy" href="tel:\+44\d+"/, `${f} card has a tap-to-call link`);
      assert.match(c, /<button[^>]*data-call="[a-z]+" data-callback="true"/, `${f} card has a callback button`);
      assert.match(c, /<li><a href="estate-agents-[a-z-]+">/, `${f} card lists the towns it covers`);
    }
    const by = name => cards.find(c => c.includes(`>${name} office<`));
    assert.match(by('Northallerton'), /Harrogate[\s\S]*Scarborough/, `${f} Northallerton card lists the major North Yorkshire towns`);
    assert.match(by('Darlington'), />Chester-le-Street</, `${f} Darlington card lists major County Durham towns`);
    assert.match(by('Newcastle'), />Whitley Bay</, `${f} Newcastle card lists major Tyne and Wear and Northumberland towns`);
    assert.match(by('Carlisle'), />Wigton<[\s\S]*>Workington</, `${f} Carlisle card lists nearby towns`);
    assert.match(by('Penrith'), />Appleby-in-Westmorland<[\s\S]*>Pooley Bridge</, `${f} Penrith card lists nearby Eden Valley towns`);
    assert.match(by('Kendal'), />Windermere<[\s\S]*>Sedbergh</, `${f} Kendal card lists nearby South Lakeland towns`);
    for (const o of ['Carlisle', 'Penrith', 'Kendal']) {
      assert.match(by(o), new RegExp(`<h3>${o}</h3>`), `${f} ${o} card names its own town, not Cumbria`);
    }
  }
});

test('the Print brochure button opens the A4/A3 brochure builder, which only contacts OpenStreetMap on request', () => {
  const html = fs.readFileSync(path.join(ROOT, 'property.html'), 'utf8');
  assert.match(html, /Print brochure/);
  assert.doesNotMatch(html, />\s*Print\s*</);
  assert.match(html, /<link rel="stylesheet" href="brochure\.css">/);
  const at = n => html.indexOf(`<script src="${n}"></script>`);
  assert.ok(at('listing.js') > -1 && at('brochure.js') > at('listing.js') && at('property.js') > at('brochure.js'), 'brochure.js loads after listing.js and before property.js');
  const js = fs.readFileSync(path.join(ROOT, 'brochure.js'), 'utf8');
  assert.match(js, /297mm 210mm/, 'A4 landscape page size');
  assert.match(js, /420mm 297mm/, 'A3 landscape page size');
  assert.doesNotMatch(js, /maps\.mail\.ru/, 'no Russian-hosted mirror');
  assert.match(fs.readFileSync(path.join(ROOT, 'property.js'), 'utf8'), /MPBBrochure\.start/);
  assert.match(fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8'), /Property brochures[\s\S]*OpenStreetMap/);
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'logo-brochure.png')));
});

test('no page offers mortgage advice (the business cannot give it)', () => {
  for (const f of fs.readdirSync(ROOT).filter(n => n.endsWith('.html')).concat('property.js')) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/not (?:an offer or )?(?:mortgage|financial) advice/gi, '');
    assert.doesNotMatch(src, /mortgage (?:advice|adviser|advisor|broker)|conveyancing, financial|<span>Financial<\/span>/i, `${f} offers mortgage or financial advice`);
  }
});

test('robots.txt blocks everything until indexing is switched on', () => {
  assert.equal(seo.robotsTxt({ allow: false }), 'User-agent: *\nDisallow: /\n');
  const on = seo.robotsTxt({ allow: true });
  assert.match(on, /Allow: \//);
  assert.match(on, /Disallow: \/api\//);
  assert.match(on, new RegExp(`Sitemap: ${BASE}/sitemap\\.xml`));
});

test('canonical host: other names go to the live domain, local and IP hosts are left alone', () => {
  assert.equal(seo.canonicalRedirect('mypropertybox.co.uk', '/sell?x=1'), BASE + '/sell?x=1');
  assert.equal(seo.canonicalRedirect('mpb-test.azurewebsites.net', '/'), BASE + '/');
  assert.equal(seo.canonicalRedirect('www.mypropertybox.co.uk', '/'), null);
  assert.equal(seo.canonicalRedirect('WWW.MyPropertyBox.co.uk:443', '/'), null);
  for (const h of ['localhost:8080', '127.0.0.1:3000', '10.0.0.4', '', undefined]) assert.equal(seo.canonicalRedirect(h, '/'), null, String(h));
});

test('property tags: title, description, canonical, share image, listing data', () => {
  const html = fs.readFileSync(path.join(ROOT, 'property.html'), 'utf8');
  const p = { id: 'x1', section: 'sales', address: 'Flat $1 <b>&</b> "Rd"', town: 'Darlington', price: 250000, price_qualifier: 'Guide price', status: 'available', beds: 2, type: 'Flat', lat: 54.5, lng: -1.5, photo: 'https://img.example/p.jpg' };
  const out = seo.injectProperty(html, seo.propertyMeta(p, { summary: 'A lovely flat.', photos: ['https://img.example/a.jpg', 'http://insecure/b.jpg'] }));
  assert.match(out, /<title>Flat \$1 &lt;b&gt;&amp;&lt;\/b&gt; &quot;Rd&quot; \| For sale Guide price \u00a3250,000 \| My Property Box<\/title>/);
  assert.match(out, /<meta name="description" content="A lovely flat\.">/);
  assert.match(out, new RegExp(`<link rel="canonical" href="${BASE}/property\\?id=x1">`));
  assert.match(out, /<meta property="og:image" content="https:\/\/img\.example\/a\.jpg">/);
  assert.match(out, /<meta name="twitter:image" content="https:\/\/img\.example\/a\.jpg">/);
  assert.ok(!/noindex/.test(out));
  assert.ok(!/insecure/.test(out), 'only https images are used');
  const ld = JSON.parse(/<script type="application\/ld\+json" id="ld-property">([\s\S]*?)<\/script>/.exec(out)[1]);
  assert.equal(ld['@type'], 'RealEstateListing');
  assert.equal(ld.offers.price, 250000);
  assert.equal(ld.offers.availability, 'https://schema.org/InStock');
  assert.equal(ld.about.numberOfBedrooms, 2);
  assert.equal((out.match(/<title>/g) || []).length, 1);
});

test('property tags: sold properties are noindex, unknown ids are noindex, markup cannot break out of the script tag', () => {
  const html = fs.readFileSync(path.join(ROOT, 'property.html'), 'utf8');
  const sold = seo.injectProperty(html, seo.propertyMeta({ id: 's', section: 'lets', address: 'A </script><script>alert(1)</script>', town: 'X', price_pcm: 500, price_freq: 'pcm', status: 'let' }));
  assert.match(sold, /<meta name="robots" content="noindex,follow">/);
  assert.match(sold, /SoldOut/);
  assert.ok(!/<\/script><script>alert/.test(sold));
  assert.match(seo.injectProperty(html, { missing: true }), /<meta name="robots" content="noindex">/);
});

test('http: preview mode sends noindex everywhere and robots.txt disallows all', async () => {
  const r = await get('/sell');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(await (await get('/robots.txt')).text(), 'User-agent: *\nDisallow: /\n');
});

test('http: live mode drops the noindex header and serves robots.txt and sitemap.xml', async () => {
  process.env.ALLOW_INDEXING = '1';
  process.env.SITE_URL = 'http://127.0.0.1:' + server.address().port;
  const r = await get('/sell');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-robots-tag'), null);
  const robots = await (await get('/robots.txt')).text();
  assert.match(robots, /Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);
  const s = await get('/sitemap.xml');
  assert.equal(s.status, 200);
  assert.match(s.headers.get('content-type'), /xml/);
  const xml = await s.text();
  assert.ok(xml.includes(`/property?id=${encodeURIComponent(LIVE.id)}`));
  assert.ok(!xml.includes(`id=${encodeURIComponent(SOLD.id)}<`), 'sold property is not listed');
  assert.ok(xml.includes('/estate-agents-darlington<'));
  assert.ok(!xml.includes('.html'), 'the sitemap lists clean addresses only');
  // Every address in the sitemap is served directly, not redirected
  for (const loc of [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]).filter(u => !u.includes('/property?id=')).slice(0, 40)) {
    const url = new URL(loc.replace(/&amp;/g, '&'));
    assert.equal((await get(url.pathname + url.search)).status, 200, `${loc} is served as listed`);
  }
});

test('the fees PDF is reachable by link only: noindex, not in the sitemap, not in robots.txt, linked from the landlords page alone', async () => {
  process.env.ALLOW_INDEXING = '1';
  const FEES = '/assets/legal/lettings-terms-of-business.pdf';
  const r = await get(FEES);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal((await r.arrayBuffer()).byteLength > 1000, true);
  assert.ok(!(await (await get('/sitemap.xml')).text()).includes('lettings-terms'), 'not in the sitemap');
  assert.ok(!(await (await get('/robots.txt')).text()).includes('lettings-terms'), 'robots.txt does not advertise it');
  const linking = fs.readdirSync(ROOT).filter(f => f.endsWith('.html') && fs.readFileSync(path.join(ROOT, f), 'utf8').includes('lettings-terms-of-business.pdf'));
  assert.deepEqual(linking, ['landlords.html']);
  assert.match(fs.readFileSync(path.join(ROOT, 'landlords.html'), 'utf8'), /<a class="fees-link" href="assets\/legal\/lettings-terms-of-business\.pdf" target="_blank" rel="nofollow noopener">/);
});

test('http: live mode sends other hostnames to the canonical one, but not the API', async () => {
  process.env.ALLOW_INDEXING = '1';
  const r = await rawGet('/sell?a=1', { host: 'mypropertybox.co.uk' });
  assert.equal(r.status, 301);
  assert.equal(r.headers.location, BASE + '/sell?a=1');
  assert.equal((await rawGet('/api/health', { host: 'mypropertybox.co.uk' })).status, 200);
});

test('http: property page carries that listing\'s tags, and an unknown id is a real 404', async () => {
  const ok = await get('/property?id=' + encodeURIComponent(LIVE.id));
  assert.equal(ok.status, 200);
  const html = await ok.text();
  assert.ok(html.includes(`<link rel="canonical" href="${BASE}/property?id=${encodeURIComponent(LIVE.id)}">`));
  assert.ok(html.includes('For sale'));
  assert.ok(!html.includes('<title>Property details'));
  const off = await get('/property?id=' + encodeURIComponent(SOLD.id));
  assert.equal(off.status, 200);
  assert.match(await off.text(), /<meta name="robots" content="noindex,follow">/);
  const gone = await get('/property?id=nope-123');
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /<meta name="robots" content="noindex">/);
});

test('http: old URLs get a 301', async () => {
  const a = await get('/buying/');
  assert.equal(a.status, 301);
  assert.equal(a.headers.get('location'), '/properties?section=sales');
  const b = await get('/property-details.php?section=sales&id=' + encodeURIComponent(LIVE.id));
  assert.equal(b.headers.get('location'), '/property?id=' + encodeURIComponent(LIVE.id));
  assert.equal((await get('/article/eviction-ban-extended-until-the-end-of-march/')).status, 301);
});

test('http: .html addresses go to the clean address with the query kept; the clean address serves the page', async () => {
  const a = await get('/sell.html');
  assert.equal(a.status, 301);
  assert.equal(a.headers.get('location'), '/sell');
  assert.equal((await get('/sell.html?utm_source=x')).headers.get('location'), '/sell?utm_source=x');
  assert.equal((await get('/index.html')).headers.get('location'), '/');
  assert.equal((await get('/index.html?intent=sell&loc=Kendal')).headers.get('location'), '/?intent=sell&loc=Kendal');
  assert.equal((await get('/properties.html?section=lets')).headers.get('location'), '/properties?section=lets');
  assert.equal((await get('/property.html?id=' + encodeURIComponent(LIVE.id))).headers.get('location'), '/property?id=' + encodeURIComponent(LIVE.id));
  assert.equal((await get('/Sell')).headers.get('location'), '/sell');
  for (const p of ['/', '/sell', '/let', '/landlords', '/properties', '/vendors', '/estate-agents-darlington']) assert.equal((await get(p)).status, 200, p);
  assert.match(await (await get('/sell')).text(), /<title>/);
  assert.equal((await get('/no-such-page.html')).status, 404);
});

test('http: unknown pages get the branded 404 page with a base href; unknown files get plain 404', async () => {
  const r = await get('/no/such/page');
  assert.equal(r.status, 404);
  const html = await r.text();
  assert.match(html, /<base href="\/">/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  const f = await get('/assets/missing.png');
  assert.equal(f.status, 404);
  assert.equal(await f.text(), 'Not found');
  assert.equal((await get('/tools/seo-check.js')).status, 404);
});

test('http: text assets are compressed and revalidate with ETag', async () => {
  const gz = await rawGet('/data/properties.json', { 'accept-encoding': 'gzip' });
  assert.equal(gz.status, 200);
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(JSON.parse(zlib.gunzipSync(gz.body)).properties.length, FEED.length);
  const br = await rawGet('/styles.css', { 'accept-encoding': 'br, gzip' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(br.body).toString('utf8'), fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8'));
  const plain = await rawGet('/styles.css', {});
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.match(plain.headers.vary, /Accept-Encoding/);
  const again = await rawGet('/styles.css', { 'if-none-match': plain.headers.etag });
  assert.equal(again.status, 304);
  const png = await rawGet('/assets/favicon.png', { 'accept-encoding': 'gzip' });
  assert.equal(png.headers['content-encoding'], undefined, 'images are not recompressed');
});
