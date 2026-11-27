'use strict';
// Veco Plus CRM adapter: puts website requests where the lettings and sales teams will see them.
//
//   every request  ->  Veco contact (with address when we have one)  +  lead  +  note
//                      +  a sales / lettings opportunity when we know what the visitor wants
//   appraisals     ->  also a PENDING "Market Appraisal" diary entry at the right office
//   viewings       ->  contact + lead (+ viewing opportunity) only: no diary entry
//
// Fully inert unless credentials AND at least one office id are configured (see .env.example). It is additive: the
// private log and the staff email still happen, a Veco failure never fails the visitor's request, and the staff email
// says whether Veco was updated so nothing is lost. Veco has no delete endpoints, so every record written here is permanent.
//
// Settings (environment variables, never logged or sent to the browser):
//   VECO_CLIENT_ID / VECO_CLIENT_SECRET   OAuth client-credentials pair issued by Veco (or VECO_TOKEN for a one-off test)
//   VECO_CRM_SCOPE                        optional; when unset no scope is requested and Veco grants the client's own scopes
//   VECO_OFFICE_<DARLINGTON|NEWCASTLE|NORTHALLERTON|CARLISLE|PENRITH|KENDAL>   Veco office id (GUID) for each office
//   VECO_DEFAULT_OFFICE                   office used when the area cannot be worked out (default: first one configured)
//   VECO_APPRAISER_<OFFICE>, VECO_APPRAISER_DEFAULT   Veco staff id that owns appraisal diary entries (required by Veco)
//   VECO_APPRAISAL_MINUTES                length of an appraisal diary entry (default 60)
//   VECO_APPRAISAL_ATTACH_CONTACT=1       also attach the contact to the diary entry (off: unverified whether Veco emails them)
//   VECO_SYNC_TIMEOUT_MS / VECO_SYNC_PER_HOUR   time budget per request (default 15000) and hourly cap (default 60)
//   VECO_CRM=off                          switch the whole thing off
//   VECO_API_BASE / VECO_IDENTITY_URL     optional overrides (shared with the diary adapter)
const { londonToUtc, londonParts } = require('./engine');
const { extractPostcode, geocode } = require('./geo');
const { OFFICES, officeId, officeForProperty } = require('./mail');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC_LEAD_TYPES = new Set(['valuation', 'callback', 'enquiry']);
const WINDOWS = { morning: { h: 10, label: 'morning' }, afternoon: { h: 14, label: 'afternoon' }, any: { h: 10, label: 'any time' } };
const TITLES = new Map([['mr', 'Mr'], ['mrs', 'Mrs'], ['miss', 'Miss'], ['ms', 'Ms'], ['mx', 'Mx'], ['dr', 'Dr']]);

const clean = (v, n = 300) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = s => String(s || '').replace(/\D/g, '');
const pretty = id => (OFFICES.find(o => o.id === id) || {}).name || id;

function cfg(env = process.env) {
  const guid = v => (GUID.test(String(v || '').trim()) ? String(v).trim() : '');
  const offices = {}, appraisers = {};
  for (const o of OFFICES) {
    const k = o.id.toUpperCase();
    if (guid(env['VECO_OFFICE_' + k])) offices[o.id] = guid(env['VECO_OFFICE_' + k]);
    if (guid(env['VECO_APPRAISER_' + k])) appraisers[o.id] = guid(env['VECO_APPRAISER_' + k]);
  }
  const first = Object.keys(offices)[0] || '';
  const def = officeId(env.VECO_DEFAULT_OFFICE);
  return {
    off: String(env.VECO_CRM || '').toLowerCase() === 'off',
    base: (env.VECO_API_BASE || 'https://api.all.veco.plus').replace(/\/$/, ''),
    identity: (env.VECO_IDENTITY_URL || 'https://identity.all.veco.plus').replace(/\/$/, ''),
    id: env.VECO_CLIENT_ID || '', secret: env.VECO_CLIENT_SECRET || '', token: env.VECO_TOKEN || '',
    scope: env.VECO_CRM_SCOPE || '',
    offices, appraisers, appraiserDefault: guid(env.VECO_APPRAISER_DEFAULT),
    defaultOffice: offices[def] ? def : first,
    minutes: Math.min(240, Math.max(15, Number(env.VECO_APPRAISAL_MINUTES) || 60)),
    attachContact: /^(1|true|yes)$/i.test(String(env.VECO_APPRAISAL_ATTACH_CONTACT || '')),
    budget: Math.min(60000, Math.max(3000, Number(env.VECO_SYNC_TIMEOUT_MS) || 15000))
  };
}

