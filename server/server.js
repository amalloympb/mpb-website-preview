'use strict';
// My Property Box web server: serves the static site (allow-listed) and the viewing API.
// No dependencies. Configuration is read from environment variables or server/.env (never served).
const fs = require('fs');
const path = require('path');

(function loadEnv() {
  try {
    for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (e) { /* no .env file */ }
})();

const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const { computeAvailability, londonParts } = require('./engine');
const { adapterFor, isDemo } = require('./diary');
const { sendLeadEmail, viewingRecord, officeId, locateOffice, isAddress, config: mailConfig } = require('./mail');
const veco = require('./veco-crm');
const seo = require('./seo');
const { legacyRedirect } = require('./redirects');
const { startFeedRefresh } = require('./refresh');
const { startRetention } = require('./retention');
const { configScript, goLiveWarnings } = require('./siteconfig');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const suffix = () => (isDemo() ? '-demo' : '');
const HOLDS_FILE = () => path.join(DATA_DIR, `holds${suffix()}.json`);
const LEADS_FILE = () => path.join(DATA_DIR, `leads${suffix()}.jsonl`);

const engineOpts = () => {
  const o = {};
  if (Number(process.env.VIEWING_DAYS) > 0) o.days = Math.min(20, Number(process.env.VIEWING_DAYS));
  if (process.env.VIEWING_LEAD_HOURS !== undefined && process.env.VIEWING_LEAD_HOURS !== '') o.leadHours = Number(process.env.VIEWING_LEAD_HOURS) || 0;
  if (process.env.CLOSED_DATES) o.closed = process.env.CLOSED_DATES.split(',').map(s => s.trim()).filter(Boolean);
  return o;
};

// ---- Properties (from the synced feed) ----
let index = { mtime: 0, list: [], map: new Map() };
async function feed() {
  const file = path.join(ROOT, 'data', 'properties.json');
  const st = await fs.promises.stat(file);
  if (st.mtimeMs !== index.mtime) {
    const j = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    index = { mtime: st.mtimeMs, list: j.properties, map: new Map(j.properties.map(p => [String(p.id), p])) };
  }
  return index;
}
async function getProperty(id) {
  return (await feed()).map.get(String(id)) || null;
}

// ---- Holds: viewings requested through the site, so the same slot is not offered twice ----
let holds = null;
const readHolds = () => {
  if (!holds || holds.file !== HOLDS_FILE()) {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(HOLDS_FILE(), 'utf8')); } catch (e) { /* none yet */ }
    holds = { file: HOLDS_FILE(), list };
  }
  holds.list = holds.list.filter(h => h.end > Date.now() - 86400000);
  return holds.list;
};
const saveHolds = () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = HOLDS_FILE() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(holds.list));
  fs.renameSync(tmp, HOLDS_FILE());
};

async function availabilityFor(property, fresh) {
  const adapter = adapterFor(property);
  if (!adapter || property.status !== 'available' || typeof property.lat !== 'number') return null;
  const { negotiators } = await adapter.getBusy({ property, fresh });
  return computeAvailability({ negotiators, property: { id: String(property.id), lat: property.lat, lng: property.lng }, holds: readHolds(), opts: engineOpts() });
}

// ---- Helpers ----
// The enforced policy only closes off what the site never uses. The full policy below is report-only (see the browser console)
// until it has been checked against the live pages; the hash is the one inline script in every page (theme bootstrap).
const CSP_ENFORCED = "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'sha256-NncYGmN0m79unV1TXsoFz8fzE/aReNG5+egMEcQ/HjM=' https://www.googletagmanager.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://images.unsplash.com https://media2.jupix.co.uk https://media.rightmove.co.uk https://v4.salesandlettings.online https://vecoallproduksstg.blob.core.windows.net https://content.metropix.com https://www.epcgraph.co.uk https://tile.openstreetmap.org https://*.google-analytics.com",
  "connect-src 'self' https://api.postcodes.io https://landregistry.data.gov.uk https://overpass-api.de https://overpass.kumi.systems https://overpass.private.coffee https://*.google-analytics.com https://*.analytics.google.com",
  "frame-src https://tour.giraffe360.com https://my.matterport.com https://kuula.co https://view.ricoh360.com",
  CSP_ENFORCED
].join('; ');
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()', 'Content-Security-Policy': CSP_ENFORCED
};

