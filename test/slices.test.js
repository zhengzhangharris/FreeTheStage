// Lots are slices of future revenue; a seller may invite the auctioneer (rules to fit the goal, an evaluation, a 10% fee)
// or not (the standard rules, no evaluation, no fee).
const test = require('node:test');
const assert = require('node:assert');
const { space, FEE_RATE } = require('../src/space.js');
const Solver = require('../src/solver.js');

const slice = { kind: 'performance', share: 20, runs: '4 shows', est: 3000 };
function deal(ref, price = 480) {
  const S = space({ window: 1e9 }), a = S.login('ann', 'gu'), b = S.login('bob', 'tie');
  const l = S.sell(a, { loot: { name: 'Neon Nights Tour', slice }, floor: 400, goal: 560, picks: ['no', 'no'], obj: 'seller', ref });
  S.bid(b, { listing: l.id, goal: 420, cap: 540, picks: ['yes', 'no'] });
  const g = S.go(a);
  g.result = { deal: true, price, winner: g.rivals[0] };
  S.awaitConfirm(g); S.finish(g); S.record(g);
  return { S, a, b, l, g, rec: S.viewRecords(a).records[0] };
}

test('a lot is a slice of revenue: share, run, expected sales and the buyer’s expected payout', () => {
  const { l, S, b } = deal(true);
  assert.deepStrictEqual(l.loot.slice, { ...slice, payout: 600 });
  assert.strictEqual(l.loot.desc, '20% of the ticket revenue · 4 shows · expected sales $3,000');
  assert.strictEqual(l.kind, 'performance');
  assert.deepStrictEqual(l.clauses.map(c => c.label), ['Money back if cancelled', 'No more slices']);
  const S2 = space(), u = S2.login('x', 'gu');
  assert.throws(() => S2.sell(u, { loot: { name: 'Big', slice: { ...slice, share: 50, est: 5000 } }, floor: 100, goal: 200 }), /more than \$1,000/);
  assert.strictEqual(S2.viewSpace(u).listings.length, 0);
});

test('no auctioneer: the standard rules, no evaluation, no fee, no overturn', () => {
  const { S, a, g, rec } = deal(false, 410);
  assert.strictEqual(g.rules.referee, false);
  assert.deepStrictEqual([g.rules.firstMover, g.rules.mode, g.rules.rounds], [Solver.STANDARD.firstMover, Solver.STANDARD.mode, Solver.STANDARD.rounds]);
  assert.deepStrictEqual([rec.referee, rec.fee, rec.fairPrice, rec.verdict], [false, 0, null, null]);
  assert.throws(() => S.overturn(a, g.id), /overturned/);
});

test('an invited auctioneer picks the rules for the seller’s goal and takes 10% of the deal', () => {
  const { g, rec, S, a } = deal(true);
  assert.strictEqual(g.rules.referee, true);
  assert.strictEqual(g.rules.mode, 'oneSided', 'best price for the seller: the seller keeps proposing');
  assert.strictEqual(rec.fee, 480 * FEE_RATE);
  assert.ok(rec.fairPrice > 0 && rec.verdict);
  assert.strictEqual(S.viewSpace(a).listings.length, 0, 'the listing is closed');
});

test('sample creators keep slices on sale and bid on a user’s slice', async () => {
  const S = space({ samples: true, window: 1e9 });
  await new Promise(r => setTimeout(r, 20));
  const u = S.login('mark', 'nuo'), sp = S.viewSpace(u);
  assert.strictEqual(sp.listings.length, 4);
  assert.ok(sp.listings.every(l => l.loot.slice && l.seller.bot && l.loot.slice.payout <= 1000));
  assert.deepStrictEqual(sp.listings.map(l => l.ref), [true, false, true, false]);
  for (const l of S.listings.values()) clearTimeout(l.timer);
});