const configured = (env = process.env) => {
  const c = cfg(env);
  return !c.off && !!(c.token || (c.id && c.secret)) && Object.keys(c.offices).length > 0;
};

class VecoError extends Error {
  constructor(message, status, detail) { super(message); this.status = status || 0; this.detail = detail || ''; }
}

// ---- HTTP ----
let tok = { key: '', value: '', exp: 0 };
const reset = () => { tok = { key: '', value: '', exp: 0 }; };

const timeLeft = (ctx, max) => {
  const left = ctx.deadline - Date.now();
  if (left < 300) throw new VecoError('time budget used up');
  return Math.min(max, left);
};

async function token(c, ctx, fresh) {
  if (c.token) return c.token;
  const key = `${c.identity}|${c.id}|${c.scope}`;
  if (!fresh && tok.key === key && tok.value && Date.now() < tok.exp - 30000) return tok.value;
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: c.id, client_secret: c.secret });
  if (c.scope) body.set('scope', c.scope);
  const res = await fetch(`${c.identity}/connect/token`, { method: 'POST', body, signal: AbortSignal.timeout(timeLeft(ctx, 8000)) });
  if (!res.ok) throw new VecoError(`sign-in to Veco failed (HTTP ${res.status})`, res.status);
  const j = await res.json().catch(() => ({}));
  if (!j.access_token) throw new VecoError('sign-in to Veco returned no token');
  tok = { key, value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 300) * 1000 };
  return tok.value;
}

async function call(c, ctx, method, p, { body, query } = {}) {
  const url = new URL(`${c.base}/api/${p}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await token(c, ctx, attempt > 0)}`, 'Content-Type': 'application/json', Accept: 'application/json', apiversion: '1.0' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeLeft(ctx, 10000))
    });
    if (res.status === 401 && attempt === 0 && !c.token) continue; // cached token expired early: sign in again once
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new VecoError(`${method} ${p} failed (HTTP ${res.status})`, res.status, text.slice(0, 300));
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { throw new VecoError(`${method} ${p} returned something that is not JSON`, res.status); }
  }
}

// ---- Names and addresses ----
function parseName(raw) {
  const parts = clean(raw, 120).split(' ').filter(Boolean);
  let title = 'NotSet';
  const t = parts.length > 1 ? TITLES.get(parts[0].toLowerCase().replace(/\.$/, '')) : null;
  if (t) { title = t; parts.shift(); }
  const surname = (parts.length > 1 ? parts[parts.length - 1] : parts[0] || 'Unknown').slice(0, 40);
  const forename = parts.length > 1 ? parts.slice(0, -1).join(' ').slice(0, 25) : '';
  return { title, forename, surname, displayName: [t || '', ...parts].filter(Boolean).join(' ').slice(0, 60) };
}

// "Flat 2, 14 High Street" -> sub-building, number and street. Best effort: Veco's own address lookup refines it.
function parseAddress(raw) {
  const parts = clean(raw, 200).split(',').map(s => s.trim()).filter(Boolean);
  const out = { subBuildingName: '', buildingNumber: '', buildingName: '', street: '' };
  if (!parts.length) return out;
  const i = parts.findIndex(p => /^\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?\s+\S/.test(p));
  if (i >= 0) {
    const m = /^(\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?)\s+(.+)$/.exec(parts[i]);
    out.buildingNumber = m[1]; out.street = m[2];
    out.subBuildingName = parts.slice(0, i).join(', ');
  } else if (parts.length > 1) {
    out.buildingName = parts[0]; out.street = parts[1];
  } else {
    out.street = parts[0];
  }
  return out;
}

// Which postcode and town does a request point at? Only ever a valid-looking postcode is used.
function placeOf(f) {
  const pc = extractPostcode(f.postcode) || extractPostcode(f.location) || extractPostcode(f.address);
  const loc = clean(f.location, 80);
  const town = clean(f.town, 60) || (loc && !extractPostcode(loc) && !/^[A-Za-z]{1,2}\d/.test(loc) ? loc : '');
  return { postcode: pc ? pc.postcode : '', town };
}

