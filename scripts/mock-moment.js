// A local stand-in for Moment, built from the agreed integration plan (Moment's real endpoints don't exist yet):
//   OIDC issuer   <base>/api/v1/oauth2/mcp: discovery, authorize (a pick-a-user page), token (PKCE + resource), jwks
//   agreements    Moment's external agreements API (docs: Moment "外部合约", production Dec 2026), signed with
//                 moment-integration-hmac-v1: POST /api/v1/integrations/external-agreements (create), GET …/:external_id,
//                 POST …/:external_id/versions | soft-delete | restore; request_id idempotency, participant sync grants
//                 (scope moment.agreements.sync), exact URL origin, canonical error envelope { code, message, retryable }
//   my list       GET  /api/v1/users/me/external-agreements?as=<sub>   (mock: no Moment session, pass the user)
//   demo events   POST /api/v1/integrations/auction-arena/demo-ticket-events/v1/dispatch (Arena-signed; 202, then a
//                 Moment-signed push of the fixed event to Arena's receiver, retried until Arena ACKs). Not in Moment yet.
// Run: node scripts/mock-moment.js   (prints the .env lines for Arena). For tests: require it and call mockMoment().
const http = require('node:http');
const crypto = require('node:crypto');
const { signer, integrationVerifier, parseKeys } = require('../src/hmac.js');
const { AGREEMENTS_PATH, DISPATCH_PATH, EVENTS_PATH } = require('../src/moment.js');
const T = require('../src/terms.js');
const SYNC_SCOPE = 'moment.agreements.sync';

const ISS_PATH = '/api/v1/oauth2/mcp';
const b64u = b => Buffer.from(b).toString('base64url');
const FIXED = [{ event_id: 'demo-sale-001', gross_minor: 10000 }]; // the fixed synthetic ticket sale: $100.00

