'use strict';
// Unit tests for the SMTP sender and lead formatting. Run: node --test server/test/mail.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const mail = require('../mail');
const { fakeSmtp } = require('./fake-smtp');

const FROM = { addr: 'website@example.com', name: 'My Property Box website' };
const rec = (over = {}) => ({
  type: 'valuation', ref: 'MPB-TEST0001', received: '2026-10-22T13:05:00.000Z', office: 'darlington',
  fields: { name: 'Jo Bloggs', email: 'jo@example.com', phone: '07700 900123', intent: 'sell', address: '1 High Street, Darlington', bedrooms: '3', marketing: false },
  consent_statement: 'I agree to be contacted', attribution: { utm_source: 'google', landing: '/sell.html' }, page: 'https://example.test/sell.html', ...over
});

test('formatLead: subject, key fields first, consent and source details', () => {
  const m = mail.formatLead(rec());
  assert.equal(m.subject, 'Valuation request (sell): 1 High Street, Darlington - Jo Bloggs');
  assert.equal(m.replyTo, 'jo@example.com');
  assert.match(m.text, /Reference: MPB-TEST0001/);
  assert.match(m.text, /Received: 22 Oct 2026, 14:05 \(UK time\)/);
  assert.match(m.text, /Office: Darlington/);
  assert.ok(m.text.indexOf('Name: Jo Bloggs') < m.text.indexOf('Bedrooms: 3'), 'key fields come first');
  assert.match(m.text, /Marketing consent: No/);
  assert.match(m.text, /Consent given: "I agree to be contacted"/);
  assert.match(m.text, /Utm source: google/);
  assert.match(m.text, /Reply to this email/);
});

test('formatLead: viewing bookings say the diary was not updated', () => {
  const m = mail.formatLead(mail.viewingRecord({
    ref: 'MPB-AB12CD34', received: '2026-10-22T09:00:00.000Z', consent_statement: 'ok', attribution: {},
    property: { address: '5 Park Road, Darlington', price: '£950 pcm', url: 'https://example.test/p/1', crm: 'veco' },
    slot: { local: '2026-10-24 11:30' }, contact: { name: 'Sam', email: 'sam@example.com', phone: '', message: 'Is parking included?', buyer_position: '', occupants: '2', move_in_date: '' }
  }, { lat: 54.52, lng: -1.55 }));
  assert.equal(m.subject, 'Viewing request: 5 Park Road, Darlington - Sam');
  assert.match(m.text, /Requested slot: 2026-10-24 11:30 \(UK time\)/);
  assert.match(m.text, /NOT been added to the diary/);
  assert.match(m.text, /Office: Darlington/);
  assert.ok(!/Buyer position/.test(m.text), 'empty fields are left out');
});

test('office routing: ids and names are accepted, nothing else', () => {
  assert.equal(mail.officeId('darlington'), 'darlington');
  assert.equal(mail.officeId('Newcastle'), 'newcastle');
  assert.equal(mail.officeId(' Penrith '), 'penrith');
  assert.equal(mail.officeId('darlington\r\nBcc: evil@example.com'), '');
  assert.equal(mail.officeId('cockermouth'), '');
  assert.equal(mail.officeId(undefined), '');
  assert.equal(mail.officeForProperty({ rm_branch: 90144 }), 'carlisle');
  assert.equal(mail.officeForProperty({ rm_branch: 90147 }), 'penrith');
  assert.equal(mail.officeForProperty({ lat: 54.97, lng: -1.61 }), 'newcastle');
  assert.equal(mail.officeForProperty({ lat: 51.5, lng: -0.12 }), '', 'too far from any office');
  assert.equal(mail.officeForProperty({}), '');
});