// Veco's PAF lookup gives the canonical address (county, uprn, coordinates). Returns null unless there is exactly one match.
async function pafLookup(c, ctx, a) {
  const ident = a.buildingNumber || a.buildingName;
  if (!a.postcode || !ident || !a.street) return null;
  const j = await call(c, ctx, 'GET', 'addresses/Address/lookup/', { query: { postcode: a.postcode.replace(/\s/g, ''), buildingIdentifier: ident } });
  const want = norm(`${a.buildingNumber || a.buildingName} ${a.street}`);
  let hits = ((j && j.addressStubs) || []).filter(s => norm(s.text).includes(want));
  if (a.subBuildingName) hits = hits.filter(s => norm(s.text).includes(norm(a.subBuildingName)));
  if (hits.length !== 1) return null;
  const s = hits[0];
  return call(c, ctx, 'GET', 'addresses/Address/MediatedLookup/', { query: { id: s.id, description: s.description, text: s.text, hash: s.hash || '' } });
}

function addressBody(a, paf) {
  const base = { ...a, country: 'England' };
  const merged = { ...base };
  for (const k of ['pafId', 'uprn', 'subBuildingName', 'buildingName', 'buildingNumber', 'street', 'dependentLocality', 'postTown', 'county', 'postcode', 'country', 'latitude', 'longitude']) {
    if (paf && paf[k] !== undefined && paf[k] !== null && paf[k] !== '') merged[k] = paf[k];
  }
  const first = [merged.subBuildingName, merged.buildingName].filter(Boolean).join(', ');
  const street = [merged.buildingNumber, merged.street].filter(Boolean).join(' ');
  const lines = [first, street].filter(Boolean);
  const body = { ...merged, line1: lines[0] || '', line2: lines[1] || '' };
  for (const k of Object.keys(body)) if (body[k] === '' || body[k] === undefined || body[k] === null) delete body[k];
  return body;
}

// ---- Appraisal diary time ----
// A preferred day plus a part of the day becomes a one-hour holding entry (10:00 morning, 14:00 afternoon, 10:00 any time).
function appraisalSlot(date, win, minutes = 60) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return null;
  const w = WINDOWS[win] || WINDOWS.any;
  const from = londonToUtc(+m[1], +m[2], +m[3], w.h, 0);
  const p = londonParts(from);
  if (p.year !== +m[1] || p.month !== +m[2] || p.day !== +m[3]) return null;
  return { from: new Date(from).toISOString(), to: new Date(from + minutes * 60000).toISOString(), label: w.label, date: `${m[3]}/${m[2]}/${m[1]}` };
}

// ---- From website requests to a job ----
const sectorOf = s => (/^let/i.test(s) ? 'Lettings' : /^sale/i.test(s) ? 'Sales' : '');

function noteLines(pairs) {
  return pairs.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([k, v]) => `${k}: ${clean(v, 600)}`);
}

// rec: the record /api/leads logs ({type, ref, office, fields}). Returns null for requests that are not worth a CRM lead.
function fromLead(rec) {
  if (!rec || !SYNC_LEAD_TYPES.has(rec.type)) return null;
  const f = rec.fields || {};
  const intent = clean(f.intent, 20).toLowerCase();
  const place = placeOf(f);
  const job = {
    ref: rec.ref, office: rec.office || '', name: clean(f.name, 120), email: clean(f.email, 120), phone: clean(f.phone, 30),
    marketing: f.marketing === true, address: { text: clean(f.address, 200), ...place }, followUp: '', appraisal: null, sector: 'Both', kind: 'enquiry'
  };
  if (rec.type === 'callback') job.kind = 'callback';
  if (rec.type === 'valuation') {
    if (['sell', 'let', 'manage', 'unsure'].includes(intent)) {
      job.kind = 'appraisal';
      job.sector = intent === 'sell' ? 'Sales' : intent === 'unsure' ? 'Both' : 'Lettings';
      job.appraisal = { date: clean(f.appraisal_date, 10), window: clean(f.appraisal_time, 12).toLowerCase() || 'any', intent };
    } else if (intent === 'rent') job.sector = 'Lettings';
  }
  if (rec.type === 'enquiry') {
    job.sector = sectorOf(clean(f.property_section, 12)) || 'Both';
    if (clean(f.enquiry_type, 20) === 'viewing') job.kind = 'viewing';
  }
  job.noteLines = noteLines([
    ['Website request', { valuation: 'Valuation / appraisal request', callback: 'Callback request', enquiry: 'Property enquiry' }[rec.type]],
    ['Reference', rec.ref], ['Looking to', f.intent], ['Property', f.property_address || f.address], ['Postcode / town', f.location || place.postcode || place.town],
    ['Bedrooms', f.bedrooms], ['Property type', f.property_type], ['Timeline', f.timeline], ['Reason', f.reason], ['Enquiry type', f.enquiry_type],
    ['Message', f.message], ['Best way to contact', f.contact_pref], ['Form', f.source],
    ['Preferred appraisal', job.appraisal && job.appraisal.date ? `${job.appraisal.date.split('-').reverse().join('/')} (${(WINDOWS[job.appraisal.window] || WINDOWS.any).label})` : '']
  ]);
  return job;
}