const isHttps = req => !!req.socket.encrypted || (!!process.env.TRUST_PROXY && /^https\b/i.test(String(req.headers['x-forwarded-proto'] || '')));

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
};
const json = (res, status, obj, extra = {}) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });

const hits = new Map();
// Refused requests are not counted, so a client that keeps hammering is let back in once its window passes.
const limited = (key, max, windowMs) => {
  const now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  const over = list.length >= max;
  if (!over) list.push(now);
  hits.set(key, list);
  return over;
};
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 3600000)) hits.delete(k); }, 600000).unref();

// Behind a proxy the visitor is the LAST X-Forwarded-For entry: the proxy appends it, whereas anything earlier is
// whatever the visitor chose to send. Azure adds a ":port" to it.
const stripPort = s => {
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (v6) return v6[1];
  return /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s) ? s.replace(/:\d+$/, '') : s;
};
const clientIp = req => {
  if (process.env.TRUST_PROXY) {
    const parts = String(req.headers['x-forwarded-for'] || '').split(',');
    const f = stripPort(parts[parts.length - 1].trim()).slice(0, 64);
    if (f) return f;
  }
  return req.socket.remoteAddress || 'unknown';
};

const readBody = (req, limit = 16384) => new Promise((resolve, reject) => {
  let size = 0, over = false; const chunks = [];
  // Past the limit the rest is discarded; the handler answers 413 with Connection: close, which ends the upload.
  req.on('data', c => { if (over) return; size += c.length; if (size > limit) { over = true; chunks.length = 0; reject(Object.assign(new Error('too large'), { status: 413 })); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const tooLarge = e => (e.status === 413 ? { Connection: 'close' } : {});

let chain = Promise.resolve();
const locked = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function cleanAttribution(a) {
  const out = {};
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    for (const [k, v] of Object.entries(a).slice(0, 12)) if (typeof v === 'string' && k.length <= 30 && !RESERVED_KEYS.has(k)) out[k] = v.slice(0, 200);
  }
  return out;
}

// ---- API ----
async function availability(req, res, url) {
  if (limited('av:' + clientIp(req), 60, 60000)) return json(res, 429, { error: 'rate_limited' });
  const id = url.searchParams.get('property') || '';
  if (!ID_RE.test(id)) return json(res, 400, { error: 'bad_property' });
  const property = await getProperty(id);
  if (!property) return json(res, 404, { error: 'not_found' });
  const result = await availabilityFor(property, false).catch(e => { console.error('availability failed:', e.message); return null; });
  const days = result ? result.days.map(d => ({ date: d.date, slots: d.slots.map(s => ({ start: s.start, t: s.t, nearby: s.nearby })) })) : [];
  json(res, 200, { mode: isDemo() ? 'demo' : 'live', tz: 'Europe/London', days });
}

async function booking(req, res) {
  const ip = clientIp(req);
  if (limited('bk:' + ip, Number(process.env.RATE_BOOKINGS) || 6, 600000)) return json(res, 429, { error: 'rate_limited' });
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'unsupported_media_type' });
  let b;
  try { b = JSON.parse(await readBody(req)); } catch (e) { return json(res, e.status || 400, { error: e.status === 413 ? 'too_large' : 'bad_json' }, tooLarge(e)); }
  if (!b || typeof b !== 'object') return json(res, 400, { error: 'bad_json' });

  if (str(b.company_website, 100)) return json(res, 200, { ok: true, ref: 'MPB-00000000' }); // honeypot: pretend success, store nothing

  const id = str(b.property, 40), name = str(b.name, 80), email = str(b.email, 120), phone = str(b.phone, 30);
  const consent = b.consent === true || b.consent === 'yes';
  const startMs = typeof b.start === 'string' ? Date.parse(b.start) : NaN;
  const fail = (field, error = 'invalid') => json(res, 422, { error, field });
  if (!ID_RE.test(id)) return fail('property');
  if (!Number.isFinite(startMs)) return fail('start');
  if (name.length < 2) return fail('name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail('email');
  if (phone && !/^[0-9+()\s-]{7,20}$/.test(phone)) return fail('phone');
  if (!consent) return fail('consent');
  const move = str(b.move_in_date, 10);
  if (move && !/^\d{4}-\d{2}-\d{2}$/.test(move)) return fail('move_in_date');

  const property = await getProperty(id);
  if (!property) return json(res, 404, { error: 'not_found' });

  const out = await locked(async () => {
    const av = await availabilityFor(property, true);
    const slot = av && av.days.flatMap(d => d.slots).find(s => s.start === new Date(startMs).toISOString());
    if (!slot) return { status: 409, body: { error: 'slot_unavailable' } };
    const chosen = slot.free.find(f => f.nearby) || slot.free[0];
    const ref = 'MPB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    const demo = isDemo();
    const p = londonParts(startMs);
    const record = {
      type: 'viewing_booking', ref, received: new Date().toISOString(), demo,
      source: 'property-page-picker',
      property: { id: String(property.id), address: property.address, section: property.section, price: property.price_text, status: property.status, crm: property.source, url: property.url },
      slot: { start: slot.start, end: new Date(startMs + 30 * 60000).toISOString(), local: `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${slot.t}` },
      contact: { name, email, phone, message: str(b.message, 600), buyer_position: str(b.buyer_position, 60), occupants: str(b.occupants, 20), move_in_date: move },
      consent: true, consent_statement: str(b.consent_statement, 800), attribution: cleanAttribution(b.attribution)
    };
    const mailRec = viewingRecord(record, property);
    // As with leads: past the hourly cap bookings are still logged and sent to the CRM, just not emailed.
    const emailOk = !limited('bk:all', Number(process.env.RATE_BOOKINGS_GLOBAL) || 60, 3600000);
    if (!emailOk) console.error('booking email cap reached: logging only');
    const channels = await deliver(record, mailRec, { email: emailOk, crm: veco.fromViewing(record, mailRec) });
    if (!channels.length) return { status: 502, body: { error: 'not_stored' } };
    readHolds().push({ id: ref, property_id: String(property.id), negotiator: chosen.id, start: startMs, end: startMs + 30 * 60000, lat: property.lat, lng: property.lng, created: Date.now() });
    try { saveHolds(); } catch (e) { console.error('holds write failed:', e.message); }
    return { status: 200, body: { ok: true, ref, start: slot.start, date: record.slot.local.slice(0, 10), t: slot.t, demo, channels } };
  });
  json(res, out.status, out.body);
}

// ---- Leads: every enquiry, valuation and callback form posts here ----
const LEAD_TYPES = new Set(['enquiry', 'callback', 'valuation', 'compliance_check', 'alert', 'report', 'tenant_notice']);
const KEY_RE = /^[A-Za-z0-9_]{1,40}$/;
const validKey = k => KEY_RE.test(k) && !RESERVED_KEYS.has(k);

// A real calendar date (YYYY-MM-DD) that is `min` to `max` days ahead by the UK calendar.
function dateInRange(s, min, max) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
  if (!m) return false;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (new Date(t).getUTCDate() !== +m[3]) return false;
  const p = londonParts(Date.now());
  const days = Math.round((t - Date.UTC(p.year, p.month - 1, p.day)) / 86400000);
  return days >= min && days <= max;
}
// Tomorrow to 90 days ahead.
const appraisalDateOk = s => dateInRange(s, 1, 90);

// Keeps strings, numbers, booleans and small arrays/objects of those; everything is size-capped.
function cleanValue(v, depth = 0) {
  if (typeof v === 'string') return v.trim().slice(0, 1500);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v;
  if (depth >= 2) return undefined;
  if (Array.isArray(v)) return v.slice(0, 30).map(x => cleanValue(x, depth + 1)).filter(x => x !== undefined);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) { const c = validKey(k) ? cleanValue(x, depth + 1) : undefined; if (c !== undefined) o[k] = c; }
    return o;
  }
  return undefined;
}

