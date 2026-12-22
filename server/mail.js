'use strict';
// Emails website leads to the right office. A small SMTP client and an Azure Communication Services email sender (no dependencies),
// plus lead formatting and routing.
// Recipients come only from environment settings, never from the request, so the form cannot be used to send mail elsewhere.
const net = require('net');
const tls = require('tls');
const http = require('http');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const { haversine } = require('./geo');

const OFFICES = [
  { id: 'darlington', name: 'Darlington', lat: 54.5233, lng: -1.5528 },
  { id: 'newcastle', name: 'Newcastle', lat: 54.9783, lng: -1.6178 },
  { id: 'northallerton', name: 'Northallerton', lat: 54.3381, lng: -1.4343 },
  { id: 'carlisle', name: 'Carlisle', lat: 54.8951, lng: -2.9382 },
  { id: 'penrith', name: 'Penrith', lat: 54.6641, lng: -2.7527 },
  { id: 'kendal', name: 'Kendal', lat: 54.3283, lng: -2.7487 }
];
const RM_BRANCH_OFFICE = { 90144: 'carlisle', 90147: 'penrith' };

// Forms send either the office id (callback) or its name (town pages); anything else means "no office".
const officeId = v => {
  const k = String(v || '').toLowerCase().replace(/[^a-z]/g, '');
  return OFFICES.some(o => o.id === k) ? k : '';
};

// Same rule as the browser: Rightmove rows know their branch, the rest use the nearest office within 45 miles.
const officeForProperty = p => {
  if (!p) return '';
  if (RM_BRANCH_OFFICE[p.rm_branch]) return RM_BRANCH_OFFICE[p.rm_branch];
  if (typeof p.lat !== 'number' || typeof p.lng !== 'number') return '';
  const best = OFFICES.reduce((a, o) => (haversine(o, p) < haversine(a, p) ? o : a));
  return haversine(best, p) <= 45 ? best.id : '';
};

// ---- Which office and department an enquiry is for ----
// Town names and postcode areas follow the town pages (tools/build-pages.js), so the website and the inbox agree.
const TOWN_OFFICE = {
  darlington: ['darlington', 'durham', 'newton aycliffe', 'bishop auckland', 'seaham', 'chester-le-street', 'consett', 'peterlee', 'spennymoor', 'stanley', 'barnard castle', 'shildon', 'ferryhill', 'crook', 'middlesbrough', 'thornaby', 'yarm', 'stockton', 'stockton-on-tees', 'hartlepool', 'billingham', 'redcar', 'guisborough', 'tees valley', 'county durham'],
  newcastle: ['newcastle', 'newcastle upon tyne', 'gosforth', 'jesmond', 'heaton', 'fenham', 'ashington', 'tynemouth', 'north shields', 'whitley bay', 'wallsend', 'washington', 'jarrow', 'morpeth', 'cramlington', 'hexham', 'blyth', 'gateshead', 'south shields', 'sunderland', 'northumberland', 'tyne and wear', 'tyne & wear'],
  northallerton: ['northallerton', 'catterick', 'thirsk', 'bedale', 'richmond', 'leyburn', 'ripon', 'harrogate', 'skipton', 'scarborough', 'whitby', 'malton', 'selby', 'north yorkshire'],
  carlisle: ['carlisle', 'cockermouth', 'wigton', 'brampton', 'workington', 'maryport', 'keswick', 'longtown', 'wetheral', 'silloth', 'aspatria'],
  penrith: ['penrith', 'appleby', 'kirkby stephen', 'alston', 'shap', 'pooley bridge', 'ullswater', 'langwathby', 'greystoke', 'temple sowerby', 'eden valley'],
  kendal: ['kendal', 'windermere', 'ambleside', 'kirkby lonsdale', 'sedbergh', 'grange-over-sands', 'grasmere', 'burneside', 'milnthorpe']
};
const TOWNS = Object.entries(TOWN_OFFICE).flatMap(([id, names]) => names.map(n => [new RegExp(`(^|[^a-z])${n.replace(/[-\s]/g, '[-\\s]')}([^a-z]|$)`), id]));