// Shaped like Moment's dev issuer (its discovery, Dec 5 2026): public clients (token auth `none`, PKCE), EdDSA ID tokens,
// and the `iss` parameter on the authorization response.
function mockMoment({ port = 9100, arenaUrl = 'http://localhost:8000', clientId = 'arena-dev', resource = null,
  arenaKeys = 'arena-dev-1:arena-to-moment-dev-secret-at-least-32-bytes', momentKeys = 'moment-dev-1:moment-to-arena-dev-secret', users = ['alice-uuid', 'bob-uuid', 'carol-uuid'], syncClient = true } = {}) {
  const base = `http://localhost:${port}`, issuer = base + ISS_PATH, aud = resource || base + '/mcp';
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519'), kid = 'mock-' + crypto.randomBytes(4).toString('hex');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'EdDSA' };
  const codes = new Map(), agreements = new Map(), receipts = new Map(), grants = new Set(), deliveries = [];
  const verifyArena = integrationVerifier(parseKeys(arenaKeys));
  const signMoment = signer({ side: 'moment', version: 'moment-hmac-v1', keys: parseKeys(momentKeys) });
  const redirectUri = arenaUrl.replace(/\/$/, '') + '/auth/moment/callback';
  const idToken = claims => { const h = b64u(JSON.stringify({ alg: 'EdDSA', kid, typ: 'JWT' })), p = b64u(JSON.stringify(claims)); return `${h}.${p}.${b64u(crypto.sign(null, Buffer.from(h + '.' + p), privateKey))}`; };
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const raw = req => new Promise(ok => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => ok(b)); });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // push one event to Arena, signed by Moment; retried with backoff until Arena answers 2xx (or a 4xx that won't change)
  async function push(link, runId, ev, tries = 0) {
    const cur = link.versions[link.versions.length - 1];
    const payload = { delivery_id: crypto.randomUUID(), demo_run_id: runId, external_contract_link_id: link.id, external_version: cur.external_version, terms_sha256: cur.external_data?.terms_sha256,
      event: { schema: 'moment.auction-arena-demo-ticket-event/v1', mode: 'synthetic_demo', event_id: ev.event_id, scenario_id: 'auction-arena-demo-001', occurred_at: '2026-12-05T10:00:00Z', currency: 'USD', gross_minor: ev.gross_minor, corrects_event_id: null } };
    const body = JSON.stringify(payload), d = { run: runId, event_id: ev.event_id, status: 'sending', tries };
    deliveries.push(d);
    try {
      const r = await fetch(arenaUrl.replace(/\/$/, '') + EVENTS_PATH, { method: 'POST', headers: { 'content-type': 'application/json', ...signMoment({ method: 'POST', path: EVENTS_PATH, raw: body }) }, body });
      d.status = r.status; d.answer = await r.json().catch(() => null);
      if (r.status >= 500 && tries < 5) setTimeout(() => push(link, runId, ev, tries + 1), 1000 * 2 ** tries);
    } catch (e) { d.status = 'error'; d.answer = e.message; if (tries < 5) setTimeout(() => push(link, runId, ev, tries + 1), 1000 * 2 ** tries); }
    return d;
  }

  const fail = (res, code, c, message) => json(res, code, { error: { code: c, message, retryable: code >= 500 } });
  const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;
  const fields = x => ({ external_version: x.external_version, contract_type: x.contract_type, name: x.name, description: x.description, external_url: x.external_url,
    reported_agreed_at: x.reported_agreed_at ?? null, external_data: x.external_data ?? null, participants: [...(x.participants || [])].map(u => u.issuer + ' ' + u.subject).sort() });
  const digest = x => T.sha256(T.canonical(fields(x)));
  // the checks Moment makes on one version's content; returns [http, code, message] or null
  function content(x) {
    if (x.external_id != null && !ID.test(x.external_id)) return [400, 'external_agreement_input_invalid', 'external_id'];
    if (!ID.test(x.external_version || '') || !/^[a-z0-9][a-z0-9-]{0,95}$/.test(x.contract_type || '') || !x.name || x.name.length > 255 || String(x.description || '').length > 10000)
      return [400, 'external_agreement_input_invalid', 'version fields'];
    if (x.external_data != null && (typeof x.external_data !== 'object' || Array.isArray(x.external_data))) return [400, 'external_agreement_input_invalid', 'external_data must be an object'];
    let u; try { u = new URL(x.external_url); } catch { return [400, 'external_agreement_input_invalid', 'external_url']; }
    if (u.username || u.password || u.origin !== new URL(arenaUrl).origin) return [422, 'external_agreement_url_not_allowed', 'external_url origin is not registered'];
    const ps = x.participants || [];
    if (!ps.length || ps.length > 100) return [400, 'external_agreement_input_invalid', 'participants'];
    for (const q of ps) {
      if (q.issuer !== issuer || !users.includes(q.subject)) return [400, 'external_agreement_input_invalid', 'unknown participant'];
      if (!grants.has(q.subject)) return [403, 'external_agreement_sync_not_authorized', 'a participant has not allowed syncing'];
    }
    return null;
  }
  const addVersion = (a, x) => { const v = { id: crypto.randomUUID(), ...fields(x), participants: x.participants, digest: digest(x), received_at: new Date().toISOString() }; a.versions.push(v); return v; };
  const receiptOf = (a, ver, replayed, request_id = null) => ({ request_id, agreement: { id: a.id, external_id: a.external_id, revision: a.revision, state: a.state, current_version_id: a.versions[a.versions.length - 1]?.id ?? null },
    version: ver && { id: ver.id, external_version: ver.external_version }, replayed });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base), p = url.pathname;
    if (p === ISS_PATH + '/.well-known/openid-configuration') return json(res, 200, { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks', userinfo_endpoint: issuer + '/userinfo',
      authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none'], response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['EdDSA'], code_challenge_methods_supported: ['S256'], scopes_supported: ['openid'] });
    if (p === ISS_PATH + '/jwks') return json(res, 200, { keys: [jwk] });
    if (p === ISS_PATH + '/authorize') {
      const q = Object.fromEntries(url.searchParams);
      const bad = q.client_id !== clientId ? 'unknown client' : q.redirect_uri !== redirectUri ? 'redirect_uri not registered' : q.response_type !== 'code' ? 'response_type' : q.code_challenge_method !== 'S256' || !q.code_challenge ? 'PKCE S256 required'
        : q.resource !== aud ? 'resource must be ' + aud : !String(q.scope).split(' ').includes('openid') ? 'openid scope required' : String(q.scope).split(' ').includes(SYNC_SCOPE) && !syncClient ? 'invalid_scope: this client is not a registered agreements integration'
        : !q.state || !q.nonce ? 'state and nonce required' : null;
      if (bad) return json(res, 400, { error: bad });
      const as = url.searchParams.get('as');
      if (!as) { // the consent page: pick a mock Moment user
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font:18px system-ui;padding:24px;max-width:420px;margin:auto"><h2>Mock Moment</h2><p>Auction Arena asks to confirm who you are (openid only).</p>${users.map(u => `<p><a style="display:block;padding:14px;border:3px solid #222;border-radius:14px;text-decoration:none;color:#222;font-weight:700" href="${esc(url.pathname + url.search + '&as=' + encodeURIComponent(u))}">Continue as ${esc(u)}</a></p>`).join('')}`);
      }
      const code = crypto.randomBytes(16).toString('hex');
      codes.set(code, { sub: as, ...q, at: Date.now() });
      if (String(q.scope).split(' ').includes(SYNC_SCOPE)) grants.add(as); // the user allowed syncing their agreements
      res.writeHead(302, { location: `${q.redirect_uri}?code=${code}&state=${encodeURIComponent(q.state)}&iss=${encodeURIComponent(issuer)}` });
      return res.end();
    }
    if (p === ISS_PATH + '/token' && req.method === 'POST') {
      const f = Object.fromEntries(new URLSearchParams(await raw(req)));
      if (f.client_id !== clientId || f.client_secret || req.headers.authorization) return json(res, 401, { error: 'invalid_client' }); // a public client
      const c = codes.get(f.code); codes.delete(f.code);
      if (!c || Date.now() - c.at > 60e3 || f.grant_type !== 'authorization_code' || f.redirect_uri !== c.redirect_uri) return json(res, 400, { error: 'invalid_grant' });
      if (b64u(crypto.createHash('sha256').update(f.code_verifier || '').digest()) !== c.code_challenge) return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
      if (f.resource !== aud) return json(res, 400, { error: 'invalid_target' });
      const now = Math.floor(Date.now() / 1000);
      return json(res, 200, { token_type: 'Bearer', access_token: crypto.randomBytes(16).toString('hex'), expires_in: 300, id_token: idToken({ iss: issuer, sub: c.sub, aud: clientId, iat: now, exp: now + 300, nonce: c.nonce }) });
    }
    if (p === AGREEMENTS_PATH || p.startsWith(AGREEMENTS_PATH + '/')) {
      const body = await raw(req), v = verifyArena(req.headers, req.method, req.url, body);
      if (!v.ok) return fail(res, 401, 'integration_signature_invalid', v.error);
      const [, extId, action] = p.slice(AGREEMENTS_PATH.length).split('/').map(decodeURIComponent);
      if (req.method === 'GET' && extId && !action) { const a = agreements.get(extId); return a ? json(res, 200, receiptOf(a, null, false)) : fail(res, 404, 'external_agreement_not_found', 'not found'); }
      if (req.method !== 'POST') return fail(res, 404, 'not_found', 'not found');
      let x; try { x = JSON.parse(body); } catch { return fail(res, 400, 'external_agreement_input_invalid', 'body is not JSON'); }
      if (!/^[0-9a-f-]{36}$/.test(x.request_id || '')) return fail(res, 400, 'external_agreement_input_invalid', 'request_id must be a UUID');
      const cmd = action || 'create', key = T.sha256(T.canonical({ cmd, extId: extId || x.external_id, x: { ...x, request_id: null } }));
      const old = receipts.get(x.request_id);
      if (old) return old.key === key ? json(res, 200, { ...old.receipt, replayed: true }) : fail(res, 409, 'external_agreement_request_conflict', 'this request_id was used for another command');
      const done = (code, a, ver) => { const r = receiptOf(a, ver, false, x.request_id); receipts.set(x.request_id, { key, receipt: r }); return json(res, code, r); };
      if (cmd === 'create' || cmd === 'versions') {
        const bad = content(x);
        if (bad) return fail(res, bad[0], bad[1], bad[2]);
        if (cmd === 'create') {
          const a = agreements.get(x.external_id);
          if (a) { const same = a.versions.find(q => q.external_version === x.external_version);
            if (!same) return fail(res, 409, 'external_agreement_version_conflict', 'the agreement exists: add a version');
            return same.digest === digest(x) ? done(200, a, same) : fail(res, 409, 'external_agreement_version_conflict', 'this version was reported with other content'); }
          const ag = { id: crypto.randomUUID(), external_id: x.external_id, revision: 1, state: 'current', versions: [], received_at: new Date().toISOString() };
          const ver = addVersion(ag, x); agreements.set(x.external_id, ag);
          return done(201, ag, ver);
        }
        const a = agreements.get(extId);
        if (!a) return fail(res, 404, 'external_agreement_not_found', 'not found');
        if (a.state !== 'current') return fail(res, 409, 'external_agreement_revision_conflict', 'deleted or superseded');
        if (x.expected_revision !== a.revision) return fail(res, 409, 'external_agreement_revision_conflict', 'read the current revision');
        const same = a.versions.find(q => q.external_version === x.external_version);
        if (same) return same.digest === digest(x) ? done(200, a, same) : fail(res, 409, 'external_agreement_version_conflict', 'use a new version id');
        const ver = addVersion(a, x); a.revision++;
        return done(200, a, ver);
      }
      if (cmd === 'soft-delete' || cmd === 'restore') {
        const a = agreements.get(extId);
        if (!a) return fail(res, 404, 'external_agreement_not_found', 'not found');
        if (x.expected_revision !== a.revision || !x.reason) return fail(res, 409, 'external_agreement_revision_conflict', 'read the current revision');
        a.state = cmd === 'restore' ? 'current' : 'deleted'; a.revision++;
        return done(200, a, null);
      }
      return fail(res, 404, 'not_found', 'not found');
    }
    if (p === '/api/v1/users/me/external-agreements') {
      const as = url.searchParams.get('as');
      return json(res, 200, { items: [...agreements.values()].filter(a => a.state === 'current' && a.versions.some(q => q.participants.some(u => u.subject === as)))
        .map(a => { const q = a.versions[a.versions.length - 1]; return { id: a.id, name: q.name, contract_type: q.contract_type, external_version: q.external_version, reported_agreed_at: q.reported_agreed_at, external_url: q.external_url, source_name: 'Free The Stage' }; }) });
    }
    if (p === DISPATCH_PATH && req.method === 'POST') {
      const body = await raw(req), v = verifyArena(req.headers, 'POST', req.url, body);
      if (!v.ok) return json(res, 401, { error: v.error });
      const x = JSON.parse(body), link = [...agreements.values()].find(l => l.id === x.external_contract_link_id);
      if (!link || !x.demo_run_id) return json(res, 404, { error: 'unknown contract link' });
      setTimeout(() => FIXED.forEach(ev => push(link, x.demo_run_id, ev)), 50);
      return json(res, 202, { queued: FIXED.length });
    }
    if (p === '/') return json(res, 200, { mock: 'moment', issuer, agreements: agreements.size, deliveries });
    json(res, 404, { error: 'not found' });
  });
  return { server, issuer, resource: aud, agreements, grants, receipts, deliveries, push, listen: () => new Promise(ok => server.listen(port, '127.0.0.1', ok)), close: () => server.close() };
}

if (require.main === module) {
  const port = +process.env.MOCK_MOMENT_PORT || 9100, arenaUrl = process.env.ARENA_PUBLIC_URL || 'http://localhost:8000';
  const m = mockMoment({ port, arenaUrl });
  m.listen().then(() => console.log(`Mock Moment on http://localhost:${port}. Start Arena with these lines in .env (dev values only):

ARENA_PUBLIC_URL=${arenaUrl}
MOMENT_ISSUER=${m.issuer}
MOMENT_CLIENT_ID=arena-dev
MOMENT_TOKEN_AUTH=none
MOMENT_RESOURCE=${m.resource}
MOMENT_API_URL=http://localhost:${port}
ARENA_TO_MOMENT_KEYS=arena-dev-1:arena-to-moment-dev-secret-at-least-32-bytes
MOMENT_SCOPE=openid moment.agreements.sync
MOMENT_TO_ARENA_KEYS=moment-dev-1:moment-to-arena-dev-secret
MOMENT_ENV=dev
ARENA_DEV_LOGIN=1
`));
}

module.exports = { mockMoment };
