// Enumerates complete-information SPE outcomes for a 2-clause + price contract under 12 bargaining mechanisms
// and writes the referee's lookup table (qtable.json): state = (sellerValue, buyerValue, picks), action = mechanism.
// Run: node spe/enumerate.js
const fs = require('fs'), path = require('path');

const DELTA = 0.9, VMAX = 100, CLAUSES = [{ label: 'Shipping included', def: 'no' }, { label: 'Returns allowed', def: 'no' }];
const PICKS = ['yes', 'no', 'any'];
const MECHS = [];
for (const first of ['seller', 'buyer']) for (const mode of ['alternating', 'oneSided']) for (const rounds of [1, 2, 3]) MECHS.push({ first, mode, rounds });
const mechId = m => `${m.first[0].toUpperCase()}-${m.mode === 'alternating' ? 'alt' : 'one'}-${m.rounds}`;

// Backward induction on the surplus share. In the last round the proposer offers the responder nothing (they accept,
// since rejecting also gives nothing). One round earlier the responder would be next round's proposer worth `next`,
// so they accept δ·next today and the proposer keeps 1 - δ·next. One-sided: the responder never proposes, so 1.
function proposerShare(mode, rounds) {
  let share = 1;
  if (mode === 'alternating') for (let t = rounds - 1; t >= 1; t--) share = 1 - DELTA * share;
  return share;
}

// Clauses are hard constraints (same rule as src/clauses.js): a yes/no clash kills the deal; otherwise the stated pick
// wins, and any/any falls back to the default. No pick changes anyone's payoff, so the price game is unaffected.
function terms(seller, buyer) {
  const out = [];
  for (let i = 0; i < CLAUSES.length; i++) {
    const s = seller[i], b = buyer[i];
    if (s !== 'any' && b !== 'any' && s !== b) return null;
    out.push(s !== 'any' ? s : b !== 'any' ? b : CLAUSES[i].def);
  }
  return out;
}

function spe(sv, bv, sellerPicks, buyerPicks, m) {
  const t = terms(sellerPicks, buyerPicks);
  if (!t || bv < sv) return { deal: false, terms: t, price: null, seller: 0, buyer: 0 };
  const take = (bv - sv) * proposerShare(m.mode, m.rounds);
  const price = +(m.first === 'seller' ? sv + take : bv - take).toFixed(4);
  return { deal: true, terms: t, price, seller: +(price - sv).toFixed(4), buyer: +(bv - price).toFixed(4) };
}

const pickPairs = PICKS.flatMap(a => PICKS.map(b => [a, b]));
const shares = MECHS.map(m => +proposerShare(m.mode, m.rounds).toFixed(4));

function run() {
  const prices = MECHS.map(() => new Array(VMAX * VMAX).fill(null));
  const clauseTable = {};
  const stats = MECHS.map(() => ({ deals: 0, seller: 0, buyer: 0 }));
  let cases = 0;
  for (const sp of pickPairs) for (const bp of pickPairs) clauseTable[`${sp}|${bp}`] = terms(sp, bp);
  for (let sv = 1; sv <= VMAX; sv++) for (let bv = 1; bv <= VMAX; bv++) for (const sp of pickPairs) for (const bp of pickPairs)
    MECHS.forEach((m, k) => {
      const r = spe(sv, bv, sp, bp, m);
      cases++;
      if (!r.deal) return;
      prices[k][(sv - 1) * VMAX + bv - 1] = r.price;
      stats[k].deals++; stats[k].seller += r.seller; stats[k].buyer += r.buyer;
    });
  return { prices, clauseTable, stats, cases };
}

// Referee lookup: SPE outcome of every mechanism for one state.
function lookup(q, sv, bv, sellerPicks, buyerPicks) {
  const t = q.clauses[`${sellerPicks}|${buyerPicks}`];
  return q.mechanisms.map((id, k) => {
    const price = t ? q.price[k][(sv - 1) * q.vmax + bv - 1] : null;
    return price === null ? { id, deal: false, price: null, seller: 0, buyer: 0, terms: t }
      : { id, deal: true, price, seller: +(price - sv).toFixed(4), buyer: +(bv - price).toFixed(4), terms: t };
  });
}

if (require.main === module) {
  const { prices, clauseTable, stats, cases } = run();
  const q = { delta: DELTA, vmax: VMAX, clauses: clauseTable, clauseLabels: CLAUSES.map(c => c.label), mechanisms: MECHS.map(mechId), proposerShare: shares, price: prices };
  const out = path.join(__dirname, 'qtable.json');
  fs.writeFileSync(out, JSON.stringify(q));
  console.log(`cases enumerated: ${cases.toLocaleString()}  ->  ${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
  const compatible = Object.values(clauseTable).filter(Boolean).length;
  console.log(`clause pick combos: ${Object.keys(clauseTable).length}, compatible: ${compatible}`);
  console.log('\nmechanism    proposer share   deals      avg seller surplus  avg buyer surplus');
  MECHS.forEach((m, k) => console.log(`${mechId(m).padEnd(12)} ${String(shares[k]).padEnd(16)} ${String(stats[k].deals).padEnd(10)} ${(stats[k].seller / stats[k].deals).toFixed(2).padEnd(19)} ${(stats[k].buyer / stats[k].deals).toFixed(2)}`));
  console.log('\nexample: seller value 20, buyer value 80, seller [yes,any], buyer [any,no]');
  for (const r of lookup(q, 20, 80, ['yes', 'any'], ['any', 'no'])) console.log(`  ${r.id.padEnd(10)} price ${r.price}  seller +${r.seller}  buyer +${r.buyer}  terms ${r.terms}`);
}

module.exports = { MECHS, proposerShare, terms, spe, lookup, run, mechId };
