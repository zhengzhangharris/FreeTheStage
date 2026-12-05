// Enumerates the complete-information SPE outcome of every protocol the live referee can pick (src/solver.js: seller or
// buyer opens × alternating or one-sided × 3–6 rounds = 16, δ = 0.9 in basis points, integer math identical to the
// contract's spePrice()) over the whole input domain (Solver.DOMAIN: floor and cap $10–$1,000 in $10 steps, 2 clauses
// each yes / no / don't care), and writes the referee's lookup table spe/qtable.json. The server's referee reads its
// candidates from this table, so table and solver must agree exactly (spe/enumerate.test.js checks every state).
// Run: node spe/enumerate.js
const fs = require('fs'), path = require('path');
const Solver = require('../src/solver.js');
const Clauses = require('../src/clauses.js');

const { min, max, step, clauses: NCLAUSES } = Solver.DOMAIN;
const N = (max - min) / step + 1; // price ticks
const tick = v => (v - min) / step;
const PROTOCOLS = Solver.candidates(min, min).map(({ firstMover, mode, rounds }) => ({ firstMover, mode, rounds }));
const protoId = p => `${p.firstMover[0].toUpperCase()}-${p.mode === 'alternating' ? 'alt' : 'one'}-${p.rounds}`;
// floor <= cap states only, row by row: floor tick i holds caps i..N-1
const index = (i, j) => i * N - (i * (i - 1)) / 2 + (j - i);
const inDomain = v => Number.isInteger(v) && v >= min && v <= max && (v - min) % step === 0;

// Clauses are hard constraints, resolved exactly as src/clauses.js does: a yes/no clash kills the deal; otherwise the
// stated pick wins and don't care / don't care takes the default (no). No pick changes a payoff, so prices don't depend on them.
const DEFS = Clauses.DEFAULTS.slice(0, NCLAUSES);
const pickSets = (n => { let out = [[]]; for (let k = 0; k < n; k++) out = out.flatMap(p => Clauses.PICKS.map(x => [...p, x])); return out; })(NCLAUSES);
function terms(sellerPicks, buyerPicks) {
  const r = Clauses.resolve(DEFS, sellerPicks, buyerPicks);
  return r.conflicts.length ? null : r.terms.map(t => t.value);
}

function run() {
  const price = PROTOCOLS.map(() => new Array(index(N - 1, N - 1) + 1));
  for (let i = 0; i < N; i++) for (let j = i; j < N; j++) {
    const floor = min + i * step, cap = min + j * step;
    Solver.candidates(floor, cap).forEach((c, k) => (price[k][index(i, j)] = c.price));
  }
  const clauses = {};
  for (const sp of pickSets) for (const bp of pickSets) clauses[`${sp}|${bp}`] = terms(sp, bp);
  return { deltaBps: Solver.DELTA_BPS, domain: Solver.DOMAIN, protocols: PROTOCOLS.map(protoId), clauseLabels: DEFS.map(c => c.label), clauses, price };
}

// The referee's drop-in for Solver.candidates(floor, cap): null outside the domain (the solver then computes directly).
function candidates(q, floor, cap) {
  if (!inDomain(floor) || !inDomain(cap) || cap < floor) return null;
  const at = index(tick(floor), tick(cap));
  return PROTOCOLS.map((p, k) => { const pr = q.price[k][at]; return { ...p, price: pr, sellerSurplus: pr - floor, buyerSurplus: cap - pr }; });
}
// The whole SPE outcome of one state: the fixed clauses (null = clash, no deal) and every protocol's price.
function lookup(q, floor, cap, sellerPicks, buyerPicks) {
  const t = q.clauses[`${sellerPicks}|${buyerPicks}`];
  if (t === undefined) return null;
  const c = candidates(q, floor, cap);
  return { terms: t, deal: !!(t && c), candidates: t ? c : null };
}

const file = path.join(__dirname, 'qtable.json');
let cached;
const load = () => (cached ??= JSON.parse(fs.readFileSync(file, 'utf8')));
const table = () => { const q = load(); return (floor, cap) => candidates(q, floor, cap); };

if (require.main === module) {
  const q = run();
  fs.writeFileSync(file, JSON.stringify(q));
  const states = index(N - 1, N - 1) + 1;
  console.log(`domain: floor/cap $${min}–$${max} step $${step} (${N} ticks), ${states.toLocaleString()} floor<=cap states, ${NCLAUSES} clauses (${pickSets.length ** 2} pick pairs)`);
  console.log(`protocols: ${q.protocols.join(' ')}`);
  console.log(`cases: ${(states * pickSets.length ** 2 * PROTOCOLS.length).toLocaleString()}  ->  ${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
  const r = lookup(q, 200, 800, ['yes', 'any'], ['any', 'no']);
  console.log(`\nexample: floor $200, cap $800, seller [yes,any], buyer [any,no] -> terms ${r.terms}`);
  for (const c of r.candidates) console.log(`  ${protoId(c).padEnd(8)} price $${c.price}  seller +${c.sellerSurplus}  buyer +${c.buyerSurplus}`);
}

module.exports = { PROTOCOLS, protoId, terms, run, candidates, lookup, table, index, N };
