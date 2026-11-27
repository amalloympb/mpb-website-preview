// Address picker for the valuation, appraisal and review forms.
// When a full UK postcode is typed into a form's "location" field, the addresses at that postcode are listed in a dropdown and the
// choice fills the `address` and `postcode` fields. lookup() is the single swappable data source: it uses the free HM Land Registry
// Price Paid data (sold homes only, so the list can be incomplete). To switch to a full PAF provider such as getAddress.io or
// Ideal Postcodes, replace lookup() with a function that resolves to [{ label, town }]. Nothing else needs to change.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start();
})(typeof window !== 'undefined' ? window : globalThis, function (win) {
  const ENDPOINT = 'https://landregistry.data.gov.uk/landregistry/query';
  const TIMEOUT = 6000;
  const DEBOUNCE = 400;
  const CACHE_KEY = 'mpb-addr-v1:';
  const MANUAL = '__manual';
  const ATTRIBUTION = 'Addresses: contains HM Land Registry data &copy; Crown copyright and database right. Licensed under the Open Government Licence v3.0.';

  // "dl63ha" -> "DL6 3HA". Returns '' unless the whole value is a full UK postcode.
  const normalisePostcode = raw => {
    const m = String(raw == null ? '' : raw).toUpperCase().replace(/\s+/g, '').match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
    return m ? `${m[1]} ${m[2]}` : '';
  };

  const SMALL = /^(of|on|upon)$/;
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1);

  // Land Registry text is UPPERCASE: "ST. MARY'S ROAD" -> "St. Mary's Road", keeping outcodes (DL1), 12A, 1st and Mc/O' names sensible.
  const titleCase = s => String(s == null ? '' : s).toLowerCase().replace(/[a-z0-9]+(?:['\u2019][a-z0-9]+)*/g, (w, off, str) => {
    if (/^\d+(st|nd|rd|th)$/.test(w)) return w;
    if (/^\d/.test(w) || /^[a-z]{1,2}\d[a-z\d]?$/.test(w)) return w.toUpperCase();
    const joined = off > 1 && /[ -]/.test(str[off - 1]) && str[off - 2] !== ',';
    if (joined && SMALL.test(w)) return w;
    const ap = w.search(/['\u2019]/);
    if (ap > 0) {
      const rest = w.slice(ap + 1);
      return cap(w.slice(0, ap)) + w[ap] + (rest.length === 1 ? rest : cap(rest));
    }
    if (/^mc[a-z]{2,}/.test(w)) return 'Mc' + cap(w.slice(2));
    return cap(w);
  });

  // [saon, paon, street] -> "Flat 2, 14 High Street". A house name with a number ("HARTSHEAD, 44") becomes "Hartshead, 44 Cooper Lane".
  const formatAddress = r => {
    const clean = v => titleCase(String(v || '').replace(/\s+/g, ' ').trim());
    const saon = clean(r.saon), paon = clean(r.paon), street = clean(r.street), locality = clean(r.locality);
    const parts = [];
    if (saon) parts.push(saon);
    if (paon) {
      const bits = paon.split(/\s*,\s*/);
      const last = bits[bits.length - 1];
      if (street && /^\d/.test(last)) parts.push(...bits.slice(0, -1), `${last} ${street}`);
      else parts.push(paon, ...(street ? [street] : []));
    } else if (street) parts.push(street);
    if (!street && locality) parts.push(locality);
    return parts.join(', ');
  };

  const collator = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' });
  const houseNo = r => { const m = /\d+/.exec(r.paon || ''); return m ? +m[0] : Number.MAX_SAFE_INTEGER; };

  // SPARQL JSON results -> [{ label, town }], deduplicated and naturally sorted (street, then house number).
  const parseResults = json => {
    const rows = (json && json.results && json.results.bindings) || [];
    const seen = new Set();
    const out = [];
    for (const b of rows) {
      const v = k => (b[k] && b[k].value) || '';
      const r = { paon: v('paon'), saon: v('saon'), street: v('street'), locality: v('locality'), town: v('town') };
      const label = formatAddress(r);
      const key = label.toLowerCase();
      if (!label || seen.has(key)) continue;
      seen.add(key);
      out.push({ label, town: titleCase(r.town), street: titleCase(r.street), n: houseNo(r) });
    }
    out.sort((a, b) => collator.compare(a.street, b.street) || a.n - b.n || collator.compare(a.label, b.label));
    return out.map(({ label, town }) => ({ label, town }));
  };

  const buildQuery = pc => 'PREFIX lrppi: <http://landregistry.data.gov.uk/def/ppi/> PREFIX lrcommon: <http://landregistry.data.gov.uk/def/common/> '
    + `SELECT DISTINCT ?paon ?saon ?street ?locality ?town WHERE { ?addr lrcommon:postcode "${pc}"^^<http://www.w3.org/2001/XMLSchema#string> . ?tx lrppi:propertyAddress ?addr . `
    + 'OPTIONAL{?addr lrcommon:paon ?paon} OPTIONAL{?addr lrcommon:saon ?saon} OPTIONAL{?addr lrcommon:street ?street} OPTIONAL{?addr lrcommon:locality ?locality} OPTIONAL{?addr lrcommon:town ?town} } LIMIT 500';

  // The swappable data source: full postcode in, [{ label, town }] out. Throws when the service fails or is too slow.
  const lookup = async (postcode, opts = {}) => {
    const pc = normalisePostcode(postcode);
    if (!pc) throw new Error('A full postcode is needed');
    const doFetch = opts.fetch || win.fetch;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctl && ctl.abort(), opts.timeout || TIMEOUT);
    try {
      const res = await doFetch(`${ENDPOINT}?query=${encodeURIComponent(buildQuery(pc))}`, {
        headers: { Accept: 'application/sparql-results+json' },
        signal: ctl ? ctl.signal : undefined
      });
      if (!res.ok) throw new Error('Address lookup responded ' + res.status);
      return parseResults(await res.json());
    } finally { clearTimeout(timer); }
  };

  const mem = new Map();
  const store = () => { try { return win.sessionStorage; } catch (e) { return null; } };

  // lookup() with a per-postcode cache (memory, then sessionStorage). Failures are never cached.
  const getAddresses = async (postcode, opts) => {
    const pc = normalisePostcode(postcode);
    if (mem.has(pc)) return mem.get(pc);
    const ss = store();
    try {
      const saved = ss && JSON.parse(ss.getItem(CACHE_KEY + pc));
      if (Array.isArray(saved)) { mem.set(pc, saved); return saved; }
    } catch (e) {}
    const list = await (opts && opts.lookup || lookup)(pc, opts);
    mem.set(pc, list);
    try { if (ss) ss.setItem(CACHE_KEY + pc, JSON.stringify(list)); } catch (e) {}
    return list;
  };

  const setup = form => {
    const loc = form.querySelector('input[name="location"]');
    if (!loc || form.dataset.addr) return;
    form.dataset.addr = 'on';
    const doc = form.ownerDocument;
    const existing = form.querySelector('input[name="address"]');
    const locLabel = loc.closest('label') || loc.parentElement;

    const wrap = doc.createElement('div');
    wrap.className = 'addr full';
    wrap.hidden = true;
    wrap.innerHTML = '<label class="addr-pick" hidden><span class="lbl">Select your address</span>'
      + '<span class="inp"><select></select></span>'
      + '<span class="hint">Can&rsquo;t see yours? Choose the last option to enter it yourself.</span></label>'
      + '<p class="hint addr-hint" hidden></p>'
      + `<p class="addr-attr" hidden>${ATTRIBUTION}</p>`
      + '<input type="hidden" name="postcode">';
    const pick = wrap.querySelector('.addr-pick'), select = wrap.querySelector('select');
    const hint = wrap.querySelector('.addr-hint'), attr = wrap.querySelector('.addr-attr'), postcode = wrap.querySelector('input');
    const live = doc.createElement('span');
    live.className = 'addr-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');

    let addrInput = existing, addrLabel = existing && (existing.closest('label') || existing.parentElement);
    if (existing) {
      addrLabel.before(live, wrap);
    } else {
      addrLabel = doc.createElement('label');
      addrLabel.className = 'fld full addr-manual';
      addrLabel.hidden = true;
      addrLabel.innerHTML = '<span class="lbl">Property address <small>(optional)</small></span><span class="inp"><input type="text" name="address" placeholder="e.g. 12 Grange Road" autocomplete="off"></span>';
      addrInput = addrLabel.querySelector('input');
      locLabel.after(live, wrap, addrLabel);
    }

    let seq = 0, timer = 0, cur = '', filled = false;
    const say = t => { live.textContent = t; };

    // Back to plain behaviour: no picker, and the address field as the page had it.
    const neutral = () => {
      wrap.hidden = pick.hidden = hint.hidden = attr.hidden = true;
      select.textContent = '';
      if (filled || !existing) { addrInput.value = ''; filled = false; }
      addrLabel.hidden = !existing;
    };
    const reset = () => { seq++; clearTimeout(timer); cur = ''; postcode.value = ''; neutral(); say(''); };

    const fallback = (msg) => {
      neutral();
      hint.textContent = msg;
      hint.hidden = wrap.hidden = false;
      addrLabel.hidden = false;
      say(msg);
    };

    const option = (value, text) => { const o = doc.createElement('option'); o.value = value; o.textContent = text; return o; };
    const results = list => {
      neutral();
      addrInput.value = '';
      select.append(option('', 'Select your address'), ...list.map(a => option(a.label, a.label)), option(MANUAL, 'My address isn\u2019t listed \u2013 enter it manually'));
      addrLabel.hidden = true;
      pick.hidden = attr.hidden = wrap.hidden = false;
      say(`${list.length} address${list.length === 1 ? '' : 'es'} found. Choose yours from the list, or enter it manually.`);
    };

    select.addEventListener('change', () => {
      const v = select.value;
      filled = false;
      if (v === MANUAL) {
        addrInput.value = '';
        addrLabel.hidden = false;
        addrInput.focus();
        say('Enter the property address manually.');
        return;
      }
      addrLabel.hidden = true;
      addrInput.value = v;
      filled = !!v;
      if (v) addrInput.dispatchEvent(new Event('input', { bubbles: true }));
      say(v ? 'Address selected.' : '');
    });

    const run = async pc => {
      const my = ++seq;
      cur = pc;
      neutral();
      postcode.value = pc;
      say('Looking up addresses\u2026');
      let list;
      try { list = await getAddresses(pc); } catch (e) {
        if (my === seq) fallback('We couldn\u2019t look up addresses just now. Please type the property address below.');
        return;
      }
      if (my !== seq) return;
      if (list.length) results(list);
      else fallback('We couldn\u2019t find a list of addresses for this postcode. Please type the property address below.');
    };

    const check = () => {
      const pc = normalisePostcode(loc.value);
      if (!pc) { if (cur) reset(); return; }
      if (pc !== cur) run(pc);
    };
    const schedule = () => {
      clearTimeout(timer);
      if (!normalisePostcode(loc.value)) { if (cur) reset(); return; }
      timer = setTimeout(check, DEBOUNCE);
    };

    loc.addEventListener('input', schedule);
    loc.addEventListener('change', () => { clearTimeout(timer); check(); });
    loc.addEventListener('blur', () => { clearTimeout(timer); check(); });
    form.addEventListener('reset', () => setTimeout(() => { reset(); check(); }, 0));
    doc.addEventListener('mpb:prefill', () => setTimeout(check, 0));
    setTimeout(check, 0);
  };

  const start = () => {
    if (typeof document === 'undefined') return;
    const run = () => Array.from(document.forms).forEach(setup);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
    else run();
  };

  return { normalisePostcode, titleCase, formatAddress, parseResults, buildQuery, lookup, getAddresses, start, ATTRIBUTION };
});
