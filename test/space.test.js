// Runs the real server (scripted agents, no chain) with two logged-in users and checks that no JSON response ever hands
// one user the other's private data: sealed numbers, clause picks, agent endpoint or session token.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 18000 + Math.floor(Math.random() * 1000), base = `http://127.0.0.1:${PORT}`;
const PRIVATE_KEYS = ['goal', 'floor', 'cap', 'picks', 'lims', 'sealed', 'ext', 'token', 'benchmark', 'spe', 'agents', 'brief', 'bids'];
const keysOf = (v, out = new Set()) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); } return out; };

function client() {
  let jar = '';
  const call = async (p, body) => {
    const res = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: jar }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) jar = set.split(';')[0];
    return { status: res.status, json: await res.json(), raw: set };
  };
  return { call, seen: [] };
}

test('two users: sealed orders stay private, the referee matches them and both see only their own side', { timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-'));
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, ARENA_ENV: 'none', ARENA_SAMPLES: '0', OPENAI_API_KEY: '', HCS_TOPIC_ID: '', HEDERA_PRIVATE_KEY: '', PORT, ARENA_DATA: dir, MATCH_WINDOW_MS: '300', ROUND_PAUSE_MS: '0' }, stdio: 'ignore' });
  t.after(() => srv.kill());
  for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

  const A = client(), B = client();
  const seen = { A: [], B: [] }, log = (who, r) => (seen[who].push(r.json), r);
  assert.strictEqual((await A.call('/api/space')).status, 401, 'the space needs a login');
  const la = await A.call('/api/login', { handle: 'alice', champ: 'gu' });
  assert.match(la.raw, /HttpOnly/);
  assert.ok(!JSON.stringify(la.json).includes(la.raw.split('=')[1].split(';')[0]), 'the token is only in the httpOnly cookie');
  await B.call('/api/login', { handle: 'bob', champ: 'tie' });

  // Alice sells with distinctive private numbers and picks; Bob sees the listing but none of it
  const sell = { loot: { key: 'custom', name: 'Signed guitar', desc: 'after the show', details: 'scratch', img: null }, clauses: [{ label: 'Money back if cancelled' }, { label: 'No more slices' }],
    goal: 520, floor: 330, picks: ['yes', 'any'], obj: 'fair', ext: { url: 'http://localhost:9/secret-agent', name: 'alice-bot' } };
  const { json: { listing } } = log('A', await A.call('/api/sell', sell));
  const sp = log('B', await B.call('/api/space')).json;
  assert.strictEqual(sp.counts.sellers, 1);
  assert.deepStrictEqual(sp.listings[0].clauses, ['Money back if cancelled', 'No more slices']);
  log('B', await B.call('/api/bid', { listing, goal: 410, cap: 470, picks: ['any', 'no'] }));
  log('A', await A.call('/api/space')); log('A', await A.call('/api/me'));
  const mineA = (await A.call('/api/me')).json;
  assert.strictEqual(mineA.order.floor, 330, 'a user does get their own sealed order back');
  assert.strictEqual(mineA.bidders, 1);

  let me;
  for (let i = 0; i < 100; i++) { me = log('B', await B.call('/api/me')).json; if (me.game) break; await new Promise(r => setTimeout(r, 100)); }
  assert.ok(me.game, 'the referee matched the two orders');
  let gB, gA;
  for (let i = 0; i < 200; i++) { gB = log('B', await B.call('/api/game?id=' + me.game)).json; gA = log('A', await A.call('/api/game?id=' + me.game)).json; if (gB.done && gA.done) break; await new Promise(r => setTimeout(r, 100)); }
  assert.ok(gB.done);
  assert.deepStrictEqual([gA.role, gB.role, gA.me, gB.me], ['sell', 'buy', 'gu', 'tie']);
  assert.deepStrictEqual(gB.counterparts.map(c => c.handle), ['alice']);
  assert.deepStrictEqual(gB.rules.terms.map(t => [t.label, t.value]), [['Money back if cancelled', 'yes'], ['No more slices', 'no']]);
  assert.strictEqual((await (await fetch(base + '/api/game?id=' + me.game)).json()).error, 'log in first');

  // each user's contract record: only their own, with their own limit and never the other side's
  let rA, rB;
  for (let i = 0; i < 50; i++) { rA = log('A', await A.call('/api/records')).json; rB = log('B', await B.call('/api/records')).json; if (rA.records.length && rB.records.length) break; await new Promise(r => setTimeout(r, 100)); }
  assert.deepStrictEqual([rA.records.length, rB.records.length], [1, 1]);
  const [ra, rb] = [rA.records[0], rB.records[0]];
  assert.deepStrictEqual([ra.role, rb.role, ra.game, rb.game], ['sell', 'buy', me.game, me.game]);
  assert.deepStrictEqual([ra.counterparts.map(c => c.handle), rb.counterparts.map(c => c.handle)], [['bob'], ['alice']]);
  assert.deepStrictEqual([ra.yourLimit, rb.yourLimit], [330, 470], 'each sees only their own limit');
  assert.deepStrictEqual(rb.clauses, [{ label: 'Money back if cancelled', value: 'yes' }, { label: 'No more slices', value: 'no' }]);
  assert.strictEqual(rb.item.name, 'Signed guitar');
  for (const n of [330, 520]) assert.ok(!JSON.stringify(rB).includes(String(n)) || rB.records[0].fairPrice === n || rB.records[0].price === n, `alice's ${n} not in bob's records`);
  assert.ok(!JSON.stringify(rA).includes('470') || ra.price === 470 || ra.fairPrice === 470, "bob's cap not in alice's records");
  assert.strictEqual((await (await fetch(base + '/api/records')).json()).error, 'log in first');

  // every response either user got: no private keys of the other side (own /api/me order excepted, reveal after the game excepted)
  const scrub = (j, own) => { const c = JSON.parse(JSON.stringify(j)); if (own) delete c.order; if (c.done) { delete c.rules?.benchmark; delete c.rules?.spe; delete c.rules?.otherPicks; } return c; };
  for (const [who, list] of Object.entries(seen)) for (const j of list) {
    const k = [...keysOf(scrub(j, true))].filter(x => PRIVATE_KEYS.includes(x));
    assert.deepStrictEqual(k, [], `${who} got private keys ${k} in ${JSON.stringify(j).slice(0, 200)}`);
  }
  // Bob never saw Alice's agent endpoint or her walk-away, dream or picks before the reveal
  const bobBefore = JSON.stringify(seen.B.filter(j => !j.done).map(j => scrub(j)));
  for (const secret of ['secret-agent', '"yes","any"']) // the own agent's display name is public (it shows in the move log); its URL is not
    assert.ok(!bobBefore.includes(secret), secret);
  for (const n of [330, 520]) assert.ok(!new RegExp(`"(goal|floor|cap|value)":${n}\\b`).test(bobBefore), String(n));
  for (const j of seen.B) for (const ev of (j.rounds || []).flat()) if (ev.who === 'gu') assert.ok(!('guard' in ev) && !('asked' in ev), 'no guardrail details of the other side');
  // after the game both see the verdict data
  assert.ok(gB.rules.benchmark && gA.rules.benchmark && gB.result);
});