// rec: the stored viewing booking; mail: the email record built from it (it knows the office).
function fromViewing(rec, mail) {
  if (!rec) return null;
  const c = rec.contact || {}, p = rec.property || {};
  return {
    ref: rec.ref, office: (mail && mail.office) || '', name: clean(c.name, 120), email: clean(c.email, 120), phone: clean(c.phone, 30),
    marketing: false, address: { text: '', postcode: '', town: '' }, followUp: (rec.slot && rec.slot.start) || '', appraisal: null,
    sector: sectorOf(clean(p.section, 12)) || 'Both', kind: 'viewing',
    noteLines: noteLines([
      ['Website request', 'Viewing request'], ['Reference', rec.ref], ['Property', p.address], ['Price', p.price], ['Link', p.url],
      ['Requested slot', rec.slot && `${rec.slot.local} (UK time)`], ['Message', c.message], ['Buyer position', c.buyer_position],
      ['Occupants', c.occupants], ['Move-in date', c.move_in_date]
    ])
  };
}

// ---- The sync ----
const phoneType = n => (/^(\+?44|0)7/.test(String(n).replace(/[\s()-]/g, '')) ? 'Mobile' : 'Home');

async function findContact(c, ctx, job) {
  const term = job.email || job.phone;
  const j = await call(c, ctx, 'POST', 'contacts/Contacts/search/', {
    body: { queryFilter: { condition: 'And', rules: [{ field: 'isArchived', operator: 'equal', value: false }], sortByField: 'FirstName', sortDescending: false }, page: 1, pageSize: 12, searchTerm: term }
  });
  const items = (j && j.items) || [];
  if (job.email) {
    const e = job.email.toLowerCase();
    return items.find(i => String(i.emailAddress || '').toLowerCase() === e || String(i.communication || '').toLowerCase().includes(e)) || null;
  }
  const d = digits(job.phone).slice(-10);
  return items.find(i => d.length >= 10 && digits(i.communication).includes(d) && clean(i.displayName).toLowerCase().includes(clean(job.name).toLowerCase())) || null;
}