// Puts the request into Veco (contact, lead, opportunity, and for appraisals a pending diary entry) when it is configured.
// Never throws: Veco being down must not lose or fail a visitor's request. The staff email says what happened.
async function syncVeco(job, mailRec, channels) {
  if (!job || !veco.configured()) return;
  let r;
  if (limited('veco:all', Number(process.env.VECO_SYNC_PER_HOUR) || 60, 3600000)) r = { skipped: 'too many requests this hour' };
  else {
    try { r = await veco.sync(job); } catch (e) { r = { ok: false, error: 'unexpected error' }; console.error('veco sync crashed:', e && e.message); }
  }
  if (r.ok) channels.push('veco');
  else if (!r.skipped) console.error(`veco sync failed for ${job.ref}: ${r.error}${r.detail ? ` [${r.detail}]` : ''}`);
  if (mailRec) mailRec.note = [mailRec.note, veco.summary(r)].filter(Boolean).join('\n\n');
  try {
    fs.appendFileSync(path.join(DATA_DIR, 'veco-sync.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...r }) + '\n');
  } catch (e) { console.error('veco sync log write failed:', e.message); }
}

// Everything is written to the private log first; the CRM, webhook and email are sent on top. Returns the channels that worked.
async function deliver(record, mailRec, { email = true, crm = null } = {}) {
  const channels = [];
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LEADS_FILE(), JSON.stringify(record) + '\n');
    channels.push('file');
  } catch (e) { console.error('lead file write failed:', e.message); }
  if (isDemo()) return channels;
  await syncVeco(crm, mailRec, channels);
  if (process.env.LEAD_WEBHOOK_URL) {
    try {
      const r = await fetch(process.env.LEAD_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record), signal: AbortSignal.timeout(8000) });
      if (r.ok) channels.push('webhook'); else console.error('lead webhook responded', r.status);
    } catch (e) { console.error('lead webhook failed:', e.message); }
  }
  if (mailRec && email) {
    try { if ((await sendLeadEmail(mailRec)).sent) channels.push('email'); } catch (e) { console.error('lead email failed:', e.message); }
  }
  return channels;
}