test('config and recipients come from the environment only', () => {
  assert.equal(mail.config({}), null);
  assert.equal(mail.config({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'a@example.com' }), null, 'no recipient');
  assert.equal(mail.config({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'not-an-address', LEAD_EMAIL_TO: 'a@example.com' }), null, 'bad sender');
  const c = mail.config({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'My Property Box <web@example.com>', LEAD_EMAIL_TO: 'info@example.com' });
  assert.equal(c.port, 587);
  assert.equal(c.secure, false);
  assert.deepEqual(c.from, { addr: 'web@example.com', name: 'My Property Box' });
  assert.equal(mail.config({ SMTP_HOST: 'h', SMTP_SECURE: 'true', MAIL_FROM: 'web@example.com', LEAD_EMAIL_DARLINGTON: 'd@example.com' }).port, 465, 'an office inbox alone is enough');

  const env = { LEAD_EMAIL_TO: 'info@example.com, bad address', LEAD_EMAIL_DARLINGTON: 'dar@example.com; dar2@example.com', LEAD_EMAIL_CC: 'boss@example.com, dar@example.com' };
  assert.deepEqual(mail.recipientsFor('darlington', env), { to: ['dar@example.com', 'dar2@example.com'], cc: ['boss@example.com'] });
  assert.deepEqual(mail.recipientsFor('newcastle', env), { to: ['info@example.com'], cc: ['boss@example.com', 'dar@example.com'] });
  assert.deepEqual(mail.recipientsFor('', env).to, ['info@example.com']);
});

// The production routing: <office>-<sales|lettings>@ for the four offices with mailboxes, everything else to the default inbox.
const ROUTES = {};
for (const o of ['darlington', 'newcastle', 'carlisle', 'penrith']) for (const d of ['sales', 'lettings']) ROUTES[`LEAD_EMAIL_${o.toUpperCase()}_${d.toUpperCase()}`] = `${o}-${d}@example.com`;
const ROUTED = { LEAD_EMAIL_TO: 'communications@example.com', ...ROUTES };

test('routing: each of the eight inboxes gets its own office and department, nobody else', () => {
  for (const o of ['darlington', 'newcastle', 'carlisle', 'penrith']) {
    for (const d of ['sales', 'lettings']) assert.deepEqual(mail.recipientsFor(o, ROUTED, d), { to: [`${o}-${d}@example.com`], cc: [] }, `${o} ${d}`);
    assert.deepEqual(mail.recipientsFor(o, ROUTED).to, [`${o}-sales@example.com`, `${o}-lettings@example.com`], `${o}: department unknown goes to both inboxes of that office`);
  }
  assert.deepEqual(mail.recipientsFor('northallerton', ROUTED, 'sales').to, ['communications@example.com'], 'no mailbox for this office yet');
  assert.deepEqual(mail.recipientsFor('kendal', ROUTED, 'lettings').to, ['communications@example.com']);
  assert.deepEqual(mail.recipientsFor('', ROUTED, 'sales').to, ['communications@example.com'], 'no office');
  assert.deepEqual(mail.recipientsFor('darlington', { ...ROUTED, LEAD_EMAIL_DARLINGTON: 'old@example.com' }, 'sales').to, ['darlington-sales@example.com'], 'the department inbox wins over the office-wide one');
  assert.deepEqual(mail.recipientsFor('darlington', { LEAD_EMAIL_TO: 'c@example.com', LEAD_EMAIL_DARLINGTON_SALES: 'ds@example.com' }, 'lettings').to, ['c@example.com'], 'a department without its own inbox falls back to the default');
  assert.deepEqual(mail.recipientsFor('darlington', { ...ROUTED, LEAD_EMAIL_CC: 'boss@example.com' }, 'sales'), { to: ['darlington-sales@example.com'], cc: ['boss@example.com'] });
  assert.ok(mail.config({ SMTP_HOST: 'h', MAIL_FROM: 'web@example.com', ...ROUTES }), 'department inboxes alone are enough to switch email on');
});

test('routing: the department comes from what the visitor asked for', () => {
  const d = (type, fields, extra) => mail.departmentFor({ type, fields, ...extra });
  assert.equal(d('valuation', { intent: 'sell' }), 'sales');
  assert.equal(d('valuation', { intent: 'let' }), 'lettings');
  assert.equal(d('valuation', { intent: 'manage' }), 'lettings');
  assert.equal(d('valuation', { intent: 'unsure' }), '');
  assert.equal(d('valuation', { intent: 'other' }), '');
  assert.equal(d('valuation', { intent: 'rent' }), 'lettings');
  assert.equal(d('enquiry', { property_section: 'sales' }), 'sales');
  assert.equal(d('enquiry', { property_section: 'lets' }), 'lettings');
  assert.equal(d('enquiry', { property_section: 'students' }), 'lettings');
  assert.equal(d('alert', { search: { section: 'sales' } }), 'sales');
  assert.equal(d('alert', { search: { section: 'lets' } }), 'lettings');
  assert.equal(d('report', { intent: 'buy' }), 'sales');
  assert.equal(d('report', { intent: 'rent' }), 'lettings');
  assert.equal(d('compliance_check', {}), 'lettings');
  assert.equal(d('callback', { department: 'Sales' }), 'sales');
  assert.equal(d('callback', { department: 'lettings' }), 'lettings');
  assert.equal(d('callback', { department: 'sales\r\nBcc: x@example.com' }), '', 'only the two known departments are accepted');
  assert.equal(d('callback', {}), '');
  assert.equal(d('valuation', { intent: 'sell', department: 'lettings' }), 'lettings', 'an explicit choice beats the intent');
  assert.equal(mail.departmentFor({ type: 'viewing_booking', department: 'sales', fields: {} }), 'sales');
});