async function sync(job, { env = process.env } = {}) {
  const c = cfg(env);
  const ctx = { deadline: Date.now() + c.budget };
  const res = { ok: false, ref: job.ref, kind: job.kind, steps: {}, warnings: [], ids: {} };
  if (Date.now() < breaker.until) return { ...res, skipped: 'Veco was failing a moment ago, so it was not tried again' };

  // Runs one step. Critical steps stop the sync; the rest only add a warning, so the contact and lead are never lost to them.
  const step = async (name, fn, critical) => {
    try { const out = await fn(); res.steps[name] = res.steps[name] || 'ok'; return out; } catch (e) {
      res.steps[name] = 'failed';
      const msg = e instanceof VecoError ? e.message : `${name} failed`;
      if (e && e.detail) res.detail = `${name}: ${e.detail}`;
      if (critical) { res.error = msg; res.failedStep = name; res.errorStatus = (e && e.status) || 0; throw e; }
      res.warnings.push(msg);
      return undefined;
    }
  };

  try {
    let key = job.office;
    if (!key && job.address.postcode) {
      const [pos] = await geocode([job.address.postcode]).catch(() => [null]);
      key = pos ? officeForProperty(pos) : '';
    }
    if (!key) key = officeId(job.address.town);
    if (!c.offices[key]) key = c.defaultOffice;
    const office = c.offices[key];
    res.office = key;
    if (!office) throw Object.assign(new VecoError('no Veco office is configured'), { critical: true });
    const sales = job.sector !== 'Lettings', lets = job.sector !== 'Sales';
    const nm = parseName(job.name);

    // 1. Contact: reuse the person if Veco already has them (matched on email, or name + phone), never edit an existing one.
    let isNew = false;
    const found = await step('contact', async () => {
      let hit = null;
      if (job.email || job.phone) {
        try { hit = await findContact(c, ctx, job); } catch (e) { if (!(e instanceof VecoError)) throw e; res.warnings.push('could not check for an existing contact'); }
      }
      if (hit) return hit.id;
      const out = await call(c, ctx, 'POST', 'contacts/Contacts/', {
        body: {
          title: nm.title, firstName: nm.forename || nm.surname.slice(0, 25), surname: nm.surname, displayName: nm.displayName, contactType: 'Person',
          emailAddress: job.email || undefined, officeId: office,
          canSendDetails: job.marketing, canSendPost: false, canSendEmail: job.marketing, canSendSMS: false
        }
      });
      if (!out || !GUID.test(out.id || '')) throw new VecoError('Veco did not return a contact id');
      isNew = true;
      return out.id;
    }, true);
    res.ids.contactId = found;
    res.contact = isNew ? 'created' : 'existing';

    if (isNew) {
      let order = 1;
      for (const [type, detail] of [['Email', job.email], [phoneType(job.phone), job.phone]]) {
        if (!detail) continue;
        await step('contactDetails', () => call(c, ctx, 'POST', `contacts/Communications/contacts/${found}/`, {
          body: { communicationType: type, communicationDetail: detail, defaultMethod: order === 1, communicationOrder: order, isStatementEmail: false, isWhatsAppNumber: false }
        }));
        order++;
      }
      const a = job.address;
      if (a.text || a.postcode) {
        await step('address', async () => {
          const parsed = { ...parseAddress(a.text), postcode: a.postcode, postTown: a.town };
          let paf = null;
          try { paf = await pafLookup(c, ctx, parsed); } catch (e) { if (!(e instanceof VecoError)) throw e; }
          await call(c, ctx, 'POST', `contacts/Addresses/${found}/`, { body: addressBody(parsed, paf) });
          res.steps.address = paf ? 'ok (matched in Veco address lookup)' : 'ok (as typed)';
        });
      }
    }

    // 2. Lead, assigned to the office for the right side of the business (both when we cannot tell).
    const lead = await step('lead', async () => {
      const body = { contactId: found, surname: nm.surname };
      if (nm.forename) body.firstName = nm.forename;
      if (nm.title !== 'NotSet') body.title = nm.title;
      if (sales) body.salesOfficeId = office;
      if (lets) body.lettingOfficeId = office;
      const out = await call(c, ctx, 'POST', 'leads/Leads', { body });
      if (!out || !GUID.test(out.id || '')) throw new VecoError('Veco did not return a lead id');
      return out;
    }, true);
    res.ids.leadId = lead.id;
    res.leadRef = lead.vecoReference || lead.reference || '';
    res.ok = true;

    // 3. Everything the visitor told us, as a note (on the lead, or failing that on the contact).
    const message = job.noteLines.join('\n');
    await step('note', async () => {
      let last;
      for (const [id, type] of [[lead.id, 'Lead'], [found, 'Contact']]) {
        try { await call(c, ctx, 'POST', 'notes/Notes', { body: { relationshipId: id, relationshipType: type, type: 'FileNote', message } }); return; } catch (e) { last = e; }
      }
      throw last;
    });

    // 4. Opportunity, when we know what they want: an appraisal or a viewing.
    if (job.kind === 'appraisal' || job.kind === 'viewing') {
      const sectorName = job.sector === 'Lettings' ? 'Lettings' : 'Sales';
      const appr = job.kind === 'appraisal' && job.appraisal ? appraisalSlot(job.appraisal.date, job.appraisal.window, c.minutes) : null;
      const follow = job.kind === 'viewing' && job.followUp && Number.isFinite(Date.parse(job.followUp)) ? new Date(job.followUp).toISOString() : appr && appr.from;
      const opp = await step('opportunity', () => call(c, ctx, 'POST', 'properties/Opportunities', {
        query: { propertyMarketingType: job.sector === 'Both' ? 'Both' : sectorName },
        body: {
          opportunityRelationshipId: lead.id, opportunityRelationshipType: 'Lead',
          opportunityType: `${sectorName}${job.kind === 'viewing' ? 'Viewing' : 'MarketingAppraisal'}`,
          status: 'Pending', source: 'OwnWebsite', isArchived: false, hasRequestedViewing: job.kind === 'viewing',
          ...(follow ? { followUpDate: follow } : {})
        }
      }));
      if (opp && opp.id) res.ids.opportunityId = opp.id;
    }

    // 5. Appraisals only: a pending diary entry for the team to confirm with the visitor.
    if (job.kind === 'appraisal') {
      const slot = job.appraisal && appraisalSlot(job.appraisal.date, job.appraisal.window, c.minutes);
      const owner = c.appraisers[key] || c.appraiserDefault;
      if (!slot) res.steps.diary = 'skipped (no preferred date given)';
      else if (!owner) { res.steps.diary = 'skipped (no appraiser configured)'; res.warnings.push('no appraiser is configured for this office, so no diary entry was made'); } else {
        const where = [job.address.text, job.address.postcode || job.address.town].filter(Boolean).join(', ');
        const appt = await step('diary', () => call(c, ctx, 'POST', 'scheduler/appointments', {
          body: {
            officeId: office, ownerId: owner, type: 'MarketAppraisal', status: 'Pending', isAllDay: false, isRecurrence: false, shouldEmailCancellation: false,
            title: (where ? `Market Appraisal request at ${where}` : `Market Appraisal request: ${job.name}`).slice(0, 200), location: where.slice(0, 300),
            from: slot.from, to: slot.to, internalNotes: '',
            description: [`REQUESTED VIA WEBSITE - NOT YET CONFIRMED. Preferred: ${slot.date}, ${slot.label}. Please contact the customer to agree the time, then confirm this entry.`, '', ...job.noteLines, `Name: ${job.name}`, `Phone: ${job.phone}`, `Email: ${job.email}`].filter(x => x !== undefined).join('\n').slice(0, 4000)
          }
        }));
        if (appt && appt.id) {
          res.ids.appointmentId = appt.id;
          res.diary = slot;
          if (c.attachContact) await step('diaryContact', () => call(c, ctx, 'POST', `scheduler/appointments/${appt.id}/contacts`, { body: { contactId: found } }));
        }
      }
    }
  } catch (e) {
    if (!res.error) res.error = e instanceof VecoError ? e.message : 'unexpected error';
  }
  trip(res);
  return res;
}

