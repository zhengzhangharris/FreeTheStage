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