test('a person’s bid beats the sample buyers: they leave the listing and only the two people are matched', () => {
  const S = space({ samples: true, window: 1e9, botWait: 1e9 }), a = S.login('mark', 'nuo'), b = S.login('bill', 'nuo');
  S.setDemo(true);
  const l = S.sell(a, { loot: { name: 'Midnight Loft Sessions', slice }, floor: 400, goal: 560, picks: ['no', 'no'] });
  const bot = [...S.users.values()].find(u => u.bot && ![...S.listings.values()].some(x => x.seller === u.id));
  l.bids.set(bot.id, { goal: 400, cap: 500, picks: ['any', 'any'], ext: null, at: 0 });
  S.bid(b, { listing: l.id, goal: 420, cap: 540, picks: ['yes', 'no'] });
  assert.deepStrictEqual([...l.bids.keys()], [b.id], 'the sample buyer left');
  const g = S.go(a);
  assert.deepStrictEqual(g.buyers, [b.id]);
  const vb = S.viewGame(b, g.id);
  assert.deepStrictEqual([vb.own, vb.me === 'nuo', vb.counterparts.map(c => c.handle)], ['nuo', false, ['mark']], 'same champ: the buyer gets a stand-in and is told its own');
  for (const x of S.listings.values()) clearTimeout(x.timer);
});

test('a Moment user who leaves the name blank gets a tag of their own, not "guest"', () => {
  const S = space(), { user: u } = S.loginMoment('https://moment.example', 'sub-1'), { user: v } = S.loginMoment('https://moment.example', 'sub-2');
  S.profile(u, { handle: '', champ: 'gu' }); S.profile(v, { handle: '  ', champ: 'tie' });
  assert.match(u.handle, /^moment-[0-9a-f]{4}$/);
  assert.notStrictEqual(u.handle, v.handle);
});

test('a no deal puts the slice back on sale: the seller adjusts the same listing, the buyer bids on it again', () => {
  const S = space({ window: 1e9, hold: 1e6 }), a = S.login('mark', 'nuo'), b = S.login('bill', 'gu');
  const l = S.sell(a, { loot: { name: 'Midnight Loft Sessions', slice }, floor: 400, goal: 560, picks: ['no', 'no'] });
  S.bid(b, { listing: l.id, goal: 180, cap: 200, picks: ['yes', 'no'] });
  const g = S.go(a);
  g.result = { deal: false, price: null }; S.finish(g);
  assert.deepStrictEqual([l.status, l.bids.size, l.game, S.viewMe(a).status, S.viewMe(b).order], ['open', 0, null, 'waiting', null]);
  assert.strictEqual(S.viewSpace(b).listings.find(x => x.id === l.id).joined, false, 'the buyer sees it on sale again');
  assert.strictEqual(S.sell(a, { loot: { name: 'Another name', slice }, floor: 300, goal: 420, picks: ['no', 'no'], ref: false }), l, 'the same listing, not a second one');
  assert.deepStrictEqual([l.sealed.floor, l.sealed.goal, l.sealed.ref, l.loot.name], [300, 420, false, 'Another name']);
  S.bid(b, { listing: l.id, goal: 400, cap: 540, picks: ['yes', 'no'] });
  assert.throws(() => S.sell(b, { loot: { name: 'x', slice }, floor: 100, goal: 200 }), /already have an order/);
  S.sell(a, { loot: { name: 'Third name', slice }, floor: 310, goal: 420 });
  assert.deepStrictEqual([l.loot.name, l.sealed.floor], ['Another name', 310], 'with a bid in, only the brief changes');
  const g2 = S.go(a);
  assert.deepStrictEqual([g2.buyers, g2.brief.floor], [[b.id], 310]);
  g2.result = { deal: true, price: 400 }; S.finish(g2);
  assert.strictEqual(l.status, 'closed');
  for (const x of S.listings.values()) clearTimeout(x.timer);
});

test('agents move in $10 steps', () => {
  const { guard } = require('../src/agents.js');
  assert.deepStrictEqual([guard(523, 300, 600), guard(9999, 300, 600)], [{ price: 520, guard: 'ok' }, { price: 600, guard: 'clamped', asked: 9999 }]);
});
