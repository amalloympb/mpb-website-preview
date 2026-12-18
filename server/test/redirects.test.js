'use strict';
// Every URL of the old mypropertybox.co.uk site must 301 to a page that exists on this one. Run: node --test server/test
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { legacyRedirect, articleTarget } = require('../redirects');

const ROOT = path.join(__dirname, '..', '..');
const FEED = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'properties.json'), 'utf8')).properties;
const IDS = new Map(FEED.map(p => [String(p.id), p]));
const ctx = {
  ids: IDS,
  // Same rule the server uses: a page file that exists in the site root
  pages: { has: f => /^[a-z0-9-]+\.html$/.test(f) && fs.existsSync(path.join(ROOT, f)) }
};
const OLD = fs.readFileSync(path.join(__dirname, 'fixtures', 'old-urls.txt'), 'utf8').split(/\r?\n/).filter(Boolean);

// A clean address such as /sell?x=1 is served from the file sell.html
const existing = to => {
  const p = to.split('?')[0].split('#')[0];
  const file = p === '/' ? 'index.html' : p.slice(1) + '.html';
  return fs.existsSync(path.join(ROOT, file));
};

test('old pages and news articles all redirect to pages that exist', () => {
  assert.ok(OLD.length > 80);
  for (const p of OLD) {
    const to = legacyRedirect(p, '', ctx);
    assert.ok(to, `${p} has no redirect`);
    assert.ok(!/\.html/.test(to), `${p} -> ${to} still ends in .html`);
    assert.ok(existing(to), `${p} -> ${to} does not exist`);
  }
});

test('property-details.php goes to the matching property, or to search when the id is gone', () => {
  for (const p of FEED.slice(0, 50)) {
    assert.equal(legacyRedirect('/property-details.php', `?id=${p.id}`, ctx), '/property?id=' + encodeURIComponent(p.id));
  }
  assert.equal(legacyRedirect('/property-details.php', '?section=lets&id=gone', ctx), '/properties?section=lets');
  assert.equal(legacyRedirect('/property-details.php', '?id=gone', ctx), '/properties?section=sales');
});

test('old search pages keep the sales/lets section', () => {
  assert.equal(legacyRedirect('/results-gallery.php', '?section=lettings&page=3', ctx), '/properties?section=lets');
  assert.equal(legacyRedirect('/results-gallery.php', '?section=sales', ctx), '/properties?section=sales');
  assert.equal(legacyRedirect('/buying/', '', ctx), '/properties?section=sales');
  assert.equal(legacyRedirect('/renting', '', ctx), '/properties?section=lets');
});

test('articles go to the most relevant page', () => {
  assert.equal(articleTarget('eviction-ban-extended-until-the-end-of-march'), 'landlords.html');
  assert.equal(articleTarget('reasons-to-invest-in-newcastle'), 'estate-agents-newcastle.html');
  assert.equal(articleTarget('the-darlington-monopoly-board'), 'estate-agents-darlington.html');
  assert.equal(articleTarget('Selling Your Home Ten Practical Ways to Attract Families'), 'sell.html');
  assert.equal(articleTarget('complete-guide-to-buying-a-house'), 'properties.html?section=sales');
});

test('.html addresses go to the clean address, keeping the query; clean addresses are left alone', () => {
  assert.equal(legacyRedirect('/sell.html', '', ctx), '/sell');
  assert.equal(legacyRedirect('/hmo.html', '', ctx), '/hmo');
  assert.equal(legacyRedirect('/index.html', '', ctx), '/');
  assert.equal(legacyRedirect('/index.html', '?intent=sell&loc=Darlington', ctx), '/?intent=sell&loc=Darlington');
  assert.equal(legacyRedirect('/properties.html', '?section=lets&q=Kendal', ctx), '/properties?section=lets&q=Kendal');
  assert.equal(legacyRedirect('/property.html', '?id=abc', ctx), '/property?id=abc');
  assert.equal(legacyRedirect('/Sell.HTML', '', ctx), '/sell');
  assert.equal(legacyRedirect('/Sell', '', ctx), '/sell');
  assert.equal(legacyRedirect('/sell/', '?a=1', ctx), '/sell?a=1');
  assert.equal(legacyRedirect('/nope.html', '', ctx), null, 'a page that does not exist is left to the 404');
  assert.equal(legacyRedirect('/404.html', '', ctx), null, 'the 404 page is not redirected');
  for (const p of ['/', '/sell', '/hmo', '/properties', '/property', '/assets/logo-mpb.png', '/data/properties.json', '/robots.txt', '/api/health', '/nope']) {
    assert.equal(legacyRedirect(p, '', ctx), null, p);
  }
});

test('no redirect ever lands on an address that redirects again', () => {
  for (const p of OLD.concat(['/sell.html', '/index.html', '/properties.html', '/property.html', '/Sell', '/selling'])) {
    const to = legacyRedirect(p, '', ctx);
    if (!to) continue;
    const [pathPart, query] = to.split('?');
    assert.equal(legacyRedirect(pathPart, query ? '?' + query : '', ctx), null, `${p} -> ${to} redirects again`);
  }
});

test('malformed paths do not throw', () => {
  assert.equal(legacyRedirect('/%E0%A4%A', '', ctx), null);
});
