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

const { deviation, BAND } = require('../src/judge.js');

test('deviation: share of the deal zone from the chosen SPE, signed for each side', () => {
  const B = { mid: 200, floor: 100, cap: 300 }; // zone 200: 10% = $20, 25% = $50
  assert.deepStrictEqual([BAND.normal, BAND.report], [0.10, 0.25]);
  assert.strictEqual(deviation(B, 200, 'seller').level, 'normal');
  assert.strictEqual(deviation(B, 180, 'seller').level, 'normal');
  assert.strictEqual(deviation(B, 170, 'seller').level, 'caution');
  assert.strictEqual(deviation(B, 150, 'seller').level, 'caution');
  assert.strictEqual(deviation(B, 140, 'seller').level, 'report');
  assert.strictEqual(deviation(B, 140, 'buyer').level, 'better', 'a favourable deviation shows no warning');
  assert.strictEqual(deviation(B, 260, 'buyer').level, 'report');
  assert.strictEqual(deviation(B, 260, 'seller').level, 'better');
  assert.ok(Math.abs(deviation(B, 230, 'buyer').d + 0.15) < 1e-9);
  assert.deepStrictEqual([deviation(B, 170, 'seller').overturn, deviation(B, 190, 'seller').overturn, deviation(B, 100, 'buyer').overturn], [true, false, false]);
  assert.strictEqual(deviation(B, null, 'buyer'), null);
  assert.strictEqual(deviation(null, 200, 'buyer'), null);
});