function officeFromPostcode(text) {
  const m = /^([A-Z]{1,2})(\d{1,2})[A-Z]?(?:\s*\d[A-Z]{2})?$/.exec(String(text || '').trim().toUpperCase()) || /\b([A-Z]{1,2})(\d{1,2})[A-Z]?\s*\d[A-Z]{2}\b/.exec(String(text || '').toUpperCase());
  if (!m) return '';
  const area = m[1], n = Number(m[2]);
  if (area === 'NE') return 'newcastle';
  if (area === 'SR') return n === 7 ? 'darlington' : 'newcastle';
  if (area === 'DH' || area === 'TS') return 'darlington';
  if (area === 'DL') return n >= 6 && n <= 11 ? 'northallerton' : 'darlington';
  if (area === 'HG' || (area === 'YO' && [7, 8, 11, 12, 13, 14, 17, 18, 21, 22].includes(n))) return 'northallerton';
  if (area === 'CA') return [9, 10, 11, 16, 17].includes(n) ? 'penrith' : 'carlisle';
  if (area === 'LA' && n >= 8 && n <= 23) return 'kendal';
  return '';
}

// Forms rarely name an office: they ask for the property's postcode or town. Postcode first, then a town name
// (the last town mentioned wins, so "Stanley Road, Newcastle" is Newcastle).
function locateOffice(fields) {
  const f = fields || {};
  const texts = [f.location, f.postcode, f.town, f.property_address, f.search && f.search.location].filter(t => typeof t === 'string' && t);
  for (const t of texts) { const o = officeFromPostcode(t); if (o) return o; }
  for (const t of texts) {
    const s = t.toLowerCase();
    let best = null;
    for (const [re, id] of TOWNS) {
      const m = re.exec(s);
      if (m && (!best || m.index > best.at)) best = { at: m.index, id };
    }
    if (best) return best.id;
  }
  return '';
}

const SECTION_DEPT = { sales: 'sales', lets: 'lettings', students: 'lettings' };
const INTENT_DEPT = { sell: 'sales', buy: 'sales', let: 'lettings', manage: 'lettings', rent: 'lettings' };

// 'sales', 'lettings', or '' when the enquiry does not say (then both of the office's inboxes get it).
function departmentFor(rec) {
  const f = (rec && rec.fields) || {};
  for (const v of [rec && rec.department, f.department]) {
    const k = String(v || '').toLowerCase();
    if (k === 'sales' || k === 'lettings') return k;
  }
  if (rec && (rec.type === 'compliance_check' || rec.type === 'tenant_notice')) return 'lettings';
  const section = f.property_section || (f.search && f.search.section);
  return SECTION_DEPT[section] || INTENT_DEPT[String(f.intent || '').toLowerCase()] || '';
}

// ---- Addresses and headers ----
const ADDR = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const isAddress = v => typeof v === 'string' && v.length <= 254 && ADDR.test(v);
const oneLine = s => String(s).replace(/[\r\n\0]+/g, ' ').trim();
const list = v => String(v || '').split(/[,;]/).map(s => s.trim()).filter(Boolean);

function parseFrom(v) {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>]+)>\s*$/.exec(String(v || ''));
  const addr = (m ? m[2] : String(v || '')).trim();
  if (!isAddress(addr)) return null;
  const name = oneLine((m && m[1]) || 'My Property Box website').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'My Property Box website';
  return { addr, name };
}