test('routing: the office comes from the postcode, then the town', () => {
  const o = location => mail.locateOffice({ location });
  for (const [pc, id] of [['DL1 5NA', 'darlington'], ['dl3 7aa', 'darlington'], ['DH1 3AA', 'darlington'], ['TS1 2AA', 'darlington'], ['TS18', 'darlington'], ['SR7 8AB', 'darlington'],
    ['NE1 4ST', 'newcastle'], ['NE61 1AA', 'newcastle'], ['SR1 1AA', 'newcastle'], ['CA1 1AA', 'carlisle'], ['CA13 0AA', 'carlisle'],     ['CA10 1AA', 'penrith'], ['CA17 4AA', 'penrith'], ['CA9 3HX', 'penrith'],
    ['DL7 8AA', 'northallerton'], ['HG1 1AA', 'northallerton'], ['LA9 4AA', 'kendal'], ['LA22 9AA', 'kendal'], ['LS1 1AA', ''], ['SW1A 1AA', ''], ['', '']]) assert.equal(o(pc), id, pc);
  for (const [town, id] of [['Darlington', 'darlington'], ['middlesbrough', 'darlington'], ['Stockton-on-Tees', 'darlington'], ['Newcastle upon Tyne', 'newcastle'], ['Gateshead', 'newcastle'], ['South Shields', 'newcastle'],
    ['Carlisle', 'carlisle'], ['Cockermouth', 'carlisle'], ['Penrith', 'penrith'], ['Kendal', 'kendal'], ['Northallerton', 'northallerton'], ['Silloth', 'carlisle'], ['Appleby-in-Westmorland', 'penrith'], ['Pooley Bridge', 'penrith'], ['Bowness-on-Windermere', 'kendal'], ['Grasmere', 'kendal'], ['Paris', ''], ['Stanley Road, Newcastle', 'newcastle']]) assert.equal(o(town), id, town);
  assert.equal(mail.locateOffice({ postcode: 'CA10 2AA' }), 'penrith');
  assert.equal(mail.locateOffice({ search: { location: 'Hexham' } }), 'newcastle');
  assert.equal(mail.locateOffice({ location: 'Carlisle', postcode: 'DL1 5NA' }), 'darlington', 'a postcode is more exact than a town');
  assert.equal(mail.locateOffice(undefined), '');
});

test('routing: the email says which department it is for, and viewings follow the listing type', () => {
  assert.match(mail.formatLead(rec()).text, /Department: Sales/);
  assert.match(mail.formatLead(rec({ fields: { name: 'A', email: 'a@example.com', intent: 'let' } })).text, /Department: Lettings/);
  assert.ok(!/Department:/.test(mail.formatLead(rec({ fields: { name: 'A', email: 'a@example.com', intent: 'unsure' } })).text), 'unknown department is left out');
  const viewing = section => mail.viewingRecord({
    ref: 'MPB-AB12CD34', received: '2026-10-22T09:00:00.000Z', consent_statement: 'ok', attribution: {},
    property: { address: '5 Park Road, Darlington', section, price: '', url: '', crm: 'veco' }, slot: { local: '2026-10-24 11:30' }, contact: { name: 'Sam', email: 'sam@example.com' }
  }, { lat: 54.52, lng: -1.55 });
  assert.deepEqual(mail.recipientsFor(viewing('sales').office, ROUTED, mail.departmentFor(viewing('sales'))).to, ['darlington-sales@example.com']);
  assert.deepEqual(mail.recipientsFor(viewing('lets').office, ROUTED, mail.departmentFor(viewing('lets'))).to, ['darlington-lettings@example.com']);
  assert.deepEqual(mail.recipientsFor(viewing('students').office, ROUTED, mail.departmentFor(viewing('students'))).to, ['darlington-lettings@example.com']);
});

