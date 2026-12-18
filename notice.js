// Tenants page: the "giving notice" form. Sends a tenant_notice lead (emailed to the tenancy inbox by the server)
// and shows the reference on screen. Relies on common.js ($, $$, validate, collect, sendLead, track, clearInvalid).
(() => {
  const form = $('#notice-form');
  if (!form) return;
  const err = $('[data-err]', form), done = $('[data-done]', form), sum = $('[data-summary]', form);
  const btn = $('[data-next]', form), btnTxt = $('[data-next-txt]', form), dateEl = form.elements.tenancy_end_date;
  const SEND = btnTxt.textContent;
  let busy = false, started = false;

  // Leaving date: tomorrow to two years ahead on the UK calendar (the server applies the same window)
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const today = Date.UTC(+p.year, +p.month - 1, +p.day);
  dateEl.min = new Date(today + 864e5).toISOString().slice(0, 10);
  dateEl.max = new Date(today + 730 * 864e5).toISOString().slice(0, 10);

  const longDate = s => new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const addRow = (k, v) => {
    if (!v) return;
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    sum.append(dt, dd);
  };

  form.addEventListener('change', clearInvalid);
  form.addEventListener('input', e => { clearInvalid(e); err.textContent = ''; });
  form.addEventListener('focusin', () => {
    if (started) return;
    started = true;
    track('mpb_notice_start', { source: form.dataset.source });
  });

  const showDone = (d, res) => {
    const first = (d.name || '').split(/\s+/)[0];
    $('[data-done-title]', form).textContent = first ? `Thank you, ${first}` : 'Thank you';
    $('[data-done-msg]', form).textContent = res.preview
      ? 'This is a preview, so your notice was not sent.'
      : 'We have sent your notice to our tenancy management team, who will be in touch to acknowledge it. Please keep your reference and a copy of this page for your records.';
    $('[data-preview]', form).hidden = !res.preview;
    sum.replaceChildren();
    addRow('Reference', res.ref);
    addRow('Name', d.name);
    addRow('Property', [d.property_address, d.postcode].filter(Boolean).join(', '));
    addRow('Leaving date', longDate(d.tenancy_end_date));
    addRow('Email', d.email);
    form.classList.add('is-done');
    done.hidden = false;
    done.focus({ preventScroll: true });
    try { sessionStorage.setItem('mpb-lead-done', '1'); } catch (x) {}
  };

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy) return;
    const bad = validate(form);
    if (bad) { err.textContent = bad.msg; bad.el.focus(); return; }
    const d = collect(form);
    if (form.elements.company_website.value) { showDone(d, { preview: false, ref: '' }); return; }
    busy = true;
    btn.disabled = true;
    btnTxt.textContent = 'Sending\u2026';
    try {
      const res = await sendLead('tenant_notice', {
        ...d,
        source: form.dataset.source,
        consent_statement: $$('.ck-t', form).map(t => t.textContent.trim()).join(' ')
      });
      track('mpb_notice_submit', { source: form.dataset.source });
      showDone(d, res);
    } catch (x) {
      err.textContent = 'Sorry, something went wrong sending your notice. Please try again, or call your local office.';
    } finally {
      busy = false;
      btn.disabled = false;
      btnTxt.textContent = SEND;
    }
  });

  // Print just this form's summary: the page's own print rules hide everything else while this class is set
  $('[data-print]', form).addEventListener('click', () => {
    document.body.classList.add('print-notice');
    addEventListener('afterprint', () => document.body.classList.remove('print-notice'), { once: true });
    print();
  });
})();
