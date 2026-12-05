// The Moment integration end to end against the local mock Moment (scripts/mock-moment.js): two users log in with Moment
// (OIDC + PKCE), play one deal, each confirms the same contract version and hash, the index syncs to Moment once, a third
// user can't see it, a demo run receives Moment's signed ticket event exactly once, and re-login lands on the same account.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mockMoment } = require('../scripts/mock-moment.js');
const { signer, verifier, parseKeys } = require('../src/hmac.js');
const { verifyJws, checkClaims } = require('../src/oidc.js');
const { EVENTS_PATH } = require('../src/moment.js');

const PORT = 19000 + Math.floor(Math.random() * 500), MPORT = PORT + 600, base = `http://localhost:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, n = 150) => { for (let i = 0; i < n; i++) { const v = await f(); if (v) return v; await sleep(100); } throw new Error('timed out'); };

function browser() {
  const jar = {};
  const cookies = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const take = res => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0/.test(c)) delete jar[k]; else jar[k] = v; } };
  const go = async (url, opt = {}) => { const res = await fetch(url, { redirect: 'manual', ...opt, headers: { ...opt.headers, cookie: cookies() } }); take(res); return res; };
  const call = async (p, body) => { const r = await go(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); return { status: r.status, json: await r.json() }; };
  // the whole Moment login: Arena start → Moment authorize (pick the user) → Arena callback
  async function login(sub) {
    const s = await go(base + '/auth/moment/start');
    assert.strictEqual(s.status, 302);
    const auth = new URL(s.headers.get('location'));
    assert.strictEqual(auth.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(auth.searchParams.get('state') && auth.searchParams.get('nonce') && auth.searchParams.get('resource'));
    const a = await go(auth + '&as=' + sub);
    const cb = await go(a.headers.get('location'));
    assert.strictEqual(cb.headers.get('location'), '/?login=moment', 'login went through');
    return cb;
  }
  return { go, call, login, jar };
}

test('Moment login, durable contract, index sync and demo ticket event', { timeout: 90000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-moment-'));
  const m = mockMoment({ port: MPORT, arenaUrl: base });
  await m.listen();
  t.after(() => m.close());
  const env = { ...process.env, ARENA_ENV: 'none', OPENAI_API_KEY: '', HCS_TOPIC_ID: '', HEDERA_PRIVATE_KEY: '', PORT, ARENA_DATA: dir, MATCH_WINDOW_MS: '300', ROUND_PAUSE_MS: '0', SYNC_EVERY_MS: '200',
    ARENA_PUBLIC_URL: base, MOMENT_ISSUER: m.issuer, MOMENT_CLIENT_ID: 'arena-dev', MOMENT_CLIENT_SECRET: '', MOMENT_TOKEN_AUTH: 'none', MOMENT_RESOURCE: m.resource, MOMENT_API_URL: `http://localhost:${MPORT}`,
    ARENA_TO_MOMENT_KEYS: 'arena-dev-1:arena-to-moment-dev-secret', MOMENT_TO_ARENA_KEYS: 'moment-dev-1:moment-to-arena-dev-secret', MOMENT_ENV: 'test', ARENA_DEV_LOGIN: '' };
  let srv;
  const startArena = async () => {
    srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: 'ignore' });
    await until(async () => { try { return (await fetch(base + '/api/health')).ok; } catch { return false; } });
  };
  await startArena();
  t.after(() => srv.kill());

  const A = browser(), B = browser(), Cc = browser();
  assert.deepStrictEqual((await A.call('/api/health')).json.login, { moment: true, dev: false });
  assert.strictEqual((await A.call('/api/login', { handle: 'x', champ: 'gu' })).status, 404, 'nickname login is off once Moment is configured');
  const cb = await A.login('alice-uuid');
  // an authorization response that names another issuer (RFC 9207 mix-up) is refused
  const s1 = await B.go(base + '/auth/moment/start'), a1 = await B.go(s1.headers.get('location') + '&as=bob-uuid');
  const mix = await B.go(a1.headers.get('location').replace(/iss=[^&]+/, 'iss=' + encodeURIComponent('https://evil.example')));
  assert.match(mix.headers.get('location'), /login_error=/);
  const sc = cb.headers.getSetCookie().find(c => c.startsWith('arena='));
  assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/); assert.doesNotMatch(sc, /Domain=/i);
  // the state is single-use and bound to the browser that started the login
  const s2 = await B.go(base + '/auth/moment/start'), loc = new URL(s2.headers.get('location'));
  const stolen = await Cc.go(`${base}/auth/moment/callback?code=x&state=${loc.searchParams.get('state')}`);
  assert.match(stolen.headers.get('location'), /login_error=/, 'a state from another browser is refused');
  await B.login('bob-uuid'); await Cc.login('carol-uuid');

  const hA = (await A.call('/api/health')).json.user;
  assert.deepStrictEqual([hA.moment, hA.champ], [true, null], 'a new Moment account picks its champ after login');
  assert.strictEqual((await A.call('/api/sell', { loot: { key: 'cam' }, floor: 100, goal: 200 })).status, 400, 'no champ, no order');
  await A.call('/api/profile', { champ: 'gu', handle: 'alice<b>' }); await B.call('/api/profile', { champ: 'tie', handle: 'bob' }); await Cc.call('/api/profile', { champ: 'nuo' });
  assert.strictEqual((await A.call('/api/me')).json.user.handle, 'aliceb', 'markup stripped from handles');

  const { json: { listing } } = await A.call('/api/sell', { loot: { key: 'custom', name: 'Friday night set', desc: '', details: '', img: null }, kind: 'venue', clauses: [], goal: 300, floor: 100, picks: [], obj: 'fair' });
  await B.call('/api/bid', { listing, goal: 400, cap: 900, picks: [] });
  const gid = (await until(async () => (await B.call('/api/me')).json.game));
  const g = await until(async () => { const x = (await A.call('/api/game?id=' + gid)).json; return x.done && x; });
  assert.ok(g.result.deal, 'the agents made a deal');
  const k = g.contract;
  assert.match(k.id, /^[0-9a-f-]{36}$/); assert.match(k.terms_sha256, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual([k.version, k.kind, k.status], [1, 'venue', 'waiting']);

  // the contract page: parties only; the body has the terms and nobody's sealed limits
  const view = (await A.call(`/api/contracts/${k.id}?version=1`)).json;
  assert.strictEqual(view.body.price.amount_minor, g.result.price * 100);
  assert.ok(!/"(floor|cap|goal|lims)"/.test(JSON.stringify(view.body)), 'no sealed numbers in the contract body');
  assert.strictEqual((await Cc.call(`/api/contracts/${k.id}?version=1`)).status, 404, 'knowing the link is not access');
  assert.strictEqual((await (await fetch(`${base}/api/contracts/${k.id}`)).json()).error, 'log in first');
  assert.strictEqual((await fetch(`${base}/contracts/${k.id}?version=1`)).status, 200, 'the permanent link serves the page');

  // each confirms the exact version and hash; a stale hash is refused
  assert.strictEqual((await A.call('/api/confirm', { game: gid, version: 1, terms_sha256: '0'.repeat(64) })).status, 400);
  assert.strictEqual((await Cc.call('/api/confirm', { game: gid, version: 1, terms_sha256: k.terms_sha256 })).status, 400, 'a third user cannot confirm');
  assert.strictEqual((await A.call('/api/confirm', { game: gid, version: 1, terms_sha256: k.terms_sha256 })).json.contract.status, 'waiting');
  assert.strictEqual(m.links.size, 0, 'nothing goes to Moment before both confirm');
  assert.strictEqual((await B.call('/api/confirm', { game: gid, version: 1, terms_sha256: k.terms_sha256 })).json.contract.status, 'confirmed');

  const synced = await until(async () => { const v = (await B.call(`/api/contracts/${k.id}`)).json; return v.sync.status === 'synced' && v; });
  assert.strictEqual(m.links.size, 1);
  const link = [...m.links.values()][0];
  assert.strictEqual(synced.sync.moment_id, link.id);
  assert.deepStrictEqual(link.body.parties.map(p => p.moment_user_id).sort(), ['alice-uuid', 'bob-uuid']);
  assert.strictEqual(link.body.confirmation_source, 'arena_attested');
  assert.ok(!('body' in link.body) && !('price' in link.body), 'Moment gets the index, never the body');
  const mine = async as => (await (await fetch(`http://localhost:${MPORT}/api/v1/users/me/external-contracts?as=${as}`)).json()).items;
  assert.deepStrictEqual([(await mine('alice-uuid')).length, (await mine('bob-uuid')).length, (await mine('carol-uuid')).length], [1, 1, 0]);

  // a demo run: Moment pushes its fixed event, Arena stores it, ACKs, executes it once (simulated: no Hedera in tests)
  const run = (await A.call(`/api/contracts/${k.id}/demo`, {})).json.run;
  const ev = await until(async () => { const r = (await A.call(`/api/contracts/${k.id}`)).json.runs.find(x => x.id === run); return r?.events[0]?.status === 'simulated' && r.events[0]; });
  assert.deepStrictEqual([ev.event_id, ev.gross_minor, ev.replay], ['demo-sale-001', 10000, false]);
  assert.strictEqual((await m.push(link, run, { event_id: 'demo-sale-001', gross_minor: 10000 })).answer.duplicate, true, 'a redelivery is not executed twice');
  assert.strictEqual((await m.push(link, run, { event_id: 'demo-sale-001', gross_minor: 99999 })).status, 409, 'same event id, other amount: refused');
  const raw = JSON.stringify({ demo_run_id: run, event: {} });
  const forged = await fetch(base + EVENTS_PATH, { method: 'POST', headers: { 'content-type': 'application/json', ...signer({ side: 'moment', version: 'moment-hmac-v1', keys: { 'moment-dev-1': 'wrong' } })({ method: 'POST', path: EVENTS_PATH, raw }) }, body: raw });
  assert.strictEqual(forged.status, 401, 'an unsigned or wrongly signed push is refused');
  const run2 = (await B.call(`/api/contracts/${k.id}/demo`, {})).json.run;
  const ev2 = await until(async () => (await B.call(`/api/contracts/${k.id}`)).json.runs.find(x => x.id === run2)?.events[0]);
  assert.strictEqual(ev2.replay, true, 'the same fixed event in a new run is marked as a replay, not new revenue');
  assert.strictEqual(m.links.size, 1, 'still one index on Moment');

  // records show the four statuses; logout ends the session; logging in again lands on the same account, also after a restart
  const rec = (await A.call('/api/records')).json.records[0];
  assert.deepStrictEqual([rec.contract.status, rec.contract.sync, rec.contract.events >= 1, rec.contract.executed >= 1], ['confirmed', 'synced', true, true]);
  await A.call('/api/logout', {});
  assert.strictEqual((await A.call('/api/me')).status, 401);
  srv.kill(); await sleep(300); await startArena();
  await A.login('alice-uuid');
  const again = (await A.call('/api/me')).json.user;
  assert.deepStrictEqual([again.handle, again.champ], ['aliceb', 'gu'], 'same (iss, sub), same account');
  assert.strictEqual((await A.call('/api/records')).json.records[0].contract.id, k.id, 'the contract survived the restart');
  assert.strictEqual((await B.call('/api/me')).json.user.handle, 'bob', "bob's session survived the restart");
});

