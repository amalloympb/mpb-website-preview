'use strict';
// Checks the Veco connection once credentials are in server/.env:
//   node server/veco-check.js            confirm the token, list offices and staff ids, count diary entries
//   node server/veco-check.js darlington only list staff whose name contains the text
// It also lists Veco's offices for the CRM (website requests -> contacts, leads, appraisal diary entries) and suggests
// the VECO_OFFICE_* settings. Read-only: nothing is written to Veco.
// Prints names and ids only. Credentials are never printed.
const fs = require('fs');
const path = require('path');

try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env file */ }

const veco = require('./diary/veco');
const crm = require('./veco-crm');
const { OFFICES } = require('./mail');

// Veco returns a bare array or a wrapper object depending on the endpoint
const rows = j => (Array.isArray(j) ? j : j && (j.items || j.data || j.results || j.offices)) || [];
const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k]; return ''; };

// Read-only: lists Veco's offices and suggests the VECO_OFFICE_* lines for the website's six offices
async function crmCheck() {
  console.log('\n--- Website requests into the Veco CRM (contacts, leads, appraisal diary entries) ---');
  if (!crm.hasCredentials()) { console.log('No Veco credentials found, skipping.'); return; }
  let list;
  try { list = rows(await crm.read('offices/Offices')); } catch (e) {
    console.log(`Could not list Veco offices (${e.message}). The client may not be allowed the offices scope: ask Veco, or copy the office ids from Veco by hand.`);
    return;
  }
  console.log(`Veco offices (${list.length}):`);
  list.forEach(o => console.log(`  ${String(pick(o, 'id', 'officeId')).padEnd(38)} ${pick(o, 'name', 'officeName', 'displayName', 'title')}`));
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  console.log('\nSuggested app settings (check each match before using it):');
  for (const o of OFFICES) {
    const hit = list.filter(v => norm(pick(v, 'name', 'officeName', 'displayName', 'title')).includes(o.id));
    const key = 'VECO_OFFICE_' + o.id.toUpperCase();
    console.log(hit.length === 1 ? `  ${key}=${pick(hit[0], 'id', 'officeId')}` : `  ${key}=   ${hit.length ? '(several matches, choose one)' : '(no match: pick it from the list above)'}`);
  }
  console.log('\nAlso needed: VECO_APPRAISER_DEFAULT (or VECO_APPRAISER_<OFFICE>) = the Veco staff user id that should own appraisal diary entries.');
  console.log('Veco requires an owner on every diary entry. Without one, appraisals still create the contact and lead but no diary entry.');
}

async function diaryCheck() {
  const filter = (process.argv[2] || '').toLowerCase();

  const offices = await veco.listResources(2);
  console.log('Token OK. Offices in Veco:');
  offices.forEach(o => console.log(`  ${String(o.id).padEnd(8)} ${o.title}`));

  const staff = await veco.listResources(1);
  const shown = staff.filter(s => !filter || String(s.title).toLowerCase().includes(filter));
  console.log(`\nStaff (${shown.length} of ${staff.length}). Put the ids whose diaries count for viewings in VECO_RESOURCE_IDS:`);
  shown.forEach(s => console.log(`  ${String(s.id).padEnd(8)} ${s.title}`));

  if (!veco.configured()) {
    console.log('\nVECO_RESOURCE_IDS is not set yet. Set it, then run this again to check the diaries.');
    return;
  }
  const { negotiators } = await veco.getBusy({ fresh: true });
  console.log('\nDiary entries in the next 14 days for VECO_RESOURCE_IDS:');
  negotiators.forEach(n => {
    const repeating = n.events.filter(e => e.rrule).length;
    const allDay = n.events.filter(e => e.allDay).length;
    const located = n.events.filter(e => typeof e.lat === 'number').length;
    console.log(`  ${n.id.padEnd(14)} ${String(n.events.length).padStart(3)} entries, ${repeating} repeating, ${allDay} all-day, ${located} with a map location`);
  });
}

(async () => {
  if (!veco.hasCredentials()) {
    console.log('No Veco credentials found. Add VECO_CLIENT_ID and VECO_CLIENT_SECRET to server/.env (see .env.example).');
    process.exit(1);
  }
  let failed = false;
  // The diary and the CRM can be granted separately, so one failing must not hide the other.
  try { await diaryCheck(); } catch (e) {
    failed = true;
    console.error('\nDiary check failed:', e.message);
    if (/\(40[013]\)/.test(e.message)) console.error('Veco rejected the credentials or scope. Ask Veco to confirm the client is allowed the scheduler-service scope.');
  }
  await crmCheck();
  if (failed) process.exit(1);
})().catch(e => {
  console.error('\nVeco check failed:', e.message);
  process.exit(1);
});
