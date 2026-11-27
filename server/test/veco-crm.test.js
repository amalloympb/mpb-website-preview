'use strict';
// Veco CRM sync: website requests become a Veco contact, lead and (for appraisals and viewings) an opportunity, and only
// appraisals also get a pending diary entry. Runs the real server against a fake Veco API and a fake SMTP server.
// Run: node --test server/test/veco-crm.test.js
const os = require('os');
const fs = require('fs');
const path = require('path');
delete process.env.DIARY_MODE;
delete process.env.LEAD_WEBHOOK_URL;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mpb-veco-'));
Object.assign(process.env, { RATE_LEADS: '500', RATE_LEADS_GLOBAL: '5000', RATE_BOOKINGS: '500', GEOCODE: 'off', VECO_SYNC_PER_HOUR: '5000' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');
const veco = require('../veco-crm');
const { officeForProperty } = require('../mail');
const { londonParts, londonToUtc } = require('../engine');
const { fakeSmtp } = require('./fake-smtp');
const { fakeVeco } = require('./fake-veco');

const G = {
  darlington: '11111111-1111-4111-8111-111111111111', newcastle: '22222222-2222-4222-8222-222222222222', northallerton: '33333333-3333-4333-8333-333333333333',
  carlisle: '44444444-4444-4444-8444-444444444444', penrith: '55555555-5555-4555-8555-555555555555', kendal: '66666666-6666-4666-8666-666666666666'
};
const APPRAISER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CRED = { VECO_CLIENT_ID: 'client', VECO_CLIENT_SECRET: 'secret' };

let server, base, smtp, fake;
const LOG = () => path.join(process.env.DATA_DIR, 'leads.jsonl');
const SYNC_LOG = () => path.join(process.env.DATA_DIR, 'veco-sync.jsonl');
const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);

test.before(async () => {
  smtp = await fakeSmtp();
  fake = await fakeVeco();
  Object.assign(process.env, {
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_ALLOW_INSECURE: '1', MAIL_FROM: 'My Property Box <website@example.com>', LEAD_EMAIL_TO: 'info@example.com',
    VECO_API_BASE: fake.url, VECO_IDENTITY_URL: fake.url, VECO_RESOURCE_IDS: '101', VECO_APPRAISER_DEFAULT: APPRAISER, ...CRED
  });
  for (const [k, v] of Object.entries(G)) process.env['VECO_OFFICE_' + k.toUpperCase()] = v;
  server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await smtp.close(); await fake.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });
test.beforeEach(() => { fake.clear(); fake.state.existing = []; fake.state.stubs = []; fake.state.fail = null; veco.reset(); delete process.env.DIARY_MODE; Object.assign(process.env, CRED); });

const postTo = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const lead = body => postTo('/api/leads', body);
const inDays = n => { const p = londonParts(Date.now()); return new Date(Date.UTC(p.year, p.month - 1, p.day + n)).toISOString().slice(0, 10); };
const valuation = (over = {}) => ({
  lead_type: 'valuation', source: 'home-wizard', intent: 'sell', location: 'DL1 5NA', postcode: 'DL1 5NA', address: '14 High Street', bedrooms: '3', property_type: 'house',
  name: 'Mr Jo Bloggs', email: 'jo@example.com', phone: '07700 900123', consent: true, marketing: true, consent_statement: 'I agree', page: 'https://example.test/', ...over
});
const lastMail = () => smtp.messages.at(-1);
const one = (method, p) => { const c = fake.calls(method, p); assert.equal(c.length, 1, `${method} ${p} calls: ${c.length}`); return c[0]; };

test('an appraisal with a preferred day creates contact, address, lead, note, opportunity and a PENDING diary entry', async () => {
  fake.state.stubs = [{ id: 'a1', description: 'd', text: '14 High Street, Darlington, DL1 5NA', hash: 'h' }];
  const day = inDays(7);
  const r = await lead(valuation({ appraisal_date: day, appraisal_time: 'afternoon' }));
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.channels, ['file', 'veco', 'email']);

  for (const q of fake.api()) {
    assert.equal(q.headers.authorization, 'Bearer fake-access-token');
    assert.equal(q.headers.apiversion, '1.0');
  }
  const tokenReq = fake.requests.find(q => q.path === '/connect/token');
  assert.equal(tokenReq.body.grant_type, 'client_credentials');
  assert.equal(tokenReq.body.client_id, 'client');
  assert.equal(tokenReq.body.scope, undefined, 'no scope is requested unless VECO_CRM_SCOPE is set');

  const contact = one('POST', 'contacts/Contacts');
  const contactId = contact.response.id;
  assert.equal(contact.body.firstName, 'Jo');
  assert.equal(contact.body.surname, 'Bloggs');
  assert.equal(contact.body.title, 'Mr');
  assert.equal(contact.body.emailAddress, 'jo@example.com');
  assert.equal(contact.body.officeId, G.darlington);
  assert.equal(contact.body.canSendEmail, true, 'marketing opt-in carries over');

  const comms = fake.calls('POST', `contacts/Communications/contacts/${contactId}`).map(q => q.body);
  assert.deepEqual(comms.map(c => [c.communicationType, c.communicationDetail, c.defaultMethod, c.communicationOrder]), [['Email', 'jo@example.com', true, 1], ['Mobile', '07700 900123', false, 2]]);

  const lookup = one('GET', 'addresses/Address/lookup');
  assert.deepEqual(lookup.query, { postcode: 'DL15NA', buildingIdentifier: '14' });
  const address = one('POST', `contacts/Addresses/${contactId}`).body;
  assert.equal(address.pafId, 'PAF1', 'uses Veco\'s own address match');
  assert.equal(address.county, 'County Durham');
  assert.equal(address.postcode, 'DL1 5NA');
  assert.equal(address.line1, '14 High Street');

  const leadReq = one('POST', 'leads/Leads');
  const leadId = leadReq.response.id;
  assert.equal(leadReq.body.contactId, contactId);
  assert.equal(leadReq.body.surname, 'Bloggs');
  assert.equal(leadReq.body.salesOfficeId, G.darlington);
  assert.equal(leadReq.body.lettingOfficeId, undefined, 'a seller is a sales lead only');

  const note = one('POST', 'notes/Notes').body;
  assert.equal(note.relationshipId, leadId);
  assert.equal(note.relationshipType, 'Lead');
  assert.match(note.message, /Valuation \/ appraisal request/);
  assert.match(note.message, new RegExp(`Preferred appraisal: ${day.slice(8)}/${day.slice(5, 7)}/${day.slice(0, 4)} \\(afternoon\\)`));

  const opp = one('POST', 'properties/Opportunities');
  assert.equal(opp.query.propertyMarketingType, 'Sales');
  assert.equal(opp.body.opportunityType, 'SalesMarketingAppraisal');
  assert.equal(opp.body.opportunityRelationshipId, leadId);
  assert.equal(opp.body.opportunityRelationshipType, 'Lead');
  assert.equal(opp.body.source, 'OwnWebsite');
  assert.equal(opp.body.status, 'Pending');

  const [y, m, d] = day.split('-').map(Number);
  const from = londonToUtc(y, m, d, 14, 0);
  const appt = one('POST', 'scheduler/appointments').body;
  assert.equal(appt.type, 'MarketAppraisal');
  assert.equal(appt.status, 'Pending');
  assert.equal(appt.officeId, G.darlington);
  assert.equal(appt.ownerId, APPRAISER);
  assert.equal(appt.from, new Date(from).toISOString());
  assert.equal(appt.to, new Date(from + 3600000).toISOString());
  assert.equal(appt.shouldEmailCancellation, false);
  assert.match(appt.title, /^Market Appraisal request at 14 High Street/);
  assert.match(appt.description, /NOT YET CONFIRMED/);
  assert.equal(fake.calls('POST', /^scheduler\/appointments\/.+\/contacts$/).length, 0, 'the contact is not attached to the diary entry unless switched on');

  const mail = lastMail().text;
  assert.match(mail, /Veco: added to the Darlington office \(lead L-1001\)/);
  assert.match(mail, /PENDING market appraisal/);
  assert.match(mail, /Preferred appraisal date: /);
  const logged = lines(SYNC_LOG()).at(-1);
  assert.equal(logged.ok, true);
  assert.equal(logged.ids.contactId, contactId);
});

