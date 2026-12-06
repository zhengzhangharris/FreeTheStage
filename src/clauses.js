// Negotiable clauses. Each clause has a label and a default; each party picks 'yes', 'no' or 'any' (don't care).
// Clauses are hard constraints, resolved by the referee BEFORE any price talk:
//   same pick, or a pick against 'any'  -> fixed to that pick
//   'any' against 'any'                 -> the referee fixes the clause's default
//   'yes' against 'no'                  -> conflict: no deal possible unless a party changes its pick
(function () {
const DEFAULTS = [{ label: 'Money back if cancelled', def: 'no' }, { label: 'No more slices', def: 'no' }];
// at most 2 clauses: the referee's mechanism menu (src/solver.js DOMAIN, spe/qtable.json) covers 2
const MAX = 2, PICKS = ['yes', 'no', 'any'];
const clash = (a, b) => a !== 'any' && b !== 'any' && a !== b;

function resolve(clauses, sellerPicks = [], buyerPicks = []) {
  const terms = [], conflicts = [];
  clauses.forEach((c, i) => {
    const seller = sellerPicks[i] || 'any', buyer = buyerPicks[i] || 'any', def = c.def || 'no';
    if (clash(seller, buyer)) return conflicts.push({ label: c.label, seller, buyer });
    const value = seller !== 'any' ? seller : buyer !== 'any' ? buyer : def;
    const by = seller === 'any' && buyer === 'any' ? 'referee' : seller === buyer ? 'both' : seller !== 'any' ? 'seller' : 'buyer';
    terms.push({ label: c.label, value, by, seller, buyer });
  });
  return { terms, conflicts };
}

// ARENA: one user against several matched agents. Agents that clash with the user's picks leave the match. Where the user
// does not care, the remaining agents' majority pick stands (a tie goes to the default) and the agents against it leave.
// Returns the other side's combined picks (for resolve) plus who stays and who left over which clause.
function match(clauses, mine, others) {
  const ids = Object.keys(others), left = {};
  clauses.forEach((c, i) => ids.forEach(id => { if (!left[id] && clash(mine[i] || 'any', others[id][i] || 'any')) left[id] = c.label; }));
  const side = clauses.map((c, i) => {
    if ((mine[i] || 'any') !== 'any') return 'any'; // settled below, once we know who stays
    const live = ids.filter(id => !left[id]), n = v => live.filter(id => others[id][i] === v).length, y = n('yes'), no = n('no');
    if (!y && !no) return 'any';
    const v = y > no ? 'yes' : no > y ? 'no' : c.def || 'no';
    live.forEach(id => { if (clash(others[id][i], v)) left[id] = c.label; });
    return v;
  });
  const kept = ids.filter(id => !left[id]);
  // where the user cares and every agent that stays picked the same, both sides agreed
  clauses.forEach((c, i) => { const m = mine[i] || 'any'; if (m !== 'any' && kept.length && kept.every(id => others[id][i] === m)) side[i] = m; });
  return { picks: side, kept, left };
}

const randomPicks = (n, rnd = Math.random) => Array.from({ length: n }, () => ['yes', 'no', 'any', 'any', 'any'][(rnd() * 5) | 0]);
const text = terms => terms.map(t => `${t.label}: ${t.value}`).join('; ');

const api = { DEFAULTS, MAX, PICKS, resolve, match, randomPicks, text };
if (typeof module === 'object' && module.exports) module.exports = api;
else globalThis.Clauses = api;
})();
