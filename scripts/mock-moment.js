// A local stand-in for Moment, built from the agreed integration plan (Moment's real endpoints don't exist yet):
//   OIDC issuer   <base>/api/v1/oauth2/mcp: discovery, authorize (a pick-a-user page), token (PKCE + resource), jwks
//   contracts     POST /api/v1/integrations/auction-arena/contracts (Arena-signed; 201 new, 200 same, 409 changed)
//   my list       GET  /api/v1/users/me/external-contracts?as=<sub>   (mock: no Moment session, pass the user)
//   demo events   POST /api/v1/integrations/auction-arena/demo-ticket-events/v1/dispatch (Arena-signed; 202, then a
//                 Moment-signed push of the fixed event to Arena's receiver, retried until Arena ACKs)
// Run: node scripts/mock-moment.js   (prints the .env lines for Arena). For tests: require it and call mockMoment().
const http = require('node:http');
const crypto = require('node:crypto');
const { signer, verifier, parseKeys } = require('../src/hmac.js');
const { CONTRACTS_PATH, DISPATCH_PATH, EVENTS_PATH } = require('../src/moment.js');

const ISS_PATH = '/api/v1/oauth2/mcp';
const b64u = b => Buffer.from(b).toString('base64url');
const FIXED = [{ event_id: 'demo-sale-001', gross_minor: 10000 }]; // the fixed synthetic ticket sale: $100.00