// Several failures in a row that point at Veco itself (not at one bad request) pause the sync for a minute, so an outage
// cannot slow every visitor down. The staff email still says to add the request by hand.
const breaker = { fails: 0, until: 0 };
function trip(res) {
  const s = res.errorStatus || 0;
  if (res.ok || !(s === 0 || s === 401 || s === 403 || s >= 500)) { breaker.fails = 0; return; }
  if (++breaker.fails >= 3) { breaker.until = Date.now() + 60000; breaker.fails = 0; }
}
const resetBreaker = () => { breaker.fails = 0; breaker.until = 0; };

// Plain-text status for the staff email, so people know whether Veco already has the request.
function summary(r) {
  if (!r) return '';
  if (r.skipped) return `Veco: not updated (${r.skipped}). Please add this to Veco by hand.`;
  if (!r.ok) return `Veco: NOT added (${r.error || 'unknown problem'}). Please add this contact and lead to Veco by hand.`;
  const lines = [`Veco: added to the ${pretty(r.office)} office${r.leadRef ? ` (lead ${r.leadRef})` : ''}.`];
  lines.push(`  - Contact: ${r.contact === 'created' ? 'new contact created' : 'already in Veco, reused'}`);
  lines.push('  - Lead: created');
  if (r.ids.opportunityId) lines.push('  - Opportunity: created');
  if (r.ids.appointmentId) lines.push(`  - Diary: PENDING market appraisal for ${r.diary.date}, ${r.diary.label}. Please confirm the time with the customer.`);
  else if (r.kind === 'appraisal') lines.push(`  - Diary: no entry made (${(r.steps.diary || 'see below').replace(/^skipped \(|\)$/g, '')}). Please arrange the appraisal with the customer.`);
  for (const w of r.warnings) lines.push(`  ! ${w}`);
  return lines.join('\n');
}

// Read-only helpers for server/veco-check.js. They need credentials but not the office ids, so the ids can be found first.
const hasCredentials = (env = process.env) => { const c = cfg(env); return !!(c.token || (c.id && c.secret)); };
const read = (p, query) => call(cfg(), { deadline: Date.now() + 20000 }, 'GET', p, { query });

module.exports = { configured, hasCredentials, read, cfg, fromLead, fromViewing, sync, summary, parseName, parseAddress, appraisalSlot, addressBody, reset: () => { reset(); resetBreaker(); } };
