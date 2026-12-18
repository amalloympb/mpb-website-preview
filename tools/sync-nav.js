// Single source of truth for the main navigation and the footer's link columns.
// Every page carries the same menu markup (the current page is marked up by common.js),
// so edit the menu below and run:  node tools/sync-nav.js
// It rewrites the <nav id="menu"> block and the footer link columns in every page and is safe to run repeatedly.
// Generated pages pick the header up from sell.html, so run this before tools/build-pages.js.
// Links use clean addresses (/sell, not /sell.html); the home page is "/". The server maps them to the .html files.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const MENU = [
  { id: 'sell', label: 'Sell', href: 'sell', sub: [
    ['sell', 'Sell your home', 'Free valuation and how we work'],
    ['vendors', 'Vendor guide', 'Offer accepted? What happens next'],
    ['sell#auction', 'Sell by auction', 'Modern Method of Auction with I Am Sold'],
    ['/#tool-vendors', 'What will I take home?', 'Free selling cost calculator']
  ] },
  { id: 'let', label: 'Let', href: 'let', sub: [
    ['let', 'Let your property', 'Free appraisal and lettings service'],
    ['tenants', 'Tenants', 'Find a home to rent'],
    ['tenants#give-notice', 'Giving notice', 'End your tenancy online'],
    ['student', 'Student lets', 'Student homes and landlord appraisals'],
    ['properties?section=lets', 'Properties to let', 'Search homes available now']
  ] },
  { id: 'landlords', label: 'Landlords', href: 'landlords', sub: [
    ['landlords', 'Property management', 'Management without the pressure'],
    ['hmo', 'HMO landlords', 'Lettings and management for HMOs'],
    ['/#tool-landlords', 'Landlord calculators', 'Free rent and yield tools']
  ] },
  { href: 'areas', label: 'Areas we Cover' },
  { href: 'properties', label: 'Property Search' }
];

// The footer link columns (the contact column and the legal line are page text, not generated here).
const FOOTER = [
  ['Properties', [['properties?section=sales', 'For sale'], ['properties?section=lets', 'To let'], ['properties?section=students', 'Student properties'], ['areas', 'Areas we cover']]],
  ['Services', [['sell', 'Sell'], ['vendors', 'Vendor guide'], ['let', 'Let'], ['landlords', 'Landlord services'], ['hmo', 'HMO landlords'], ['student', 'Student lets'], ['tenants', 'Tenants'], ['tenants#give-notice', 'Giving notice'], ['/#tools', 'Free calculators']]],
  ['Company', [['about', 'About'], ['careers', 'Careers'], ['contact', 'Contact']]]
];
const LEGAL = [['privacy', 'Privacy policy'], ['cookies', 'Cookies'], ['terms', 'Terms'], ['complaints', 'Complaints']];

const menuHtml = cta => {
  const items = MENU.map(m => {
    if (!m.sub) return `      <a href="${m.href}">${m.label}</a>`;
    const links = m.sub.map(([href, title, note]) => `          <a href="${href}"><b>${title}</b><small>${note}</small></a>`).join('\n');
    return [
      '      <div class="has-sub">',
      `        <a href="${m.href}">${m.label}</a>`,
      `        <button class="sub-toggle" type="button" aria-expanded="false" aria-controls="sub-${m.id}" aria-label="${m.label} pages"></button>`,
      `        <div class="sub" id="sub-${m.id}">`,
      links,
      '        </div>',
      '      </div>'
    ].join('\n');
  });
  return [
    '<nav id="menu" class="menu" aria-label="Main">',
    ...items,
    `      <a class="btn btn-mint btn-sm" href="${cta}">Free Valuation</a>`,
    '    </nav>'
  ].join('\n');
};

// Pages with their own lead form jump to it; the rest go to the home page valuation.
const ctaFor = (file, html) => html.includes('id="get-started"') ? '#get-started' : file === 'index.html' ? '#valuation' : '/#valuation';

const NAV_RE = /<nav id="menu" class="menu" aria-label="Main">[\s\S]*?<\/nav>/;
const FOOT_RE = /<footer class="footer">[\s\S]*?<\/footer>/;
// The online payments page was removed, so its footer link goes from every page.
const FOOT_PAYMENTS = /\n[ \t]*<a href="payments\.html">Online payments<\/a>/g;

const links = (list, indent) => list.map(([href, label]) => `${indent}<a href="${href}">${label}</a>`).join('\n');

function footerHtml(file, footer) {
  for (const [title, list] of FOOTER) {
    const re = new RegExp(`(<h4>${title}</h4>)[\\s\\S]*?(\\n[ \\t]*</div>)`);
    if (!re.test(footer)) throw new Error(`${file}: no footer "${title}" column found`);
    footer = footer.replace(re, (m, head, end) => `${head}\n${links(list, '      ')}${end}`);
  }
  const legal = /(<p class="legal-links">)[\s\S]*?(<\/p>)/;
  if (!legal.test(footer)) throw new Error(`${file}: no footer legal links found`);
  return footer.replace(legal, (m, open, close) => open + links(LEGAL, '').replace(/\n/g, '') + close);
}

function sync() {
  const changed = [];
  for (const file of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
    const p = path.join(ROOT, file);
    const before = fs.readFileSync(p, 'utf8');
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    let html = before.replace(/\r\n/g, '\n');
    if (!NAV_RE.test(html)) throw new Error(`${file}: no <nav id="menu"> found`);
    if (!FOOT_RE.test(html)) throw new Error(`${file}: no <footer class="footer"> found`);
    html = html.replace(NAV_RE, () => menuHtml(ctaFor(file, html)));
    html = html.replace(FOOT_RE, m => footerHtml(file, m));
    html = html.replace(FOOT_PAYMENTS, '');
    html = html.replace(/\n/g, eol);
    if (html !== before) { fs.writeFileSync(p, html); changed.push(file); }
  }
  return changed;
}

if (require.main === module) {
  const changed = sync();
  console.log(changed.length ? `Updated ${changed.length} page(s): ${changed.join(', ')}` : 'Navigation already up to date.');
}

module.exports = { menuHtml, footerHtml, ctaFor, MENU, FOOTER, LEGAL, NAV_RE };
