const test = require('node:test');
const assert = require('node:assert');
const { grade } = require('../src/judge.js');

const b = { low: 140, high: 160, mid: 150 };

test('inside the band: both A', () => assert.deepStrictEqual(grade(b, { price: 150 }), { seller: 'A', buyer: 'A' }));
test('a little high: buyer B, seller A', () => assert.deepStrictEqual(grade(b, { price: 175 }), { seller: 'A', buyer: 'B' }));
test('far low: seller C, buyer A', () => assert.deepStrictEqual(grade(b, { price: 100 }), { seller: 'C', buyer: 'A' }));
test('missed a possible deal: both C', () => assert.deepStrictEqual(grade(b, { price: null }), { seller: 'C', buyer: 'C' }));
test('no zone and no deal: both A', () => assert.deepStrictEqual(grade(null, { price: null }), { seller: 'A', buyer: 'A' }));
test('only letters come out', () => {
  for (const v of Object.values(grade(b, { price: 152 }))) assert.match(v, /^[ABC]$/);
});

const { estimate, standing } = require('../src/judge.js');
const Solver = require('../src/solver.js');

test('estimate: min to max SPE over every protocol in the table row', () => {
  const Q = require('../spe/enumerate.js'), c = Q.table()(100, 300), ps = c.map(x => x.price);
  assert.strictEqual(c.length, 16);
  assert.deepStrictEqual(estimate(c), { low: Math.min(...ps), high: Math.max(...ps) });
  assert.deepStrictEqual(estimate(c), estimate(Solver.candidates(100, 300)), 'table and solver agree');
});
test('estimate: nothing to estimate without prices', () => {
  assert.strictEqual(estimate([]), null);
  assert.strictEqual(estimate([{ mode: 'alternating', rounds: 3 }]), null); // prices hidden before the reveal
});
test('standing is from each side’s own point of view', () => {
  const e = { low: 120, high: 280 };
  assert.strictEqual(standing(e, 100, 'seller'), 'below');
  assert.strictEqual(standing(e, 100, 'buyer'), 'above');
  assert.strictEqual(standing(e, 300, 'seller'), 'above');
  assert.strictEqual(standing(e, 300, 'buyer'), 'below');
  assert.strictEqual(standing(e, 120, 'seller'), 'inside');
  assert.strictEqual(standing(e, 280, 'buyer'), 'inside');
  assert.strictEqual(standing(e, null, 'buyer'), null);
});
