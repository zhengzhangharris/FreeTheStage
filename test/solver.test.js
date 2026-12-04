const test = require('node:test');
const assert = require('node:assert');
const { solve } = require('../src/solver.js');

test('benchmark band sits inside the deal zone', () => {
  const { rules, benchmark } = solve({ seller: { value: 120, floor: 100 }, buyer: { value: 180, cap: 200 } });
  assert.ok(benchmark.low >= 100 && benchmark.high <= 200);
  assert.ok(benchmark.low <= benchmark.mid && benchmark.mid <= benchmark.high);
  assert.ok(benchmark.mid < 150, 'first proposer (buyer) gets the bigger share');
  assert.ok(rules.minPrice <= 100 && rules.maxPrice >= 200 && rules.step > 0 && rules.rounds > 0);
});

test('no deal zone means no benchmark', () => {
  const { rules, benchmark } = solve({ seller: { value: 300, floor: 250 }, buyer: { value: 180, cap: 200 } });
  assert.strictEqual(benchmark, null);
  assert.ok(rules.step > 0);
});
