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
    ARENA_TO_MOMENT_KEYS: 'arena-dev-1:arena-to-moment-dev-secret-at-least-32-bytes', MOMENT_SCOPE: 'openid moment.agreements.sync', MOMENT_TO_ARENA_KEYS: 'moment-dev-1:moment-to-arena-dev-secret', MOMENT_ENV: 'test', ARENA_DEV_LOGIN: '' };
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
  assert.strictEqual(m.agreements.size, 0, 'nothing goes to Moment before both confirm');
  assert.strictEqual((await B.call('/api/confirm', { game: gid, version: 1, terms_sha256: k.terms_sha256 })).json.contract.status, 'confirmed');

  const synced = await until(async () => { const v = (await B.call(`/api/contracts/${k.id}`)).json; return v.sync.status === 'synced' && v; });
  assert.strictEqual(m.agreements.size, 1);
  const link = m.agreements.get(k.id), ver = link.versions[0];
  assert.strictEqual(synced.sync.moment_id, link.id, 'Arena keeps Moment\'s agreement id');
  assert.deepStrictEqual(ver.participants.map(p => p.subject).sort(), ['alice-uuid', 'bob-uuid']);
  assert.ok(ver.participants.every(p => p.issuer === m.issuer));
  assert.deepStrictEqual([ver.external_version, ver.contract_type, ver.external_url], ['1', 'venue', `${base}/contracts/${k.id}?version=1`]);
  assert.strictEqual(ver.external_data.terms_sha256, k.terms_sha256);
  assert.ok(!/"(floor|cap|goal|lims|arena_user)"/.test(JSON.stringify(ver)), 'no sealed numbers or Arena accounts go to Moment');
  assert.strictEqual(m.receipts.size, 1, 'one command, one request_id');
  const mine = async as => (await (await fetch(`http://localhost:${MPORT}/api/v1/users/me/external-agreements?as=${as}`)).json()).items;
  assert.deepStrictEqual([(await mine('alice-uuid')).length, (await mine('bob-uuid')).length, (await mine('carol-uuid')).length], [1, 1, 0]);
  // a manual re-sync is a new request with the same content: Moment returns the same record, nothing new
  await A.call(`/api/contracts/${k.id}/retry`, {});
  assert.strictEqual(m.agreements.size, 1); assert.strictEqual(link.versions.length, 1);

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
  assert.strictEqual(m.agreements.size, 1, 'still one agreement on Moment');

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

test('Moment integration signature: canonical string with the key id, tamper and replay refused', () => {
  const crypto = require('node:crypto');
  const { integrationSigner, integrationVerifier, integrationBase } = require('../src/hmac.js');
  const keys = { 'fts-production-v1': 'x'.repeat(32) }, sign = integrationSigner(keys), verify = integrationVerifier(keys);
  const raw = '{"a":1}', h = sign({ method: 'post', path: '/api/v1/integrations/external-agreements?x=1', raw });
  const want = crypto.createHmac('sha256', 'x'.repeat(32)).update(['moment-integration-hmac-v1', 'POST', '/api/v1/integrations/external-agreements?x=1', 'fts-production-v1',
    h['x-moment-integration-timestamp'], h['x-moment-integration-nonce'], crypto.createHash('sha256').update(raw).digest('hex')].join('\n')).digest('base64url');
  assert.strictEqual(h['x-moment-integration-signature'], want, 'matches the spec line by line');
  assert.ok(!integrationBase({ method: 'GET', path: '/p', keyId: 'k', ts: '1', nonce: 'n', raw: '' }).endsWith('\n'), 'no trailing newline');
  assert.ok(/^[\w-]{16,128}$/.test(h['x-moment-integration-nonce']));
  assert.strictEqual(verify(h, 'POST', '/api/v1/integrations/external-agreements?x=1', '{"a":2}').error, 'bad signature');
  assert.ok(verify(h, 'POST', '/api/v1/integrations/external-agreements?x=1', raw).ok);
  assert.strictEqual(verify(h, 'POST', '/api/v1/integrations/external-agreements?x=1', raw).error, 'replayed nonce');
});