test('tenant notices go to the tenancy inbox, wherever the tenant lives', () => {
  const env = { ...ROUTED, LEAD_EMAIL_TENANT_NOTICE: 'tm@example.com', LEAD_EMAIL_CC: 'boss@example.com' };
  for (const o of ['darlington', 'penrith', 'northallerton', '']) assert.deepEqual(mail.recipientsFor(o, env, 'lettings', 'tenant_notice'), { to: ['tm@example.com'], cc: ['boss@example.com'] }, o || 'no office');
  assert.deepEqual(mail.recipientsFor('darlington', env, 'lettings', 'valuation').to, ['darlington-lettings@example.com'], 'other forms are unaffected');
  assert.deepEqual(mail.recipientsFor('carlisle', ROUTED, 'lettings', 'tenant_notice').to, ['carlisle-lettings@example.com'], 'without the setting it goes to the office lettings inbox');
  assert.deepEqual(mail.recipientsFor('', ROUTED, 'lettings', 'tenant_notice').to, ['communications@example.com']);
  assert.equal(mail.departmentFor({ type: 'tenant_notice', fields: {} }), 'lettings');
  assert.ok(mail.config({ SMTP_HOST: 'h', MAIL_FROM: 'web@example.com', LEAD_EMAIL_TENANT_NOTICE: 'tm@example.com' }), 'the tenancy inbox alone is enough to switch email on');
});

test('tenant notices: the email is clearly a notice, with the date and a prompt to check the sender', () => {
  const m = mail.formatLead(rec({
    type: 'tenant_notice',
    fields: { name: 'Pat Tenant', email: 'pat@example.com', phone: '07700 900123', property_address: '9 Elm Road', postcode: 'DL1 5NA', tenancy_end_date: '2027-03-31', confirm_notice: true, other_tenants: 'Sam Tenant' }
  }));
  assert.match(m.subject, /^Tenant notice to end tenancy: 9 Elm Road - Pat Tenant$/);
  assert.equal(m.replyTo, 'pat@example.com');
  assert.match(m.text, /Intended leaving date: 2027-03-31/);
  assert.match(m.text, /Confirmed notice to end tenancy: Yes/);
  assert.match(m.text, /Other tenants on the tenancy: Sam Tenant/);
  assert.match(m.text, /check the sender against the tenancy records/i);
  assert.ok(m.text.indexOf('Intended leaving date') < m.text.indexOf('Other tenants'), 'the date comes before the extras');
});

const send = async (srv, over = {}, r = rec()) => {
  const { subject, text, replyTo } = mail.formatLead(r);
  const data = mail.buildMessage({ from: FROM, to: ['office@example.com'], cc: [], replyTo, subject, text });
  const cfg = { host: 'localhost', port: srv.port, secure: false, user: '', pass: '', insecure: true, ca: srv.ca, ...over };
  return mail.smtpSend(cfg, { from: FROM.addr, to: ['office@example.com'], data }, 5000);
};

test('smtp: plain delivery (explicitly allowed) carries the right envelope, headers and UTF-8 body', async () => {
  const srv = await fakeSmtp();
  try {
    await send(srv, {}, rec({ fields: { ...rec().fields, name: 'Zoë Müller', message: 'Line one\nLine two\n.leading dot' } }));
    assert.equal(srv.messages.length, 1);
    const m = srv.messages[0];
    assert.equal(m.from, 'website@example.com');
    assert.deepEqual(m.rcpt, ['office@example.com']);
    assert.match(m.headers.subject[0], /^=\?UTF-8\?B\?/, 'non-ASCII subject is encoded');
    assert.equal(m.headers['reply-to'][0], 'jo@example.com');
    assert.equal(m.headers['content-type'][0], 'text/plain; charset=utf-8');
    assert.match(m.text, /Name: Zoë Müller/);
    assert.match(m.text, /\.leading dot/);
  } finally { await srv.close(); }
});

test('smtp: refuses to send without TLS unless explicitly allowed', async () => {
  const srv = await fakeSmtp();
  try {
    await assert.rejects(send(srv, { insecure: false }), /STARTTLS/);
    assert.equal(srv.messages.length, 0);
  } finally { await srv.close(); }
});

