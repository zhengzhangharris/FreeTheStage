const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Solver = require('../src/solver.js');
const { PROTOCOLS, terms, run, candidates, lookup, table, N } = require('./enumerate.js');

test('the table covers exactly the referee’s 16 protocols', () => {
  assert.strictEqual(PROTOCOLS.length, 16);
  assert.deepStrictEqual(PROTOCOLS.map(p => p.rounds).sort(), [3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6]);
});

test('clauses: clash kills the deal, any/any takes the default', () => {
  assert.strictEqual(terms(['yes', 'any'], ['no', 'any']), null);
  assert.deepStrictEqual(terms(['yes', 'any'], ['any', 'any']), ['yes', 'no']);
});

test('committed qtable.json is what enumerate.js generates', () => {
  const disk = fs.readFileSync(path.join(__dirname, 'qtable.json'), 'utf8');
  assert.strictEqual(disk, JSON.stringify(run()), 'run: node spe/enumerate.js');
});

test('table lookup equals Solver.candidates for every floor <= cap state in the domain', () => {
  const look = table(), { min, step } = Solver.DOMAIN;
  for (let i = 0; i < N; i++) for (let j = i; j < N; j++) {
    const f = min + i * step, c = min + j * step;
    assert.deepStrictEqual(look(f, c), Solver.candidates(f, c), `${f}-${c}`);
  }
});

test('outside the domain the table answers null and solve() falls back to the solver', () => {
  const look = table();
  for (const [f, c] of [[5, 100], [10, 1010], [15, 100], [300, 200]]) assert.strictEqual(look(f, c), null);
  const a = Solver.solve({ seller: { value: 333, floor: 255 }, buyer: { value: 410, cap: 437 }, table: look });
  const b = Solver.solve({ seller: { value: 333, floor: 255 }, buyer: { value: 410, cap: 437 } });
  assert.deepStrictEqual(a, b);
});

test('lookup returns the fixed clauses and no candidates on a clash', () => {
  const q = run();
  assert.deepStrictEqual(lookup(q, 200, 800, ['yes', 'any'], ['no', 'any']), { terms: null, deal: false, candidates: null });
  const r = lookup(q, 200, 800, ['yes', 'any'], ['any', 'no']);
  assert.deepStrictEqual(r.terms, ['yes', 'no']);
  assert.strictEqual(r.candidates.length, 16);
});

test('clampPrice snaps to $10 steps inside $10–$1,000', () => {
  assert.deepStrictEqual([3, 14, 15, 999, 5000, 'x'].map(Solver.clampPrice), [10, 10, 20, 1000, 1000, 10]);
});