async function lead(req, res) {
  const ip = clientIp(req);
  if (limited('ld:' + ip, Number(process.env.RATE_LEADS) || 10, 600000)) return json(res, 429, { error: 'rate_limited' });
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'unsupported_media_type' });
  let b;
  try { b = JSON.parse(await readBody(req, 32768)); } catch (e) { return json(res, e.status || 400, { error: e.status === 413 ? 'too_large' : 'bad_json' }, tooLarge(e)); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json(res, 400, { error: 'bad_json' });

  if (str(b.company_website, 100)) return json(res, 200, { ok: true, ref: 'MPB-00000000' }); // honeypot: pretend success, store nothing

  const type = str(b.lead_type, 30);
  if (!LEAD_TYPES.has(type)) return json(res, 422, { error: 'invalid', field: 'lead_type' });
  const fields = {};
  for (const [k, v] of Object.entries(b).slice(0, 80)) {
    if (!validKey(k) || ['lead_type', 'attribution', 'page', 'submitted_at', 'consent_statement'].includes(k)) continue;
    const c = cleanValue(v);
    if (c !== undefined && c !== '') fields[k] = c;
  }
  const email = typeof fields.email === 'string' ? fields.email : '', phone = typeof fields.phone === 'string' ? fields.phone : '';
  if (email && !isAddress(email)) return json(res, 422, { error: 'invalid', field: 'email' });
  if (phone && !/^[0-9+()\s-]{7,20}$/.test(phone)) return json(res, 422, { error: 'invalid', field: 'phone' });
  if (!email && !phone) return json(res, 422, { error: 'invalid', field: 'email' });
  if (fields.consent !== true) return json(res, 422, { error: 'invalid', field: 'consent' });
  if (type === 'tenant_notice') {
    // A notice must say who, which home and when it ends, and be confirmed: anything less is refused rather than guessed at.
    if (!fields.name) return json(res, 422, { error: 'invalid', field: 'name' });
    if (!email) return json(res, 422, { error: 'invalid', field: 'email' });
    if (!fields.property_address) return json(res, 422, { error: 'invalid', field: 'property_address' });
    if (!dateInRange(fields.tenancy_end_date, 1, 730)) return json(res, 422, { error: 'invalid', field: 'tenancy_end_date' });
    if (fields.confirm_notice !== true) return json(res, 422, { error: 'invalid', field: 'confirm_notice' });
  }
  // A preferred appraisal day is optional. One that is malformed or out of range is dropped rather than refused, so a
  // visitor is never turned away over it: the team simply arranges the appraisal by phone.
  if (type !== 'valuation') { delete fields.appraisal_date; delete fields.appraisal_time; }
  else if ('appraisal_date' in fields || 'appraisal_time' in fields) {
    if (appraisalDateOk(fields.appraisal_date)) fields.appraisal_time = ['morning', 'afternoon'].includes(fields.appraisal_time) ? fields.appraisal_time : 'any';
    else { delete fields.appraisal_date; delete fields.appraisal_time; }
  }
  const demo = isDemo();
  const ref = 'MPB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const office = officeId(fields.office) || locateOffice(fields);
  const record = {
    type, ref, received: new Date().toISOString(), demo, office, fields,
    page: str(b.page, 300), consent_statement: str(b.consent_statement, 800), attribution: cleanAttribution(b.attribution)
  };
  // A flood of submissions must not flood the mailbox: past the hourly cap leads are still logged, just not emailed.
  const emailOk = !limited('ld:all', Number(process.env.RATE_LEADS_GLOBAL) || 200, 3600000);
  if (!emailOk) console.error('lead email cap reached: logging only');
  const channels = await deliver(record, record, { email: emailOk, crm: veco.fromLead(record) });
  if (!channels.length) return json(res, 502, { error: 'not_stored' });
  // A tenant who thinks they have given notice when nobody was told is worse than an error, so a notice only counts as sent once it was emailed.
  if (type === 'tenant_notice' && !demo && !channels.includes('email')) return json(res, 502, { error: 'not_delivered' });
  json(res, 200, { ok: true, ref, demo, channels });
}