test('smtp: STARTTLS upgrade, then AUTH PLAIN (only offered after TLS)', async () => {
  const srv = await fakeSmtp({ starttls: true, auth: 'PLAIN LOGIN', credentials: { user: 'web@example.com', pass: 's3cret' } });
  try {
    await send(srv, { insecure: false, user: 'web@example.com', pass: 's3cret' });
    assert.equal(srv.messages.length, 1);
    assert.equal(srv.messages[0].tls, true);
    assert.equal(srv.messages[0].user, 'web@example.com');
    assert.deepEqual(srv.commands.slice(0, 3), ['EHLO', 'STARTTLS', 'EHLO']);
  } finally { await srv.close(); }
});

test('smtp: implicit TLS (port 465 style) with AUTH LOGIN', async () => {
  const srv = await fakeSmtp({ implicitTls: true, auth: 'LOGIN', credentials: { user: 'u', pass: 'p' } });
  try {
    await send(srv, { secure: true, insecure: false, user: 'u', pass: 'p' });
    assert.equal(srv.messages.length, 1);
    assert.equal(srv.messages[0].tls, true);
  } finally { await srv.close(); }
});

test('smtp: untrusted certificates are rejected', async () => {
  const srv = await fakeSmtp({ starttls: true });
  try {
    await assert.rejects(send(srv, { insecure: false, ca: undefined }));
    assert.equal(srv.messages.length, 0);
  } finally { await srv.close(); }
});

test('smtp: bad credentials fail without leaking the password; rejected recipients fail', async () => {
  const srv = await fakeSmtp({ starttls: true, auth: 'PLAIN', credentials: { user: 'u', pass: 'right' }, rejectRcpt: /blocked@/ });
  try {
    await assert.rejects(send(srv, { insecure: false, user: 'u', pass: 'wrong-pass' }), e => /535/.test(e.message) && !/wrong-pass/.test(e.message));
    const { subject, text } = mail.formatLead(rec());
    const data = mail.buildMessage({ from: FROM, to: ['blocked@example.com'], cc: [], subject, text });
    await assert.rejects(mail.smtpSend({ host: 'localhost', port: srv.port, secure: false, user: 'u', pass: 'right', ca: srv.ca }, { from: FROM.addr, to: ['blocked@example.com'], data }, 5000), /550/);
    assert.equal(srv.messages.length, 0);
  } finally { await srv.close(); }
});

test('smtp: connection problems reject instead of hanging', async () => {
  const srv = await fakeSmtp();
  const port = srv.port;
  await srv.close();
  await assert.rejects(send({ port, ca: srv.ca }), /ECONNREFUSED|connect/i);
});

test('headers: line breaks in visitor-supplied text cannot add headers or recipients', async () => {
  const srv = await fakeSmtp();
  try {
    const evil = 'Eve\r\nBcc: evil@example.com\r\nX-Injected: yes';
    await send(srv, {}, rec({ fields: { ...rec().fields, name: evil, message: evil, address: evil }, office: 'darlington' }));
    const m = srv.messages[0];
    assert.deepEqual(m.rcpt, ['office@example.com']);
    assert.equal(m.headers.bcc, undefined);
    assert.equal(m.headers['x-injected'], undefined);
    assert.ok(!/[\r\n]/.test(m.headers.subject.join('')));
    assert.match(m.text, /Bcc: evil@example.com/, 'it is just text in the body');
  } finally { await srv.close(); }
});

test('sendLeadEmail: not configured is a quiet no-op', async () => {
  assert.deepEqual(await mail.sendLeadEmail(rec(), {}), { sent: false, reason: 'not_configured' });
});

const crypto = require('node:crypto');
const http = require('node:http');
const KEY = crypto.randomBytes(32);

