// Property brochure: builds a landscape A4 / A3 brochure for one listing and opens the print dialog
// ("Save as PDF" there gives a file). Photos, features and description come from the listing data.
// Nearby stations, schools and shops come from OpenStreetMap (Overpass) and are only requested when the visitor
// asks for a brochure. If that lookup fails the location page simply leaves the lists out.
const MPBBrochure = (() => {
  const { https, priceParts, statusText, isOff, bedsText } = MPB;
  const SIZE_KEY = 'mpb-brochure-size';
  const LOGO = 'assets/logo-brochure.png';
  const EMAIL = 'info@mypropertybox.co.uk';
  const WWW = 'www.mypropertybox.co.uk';
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  const SIZES = { a4: { page: '297mm 210mm' }, a3: { page: '420mm 297mm' } };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const cap = s => norm(s).replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Wc|Tv|Upvc|Epc)\b/g, m => m.toUpperCase());
  const up1 = s => s.charAt(0).toUpperCase() + s.slice(1);
  const img = (u, cls) => (u ? `<img${cls ? ` class="${cls}"` : ''} src="${esc(u)}" alt="">` : '');

  // Shorten at the end of a sentence where possible, otherwise at a word
  const cut = (text, max) => {
    if (text.length <= max) return text;
    const head = text.slice(0, max);
    const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
    if (stop > max * 0.5) return head.slice(0, stop + 1);
    const sp = head.lastIndexOf(' ');
    return head.slice(0, sp > max * 0.5 ? sp : max).replace(/[\s,;:\-\u2013\u2014]+$/, '') + '\u2026';
  };

  // ---- Content from the listing ----
  const typeOf = p => {
    const t = cap(p.type || p.category || '');
    if (/^room$/i.test(t)) return p.students ? 'Student Room' : 'Room';
    return t;
  };
  const headline = p => {
    const t = typeOf(p);
    if (p.beds === 0 || /^studio$/i.test(t)) return 'Studio';
    if (/room$/i.test(t)) return t;
    return ((p.beds ? p.beds + ' Bedroom ' : '') + (t || 'Property')).trim();
  };
  const facts = p => {
    const t = typeOf(p), area = p.hub || p.town || '', out = [];
    if (p.beds) out.push([p.beds, p.beds === 1 ? 'Bedroom' : 'Bedrooms']);
    if (t && !/^studio$/i.test(t)) out.push([t, 'Property type']);
    if (area) out.push([area, 'Area']);
    return out;
  };
  const priceCard = p => {
    const x = priceParts(p);
    const label = isOff(p) || p.status === 'sstc' || p.status === 'let-agreed' ? statusText(p) : x.qual || (p.section === 'sales' ? 'Asking price' : 'Rent');
    const hint = isOff(p) ? '' : p.status === 'sstc' || p.status === 'let-agreed' ? 'Register your interest' : 'Book a viewing today';
    return { label, main: x.main, unit: x.unit, hint };
  };
  const features = (p, d) => {
    const seen = new Set(), out = [];
    for (const raw of d.highlights) {
      const t = up1(norm(raw));
      if (!t || seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      out.push(cut(t, 66));
    }
    if (out.length) return out.slice(0, 8);
    return [bedsText(p), typeOf(p), p.hub || p.town].filter(Boolean).map(up1);
  };
  const HEAD_RX = /^([A-Z][A-Z0-9&\/'\u2019-]+(?: [A-Z][A-Z0-9&\/'\u2019-]+){0,3}(?: \d+)?)\s+([A-Z][\s\S]{19,})$/;
  const description = (d, max) => {
    const paras = d.description.split(/\n{2,}/).map(norm).filter(Boolean);
    if (d.summary && (!paras.length || !norm(d.description).includes(norm(d.summary).slice(0, 80)))) paras.unshift(norm(d.summary));
    const isHead = t => t.length <= 120 && /[A-Z]/.test(t) && t === t.toUpperCase();
    const out = [];
    let used = 0;
    for (let t of paras) {
      if (used >= max) break;
      if (isHead(t)) { out.push({ head: cap(t.toLowerCase()) }); used += 60; continue; }
      // Room descriptions often start "LIVING ROOM A spacious..." with the heading run into the text
      const m = t.match(HEAD_RX);
      if (m && m[2] !== m[2].toUpperCase()) { out.push({ head: cap(m[1].toLowerCase()) }); used += 60; t = m[2]; }
      const room = max - used, txt = t.length > room ? cut(t, room) : t;
      out.push({ txt });
      used += txt.length + 50;
      if (txt !== t) break;
    }
    while (out.length && out[out.length - 1].head) out.pop();
    return out;
  };
  const shortAddr = p => String(p.address || '').split(',').slice(0, 2).map(norm).filter(Boolean).join(', ');

  // ---- Photo allocation: cover, strip of up to 3, then plan column or gallery ----
  const allocate = (photos, d) => {
    const plans = d.floorplans.filter(u => !/\.pdf(?:[?#]|$)/i.test(u)).slice(0, 2);
    const rest = photos.slice(4);
    const g = rest.length >= 6 ? 6 : rest.length === 5 ? 4 : rest.length;
    return { hero: photos[0] || '', strip: photos.slice(1, 4), plans, col: plans.length ? rest.slice(0, 3) : [], gal: plans.length ? [] : rest.slice(0, g) };
  };

  // ---- Nearby places (OpenStreetMap) ----
  const miles = (a, b, c, e) => {
    const r = x => (x * Math.PI) / 180, h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(e - b) / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h))) * 0.621371;
  };
  const poiQuery = (lat, lng) => `[out:json][timeout:25];(nwr(around:3000,${lat},${lng})[amenity=school];nwr(around:8000,${lat},${lng})[railway~"^(station|halt)$"];nwr(around:8000,${lat},${lng})[station=subway];nwr(around:4000,${lat},${lng})[shop=supermarket];);out center tags 300;`;
  const parsePois = (json, lat, lng) => {
    const groups = { st: [], sc: [], sh: [] }, seen = { st: new Set(), sc: new Set(), sh: new Set() };
    for (const e of (json && json.elements) || []) {
      const t = e.tags || {}, name = norm(t.name), la = e.lat != null ? e.lat : e.center && e.center.lat, lo = e.lon != null ? e.lon : e.center && e.center.lon;
      if (!name || la == null || lo == null) continue;
      const k = t.amenity === 'school' ? 'sc' : t.shop === 'supermarket' ? 'sh' : t.railway || t.station ? 'st' : '';
      if (!k || seen[k].has(name.toLowerCase())) continue;
      seen[k].add(name.toLowerCase());
      groups[k].push({ name, mi: miles(lat, lng, la, lo) });
    }
    const top = (a, n) => a.sort((x, y) => x.mi - y.mi).slice(0, n);
    return { st: top(groups.st, 2), sc: top(groups.sc, 3), sh: top(groups.sh, 2) };
  };
  const hasPois = x => !!x && x.st.length + x.sc.length + x.sh.length > 0;
  const fetchPois = async p => {
    if (typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
    const key = 'mpb-poi-' + p.id;
    try { const c = sessionStorage.getItem(key); if (c) return JSON.parse(c); } catch (e) { /* storage unavailable */ }
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 12000), q = poiQuery(p.lat, p.lng);
    const attempt = (url, delay) => new Promise(r => setTimeout(r, delay)).then(() => {
      if (ctl.signal.aborted) throw new Error('aborted');
      return fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal })
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    });
    try {
      const out = parsePois(await Promise.any(OVERPASS.map((u, i) => attempt(u, i * 3500))), p.lat, p.lng);
      if (hasPois(out)) { try { sessionStorage.setItem(key, JSON.stringify(out)); } catch (e) { /* ignore */ } }
      return out;
    } catch (e) { return null; } finally { clearTimeout(timer); ctl.abort(); }
  };

  // ---- Pages ----
  const contactBlock = (o, note) => `<div class="bro-contact">${o ? `<b>${esc(o.phone)}</b>${esc(o.name)} \u2022 ` : ''}${EMAIL}<br>${WWW}${note ? `<span>${note}</span>` : ''}</div>`;
  const priceHtml = (c, cls) => `<strong>${esc(c.main)}${c.unit ? `<i>${esc(c.unit)}</i>` : ''}</strong>`;

  const pageCover = (p, a, c) => {
    const tag = statusText(p).toUpperCase(), fs = facts(p);
    return `<section class="bro-page bro-cover">${img(a.hero, 'bro-hero')}<div class="bro-shade"></div>
      ${tag ? `<div class="bro-tag">${esc(tag)}</div>` : ''}
      <div class="bro-logotab">${img(LOGO)}</div>
      <div class="bro-info"><div><h1>${esc(headline(p))}</h1><div class="bro-addr">${esc(p.address)}</div>
        ${fs.length ? `<div class="bro-facts">${fs.map(f => `<span><b>${esc(f[0])}</b>${esc(f[1])}</span>`).join('')}</div>` : ''}</div>
        <div class="bro-card"><small>${esc(c.label)}</small>${priceHtml(c)}${c.hint ? `<em>${esc(c.hint)}</em>` : ''}</div></div></section>`;
  };

  const pageDetails = (p, d, a, c, o) => {
    const n = a.strip.length, paras = description(d, n ? 1250 : 3000);
    const short = paras.reduce((s, x) => s + (x.txt || x.head).length, 0) < 700;
    const strip = n ? `<div class="bro-strip n${n}">${a.strip.map((u, i) => `<div${n === 3 && i === 0 ? ' class="big"' : ''}>${img(u, 'fill')}</div>`).join('')}</div>` : '';
    const text = paras.length
      ? paras.map(x => (x.head ? `<p class="h"><b>${esc(x.head)}</b></p>` : `<p>${esc(x.txt)}</p>`)).join('')
      : '<p>Full details of this property are available from our team.</p>';
    return `<section class="bro-page"><div class="bro-side">${img(LOGO, 'bro-lg')}
        <div class="bro-pr"><small>${esc(c.label)}</small>${priceHtml(c)}</div>
        <h3>Main features</h3><ul>${features(p, d).map(t => `<li>${esc(t)}</li>`).join('')}</ul>${contactBlock(o)}</div>
      <div class="bro-main${n ? '' : ' nostrip'}">${strip}<h2>About this property</h2><div class="bro-two${short ? ' one' : ''}">${text}</div></div>
      <div class="bro-fine">These particulars are a guide only and do not form part of any contract. Photographs and descriptions are for guidance and should not be relied upon as statements of fact. &copy; ${new Date().getFullYear()} My Property Box Ltd. Registered in England &amp; Wales No. 08140860. Registered office: Alton House, 27-31 Grange Road, Darlington, DL1 5NA.</div></section>`;
  };

  const pagePlan = (p, a, o) => {
    const plan = a.plans.length;
    const body = plan
      ? `<div class="bro-plan${a.col.length ? '' : ' wide'}${plan === 2 ? ' two' : ''}">${a.plans.map(u => img(u)).join('')}</div>
         ${a.col.length ? `<div class="bro-col" style="grid-template-rows:repeat(${a.col.length},1fr)">${a.col.map(u => `<div>${img(u, 'fill')}</div>`).join('')}</div>` : ''}`
      : `<div class="bro-gal g${a.gal.length}">${a.gal.map(u => `<div>${img(u, 'fill')}</div>`).join('')}</div>`;
    return `<section class="bro-page"><div class="bro-bar"><h2>${plan ? 'Floor plan' : 'Gallery'}<span>${esc(shortAddr(p))}</span></h2>${img(LOGO)}</div>${body}
      <div class="bro-legal">${plan ? 'Floor plan for illustration only; not to scale. &nbsp;|&nbsp; ' : ''}My Property Box${o ? ` &nbsp;|&nbsp; ${esc(o.phone)}` : ''} &nbsp;|&nbsp; mypropertybox.co.uk</div></section>`;
  };

  const locationInner = (p, o, pois) => {
    const list = (title, items) => (items.length ? `<h3>${title}</h3><ul>${items.map(i => `<li>${esc(i.name)} \u2014 ${Math.max(0.1, i.mi).toFixed(1)} mi</li>`).join('')}</ul>` : '');
    const ok = hasPois(pois);
    const intro = ok ? 'The nearest stations, schools and shops are listed below.' : `Our ${o ? o.name + ' ' : ''}team can tell you about local schools, transport and amenities.`;
    return `<div class="bro-logopane">${img(LOGO)}</div>
      <div class="bro-side bro-loc"><h3 class="first">Location</h3><p>${esc(p.address)}. ${esc(intro)}</p>
        ${ok ? list('Train &amp; Metro stations', pois.st) + list('Schools', pois.sc) + list('Shopping', pois.sh) : ''}
        ${contactBlock(o, ok ? 'Distances are approximate, in a straight line.' : '')}</div>`;
  };

  const build = (p, d, photos, size, pois) => {
    const a = allocate(photos, d), c = priceCard(p), o = officeFor(p);
    const root = document.createElement('div');
    root.id = 'brochure';
    root.className = 'bro bro-' + (SIZES[size] ? size : 'a4');
    root.setAttribute('aria-hidden', 'true');
    const pages = [pageCover(p, a, c), pageDetails(p, d, a, c, o)];
    if (a.plans.length || a.gal.length) pages.push(pagePlan(p, a, o));
    pages.push(`<section class="bro-page bro-p4">${locationInner(p, o, pois)}</section>`);
    root.innerHTML = pages.join('');
    root.locate = x => { root.querySelector('.bro-p4').innerHTML = locationInner(p, o, x); };
    return root;
  };

  // Trim the description until it fits the two columns (measured with the real fonts), so it always ends cleanly
  const fit = root => {
    const two = root.querySelector('.bro-two');
    if (!two) return;
    root.classList.add('bro-measure');
    const over = () => two.scrollWidth > two.clientWidth + 2 || two.scrollHeight > two.clientHeight + 2;
    for (let guard = 60; guard-- && over();) {
      const last = [...two.querySelectorAll('p')].pop();
      if (!last) break;
      const t = last.textContent;
      if (last.classList.contains('h') || t.length < 90) { last.remove(); continue; }
      last.textContent = cut(t.replace(/\u2026$/, ''), Math.floor(t.length * 0.85));
    }
    root.classList.remove('bro-measure');
  };

  const imagesReady = (root, ms) => {
    const one = i => new Promise(res => {
      const fin = () => { if (!i.naturalWidth) i.style.visibility = 'hidden'; res(); };
      if (i.complete) return fin();
      i.addEventListener('load', fin, { once: true });
      i.addEventListener('error', fin, { once: true });
    });
    return Promise.race([Promise.all([...root.querySelectorAll('img')].map(one)), new Promise(r => setTimeout(r, ms))]);
  };

  const printNow = (root, size, p) => {
    document.body.append(root);
    const rule = document.createElement('style');
    rule.textContent = `@page{size:${SIZES[size].page};margin:0}`;
    document.head.append(rule);
    const title = document.title;
    document.title = ('Brochure - ' + p.address).slice(0, 90);
    document.body.classList.add('bro-print');
    const done = () => {
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('bro-print');
      rule.remove();
      root.remove();
      document.title = title;
    };
    window.addEventListener('afterprint', done);
    window.print();
  };

  // ---- Paper-size dialog ----
  let dlg, cur, run = 0;
  const savedSize = () => { try { const s = localStorage.getItem(SIZE_KEY); return SIZES[s] ? s : 'a4'; } catch (e) { return 'a4'; } };
  const ensureDialog = () => {
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.className = 'cap bro-dlg';
    dlg.setAttribute('aria-labelledby', 'broTitle');
    dlg.innerHTML = `<form id="broForm" novalidate>
      <button type="button" class="cap-x" data-close aria-label="Close"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>
      <p class="kicker">Property brochure</p>
      <h3 id="broTitle">Print brochure</h3>
      <p class="cap-sub">A landscape brochure with photos, description, floor plan and the area around the property. Choose a paper size, then print it or save it as a PDF.</p>
      <fieldset class="bro-sizes"><legend>Paper size</legend>
        <label class="bro-opt"><input type="radio" name="size" value="a4"><span><b>A4</b><small>Home or office printer</small></span></label>
        <label class="bro-opt"><input type="radio" name="size" value="a3"><span><b>A3</b><small>Large format, for a window display or print shop</small></span></label>
      </fieldset>
      <button type="submit" class="btn btn-navy" id="broGo">Create brochure</button>
      <p class="bro-status" id="broStatus" role="status" aria-live="polite"></p>
      <p class="bro-note">Nearby stations, schools and shops come from OpenStreetMap. In the print window choose &ldquo;Save as PDF&rdquo; to keep a copy.</p>
    </form>`;
    document.body.append(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
    dlg.addEventListener('close', () => { run++; });
    dlg.querySelector('#broForm').addEventListener('submit', e => { e.preventDefault(); generate(); });
    return dlg;
  };

  const generate = async () => {
    const form = dlg.querySelector('#broForm'), go = dlg.querySelector('#broGo'), status = dlg.querySelector('#broStatus');
    const size = form.elements.size.value || 'a4', me = ++run, { p, d, photos } = cur;
    try { localStorage.setItem(SIZE_KEY, size); } catch (e) { /* ignore */ }
    go.disabled = true;
    status.className = 'bro-status';
    status.textContent = 'Preparing your brochure\u2026';
    try {
      const root = build(p, d, photos, size, null);
      document.body.append(root);
      fit(root);
      const [pois] = await Promise.all([fetchPois(p), imagesReady(root, 12000)]);
      if (me !== run) { root.remove(); return; }
      root.locate(pois);
      await imagesReady(root, 4000);
      if (me !== run) { root.remove(); return; }
      dlg.close();
      if (typeof track === 'function') track('mpb_brochure', { id: p.id, size });
      printNow(root, size, p);
    } catch (err) {
      document.getElementById('brochure') && document.getElementById('brochure').remove();
      status.className = 'bro-status err';
      status.textContent = 'Sorry, the brochure could not be prepared. Please try again.';
    } finally { go.disabled = false; }
  };

  const start = ctx => {
    cur = ctx;
    ensureDialog();
    dlg.querySelector('#broStatus').textContent = '';
    const want = savedSize();
    dlg.querySelectorAll('input[name=size]').forEach(r => { r.checked = r.value === want; });
    if (!dlg.open) dlg.showModal();
    dlg.querySelector('input[name=size]:checked').focus();
  };

  return { start, build, fit, fetchPois, parsePois, allocate, headline, description, cut };
})();