test('HMAC: tampering, an old timestamp and a replayed nonce are refused', () => {
  const keys = parseKeys('k1:s1'), sign = signer({ side: 'arena', version: 'arena-hmac-v1', keys }), verify = verifier({ side: 'arena', version: 'arena-hmac-v1', keys });
  const h = sign({ method: 'POST', path: '/p?x=1', raw: '{"a":1}' });
  assert.strictEqual(verify(h, 'POST', '/p?x=1', '{"a":2}').error, 'bad signature');
  assert.strictEqual(verify(h, 'POST', '/p', '{"a":1}').error, 'bad signature');
  assert.ok(verify(h, 'POST', '/p?x=1', '{"a":1}').ok);
  assert.strictEqual(verify(h, 'POST', '/p?x=1', '{"a":1}').error, 'replayed nonce');
  const old = sign({ method: 'POST', path: '/p', raw: '', now: Date.now() - 600e3 });
  assert.strictEqual(verify(old, 'POST', '/p', '').error, 'timestamp outside the window');
  assert.strictEqual(verify({ ...h, 'x-arena-key-id': 'k2' }, 'POST', '/p?x=1', '{"a":1}').error, 'unknown key id');
});

test('ID token checks: signature, alg, issuer, audience, expiry and nonce', () => {
  const crypto = require('node:crypto'), { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k' }] }, b = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  const tok = (claims, alg = 'ES256') => { const s = b({ alg, kid: 'k' }) + '.' + b(claims); return s + '.' + crypto.sign('sha256', Buffer.from(s), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'); };
  const now = Date.now() / 1000, ok = { iss: 'https://m', aud: 'arena', sub: 'u1', nonce: 'n', exp: now + 60, iat: now }, want = { issuer: 'https://m', clientId: 'arena', nonce: 'n' };
  assert.deepStrictEqual(checkClaims(verifyJws(tok(ok), jwks), want), { iss: 'https://m', sub: 'u1' });
  assert.throws(() => verifyJws(tok(ok).replace(/\.[^.]+\./, '.' + b({ ...ok, sub: 'u2' }) + '.'), jwks), /signature/);
  assert.throws(() => verifyJws(b({ alg: 'none' }) + '.' + b(ok) + '.', jwks), /not accepted/);
  assert.throws(() => verifyJws(tok(ok, 'HS256'), jwks), /not accepted/);
  for (const [bad, re] of [[{ iss: 'https://x' }, /issuer/], [{ aud: 'other' }, /audience/], [{ aud: ['arena', 'x'] }, /azp/], [{ exp: now - 600 }, /expired/], [{ nonce: 'm' }, /nonce/]])
    assert.throws(() => checkClaims({ ...ok, ...bad }, want), re);
});