// A stand-in for the Azure email API that checks the request signature the way Azure does.
const fakeAcs = (status = 202) => new Promise(resolve => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const h = req.headers;
      const toSign = `${req.method}\n${req.url}\n${h['x-ms-date']};${h.host};${h['x-ms-content-sha256']}`;
      const sig = crypto.createHmac('sha256', KEY).update(toSign).digest('base64');
      const ok = h['x-ms-content-sha256'] === crypto.createHash('sha256').update(body).digest('base64')
        && h.authorization === `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`;
      seen.push({ method: req.method, url: req.url, body: body.length ? JSON.parse(body) : null, ok });
      res.writeHead(ok ? status : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(ok ? (status === 202 ? { id: 'op-123', status: 'Running' } : { error: { code: 'DomainNotLinked', message: 'Sender domain is not linked' } }) : { error: { code: 'Unauthorized', message: 'bad signature' } }));
    });
  });
  srv.listen(0, '127.0.0.1', () => resolve({ seen, port: srv.address().port, close: () => new Promise(r => srv.close(r)) }));
});
const acsEnv = port => ({
  ACS_CONNECTION_STRING: `endpoint=http://127.0.0.1:${port}/;accesskey=${KEY.toString('base64')}`,
  MAIL_FROM: 'My Property Box website <website@example.com>', LEAD_EMAIL_TO: 'info@example.com', LEAD_EMAIL_CC: 'boss@example.com'
});

test('azure email: config accepts a good connection string only', () => {
  const good = { MAIL_FROM: 'web@example.com', LEAD_EMAIL_TO: 'info@example.com' };
  const ok = mail.config({ ...good, ACS_CONNECTION_STRING: `endpoint=https://mpb.uk.communication.azure.com/;accesskey=${KEY.toString('base64')}` });
  assert.equal(ok.kind, 'acs');
  assert.equal(ok.acs.endpoint, 'https://mpb.uk.communication.azure.com');
  assert.deepEqual(ok.acs.key, KEY);
  assert.equal(mail.config({ ...good, ACS_CONNECTION_STRING: 'endpoint=https://mpb.uk.communication.azure.com/' }), null, 'no key');
  assert.equal(mail.config({ ...good, ACS_CONNECTION_STRING: 'endpoint=http://example.com/;accesskey=QUJD' }), null, 'plain http only for localhost');
  assert.equal(mail.config({ ...good, ACS_CONNECTION_STRING: 'endpoint=https://mpb.uk.communication.azure.com/;accesskey=QUJD' }).kind, 'acs');
  assert.equal(mail.config({ MAIL_FROM: 'web@example.com', ACS_CONNECTION_STRING: 'endpoint=https://a.b/;accesskey=QUJD' }), null, 'no recipient');
  assert.equal(mail.config({ ...good, SMTP_HOST: 'smtp.example.com', ACS_CONNECTION_STRING: 'endpoint=https://a.b/;accesskey=QUJD' }).kind, 'smtp', 'SMTP wins when both are set');
});

test('azure email: sends a signed request with fixed recipients and a reply-to', async () => {
  const srv = await fakeAcs();
  try {
    const r = await mail.sendLeadEmail(rec(), acsEnv(srv.port));
    assert.deepEqual(r, { sent: true, to: ['info@example.com', 'boss@example.com'], id: 'op-123' });
    const q = srv.seen[0];
    assert.ok(q.ok, 'signature verified');
    assert.equal(q.method, 'POST');
    assert.equal(q.url, '/emails:send?api-version=2023-03-31');
    assert.equal(q.body.senderAddress, 'website@example.com');
    assert.deepEqual(q.body.recipients, { to: [{ address: 'info@example.com' }], cc: [{ address: 'boss@example.com' }] });
    assert.deepEqual(q.body.replyTo, [{ address: 'jo@example.com' }]);
    assert.equal(q.body.content.subject, 'Valuation request (sell): 1 High Street, Darlington - Jo Bloggs');
    assert.match(q.body.content.plainText, /Name: Jo Bloggs/);
    assert.equal(q.body.userEngagementTrackingDisabled, true);
    assert.deepEqual(await mail.acsStatus(mail.config(acsEnv(srv.port)).acs, 'op-123'), { id: 'op-123', status: 'Running' });
    assert.equal(srv.seen[1].method, 'GET');
  } finally { await srv.close(); }
});

test('azure email: a refusal is reported with Azure\'s reason, not swallowed', async () => {
  const srv = await fakeAcs(400);
  try {
    await assert.rejects(mail.sendLeadEmail(rec(), acsEnv(srv.port)), /Azure email failed: 400 DomainNotLinked Sender domain is not linked/);
    const bad = { ...acsEnv(srv.port), ACS_CONNECTION_STRING: `endpoint=http://127.0.0.1:${srv.port}/;accesskey=${crypto.randomBytes(32).toString('base64')}` };
    await assert.rejects(mail.sendLeadEmail(rec(), bad), /Azure email failed: 401/);
  } finally { await srv.close(); }
});

