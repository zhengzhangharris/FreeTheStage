const test = require('node:test');
const assert = require('node:assert');
const { MECHS, proposerShare, terms, spe, lookup, run, mechId } = require('./enumerate.js');

test('proposer shares: 1 round or one-sided keeps all; alternating 2 → 0.1, 3 → 0.91', () => {
  assert.strictEqual(proposerShare('oneSided', 3), 1);
  assert.strictEqual(proposerShare('alternating', 1), 1);
  assert.ok(Math.abs(proposerShare('alternating', 2) - 0.1) < 1e-9);
  assert.ok(Math.abs(proposerShare('alternating', 3) - 0.91) < 1e-9);
});

test('clauses: clash kills the deal, any/any takes the default', () => {
  assert.strictEqual(terms(['yes', 'any'], ['no', 'any']), null);
  assert.deepStrictEqual(terms(['yes', 'any'], ['any', 'any']), ['yes', 'no']);
});

test('spe matches src/solver.js on integer-exact cases and surpluses add up', () => {
  const { spePrice } = require('../src/solver.js');
  for (const m of MECHS) {
    const r = spe(0, 100, ['any', 'any'], ['any', 'any'], m);
    assert.strictEqual(r.price, spePrice(0, 100, m.first === 'seller', m.mode === 'alternating', m.rounds), mechId(m));
    assert.strictEqual(r.seller + r.buyer, 100);
  }
  assert.strictEqual(spe(60, 40, ['any', 'any'], ['any', 'any'], MECHS[0]).deal, false);
});

test('qtable lookup agrees with direct spe', () => {
  const { prices, clauseTable } = run();
  const q = { vmax: 100, clauses: clauseTable, mechanisms: MECHS.map(mechId), price: prices };
  const rows = lookup(q, 20, 80, ['yes', 'any'], ['any', 'no']);
  MECHS.forEach((m, k) => assert.strictEqual(rows[k].price, spe(20, 80, ['yes', 'any'], ['any', 'no'], m).price));
});