// ---- Static files (allow-list) ----
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',   '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.pdf': 'application/pdf'
};
const PRIVATE_DIRS = new Set(['server', 'feed', 'archive', 'node_modules', 'tools', 'deploy']);
// Served to anyone with the link but kept out of search results. Checked fresh each time, so replacing the file takes effect at once.
const UNLISTED_FILES = new Set(['assets/legal/lettings-terms-of-business.pdf']);
const COMPRESSIBLE = /^(text\/|application\/(json|xml)|image\/svg)/;

const zcache = new Map();
const acceptedEncoding = req => {
  const a = String(req.headers['accept-encoding'] || '');
  return /\bbr\b/.test(a) ? 'br' : /\bgzip\b/.test(a) ? 'gzip' : '';
};
const compress = (buf, enc) => new Promise((resolve, reject) => {
  const done = (e, out) => (e ? reject(e) : resolve(out));
  if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }, done);
  else zlib.gzip(buf, { level: 6 }, done);
});

// Sends a whole body, compressed when the client accepts it. `key` (file path + version) lets the compressed copy be reused.
async function respond(req, res, { status = 200, type, body, key, headers = {} }) {
  const enc = body.length > 1024 && COMPRESSIBLE.test(type) ? acceptedEncoding(req) : '';
  const h = { ...SEC_HEADERS, 'Content-Type': type, Vary: 'Accept-Encoding', ...headers };
  let out = body;
  if (enc) {
    const ck = key && enc + '|' + key;
    out = ck ? zcache.get(ck) : null;
    if (!out) {
      out = await compress(body, enc);
      if (ck) { if (zcache.size >= 400) zcache.delete(zcache.keys().next().value); zcache.set(ck, out); }
    }
    h['Content-Encoding'] = enc;
  }
  h['Content-Length'] = out.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : out);
}