// Shaped like Moment's dev issuer (its discovery, Dec 5 2026): public clients (token auth `none`, PKCE), EdDSA ID tokens,
// and the `iss` parameter on the authorization response.
function mockMoment({ port = 9100, arenaUrl = 'http://localhost:8000', clientId = 'arena-dev', resource = null,
  arenaKeys = 'arena-dev-1:arena-to-moment-dev-secret', momentKeys = 'moment-dev-1:moment-to-arena-dev-secret', users = ['alice-uuid', 'bob-uuid', 'carol-uuid'] } = {}) {
  const base = `http://localhost:${port}`, issuer = base + ISS_PATH, aud = resource || base + '/mcp';
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519'), kid = 'mock-' + crypto.randomBytes(4).toString('hex');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'EdDSA' };
  const codes = new Map(), links = new Map(), deliveries = [];
  const verifyArena = verifier({ side: 'arena', version: 'arena-hmac-v1', keys: parseKeys(arenaKeys) });
  const signMoment = signer({ side: 'moment', version: 'moment-hmac-v1', keys: parseKeys(momentKeys) });
  const redirectUri = arenaUrl.replace(/\/$/, '') + '/auth/moment/callback';
  const idToken = claims => { const h = b64u(JSON.stringify({ alg: 'EdDSA', kid, typ: 'JWT' })), p = b64u(JSON.stringify(claims)); return `${h}.${p}.${b64u(crypto.sign(null, Buffer.from(h + '.' + p), privateKey))}`; };
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const raw = req => new Promise(ok => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => ok(b)); });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // push one event to Arena, signed by Moment; retried with backoff until Arena answers 2xx (or a 4xx that won't change)
  async function push(link, runId, ev, tries = 0) {
    const payload = { delivery_id: crypto.randomUUID(), demo_run_id: runId, external_contract_link_id: link.id, external_version: link.body.external_version, terms_sha256: link.body.terms_sha256,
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

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base), p = url.pathname;
    if (p === ISS_PATH + '/.well-known/openid-configuration') return json(res, 200, { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks', userinfo_endpoint: issuer + '/userinfo',
      authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none'], response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['EdDSA'], code_challenge_methods_supported: ['S256'], scopes_supported: ['openid'] });
    if (p === ISS_PATH + '/jwks') return json(res, 200, { keys: [jwk] });
    if (p === ISS_PATH + '/authorize') {
      const q = Object.fromEntries(url.searchParams);
      const bad = q.client_id !== clientId ? 'unknown client' : q.redirect_uri !== redirectUri ? 'redirect_uri not registered' : q.response_type !== 'code' ? 'response_type' : q.code_challenge_method !== 'S256' || !q.code_challenge ? 'PKCE S256 required'
        : q.resource !== aud ? 'resource must be ' + aud : !String(q.scope).split(' ').includes('openid') ? 'openid scope required' : !q.state || !q.nonce ? 'state and nonce required' : null;
      if (bad) return json(res, 400, { error: bad });
      const as = url.searchParams.get('as');
      if (!as) { // the consent page: pick a mock Moment user
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font:18px system-ui;padding:24px;max-width:420px;margin:auto"><h2>Mock Moment</h2><p>Auction Arena asks to confirm who you are (openid only).</p>${users.map(u => `<p><a style="display:block;padding:14px;border:3px solid #222;border-radius:14px;text-decoration:none;color:#222;font-weight:700" href="${esc(url.pathname + url.search + '&as=' + encodeURIComponent(u))}">Continue as ${esc(u)}</a></p>`).join('')}`);
      }
      const code = crypto.randomBytes(16).toString('hex');
      codes.set(code, { sub: as, ...q, at: Date.now() });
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
    if (p === CONTRACTS_PATH && req.method === 'POST') {
      const body = await raw(req), v = verifyArena(req.headers, 'POST', req.url, body);
      if (!v.ok) return json(res, 401, { error: v.error });
      const x = JSON.parse(body), key = `auction_arena|${x.external_contract_id}|${x.external_version}`;
      const subs = (x.parties || []).map(q => q.moment_user_id);
      if (subs.length !== 2 || new Set(subs).size !== 2 || !subs.every(s => users.includes(s))) return json(res, 422, { error: 'parties must be two different Moment users' });
      if (!(x.confirmations || []).every(cf => subs.includes(cf.moment_user_id)) || new Set(x.confirmations.map(cf => cf.moment_user_id)).size !== 2) return json(res, 422, { error: 'both parties must have confirmed' });
      if (!/^[0-9a-f]{64}$/.test(x.terms_sha256) || !String(x.arena_url).startsWith(arenaUrl)) return json(res, 422, { error: 'bad hash or link' });
      const same = links.get(key);
      if (same) return JSON.stringify(same.body) === JSON.stringify(x) ? json(res, 200, { id: same.id }) : json(res, 409, { error: 'this version was registered with other content' });
      const link = { id: crypto.randomUUID(), body: x, received_at: new Date().toISOString() };
      links.set(key, link);
      return json(res, 201, { id: link.id });
    }
    if (p === '/api/v1/users/me/external-contracts') {
      const as = url.searchParams.get('as');
      return json(res, 200, { items: [...links.values()].filter(l => l.body.parties.some(q => q.moment_user_id === as)).map(l => ({ id: l.id, title: l.body.title, contract_kind: l.body.contract_kind, external_version: l.body.external_version, confirmed_at: l.body.confirmed_at, arena_url: l.body.arena_url, label: 'External contract confirmed by both parties on Auction Arena' })).sort((a, b) => (b.confirmed_at > a.confirmed_at ? 1 : -1)) });
    }
    if (p === DISPATCH_PATH && req.method === 'POST') {
      const body = await raw(req), v = verifyArena(req.headers, 'POST', req.url, body);
      if (!v.ok) return json(res, 401, { error: v.error });
      const x = JSON.parse(body), link = [...links.values()].find(l => l.id === x.external_contract_link_id);
      if (!link || !x.demo_run_id) return json(res, 404, { error: 'unknown contract link' });
      setTimeout(() => FIXED.forEach(ev => push(link, x.demo_run_id, ev)), 50);
      return json(res, 202, { queued: FIXED.length });
    }
    if (p === '/') return json(res, 200, { mock: 'moment', issuer, links: links.size, deliveries });
    json(res, 404, { error: 'not found' });
  });
  return { server, issuer, resource: aud, links, deliveries, push, listen: () => new Promise(ok => server.listen(port, '127.0.0.1', ok)), close: () => server.close() };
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
ARENA_TO_MOMENT_KEYS=arena-dev-1:arena-to-moment-dev-secret
MOMENT_TO_ARENA_KEYS=moment-dev-1:moment-to-arena-dev-secret
MOMENT_ENV=dev
ARENA_DEV_LOGIN=1
`));
}

module.exports = { mockMoment };
