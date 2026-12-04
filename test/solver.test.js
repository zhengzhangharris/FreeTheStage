const test = require('node:test');
const assert = require('node:assert');
const { solve, spePrice, candidates } = require('../src/solver.js');

// shared with contracts/test/Mechanism.t.sol: [floor, cap, sellerFirst, alternating, rounds, deltaBps, price]
const VECTORS = [
  [100, 200, true, true, 3, 9000, 191],
  [100, 200, false, true, 3, 9000, 109],
  [100, 200, true, true, 6, 9000, 124],
  [100, 200, false, true, 4, 9000, 182],
  [100, 200, true, false, 5, 9000, 200],
  [100, 200, false, false, 3, 9000, 100],
  [27, 34, true, true, 6, 9000, 28],
  [250, 250, true, true, 5, 9000, 250],
];
module.exports = { VECTORS };

test('spePrice matches the shared vectors (same integer math as the contract)', () => {
  for (const [f, c, s, a, r, d, p] of VECTORS) assert.strictEqual(spePrice(f, c, s, a, r, d), p, JSON.stringify([f, c, s, a, r]));
});

test('backward induction: last proposer takes all; earlier proposers keep 1 - δ·(next share)', () => {
  assert.strictEqual(spePrice(0, 10000, true, true, 1), 10000);
  assert.strictEqual(spePrice(0, 10000, true, true, 2), 1000);
  assert.strictEqual(spePrice(0, 10000, true, true, 3), 9100);
  assert.strictEqual(spePrice(0, 10000, true, false, 7), 10000, 'one-sided: the proposer keeps everything');
  assert.strictEqual(spePrice(300, 200, true, true, 3), null, 'no deal zone');
});

test('16 candidates, every SPE price inside the deal zone, surpluses add up', () => {
  const cs = candidates(100, 200);
  assert.strictEqual(cs.length, 16);
  for (const c of cs) assert.ok(c.price >= 100 && c.price <= 200 && c.sellerSurplus + c.buyerSurplus === 100);
});

test('objective "seller" picks the highest SPE price, fewest rounds on ties', () => {
  const s = solve({ seller: { value: 120, floor: 100 }, buyer: { value: 180, cap: 200 }, objective: 'seller' });
  assert.deepStrictEqual(s.protocol, { firstMover: 'seller', mode: 'oneSided', rounds: 3, deltaBps: 9000 });
  assert.strictEqual(s.spe.price, 200);
  assert.strictEqual(s.candidates.filter(c => c.chosen).length, 1);
});

test('objective "fair" picks the split closest to 50/50 and differs from "seller"', () => {
  const s = solve({ seller: { value: 120, floor: 100 }, buyer: { value: 180, cap: 200 }, objective: 'fair' });
  assert.deepStrictEqual([s.protocol.mode, s.protocol.rounds], ['alternating', 6]);
  const best = Math.min(...s.candidates.map(c => Math.abs(c.sellerSurplus - c.buyerSurplus)));
  assert.strictEqual(Math.abs(s.spe.sellerSurplus - s.spe.buyerSurplus), best);
  assert.ok(s.benchmark.low <= s.spe.price && s.spe.price <= s.benchmark.high);
  assert.ok(s.rules.minPrice <= 100 && s.rules.maxPrice >= 200 && s.rules.rounds === 6);
});

test('no deal zone: no protocol, the referee declares no deal possible', () => {
  const s = solve({ seller: { value: 300, floor: 250 }, buyer: { value: 180, cap: 200 } });
  assert.deepStrictEqual([s.protocol, s.spe, s.benchmark, s.rules.rounds], [null, null, null, 0]);
});
