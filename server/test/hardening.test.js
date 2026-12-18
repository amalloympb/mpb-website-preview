'use strict';
// Security hardening: response headers, who counts as "the visitor" behind a proxy, reserved JSON keys and log retention.
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DIARY_MODE = 'demo';
process.env.TRUST_PROXY = '1';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mpb-hard-'));
process.env.RATE_LEADS = '2';
delete process.env.LEAD_WEBHOOK_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createServer } = require('../server');
const { purgeOldLogs, retentionDays } = require('../retention');

let server, base;
test.before(async () => {
  server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const ROOT = path.join(__dirname, '..', '..');
const lead = (body, headers = {}) => fetch(base + '/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const callback = { lead_type: 'callback', name: 'Jo', phone: '07700 900123', consent: true };

test('headers: baseline policy on every response, HSTS only over https, report-only CSP on pages', async () => {
  const page = await fetch(base + '/');
  assert.match(page.headers.get('permissions-policy'), /camera=\(\)/);
  assert.match(page.headers.get('content-security-policy'), /object-src 'none'.*frame-ancestors 'self'/);
  assert.ok(page.headers.get('content-security-policy-report-only'));
  assert.equal(page.headers.get('strict-transport-security'), null, 'plain http gets no HSTS');
  const secure = await fetch(base + '/', { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.equal(secure.headers.get('strict-transport-security'), 'max-age=31536000');
  const api = await fetch(base + '/api/health');
  assert.ok(api.headers.get('content-security-policy'));
  assert.equal(api.headers.get('content-security-policy-report-only'), null);
});

test('headers: the report-only policy allows every inline script the pages use', async () => {
  const csp = (await fetch(base + '/')).headers.get('content-security-policy-report-only');
  const hashes = new Set();
  for (const f of fs.readdirSync(ROOT).filter(x => x.endsWith('.html'))) {
    for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      if (/\bsrc=|ld\+json/.test(m[1] || '')) continue;
      hashes.add(crypto.createHash('sha256').update(m[2]).digest('base64'));
    }
  }
  assert.ok(hashes.size > 0);
  for (const h of hashes) assert.ok(csp.includes(`'sha256-${h}'`), 'inline script not covered by the CSP hash: ' + h);
});

test('static: private folders are refused whatever the letter case', async () => {
  for (const p of ['/server/server.js', '/Server/server.js', '/DEPLOY/x.md', '/Node_Modules/x.js']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('rate limit: only the last X-Forwarded-For entry counts, and a port is ignored', async () => {
  // Earlier entries are whatever the visitor sent; the proxy's own entry is last.
  assert.equal((await lead(callback, { 'X-Forwarded-For': '1.1.1.1, 9.9.9.9:4000' })).status, 200);
  assert.equal((await lead(callback, { 'X-Forwarded-For': '2.2.2.2, 9.9.9.9:4001' })).status, 200);
  assert.equal((await lead(callback, { 'X-Forwarded-For': '3.3.3.3, 9.9.9.9:4002' })).status, 429, 'rotating the first entry must not reset the limit');
  assert.equal((await lead(callback, { 'X-Forwarded-For': '8.8.8.8:1234' })).status, 200, 'a different visitor has their own allowance');
});

test('leads: __proto__ in the body cannot smuggle in an email address', async () => {
  const body = '{"lead_type":"callback","name":"Jo","consent":true,"__proto__":{"email":"evil@example.com"}}';
  const r = await lead(body, { 'X-Forwarded-For': '7.7.7.7:1' });
  assert.equal(r.status, 422);
  assert.equal((await r.json()).field, 'email');
});

test('retention: drops old lines, keeps recent, unreadable and undated ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpb-ret-'));
  try {
    const now = Date.parse('2026-10-21T12:00:00Z'), day = 86400000;
    const iso = d => new Date(now - d * day).toISOString();
    const L = o => JSON.stringify(o);
    fs.writeFileSync(path.join(dir, 'leads.jsonl'), [L({ ref: 'old', received: iso(400) }), L({ ref: 'new', received: iso(10) }), 'not json', L({ ref: 'undated' })].join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'veco-sync.jsonl'), [L({ ref: 'old', at: iso(366) }), L({ ref: 'new', at: iso(364) })].join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'holds.json'), '[]');
    assert.equal(purgeOldLogs(dir, { now, env: {} }), 2);
    const left = f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n');
    assert.deepEqual(left('leads.jsonl').map(l => { try { return JSON.parse(l).ref; } catch (e) { return l; } }), ['new', 'not json', 'undated']);
    assert.deepEqual(left('veco-sync.jsonl').map(l => JSON.parse(l).ref), ['new']);
    assert.ok(!fs.readdirSync(dir).some(n => n.endsWith('.tmp')), 'no temp file left behind');
    assert.equal(purgeOldLogs(dir, { now, env: {} }), 0, 'nothing more to drop');
    assert.equal(purgeOldLogs(dir, { now, env: { LOG_RETENTION_DAYS: '0' } }), 0, '0 turns it off');
    assert.equal(purgeOldLogs(dir, { now, env: { LOG_RETENTION_DAYS: '5' } }), 2, 'a shorter period drops more');
    assert.equal(retentionDays({}), 365);
    assert.equal(retentionDays({ LOG_RETENTION_DAYS: 'abc' }), 365);
    assert.equal(retentionDays({ LOG_RETENTION_DAYS: '30' }), 30);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
