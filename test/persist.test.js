const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { space } = require('../src/space.js');
const slice = { kind: 'performance', share: 20, runs: '4 shows', est: 3000 };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'arena-state-'));
const stop = S => { for (const l of S.listings.values()) clearTimeout(l.timer); };
const boot = dir => space({ dir, window: 1e9 });
const user = (S, handle) => [...S.users.values()].find(u => u.handle === handle);

test('listings, sealed briefs and bids survive a restart', () => {
  const dir = tmp(), S = boot(dir), a = S.login('mark', 'nuo'), b = S.login('bill', 'gu');
  const l = S.sell(a, { loot: { name: 'Midnight Loft Sessions', slice }, floor: 400, goal: 560, picks: ['no', 'yes'], ref: false });
  S.sell(b, { loot: { name: 'Blue Room', slice }, floor: 300, goal: 500 });
  S.cancel(b);
  S.bid(b, { listing: l.id, goal: 420, cap: 540, picks: ['yes', 'no'] });
  S.flush(); stop(S);
  const R = boot(dir), a2 = user(R, 'mark'), b2 = user(R, 'bill'), l2 = R.listings.get(l.id);
  assert.deepStrictEqual([R.listings.size, l2.loot.name, l2.sealed, [...l2.bids.keys()], l2.bids.get(b2.id).cap], [1, 'Midnight Loft Sessions', l.sealed, [b.id], 540]);
  assert.ok(l2.timer, 'a listing with a bid is matched again');
  assert.deepStrictEqual([R.viewMe(a2).order.floor, R.viewMe(b2).order.cap, R.viewMe(a2).bidders], [400, 540, 1]);
  assert.notStrictEqual(R.sell(user(R, 'bill') && R.login('zoe', 'tie'), { loot: { name: 'New', slice }, floor: 100, goal: 200 }).id, l.id, 'ids keep counting');
  stop(R);
});

test('a bargain cut short by a restart is void: the slice is back on sale with both briefs and is matched again', () => {
  const dir = tmp(), S = boot(dir), a = S.login('mark', 'nuo'), b = S.login('bill', 'gu');
  const l = S.sell(a, { loot: { name: 'Midnight Loft Sessions', slice }, floor: 400, goal: 560 });
  S.bid(b, { listing: l.id, goal: 420, cap: 540 });
  const g = S.go(a); g.rounds.push([{ who: g.me, type: 'offer', price: 560 }]);
  S.touch(); S.flush(); stop(S);
  const R = boot(dir), [g2] = R.restored, l2 = R.listings.get(l.id), a2 = user(R, 'mark'), b2 = user(R, 'bill');
  assert.deepStrictEqual([R.restored.length, g2.id, g2.done, g2.rounds.length, l2.status], [1, g.id, false, 1, 'playing']);
  R.restart(g2, { deal: false, price: null, winner: null, grades: { seller: 'C', buyer: 'C' } });
  assert.deepStrictEqual([g2.done, l2.status, l2.game, [...l2.bids.keys()], !!l2.timer], [true, 'open', null, [b.id], true]);
  assert.match(R.viewMe(b2).note, /restarted/);
  assert.deepStrictEqual([R.viewMe(a2).status, R.viewMe(b2).order.cap], ['waiting', 540]);
  const g3 = R.go(a2);
  assert.deepStrictEqual([g3.buyers, g3.brief.floor, g3.id !== g.id], [[b.id], 400, true]);
  stop(R);
});

test('a deal waiting for its confirms survives a restart and can still be confirmed; a settled game is dropped', () => {
  const dir = tmp(), S = boot(dir), a = S.login('mark', 'nuo'), b = S.login('bill', 'gu');
  const l = S.sell(a, { loot: { name: 'Midnight Loft Sessions', slice }, floor: 400, goal: 560 });
  S.bid(b, { listing: l.id, goal: 420, cap: 540 });
  const g = S.go(a);
  g.result = { deal: true, price: 480, winner: S.viewGame(b, g.id).me, grades: { seller: 'B', buyer: 'B' } };
  S.awaitConfirm(g); g.confirm.due = 123; S.finish(g); S.confirm(a, g.id);
  S.flush(); stop(S);
  const R = boot(dir), [g2] = R.restored, a2 = user(R, 'mark'), b2 = user(R, 'bill');
  assert.deepStrictEqual([g2.done, g2.confirm.status, g2.confirm.got, g2.confirm.due, R.viewMe(b2).game, R.viewMe(a2).game], [true, 'waiting', [a.id], 123, g.id, g.id]);
  assert.strictEqual(R.confirm(b2, g.id).confirm.status, 'confirmed');
  g2.closed = true; R.touch(); R.flush(); stop(R);
  assert.strictEqual(boot(dir).restored.length, 0);
});

test('the on-chain progress of a game goes to disk as plain JSON and comes back ready to settle', () => {
  const k = '0x' + '11'.repeat(32), old = { ...process.env };
  Object.assign(process.env, { HEDERA_PRIVATE_KEY: k, AGENT_TIE_PRIVATE_KEY: k });
  const { chain } = require('../src/onchain.js'), c = chain();
  Object.assign(process.env, old); for (const x of ['HEDERA_PRIVATE_KEY', 'AGENT_TIE_PRIVATE_KEY']) if (!(x in old)) delete process.env[x];
  c.runs.set('0xab', { key: '0xab', id: 42n, me: 'nuo', rivals: ['gu'], sells: true, escrow: { gu: 48 }, txs: [{ label: 'open', url: 'u' }], errors: [], revealed: true, queue: Promise.resolve(), finishing: Promise.resolve() });
  const s = JSON.parse(JSON.stringify(c.snap('0xab')));
  assert.deepStrictEqual([s.id, s.escrow, 'queue' in s, 'finishing' in s, c.snap('none')], ['42', { gu: 48 }, false, false, null]);
  c.runs.clear();
  const run = c.restore(s);
  assert.deepStrictEqual([run.id, run.txs.length, c.runs.get('0xab') === run, typeof run.queue.then, typeof run.finishing.then], [42n, 1, true, 'function', 'function']);
});