async function notFound(req, res, ext) {
  if (ext === '' || ext === '.html') {
    const html = await fs.promises.readFile(path.join(ROOT, '404.html'), 'utf8').catch(() => null);
    if (html) return respond(req, res, { status: 404, type: TYPES['.html'], body: Buffer.from(seo.withBase(html)), headers: { 'Cache-Control': 'no-cache' } });
  }
  return send(res, 404, 'Not found');
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { return send(res, 400, 'Bad request'); }
  if (rel.includes('\0') || rel.includes('\\')) return send(res, 400, 'Bad request');
  const miss = () => notFound(req, res, path.extname(rel).toLowerCase());
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (parts.some(s => s.startsWith('.') || s === '..') || PRIVATE_DIRS.has(parts[0].toLowerCase())) return miss();
  // Pages are files on disk (sell.html) but are served at clean addresses (/sell).
  if (parts.length === 1 && /^[a-z0-9-]+$/i.test(parts[0])) parts[0] += '.html';
  let file = path.resolve(ROOT, ...parts);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) return miss();
  let st = await fs.promises.stat(file).catch(() => null);
  if (st && st.isDirectory()) { file = path.join(file, 'index.html'); st = await fs.promises.stat(file).catch(() => null); }
  const ext = path.extname(file).toLowerCase();
  if (!st || !st.isFile() || !TYPES[ext] || (ext === '.json' && parts[0] !== 'data')) return miss();
  const cacheable = !['.html', '.js', '.css', '.json'].includes(ext);
  const etag = `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const base = { ETag: etag, 'Cache-Control': cacheable ? 'public, max-age=86400' : 'no-cache' };
  if (UNLISTED_FILES.has(parts.join('/').toLowerCase())) Object.assign(base, { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache' });
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...SEC_HEADERS, Vary: 'Accept-Encoding', ...base }); return res.end(); }
  if (COMPRESSIBLE.test(TYPES[ext]) && st.size <= 8 * 1024 * 1024) {
    return respond(req, res, { type: TYPES[ext], body: await fs.promises.readFile(file), key: `${file}|${st.mtimeMs}|${st.size}`, headers: base });
  }
  res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': TYPES[ext], 'Content-Length': st.size, ...base });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// ---- SEO routes ----
const textRoute = (req, res, type, body) => respond(req, res, { type, body: Buffer.from(body), headers: { 'Cache-Control': 'no-cache' } });

async function sitemap(req, res) {
  const properties = await feed().then(f => f.list).catch(() => []);
  return textRoute(req, res, TYPES['.xml'], seo.sitemapXml({ files: seo.pageFiles(ROOT), properties }));
}

// property.html is one page for every listing (served at /property?id=...), so the <head> is filled in here for search engines and link previews.
async function propertyPage(req, res, url) {
  const html = await fs.promises.readFile(path.join(ROOT, 'property.html'), 'utf8');
  const id = url.searchParams.get('id') || '';
  let meta = { missing: true };
  if (ID_RE.test(id)) {
    const p = await getProperty(id).catch(() => null);
    if (p) {
      const d = await fs.promises.readFile(path.join(ROOT, 'data', 'p', id + '.json'), 'utf8').then(JSON.parse).catch(() => ({}));
      meta = seo.propertyMeta(p, d);
    }
  }
  return respond(req, res, { status: meta.missing ? 404 : 200, type: TYPES['.html'], body: Buffer.from(seo.injectProperty(html, meta)), headers: { 'Cache-Control': 'no-cache' } });
}

// Old-site URLs (property-details.php, /buying/, news articles and so on) and this site's own .html file names
// are redirected to their clean addresses.
async function legacy(req, res, url) {
  const pathname = url.pathname;
  const ctx = {
    ids: pathname === '/property-details.php' ? await feed().then(f => f.map).catch(() => new Map()) : new Map(),
    pages: { has: f => /^[a-z0-9-]+\.html$/.test(f) && fs.existsSync(path.join(ROOT, f)) }
  };
  const to = legacyRedirect(pathname, url.search, ctx);
  if (!to) return false;
  send(res, 301, '', { Location: to, 'Cache-Control': 'public, max-age=3600' });
  return true;
}

// ---- Server ----
function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!seo.indexingAllowed()) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      if (!url.pathname.startsWith('/api/')) res.setHeader('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
      const get = req.method === 'GET' || req.method === 'HEAD';
      if (get && seo.indexingAllowed() && !url.pathname.startsWith('/api/')) {
        const host = (process.env.TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host;
        const to = seo.canonicalRedirect(host, url.pathname + url.search);
        if (to) return send(res, 301, '', { Location: to, 'Cache-Control': 'public, max-age=3600' });
      }
      if (url.pathname.startsWith('/api/')) {
        const origin = process.env.ALLOWED_ORIGIN;
        if (origin && req.headers.origin === origin) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
          if (req.method === 'OPTIONS') return send(res, 204, '');
        }
        if (url.pathname === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, mode: isDemo() ? 'demo' : 'live' });
        if (url.pathname === '/api/availability' && req.method === 'GET') return await availability(req, res, url);
        if (url.pathname === '/api/viewings' && req.method === 'POST') return await booking(req, res);
        if (url.pathname === '/api/leads' && req.method === 'POST') return await lead(req, res);
        return json(res, 404, { error: 'not_found' });
      }
      if (get) {
        if (url.pathname === '/robots.txt') return await textRoute(req, res, TYPES['.txt'], seo.robotsTxt({ allow: seo.indexingAllowed() }));
        if (url.pathname === '/site-config.js') return await textRoute(req, res, TYPES['.js'], configScript());
        if (url.pathname === '/sitemap.xml') return await sitemap(req, res);
        if (url.pathname === '/property') return await propertyPage(req, res, url);
        if (await legacy(req, res, url)) return;
      }
      await serveStatic(req, res, url.pathname);
    } catch (e) {
      console.error('request failed:', req.method, String(req.url).split('?')[0], e.message);
      if (!res.headersSent) json(res, 500, { error: 'server_error' }); else res.destroy();
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080, host = process.env.HOST || '127.0.0.1';
  createServer().listen(port, host, () => {
    console.log(`My Property Box site on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}  (diary: ${isDemo() ? 'DEMO data' : 'live adapters only'})`);
    if (isDemo()) console.warn('WARNING: DIARY_MODE=demo. Leads are only written to the private log (never emailed) and viewing slots are sample data. Remove DIARY_MODE before going live.');
    else if (!mailConfig() && !process.env.LEAD_WEBHOOK_URL) console.warn('WARNING: no lead delivery is configured (SMTP_HOST or ACS_CONNECTION_STRING, with MAIL_FROM and LEAD_EMAIL_TO, or LEAD_WEBHOOK_URL). Leads are only written to the private log.');
    goLiveWarnings().forEach(w => console.warn('WARNING: ' + w));
    startRetention(DATA_DIR);
    const feed = startFeedRefresh({ minutes: process.env.FEED_REFRESH_MINUTES });
    if (feed) console.log(`Property feed refreshes every ${feed.every / 60000} minutes`);
  });
}

module.exports = { createServer };