test('agreement sync outcomes: same request_id on retries, consent, conflicts, revision recovery', async () => {
  const { contracts } = require('../src/contracts.js');
  let t = 1e12;
  const C = contracts({ publicUrl: 'https://arena.test', momentIssuer: 'https://m/iss', now: () => t });
  const mk = (gid, ms) => {
    const g = { id: gid, brief: { loot: { name: 'Set', desc: '', details: '' } }, rules: { terms: [{ label: 'Encore', value: 'yes' }], firstMover: 'seller', mode: 'alternating', rounds: 6, objective: 'fair' }, result: { price: 210 } };
    const u = (id, sub) => ({ id, champ: 'gu', ...(sub && { iss: 'https://m/iss', sub }) });
    const c = C.create(g, { seller: u('s' + gid, ms[0]), buyer: u('b' + gid, ms[1]), kind: 'performance' }), v = C.latest(c);
    C.confirm(c, u('s' + gid, ms[0]), { version: 1, terms_sha256: v.terms_sha256 }); C.confirm(c, u('b' + gid, ms[1]), { version: 1, terms_sha256: v.terms_sha256 });
    return c;
  };
  const one = mk('g1', ['sub-a', null]);
  assert.strictEqual(one.sync.status, 'pending', 'one Moment party is enough');
  const a = C.agreementOf(one);
  assert.deepStrictEqual(a.participants, [{ issuer: 'https://m/iss', subject: 'sub-a' }]);
  assert.match(a.description, /\$210\.00/); assert.strictEqual(a.external_version, '1');
  assert.strictEqual(mk('g2', [null, null]).sync.status, 'not_linked');

  const seen = [];
  const answers = [{ status: 503, json: { error: { code: 'unavailable', message: 'later', retryable: true } } }, { status: 201, json: { agreement: { id: 'ag-1', revision: 1 } } }];
  await C.drain(async cmd => { seen.push(cmd); return answers.shift(); });
  assert.strictEqual(one.sync.status, 'retrying');
  t += 10e3; await C.drain(async cmd => { seen.push(cmd); return answers.shift(); });
  assert.deepStrictEqual([one.sync.status, one.sync.moment_id, one.sync.revision], ['synced', 'ag-1', 1]);
  assert.strictEqual(seen[0].payload.request_id, seen[1].payload.request_id, 'an automatic retry keeps the request_id');
  assert.strictEqual(seen[0].op, 'create');

  const two = mk('g3', ['sub-c', 'sub-d']);
  await C.drain(async () => ({ status: 403, json: { error: { code: 'external_agreement_sync_not_authorized', message: 'no', retryable: false } } }));
  assert.strictEqual(two.sync.status, 'needs_consent');
  const rid = two.sync.request_id; C.retry(two);
  assert.notStrictEqual(two.sync.request_id, rid, 'a manual retry is a new command');
  await C.drain(async () => ({ status: 409, json: { error: { code: 'external_agreement_version_conflict', message: 'other content', retryable: false } } }));
  assert.strictEqual(two.sync.status, 'conflict');

  // a later version goes to /versions with the revision; a revision conflict reads the current one and tries again
  one.versions.push({ ...C.latest(one), version: 2 }); one.confirmations.push(...one.confirmations.map(x => ({ ...x, version: 2 }))); C.retry(one);
  const cmds = [];
  const replies = [{ status: 409, json: { error: { code: 'external_agreement_revision_conflict', retryable: false } } }, { status: 200, json: { agreement: { id: 'ag-1', revision: 3 } } }, { status: 200, json: { agreement: { id: 'ag-1', revision: 4 } } }];
  await C.drain(async cmd => { cmds.push(cmd); return replies.shift(); });
  assert.deepStrictEqual(cmds.map(c => c.op), ['version', 'get']);
  assert.deepStrictEqual([cmds[0].payload.expected_revision, 'external_id' in cmds[0].payload, one.sync.revision], [1, false, 3]);
  t += 2e3; await C.drain(async cmd => { cmds.push(cmd); return replies.shift(); });
  assert.deepStrictEqual([one.sync.status, cmds[2].payload.expected_revision, one.sync.revision], ['synced', 3, 4]);
});
