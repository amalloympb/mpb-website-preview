// Single source of truth for the main navigation and the footer's service links.
// Every page carries the same menu markup (the current page is marked up by common.js),
// so edit the menu below and run:  node tools/sync-nav.js
// It rewrites the <nav id="menu"> block in every page and is safe to run repeatedly.
// Generated pages pick the header up from sell.html, so run this before tools/build-pages.js.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const MENU = [
  { id: 'sell', label: 'Sell', href: 'sell.html', sub: [
    ['sell.html', 'Sell your home', 'Free valuation and how we work'],
    ['vendors.html', 'Vendor guide', 'Offer accepted? What happens next'],
    ['sell.html#auction', 'Sell by auction', 'Modern Method of Auction with I Am Sold'],
    ['index.html#tool-vendors', 'What will I take home?', 'Free selling cost calculator']
  ] },
  { id: 'let', label: 'Let', href: 'let.html', sub: [
    ['let.html', 'Let your property', 'Free appraisal and lettings service'],
    ['tenants.html', 'Tenants', 'Find a home to rent'],
    ['student.html', 'Student lets', 'Student homes and landlord appraisals'],
    ['properties.html?section=lets', 'Properties to let', 'Search homes available now']
  ] },
  { id: 'landlords', label: 'Landlords', href: 'landlords.html', sub: [
    ['landlords.html', 'Property management', 'Management without the pressure'],
    ['hmo.html', 'HMO landlords', 'Lettings and management for HMOs'],
    ['index.html#tool-landlords', 'Landlord calculators', 'Free rent and yield tools']
  ] },
  { href: 'areas.html', label: 'Areas we Cover' },
  { href: 'properties.html', label: 'Property Search' }
];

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
const ctaFor = (file, html) => html.includes('id="get-started"') ? '#get-started' : file === 'index.html' ? '#valuation' : 'index.html#valuation';

const NAV_RE = /<nav id="menu" class="menu" aria-label="Main">[\s\S]*?<\/nav>/;
const FOOT_SELL = '<a href="sell.html">Sell</a>\n      <a href="let.html">Let</a>';
// The online payments page was removed, so its footer link goes from every page.
const FOOT_PAYMENTS = /\n[ \t]*<a href="payments\.html">Online payments<\/a>/g;
const FOOT_VENDORS = '<a href="sell.html">Sell</a>\n      <a href="vendors.html">Vendor guide</a>\n      <a href="let.html">Let</a>';

function sync() {
  const changed = [];
  for (const file of fs.readdirSync(ROOT).filter(f => f.endsWith('.html'))) {
    const p = path.join(ROOT, file);
    const before = fs.readFileSync(p, 'utf8');
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    let html = before.replace(/\r\n/g, '\n');
    if (!NAV_RE.test(html)) throw new Error(`${file}: no <nav id="menu"> found`);
    html = html.replace(NAV_RE, () => menuHtml(ctaFor(file, html)));
    if (!html.includes('href="vendors.html">Vendor guide</a>\n      <a href="let.html">')) html = html.replace(FOOT_SELL, () => FOOT_VENDORS);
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

module.exports = { menuHtml, ctaFor, MENU, NAV_RE };