// RFC 2047 encoded words, kept under 75 characters each.
function encodeHeader(s) {
  s = oneLine(s);
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words = [];
  let cur = '';
  for (const ch of s) {
    if (Buffer.byteLength(cur + ch) > 45) { words.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map(w => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}

// ---- Configuration ----
// "endpoint=https://name.communication.azure.com/;accesskey=BASE64KEY" (the access key itself ends in '=', so split on the first one only).
function parseAcs(v) {
  const o = {};
  for (const part of String(v || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) o[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  let u;
  try { u = new URL(o.endpoint); } catch (e) { return null; }
  const local = /^(127\.0\.0\.1|localhost)$/.test(u.hostname); // plain http is allowed for a local test server only
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.accesskey || '')) return null;
  return { endpoint: u.origin, key: Buffer.from(o.accesskey, 'base64') };
}

// Returns null unless a mail sender (SMTP, or Azure email) is set up and at least one recipient is configured.
function config(env = process.env) {
  const from = parseFrom(env.MAIL_FROM);
  const to = list(env.LEAD_EMAIL_TO).filter(isAddress);
  const anyOffice = ['tenant_notice', ...OFFICES.flatMap(o => [o.id, o.id + '_sales', o.id + '_lettings'])].some(k => list(env['LEAD_EMAIL_' + k.toUpperCase()]).some(isAddress));
  if (!from || !(to.length || anyOffice)) return null;
  if (!env.SMTP_HOST) {
    const acs = parseAcs(env.ACS_CONNECTION_STRING);
    return acs ? { kind: 'acs', acs, from, to } : null;
  }
  const secure = /^(1|true|yes)$/i.test(env.SMTP_SECURE || '');
  return {
    kind: 'smtp', host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || (secure ? 465 : 587), secure,
    user: env.SMTP_USER || '', pass: env.SMTP_PASS || '',
    insecure: /^(1|true|yes)$/i.test(env.SMTP_ALLOW_INSECURE || ''),
    from, to
  };
}

// Who gets an enquiry: the office's inbox for the department (LEAD_EMAIL_DARLINGTON_SALES, LEAD_EMAIL_PENRITH_LETTINGS...).
// When the department is not known both of the office's inboxes get it. An office with no inbox of its own, or an enquiry
// for no office, goes to LEAD_EMAIL_TO. Tenants giving notice go to LEAD_EMAIL_TENANT_NOTICE (the tenancy management inbox)
// whichever office the property is in. Addresses come from the environment only, never from the request.
function recipientsFor(office, env = process.env, dept = '', type = '') {
  const get = k => list(env[k]).filter(isAddress);
  const o = String(office || '').toUpperCase();
  let main = type === 'tenant_notice' ? get('LEAD_EMAIL_TENANT_NOTICE') : [];
  if (o && !main.length) {
    main = [...new Set((dept ? [dept] : ['sales', 'lettings']).flatMap(d => get(`LEAD_EMAIL_${o}_${d.toUpperCase()}`)))];
    if (!main.length) main = get('LEAD_EMAIL_' + o);
  }
  if (!main.length) main = get('LEAD_EMAIL_TO');
  const cc = get('LEAD_EMAIL_CC').filter(a => !main.includes(a));
  return { to: main, cc };
}

// ---- Formatting ----
const TYPE_LABEL = {
  enquiry: 'Property enquiry', callback: 'Callback request', valuation: 'Valuation request',
  compliance_check: 'Landlord compliance check', alert: 'Property alert sign-up', report: 'Calculator report request',
  viewing_booking: 'Viewing request', tenant_notice: 'Tenant notice to end tenancy'
};
const NOTES = {
  tenant_notice: 'Please check the sender against the tenancy records before acting: the website cannot confirm who submitted this. Reply to the tenant to acknowledge the notice.'
};
const LABELS = {
  name: 'Name', email: 'Email', phone: 'Phone', contact_pref: 'Best way to contact', intent: 'Looking to', enquiry_type: 'Enquiry type',
  message: 'Message', office: 'Office', town: 'Town', address: 'Address', postcode: 'Postcode', bedrooms: 'Bedrooms', property_type: 'Property type',
  timeline: 'Timeline', reason: 'Reason', buyer_position: 'Buyer position', occupants: 'Occupants', move_in_date: 'Move-in date',
  viewing_date: 'Preferred date', viewing_time: 'Preferred time', viewing_slot: 'Requested slot', property_address: 'Property',
  appraisal_date: 'Preferred appraisal date', appraisal_time: 'Preferred appraisal time',
  property_price: 'Price', property_section: 'Listing type', property_status: 'Status', property_url: 'Link', property_crm: 'CRM', property_id: 'Property ID',
  has_360_tour: '360 tour', search_text: 'Search', score: 'Score', outstanding: 'Outstanding items', tool: 'Calculator', source: 'Form',
  listed_elsewhere: 'Listed elsewhere', managed_by: 'Currently managed by', portfolio: 'Portfolio size', marketing: 'Marketing consent',
  tenancy_end_date: 'Intended leaving date', other_tenants: 'Other tenants on the tenancy', forwarding_address: 'Forwarding address', confirm_notice: 'Confirmed notice to end tenancy'
};
const FIRST = ['name', 'email', 'phone', 'contact_pref', 'enquiry_type', 'intent', 'message', 'property_address', 'tenancy_end_date', 'viewing_slot', 'viewing_date', 'viewing_time', 'appraisal_date', 'appraisal_time', 'address', 'postcode', 'town'];
const HIDE = new Set(['lead_type', 'submitted_at', 'office', 'department', 'page', 'attribution', 'consent_statement', 'consent', 'company_website', 'ref', 'received']);

const label = k => LABELS[k] || (k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' '));
function show(v) {
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (Array.isArray(v)) return v.map(show).join(', ');
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${label(k)}: ${show(x)}`).join('; ');
  return String(v);
}
const when = iso => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' (UK time)';
};

// rec: { type, ref, received, office, fields, consent_statement, attribution, page, note }
function formatLead(rec) {
  const f = rec.fields || {};
  const who = f.name || f.email || f.phone || 'website visitor';
  const kind = rec.type === 'enquiry' && f.enquiry_type === 'interest' ? 'Register of interest' : (TYPE_LABEL[rec.type] || 'Website lead');
  const what = f.property_address || f.address || f.town || '';
  const subject = oneLine(`${kind}${f.intent && rec.type === 'valuation' ? ` (${f.intent})` : ''}: ${what ? `${what} - ` : ''}${who}`).slice(0, 150);

  const keys = [...FIRST.filter(k => k in f), ...Object.keys(f).filter(k => !FIRST.includes(k) && !HIDE.has(k))].filter(k => !HIDE.has(k) && f[k] !== '' && f[k] != null);
  const lines = [`New ${kind.toLowerCase()} from the My Property Box website.`, ''];
  if (rec.ref) lines.push(`Reference: ${rec.ref}`);
  lines.push(`Received: ${when(rec.received)}`);
  if (rec.office) lines.push(`Office: ${(OFFICES.find(o => o.id === rec.office) || {}).name || rec.office}`);
  const dept = departmentFor(rec);
  if (dept) lines.push(`Department: ${dept === 'sales' ? 'Sales' : 'Lettings'}`);
  lines.push('');
  for (const k of keys) lines.push(`${label(k)}: ${show(f[k]).slice(0, 1500)}`);
  const note = rec.note || NOTES[rec.type];
  if (note) lines.push('', note);
  if (rec.consent_statement) lines.push('', `Consent given: "${String(rec.consent_statement).slice(0, 600)}"`);
  const a = rec.attribution && typeof rec.attribution === 'object' ? Object.entries(rec.attribution).filter(([, v]) => v) : [];
  if (rec.page || a.length) {
    lines.push('', '--');
    if (rec.page) lines.push(`Page: ${String(rec.page).slice(0, 300)}`);
    for (const [k, v] of a) lines.push(`${label(k)}: ${String(v).slice(0, 200)}`);
  }
  const replyTo = isAddress(f.email) ? f.email : '';
  if (replyTo) lines.push('', 'Reply to this email to answer the customer directly.');
  return { subject, text: lines.join('\r\n'), replyTo };
}

function buildMessage({ from, to, cc, replyTo, subject, text }) {
  const domain = from.addr.split('@')[1];
  const body = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');
  const head = [
    `From: "${from.name}" <${from.addr}>`,
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64'
  ];
  return head.join('\r\n') + '\r\n\r\n' + body;
}

// ---- SMTP ----
function reader(socket) {
  let buf = '', parts = [], err = null, waiter = null;
  const done = [];
  const flush = () => {
    if (!waiter || !(done.length || err)) return;
    const w = waiter; waiter = null;
    if (done.length) w.resolve(done.shift()); else w.reject(err);
  };
  const onData = d => {
    buf += d.toString('latin1');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const m = /^(\d{3})([ -])?(.*)$/.exec(line);
      if (!m) continue;
      parts.push(m[3]);
      if (m[2] !== '-') { done.push({ code: Number(m[1]), lines: parts }); parts = []; }
    }
    flush();
  };
  const fail = e => { err = err || e; flush(); };
  socket.on('data', onData);
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('SMTP connection closed')));
  return {
    next: () => new Promise((resolve, reject) => { waiter = { resolve, reject }; flush(); }),
    detach: () => socket.removeListener('data', onData)
  };
}

async function smtpSend(cfg, { from, to, data }, timeout = 15000) {
  const ca = cfg.ca ? { ca: cfg.ca } : {}; // set only by tests, to trust a local certificate
  let socket = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, ...ca }) : net.connect({ host: cfg.host, port: cfg.port });
  socket.setTimeout(timeout, () => socket.destroy(new Error('SMTP timeout')));
  let rd = reader(socket);
  const expect = async (codes, what) => {
    const r = await rd.next();
    if (!codes.includes(r.code)) throw new Error(`SMTP ${what} failed: ${r.code} ${r.lines.join(' ').slice(0, 160)}`);
    return r;
  };
  const cmd = (line, codes, what) => { socket.write(line + '\r\n'); return expect(codes, what); };
  try {
    await expect([220], 'greeting');
    const name = os.hostname().replace(/[^A-Za-z0-9.-]/g, '') || 'localhost';
    let ehlo = await cmd(`EHLO ${name}`, [250], 'EHLO');
    if (!cfg.secure) {
      if (ehlo.lines.some(l => /^STARTTLS\b/i.test(l))) {
        await cmd('STARTTLS', [220], 'STARTTLS');
        rd.detach();
        socket = tls.connect({ socket, servername: cfg.host, ...ca });
        socket.setTimeout(timeout, () => socket.destroy(new Error('SMTP timeout')));
        rd = reader(socket);
        ehlo = await cmd(`EHLO ${name}`, [250], 'EHLO');
      } else if (!cfg.insecure) {
        throw new Error('SMTP server does not offer STARTTLS, so nothing was sent');
      }
    }
    if (cfg.user) {
      const line = ehlo.lines.find(l => /^AUTH[ =]/i.test(l)) || '';
      const mechs = line.toUpperCase().split(/[ =]/).slice(1);
      const b64 = s => Buffer.from(s, 'utf8').toString('base64');
      if (!mechs.length || mechs.includes('PLAIN')) {
        await cmd('AUTH PLAIN ' + b64(`\0${cfg.user}\0${cfg.pass}`), [235], 'AUTH');
      } else if (mechs.includes('LOGIN')) {
        await cmd('AUTH LOGIN', [334], 'AUTH');
        await cmd(b64(cfg.user), [334], 'AUTH');
        await cmd(b64(cfg.pass), [235], 'AUTH');
      } else {
        throw new Error('SMTP server offers no supported sign-in method: ' + mechs.join(' '));
      }
    }
    await cmd(`MAIL FROM:<${from}>`, [250], 'MAIL FROM');
    for (const r of to) await cmd(`RCPT TO:<${r}>`, [250, 251], 'RCPT TO');
    await cmd('DATA', [354], 'DATA');
    socket.write(data.replace(/^\./gm, '..') + '\r\n.\r\n');
    await expect([250], 'message');
    try { socket.write('QUIT\r\n'); } catch (e) { /* already accepted */ }
  } catch (e) {
    if (!e.message) e.message = `SMTP connection to ${cfg.host}:${cfg.port} failed: ${(e.errors && e.errors[0] && e.errors[0].code) || e.code || 'unknown error'}`;
    throw e;
  } finally {
    socket.destroy();
  }
}

// ---- Azure Communication Services email (HTTPS API, signed with the resource's access key) ----
function acsRequest(acs, method, path, payload, timeout = 15000) {
  const url = new URL(path, acs.endpoint);
  const body = payload ? Buffer.from(JSON.stringify(payload)) : Buffer.alloc(0);
  const date = new Date().toUTCString();
  const hash = crypto.createHash('sha256').update(body).digest('base64');
  const sig = crypto.createHmac('sha256', acs.key).update(`${method}\n${url.pathname}${url.search}\n${date};${url.host};${hash}`).digest('base64');
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'http:' ? http : https).request(url, {
      method, timeout,
      headers: {
        'x-ms-date': date, 'x-ms-content-sha256': hash, 'Content-Type': 'application/json', 'Content-Length': body.length,
        Authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Azure email timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

// Azure accepts the message (202) and delivers it afterwards; the returned id can be checked with acsStatus().
async function acsSend(acs, { from, to, cc, replyTo, subject, text }) {
  const addr = a => ({ address: a });
  const r = await acsRequest(acs, 'POST', '/emails:send?api-version=2023-03-31', {
    senderAddress: from.addr,
    content: { subject, plainText: text },
    recipients: { to: to.map(addr), ...(cc.length ? { cc: cc.map(addr) } : {}) },
    ...(replyTo ? { replyTo: [addr(replyTo)] } : {}),
    userEngagementTrackingDisabled: true
  });
  if (r.status !== 202 || !r.json || !r.json.id) {
    const why = r.json && r.json.error ? `${r.json.error.code || ''} ${r.json.error.message || ''}` : r.text;
    throw new Error(`Azure email failed: ${r.status} ${String(why).replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  return r.json.id;
}

async function acsStatus(acs, id) {
  const r = await acsRequest(acs, 'GET', `/emails/operations/${encodeURIComponent(id)}?api-version=2023-03-31`);
  return r.json || { status: `http ${r.status}` };
}

// Emails a lead. Resolves { sent: false } when mail is not configured; throws if sending fails.
async function sendLeadEmail(rec, env = process.env) {
  const cfg = config(env);
  if (!cfg) return { sent: false, reason: 'not_configured' };
  const { to, cc } = recipientsFor(rec.office, env, departmentFor(rec), rec.type);
  if (!to.length) return { sent: false, reason: 'no_recipient' };
  const { subject, text, replyTo } = formatLead(rec);
  if (cfg.kind === 'acs') {
    const id = await acsSend(cfg.acs, { from: cfg.from, to, cc, replyTo, subject, text });
    return { sent: true, to: [...to, ...cc], id };
  }
  const data = buildMessage({ from: cfg.from, to, cc, replyTo, subject, text });
  await smtpSend(cfg, { from: cfg.from.addr, to: [...to, ...cc], data });
  return { sent: true, to: [...to, ...cc] };
}

const NOTE_UNDIARISED = 'A slot has been held on the website so it is not offered twice. It has NOT been added to the diary automatically: please confirm the time with the customer and add it to the diary.';

// Turns a stored viewing booking (see server.js) into an email record.
function viewingRecord(r, property) {
  const c = r.contact, p = r.property;
  return {
    type: 'viewing_booking', ref: r.ref, received: r.received, office: officeForProperty(property), department: SECTION_DEPT[p.section] || '',
    fields: {
      name: c.name, email: c.email, phone: c.phone, message: c.message, buyer_position: c.buyer_position, occupants: c.occupants, move_in_date: c.move_in_date,
      property_address: p.address, property_price: p.price, property_url: p.url, property_crm: p.crm, viewing_slot: `${r.slot.local} (UK time)`
    },
    note: NOTE_UNDIARISED, consent_statement: r.consent_statement, attribution: r.attribution
  };
}

module.exports = { OFFICES, officeId, officeForProperty, locateOffice, departmentFor, config, recipientsFor, formatLead, buildMessage, viewingRecord, smtpSend, acsSend, acsStatus, sendLeadEmail, isAddress };