test('sealed prices are clamped into the mechanism menu’s domain and clauses stop at 2', () => {
  const { space } = require('../src/space.js');
  const S = space({ window: 1e9 }), a = S.login('a', 'gu'), b = S.login('b', 'tie');
  const l = S.sell(a, { loot: { key: 'cam' }, clauses: [{ label: 'x' }, { label: 'y' }, { label: 'z' }], floor: 1234, goal: 3, picks: [] });
  assert.deepStrictEqual([l.sealed.floor, l.sealed.goal, l.clauses.length], [1000, 1000, 2]);
  S.bid(b, { listing: l.id, goal: 999, cap: 444 });
  assert.deepStrictEqual(l.bids.get(b.id).cap, 440);
  assert.deepStrictEqual(l.bids.get(b.id).goal, 440);
  S.cancel(a);
});

test('a deal waits for both parties; only a side the deal is off the fair price against may overturn, and the orders go back to the referee', () => {
  const { space } = require('../src/space.js');
  const S = space({ window: 1e9 }), a = S.login('a', 'gu'), b = S.login('b', 'tie'), games = [];
  S.onMatch = g => games.push(g);
  const l = S.sell(a, { loot: { key: 'cam' }, clauses: [], floor: 100, goal: 200, picks: [] });
  S.bid(b, { listing: l.id, goal: 200, cap: 300 });
  const g = S.go(a), B = g.rules.benchmark, zone = B.cap - B.floor;
  g.result = { deal: true, price: Math.round(B.mid - zone * 0.3), winner: 'tie' }; S.awaitConfirm(g); S.finish(g);
  assert.deepStrictEqual([S.viewGame(a, g.id).confirm.level, S.viewGame(b, g.id).confirm.level], ['report', 'better']);
  assert.throws(() => S.overturn(b, g.id), /fair price/);
  S.confirm(b, g.id);
  assert.strictEqual(g.confirm.status, 'waiting', 'one confirm is not enough');
  S.overturn(a, g.id);
  assert.strictEqual(g.confirm.status, 'overturned');
  assert.strictEqual(S.viewGame(b, g.id).confirm.by, 'other');
  assert.throws(() => S.confirm(b, g.id), /decided/);
  S.record(g);
  const [ra, rb] = [S.viewRecords(a).records[0], S.viewRecords(b).records[0]];
  assert.deepStrictEqual([ra.status, ra.by, rb.status, rb.by], ['overturned', 'you', 'overturned', 'other']);
  assert.deepStrictEqual([ra.verdict.level, rb.verdict.level, ra.yourLimit, rb.yourLimit], ['report', 'better', 100, 300]);
  assert.strictEqual(games.length, 2, 'the same sealed orders are matched again');
  assert.strictEqual(S.viewMe(b).game, games[1].id);
  const g2 = games[1];
  g2.result = { deal: true, price: B.mid, winner: 'tie' }; S.awaitConfirm(g2);
  assert.throws(() => S.overturn(a, g2.id), /fair price/, 'on the fair price: no overturn');
  S.confirm(a, g2.id); S.confirm(b, g2.id);
  assert.strictEqual(g2.confirm.status, 'confirmed');
});

test('demo matching filters nobody: a low cap, a clashing clause and the same champ all still negotiate', () => {
  const { space } = require('../src/space.js');
  const S = space({ window: 1e9 }), a = S.login('a', 'gu'), b = S.login('b', 'gu'), c = S.login('c', 'tie');
  const l = S.sell(a, { loot: { key: 'cam' }, clauses: [{ label: 'x' }], floor: 500, goal: 600, picks: ['yes'] });
  S.bid(b, { listing: l.id, goal: 100, cap: 200, picks: ['no'] });
  S.bid(c, { listing: l.id, goal: 300, cap: 400, picks: ['no'] });
  const g = S.go(a);
  assert.deepStrictEqual(g.buyers, [b.id, c.id]);
  assert.ok(g.rules.protocol, 'a protocol even with no overlap');
  assert.strictEqual(g.rules.terms[0].value, 'yes', 'the seller’s pick stands');
  assert.strictEqual(S.viewGame(a, g.id).me, 'gu');
  const [mb, mc] = [S.viewGame(b, g.id).me, S.viewGame(c, g.id).me];
  assert.ok(mb !== 'gu' && mc !== 'gu' && mb !== mc, 'clashing champs get stand-ins');
  S.finish(g);
});