test('an appraisal with no preferred day still gets contact, lead and opportunity, but no diary entry', async () => {
  const r = await lead(valuation({ address: 'Flat 2, 14 High Street', email: 'amy@example.com', name: 'Amy Jones' }));
  const j = await r.json();
  assert.deepEqual(j.channels, ['file', 'veco', 'email']);
  assert.equal(fake.calls('POST', 'scheduler/appointments').length, 0);
  one('POST', 'leads/Leads');
  assert.equal(one('POST', 'properties/Opportunities').body.opportunityType, 'SalesMarketingAppraisal');
  const address = fake.calls('POST', /^contacts\/Addresses\//)[0].body;
  assert.equal(address.subBuildingName, 'Flat 2');
  assert.equal(address.buildingNumber, '14');
  assert.equal(address.country, 'England');
  assert.match(lastMail().text, /Diary: no entry made \(no preferred date given\)/);
});

test('letting and landlord appraisals are lettings leads; "not sure" covers both sides', async () => {
  await lead(valuation({ intent: 'let', email: 'l1@example.com', appraisal_date: inDays(3), appraisal_time: 'morning' }));
  const l = one('POST', 'leads/Leads').body;
  assert.equal(l.lettingOfficeId, G.darlington);
  assert.equal(l.salesOfficeId, undefined);
  assert.equal(one('POST', 'properties/Opportunities').body.opportunityType, 'LettingsMarketingAppraisal');
  assert.equal(fake.calls('POST', 'properties/Opportunities')[0].query.propertyMarketingType, 'Lettings');
  const appt = one('POST', 'scheduler/appointments').body;
  const [y, m, d] = inDays(3).split('-').map(Number);
  assert.equal(appt.from, new Date(londonToUtc(y, m, d, 10, 0)).toISOString());

  fake.clear();
  await lead(valuation({ intent: 'unsure', email: 'l2@example.com' }));
  const both = one('POST', 'leads/Leads').body;
  assert.equal(both.salesOfficeId, G.darlington);
  assert.equal(both.lettingOfficeId, G.darlington);
  assert.equal(fake.calls('POST', 'properties/Opportunities')[0].query.propertyMarketingType, 'Both');
});

test('the named office decides the Veco office, and the town name is used when there is no postcode', async () => {
  await lead(valuation({ office: 'Penrith', email: 'p@example.com' }));
  assert.equal(one('POST', 'contacts/Contacts').body.officeId, G.penrith);
  assert.equal(one('POST', 'leads/Leads').body.salesOfficeId, G.penrith);
  fake.clear();
  await lead(valuation({ postcode: '', location: 'Kendal', address: '', email: 'k@example.com' }));
  assert.equal(one('POST', 'contacts/Contacts').body.officeId, G.kendal);
});

test('a callback has no email or sector: contact and a lead for both sides, no opportunity or diary entry', async () => {
  const r = await lead({ lead_type: 'callback', source: 'header-call', name: 'Sam Lee', phone: '01325 000111', office: 'carlisle', consent: true, consent_statement: 'ok' });
  assert.deepEqual((await r.json()).channels, ['file', 'veco', 'email']);
  const c = one('POST', 'contacts/Contacts').body;
  assert.equal(c.officeId, G.carlisle);
  assert.equal('emailAddress' in c, false);
  const comms = fake.calls('POST', /^contacts\/Communications\//).map(q => q.body);
  assert.deepEqual(comms.map(x => [x.communicationType, x.communicationOrder, x.defaultMethod]), [['Home', 1, true]]);
  const l = one('POST', 'leads/Leads').body;
  assert.equal(l.salesOfficeId, G.carlisle);
  assert.equal(l.lettingOfficeId, G.carlisle);
  assert.equal(fake.calls('POST', 'properties/Opportunities').length, 0);
  assert.equal(fake.calls('POST', 'scheduler/appointments').length, 0);
});

test('someone already in Veco is reused, never duplicated or edited', async () => {
  fake.state.existing = [{ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', emailAddress: 'JO@example.com', displayName: 'Jo Bloggs' }];
  await lead(valuation());
  assert.equal(fake.calls('POST', 'contacts/Contacts').length, 0);
  assert.equal(fake.calls('POST', /^contacts\/(Addresses|Communications)\//).length, 0);
  assert.equal(one('POST', 'leads/Leads').body.contactId, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  assert.match(lastMail().text, /already in Veco, reused/);
});

test('a malformed or out-of-range preferred day is ignored, not refused', async () => {
  for (const bad of ['2020-01-01', inDays(0), inDays(200), '2026-02-30', 'tomorrow']) {
    fake.clear();
    const r = await lead(valuation({ appraisal_date: bad, appraisal_time: 'morning', email: 'bad@example.com' }));
    assert.equal(r.status, 200, bad);
    assert.equal(fake.calls('POST', 'scheduler/appointments').length, 0, bad);
    one('POST', 'leads/Leads');
  }
  const rec = lines(LOG()).at(-1);
  assert.equal('appraisal_date' in rec.fields, false);
  assert.equal('appraisal_time' in rec.fields, false);
});

test('a viewing request gets contact, lead and a viewing opportunity but never a diary entry', async () => {
  const feed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'properties.json'), 'utf8')).properties;
  const prop = feed.find(p => p.source === 'veco' && p.status === 'available' && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  assert.ok(prop, 'the feed has a bookable property');
  const av = await (await fetch(`${base}/api/availability?property=${prop.id}`)).json();
  const slot = av.days.flatMap(d => d.slots)[0];
  assert.ok(slot, 'a slot is offered');
  fake.clear();

  const r = await postTo('/api/viewings', { property: String(prop.id), start: slot.start, name: 'Pat Smith', email: 'pat@example.com', phone: '07700 900456', message: 'Is it pet friendly?', consent: true, consent_statement: 'ok' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(j.channels.includes('veco'));

  const office = G[officeForProperty(prop)] || G.darlington;
  assert.equal(one('POST', 'contacts/Contacts').body.officeId, office);
  const l = one('POST', 'leads/Leads').body;
  const sales = prop.section === 'sales';
  assert.equal(l[sales ? 'salesOfficeId' : 'lettingOfficeId'], office);
  assert.equal(l[sales ? 'lettingOfficeId' : 'salesOfficeId'], undefined);
  const opp = one('POST', 'properties/Opportunities');
  assert.equal(opp.body.opportunityType, sales ? 'SalesViewing' : 'LettingsViewing');
  assert.equal(opp.body.hasRequestedViewing, true);
  assert.equal(opp.body.followUpDate, slot.start);
  const note = one('POST', 'notes/Notes').body.message;
  assert.match(note, /Viewing request/);
  assert.ok(note.includes(prop.address), 'the note names the property');
  assert.match(note, /Is it pet friendly\?/);
  assert.equal(fake.calls('POST', 'scheduler/appointments').length, 0, 'viewings are not put in the Veco diary');
  assert.equal(fake.calls('GET', 'addresses/Address/lookup').length, 0);
  assert.equal(fake.calls('POST', /^contacts\/Addresses\//).length, 0, 'no address is invented for a viewing');
  assert.match(lastMail().text, /Veco: added to the/);
  assert.match(lastMail().text, /NOT been added to the diary automatically/);
});

test('if Veco fails the visitor still succeeds and the staff email says to add it by hand', async () => {
  fake.state.fail = q => (q.path === 'contacts/Contacts' ? 500 : 0);
  const r = await lead(valuation({ email: 'down@example.com' }));
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.channels, ['file', 'email']);
  assert.equal(lines(LOG()).at(-1).fields.email, 'down@example.com', 'still in the private log');
  assert.match(lastMail().text, /Veco: NOT added \(POST contacts\/Contacts\/ failed \(HTTP 500\)\)/);
  assert.equal(fake.calls('POST', 'leads/Leads').length, 0, 'no orphan lead without a contact');
  assert.ok(!/forced failure/.test(lastMail().text) && !/secret/.test(lastMail().text), 'no Veco detail or credentials in the email');
  assert.equal(lines(SYNC_LOG()).at(-1).ok, false);
});

test('bad credentials are reported, and repeated Veco outages pause the sync so visitors are not slowed down', async () => {
  fake.state.tokenStatus = 401;
  veco.reset();
  for (let i = 0; i < 3; i++) {
    const r = await lead(valuation({ email: `out${i}@example.com` }));
    assert.equal(r.status, 200);
    assert.match(lastMail().text, /Veco: NOT added \(sign-in to Veco failed \(HTTP 401\)\)/);
  }
  fake.clear();
  fake.state.tokenStatus = 200;
  const r = await lead(valuation({ email: 'paused@example.com' }));
  assert.equal(r.status, 200);
  assert.equal(fake.requests.length, 0, 'paused: Veco is not called');
  assert.match(lastMail().text, /Veco: not updated \(Veco was failing a moment ago/);
});

test('a failure after the lead only adds a warning: the contact and lead are kept', async () => {
  fake.state.fail = q => (q.path === 'properties/Opportunities' || q.path === 'notes/Notes' ? 500 : 0);
  const r = await lead(valuation({ email: 'warn@example.com', appraisal_date: inDays(5) }));
  assert.deepEqual((await r.json()).channels, ['file', 'veco', 'email']);
  one('POST', 'leads/Leads');
  one('POST', 'scheduler/appointments');
  const mail = lastMail().text;
  assert.match(mail, /Veco: added/);
  assert.match(mail, /! POST properties\/Opportunities failed/);
  assert.match(mail, /! note failed|! POST notes\/Notes failed/);
});

test('without an appraiser the diary entry is skipped with a clear warning', async () => {
  const keep = process.env.VECO_APPRAISER_DEFAULT;
  delete process.env.VECO_APPRAISER_DEFAULT;
  try {
    await lead(valuation({ email: 'noapp@example.com', appraisal_date: inDays(4) }));
  } finally { process.env.VECO_APPRAISER_DEFAULT = keep; }
  one('POST', 'leads/Leads');
  assert.equal(fake.calls('POST', 'scheduler/appointments').length, 0);
  assert.match(lastMail().text, /no appraiser is configured/);
});

test('attaching the contact to the diary entry is opt-in', async () => {
  process.env.VECO_APPRAISAL_ATTACH_CONTACT = '1';
  try { await lead(valuation({ email: 'att@example.com', appraisal_date: inDays(4) })); } finally { delete process.env.VECO_APPRAISAL_ATTACH_CONTACT; }
  const appt = one('POST', 'scheduler/appointments');
  const attach = one('POST', `scheduler/appointments/${appt.response.id}/contacts`);
  assert.equal(attach.body.contactId, one('POST', 'contacts/Contacts').response.id);
});

test('nothing is sent to Veco when it is not configured, in demo mode, for a honeypot hit, or for non-sales requests', async () => {
  const before = smtp.messages.length;
  delete process.env.VECO_CLIENT_ID;
  let r = await lead(valuation({ email: 'off@example.com' }));
  assert.deepEqual((await r.json()).channels, ['file', 'email']);
  assert.ok(!/Veco/.test(lastMail().text), 'no Veco lines in the email when the feature is off');
  Object.assign(process.env, CRED);

  process.env.DIARY_MODE = 'demo';
  r = await lead(valuation({ email: 'demo@example.com' }));
  assert.deepEqual((await r.json()).channels, ['file']);
  delete process.env.DIARY_MODE;

  r = await lead(valuation({ email: 'bot@example.com', company_website: 'http://spam' }));
  assert.equal(r.status, 200);
  for (const type of ['alert', 'report', 'compliance_check']) assert.equal((await lead({ lead_type: type, name: 'X Y', email: 'x@example.com', consent: true })).status, 200);

  assert.equal(fake.requests.length, 0, 'the fake Veco saw no requests at all');
  assert.equal(smtp.messages.length, before + 4, 'the off, alert, report and compliance emails only');
});

test('VECO_CRM=off switches the sync off even when credentials are present', async () => {
  process.env.VECO_CRM = 'off';
  try { await lead(valuation({ email: 'sw@example.com' })); } finally { delete process.env.VECO_CRM; }
  assert.equal(fake.requests.length, 0);
});

test('an hourly cap stops a flood from reaching Veco, and says so in the email', async () => {
  process.env.VECO_SYNC_PER_HOUR = '1';
  try {
    const r = await lead(valuation({ email: 'flood@example.com' }));
    assert.equal(r.status, 200);
  } finally { process.env.VECO_SYNC_PER_HOUR = '5000'; }
  assert.equal(fake.requests.length, 0);
  assert.match(lastMail().text, /Veco: not updated \(too many requests this hour\)/);
});

test('names, addresses and appraisal times are turned into what Veco expects', () => {
  assert.deepEqual(veco.parseName('Mr Jo Bloggs'), { title: 'Mr', forename: 'Jo', surname: 'Bloggs', displayName: 'Mr Jo Bloggs' });
  assert.equal(veco.parseName('Dr. Ann Lee').title, 'Dr');
  assert.deepEqual([veco.parseName('Cher').forename, veco.parseName('Cher').surname, veco.parseName('Cher').title], ['', 'Cher', 'NotSet']);
  assert.equal(veco.parseName('A'.repeat(50) + ' ' + 'B'.repeat(60)).surname.length, 40);
  assert.equal(veco.parseName('A'.repeat(50) + ' ' + 'B'.repeat(10)).forename.length, 25);
  assert.equal(veco.parseName('').surname, 'Unknown');

  assert.deepEqual(veco.parseAddress('Flat 2, 14 High Street'), { subBuildingName: 'Flat 2', buildingNumber: '14', buildingName: '', street: 'High Street' });
  assert.deepEqual(veco.parseAddress('14A Church Road'), { subBuildingName: '', buildingNumber: '14A', buildingName: '', street: 'Church Road' });
  assert.deepEqual(veco.parseAddress('The Old Mill, Mill Lane'), { subBuildingName: '', buildingNumber: '', buildingName: 'The Old Mill', street: 'Mill Lane' });

  assert.equal(veco.appraisalSlot('2026-07-15', 'afternoon', 60).from, '2026-07-15T13:00:00.000Z', 'BST: 14:00 is 13:00 UTC');
  assert.equal(veco.appraisalSlot('2026-12-15', 'afternoon', 60).from, '2026-12-15T14:00:00.000Z', 'GMT: 14:00 is 14:00 UTC');
  assert.equal(veco.appraisalSlot('2026-12-15', 'morning', 90).to, '2026-12-15T11:30:00.000Z');
  assert.equal(veco.appraisalSlot('2026-12-15', 'whenever', 60).from, '2026-12-15T10:00:00.000Z');
  assert.equal(veco.appraisalSlot('2026-02-30', 'morning'), null);
  assert.equal(veco.appraisalSlot('', 'morning'), null);
});

test('veco-check lists Veco offices and suggests the VECO_OFFICE_* settings without writing anything', async () => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^VECO_(OFFICE|APPRAISER|RESOURCE)/.test(k)) delete env[k];
  const out = await new Promise(resolve => require('child_process').execFile(process.execPath, [path.join(__dirname, '..', 'veco-check.js')], { env }, (err, stdout) => resolve(stdout)));
  assert.match(out, /Veco offices \(2\):/);
  assert.match(out, /VECO_OFFICE_DARLINGTON=[0-9a-f-]{36}/);
  assert.match(out, /VECO_OFFICE_KENDAL=[0-9a-f-]{36}/);
  assert.match(out, /VECO_OFFICE_CARLISLE=\s+\(no match/);
  assert.match(out, /VECO_APPRAISER_DEFAULT/);
  assert.equal(fake.calls('POST', 'leads/Leads').length + fake.calls('POST', 'contacts/Contacts').length + fake.calls('POST', 'scheduler/appointments').length, 0);
});

test('configured needs credentials and at least one office id', () => {
  assert.equal(veco.configured({}), false);
  assert.equal(veco.configured({ VECO_CLIENT_ID: 'a', VECO_CLIENT_SECRET: 'b' }), false);
  assert.equal(veco.configured({ VECO_CLIENT_ID: 'a', VECO_CLIENT_SECRET: 'b', VECO_OFFICE_DARLINGTON: 'not-a-guid' }), false);
  assert.equal(veco.configured({ VECO_CLIENT_ID: 'a', VECO_CLIENT_SECRET: 'b', VECO_OFFICE_DARLINGTON: G.darlington }), true);
  assert.equal(veco.configured({ VECO_TOKEN: 't', VECO_OFFICE_KENDAL: G.kendal }), true);
  assert.equal(veco.configured({ VECO_TOKEN: 't', VECO_OFFICE_KENDAL: G.kendal, VECO_CRM: 'off' }), false);
});
