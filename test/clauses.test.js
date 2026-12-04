const test = require('node:test');
const assert = require('node:assert');
const { resolve, match } = require('../src/clauses.js');

const C = [{ label: 'Shipping included', def: 'no' }];
const one = (s, b) => resolve(C, [s], [b]);

test('the resolution table: every pair of picks', () => {
  const table = [
    ['yes', 'yes', 'yes', 'both'], ['no', 'no', 'no', 'both'],
    ['yes', 'any', 'yes', 'seller'], ['no', 'any', 'no', 'seller'],
    ['any', 'yes', 'yes', 'buyer'], ['any', 'no', 'no', 'buyer'],
    ['any', 'any', 'no', 'referee'],
  ];
  for (const [s, b, value, by] of table) {
    const r = one(s, b);
    assert.deepStrictEqual(r.conflicts, [], `${s}/${b}`);
    assert.deepStrictEqual(r.terms[0], { label: 'Shipping included', value, by, seller: s, buyer: b }, `${s}/${b}`);
  }
  for (const [s, b] of [['yes', 'no'], ['no', 'yes']]) assert.deepStrictEqual(one(s, b), { terms: [], conflicts: [{ label: 'Shipping included', seller: s, buyer: b }] });
});

test('don\'t care on both sides takes the clause default', () => {
  assert.strictEqual(resolve([{ label: 'Gift wrap', def: 'yes' }], ['any'], ['any']).terms[0].value, 'yes');
});

test('several clauses: one conflict, the rest still resolve', () => {
  const r = resolve([...C, { label: 'Returns allowed', def: 'no' }, { label: 'Signed', def: 'no' }], ['yes', 'no', 'any'], ['any', 'yes', 'any']);
  assert.deepStrictEqual(r.terms.map(t => [t.label, t.value]), [['Shipping included', 'yes'], ['Signed', 'no']]);
  assert.deepStrictEqual(r.conflicts.map(c => c.label), ['Returns allowed']);
});

test('arena match: clashing agents leave, the majority stands where the user does not care', () => {
  const clauses = [...C, { label: 'Returns allowed', def: 'no' }];
  const m = match(clauses, ['yes', 'any'], { a: ['no', 'any'], b: ['any', 'yes'], c: ['yes', 'yes'], d: ['any', 'no'] });
  assert.deepStrictEqual(m.left, { a: 'Shipping included', d: 'Returns allowed' });
  assert.deepStrictEqual(m.kept, ['b', 'c']);
  assert.deepStrictEqual(m.picks, ['any', 'yes']);
  assert.deepStrictEqual(resolve(clauses, ['yes', 'any'], m.picks).terms.map(t => t.value), ['yes', 'yes']);
  // a tie goes to the default; nobody caring leaves the clause to the referee
  assert.deepStrictEqual(match(C, ['any'], { a: ['yes'], b: ['no'] }), { picks: ['no'], kept: ['b'], left: { a: 'Shipping included' } });
  assert.deepStrictEqual(match(C, ['any'], { a: ['any'] }).picks, ['any']);
  // the user cares and every agent that stays agrees: both agreed
  assert.deepStrictEqual(resolve(C, ['yes'], match(C, ['yes'], { a: ['yes'], b: ['no'] }).picks).terms[0].by, 'both');
});
