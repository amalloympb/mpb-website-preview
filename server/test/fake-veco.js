'use strict';
// A tiny in-process stand-in for the Veco Plus API, for tests. Records every request and answers like the real API does
// for the calls veco-crm.js makes. Nothing here talks to the network.
const http = require('http');
const crypto = require('crypto');

const TOKEN = 'fake-access-token';
const guid = () => crypto.randomUUID();

// opts.existing: contacts the search returns ({id, emailAddress, displayName, communication}); opts.stubs: PAF address stubs.
// opts.fail(req): return an HTTP status to fail that request with, or falsy to answer normally.
async function fakeVeco(opts = {}) {
  const requests = [];
  const state = { existing: opts.existing || [], stubs: opts.stubs || [], fail: opts.fail || null, tokenStatus: 200 };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => (raw += d));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const body = raw ? (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)) : undefined;
      const r = { method: req.method, path: url.pathname.replace(/^\/api\//, '').replace(/\/$/, ''), query: Object.fromEntries(url.searchParams), body, headers: req.headers };
      requests.push(r);
      const send = (status, data) => { r.status = status; r.response = data; res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };

      if (url.pathname === '/connect/token') {
        if (state.tokenStatus !== 200) return send(state.tokenStatus, { error: 'invalid_client' });
        return send(200, { access_token: TOKEN, expires_in: 3600, token_type: 'Bearer' });
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, {});
      if (req.headers.apiversion !== '1.0' && !r.path.startsWith('scheduler/Appointments/1')) return send(400, { error: 'apiversion header missing' });
      const failure = state.fail && state.fail(r);
      if (failure) return send(failure, { error: 'forced failure' });

      const p = r.path;
      if (req.method === 'POST' && p === 'scheduler/Appointments/1') return send(200, []);
      if (req.method === 'GET' && p === 'offices/Offices') return send(200, { items: [{ id: guid(), name: 'My Property Box Darlington' }, { id: guid(), name: 'My Property Box Kendal' }] });
      if (req.method === 'POST' && p === 'contacts/Contacts/search') return send(200, { items: state.existing });
      if (req.method === 'POST' && p === 'contacts/Contacts') return send(200, { id: guid() });
      if (req.method === 'POST' && /^contacts\/Communications\/contacts\/[^/]+$/.test(p)) return send(200, { id: guid() });
      if (req.method === 'GET' && p === 'addresses/Address/lookup') return send(200, { addressStubs: state.stubs });
      if (req.method === 'GET' && p === 'addresses/Address/MediatedLookup') {
        return send(200, { pafId: 'PAF1', uprn: '100000001', buildingNumber: '14', street: 'High Street', postTown: 'DARLINGTON', county: 'County Durham', postcode: 'DL1 5NA', country: 'England', latitude: 54.52, longitude: -1.55 });
      }
      if (req.method === 'POST' && /^contacts\/Addresses\/[^/]+$/.test(p)) return send(200, {});
      if (req.method === 'POST' && p === 'leads/Leads') return send(200, { id: guid(), vecoReference: 'L-1001' });
      if (req.method === 'POST' && p === 'notes/Notes') return send(200, { id: guid() });
      if (req.method === 'POST' && p === 'properties/Opportunities') return send(200, { id: guid() });
      if (req.method === 'POST' && p === 'scheduler/appointments') return send(200, { id: guid() });
      if (req.method === 'POST' && /^scheduler\/appointments\/[^/]+\/contacts$/.test(p)) return send(200, {});
      return send(404, { error: 'not found in fake' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, requests, state,
    calls: (method, path) => requests.filter(r => r.method === method && (path instanceof RegExp ? path.test(r.path) : r.path === path)),
    api: () => requests.filter(r => !r.path.startsWith('/') && !r.path.startsWith('scheduler/Appointments/1')),
    clear: () => { requests.length = 0; },
    close: () => new Promise(r => { server.close(r); server.closeAllConnections?.(); })
  };
}

module.exports = { fakeVeco, TOKEN };
