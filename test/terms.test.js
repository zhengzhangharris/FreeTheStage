const test = require('node:test');
const assert = require('node:assert');
const { canonical, sha256, opening, settled } = require('../src/terms.js');

const brief = { loot: { name: 'Signed guitar', desc: 'after the show', details: 'a scratch', img: '/uploads/' + 'ab'.repeat(32) + '.jpg' } };
const rules = { terms: [{ label: 'Shipping included', value: 'yes', by: 'seller', seller: 'yes', buyer: 'any' }], firstMover: 'seller', mode: 'alternating', rounds: 6, objective: 'fair', minPrice: 200, maxPrice: 400, lims: { tie: 999 } };

test('canonical JSON sorts keys, so the hash does not depend on key order', () => {
  assert.strictEqual(canonical({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}');
  assert.strictEqual(sha256(canonical({ a: 1, b: 2 })), sha256(canonical({ b: 2, a: 1 })));
  assert.match(sha256('x'), /^0x[0-9a-f]{64}$/);
});

test('the opening terms hold the item and the fixed clauses, never prices or picks', () => {
  const o = opening(brief, rules);
  assert.deepStrictEqual(o, { v: 7, item: { name: 'Signed guitar', desc: 'after the show', details: 'a scratch', image: 'ab'.repeat(32) }, clauses: [{ label: 'Shipping included', value: 'yes', by: 'seller' }] });
  assert.strictEqual(opening({ loot: { name: 'Camera', img: 'data:image/jpeg;base64,xx' } }, {}).item.image, null);
});

test('the final terms embed the opening hash, the price and the parties, but no private ranges', () => {
  const o = opening(brief, rules), f = settled(o, { contract: '0xC', id: '3', deal: true, price: 310, units: 31, seller: 'gu', buyer: 'tie', rules, grades: { seller: 'A', buyer: 'B' } });
  assert.strictEqual(f.termsHash, sha256(canonical(o)));
  assert.deepStrictEqual(f.price, { dollars: 310, units: 31, hbar: 0.31 });
  assert.match(f.seller, /^uaid:did:/);
  assert.ok(!canonical(f).includes('999') && !('lims' in f.rules));
});
