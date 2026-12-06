// PLACEHOLDER solver (the referee's algorithm). Mark replaces this with the real mechanism-design / SPE solver.
// The referee takes both sides' private quotes and an objective, tries every candidate protocol, computes each one's
// complete-information subgame-perfect equilibrium (SPE) by backward induction, and picks the protocol that best meets
// the objective. spePrice() is integer math, identical to Mechanism.spePrice() on-chain (same test vectors).
// Loaded as a classic script in the browser (works on file://) and via require() in node.
(function (root) {
  const DELTA_BPS = 9000; // per-round discount δ = 0.9
  const ROUND_OPTIONS = [3, 4, 5, 6];
  // The input domain the mechanism menu covers (and spe/qtable.json enumerates): every price is a whole multiple of $10
  // from $10 to $1,000, so a seller floor and a buyer cap are each one of 100 ticks and any floor <= cap pair is a state
  // (largest deal zone $990). At most 2 clauses, each picked yes / no / don't care. Inputs outside are clamped to it.
  const DOMAIN = { min: 10, max: 1000, step: 10, clauses: 2 };
  const clampPrice = v => Math.min(DOMAIN.max, Math.max(DOMAIN.min, Math.round((Number(v) || 0) / DOMAIN.step) * DOMAIN.step));

  // SPE price on the deal zone [floor, cap]. Alternating: the round-t proposer keeps all but what the responder would get
  // as next round's proposer, discounted (x_T = 1, x_t = 1 - δ·x_{t+1}). One-sided: the responder can never counter, so
  // the proposer keeps everything. Shares are in basis points; every division rounds down.
  function spePrice(floor, cap, sellerFirst, alternating, rounds, deltaBps = DELTA_BPS) {
    if (cap < floor || rounds < 1) return null;
    let x = 10000;
    if (alternating) for (let t = rounds - 1; t >= 1; t--) x = 10000 - Math.floor((x * deltaBps) / 10000);
    const take = Math.floor(((cap - floor) * x) / 10000);
    return sellerFirst ? floor + take : cap - take;
  }

  function candidates(floor, cap, deltaBps = DELTA_BPS) {
    const out = [];
    for (const firstMover of ['seller', 'buyer'])
      for (const mode of ['alternating', 'oneSided'])
        for (const rounds of ROUND_OPTIONS) {
          const price = spePrice(floor, cap, firstMover === 'seller', mode === 'alternating', rounds, deltaBps);
          out.push({ firstMover, mode, rounds, price, sellerSurplus: price - floor, buyerSurplus: cap - price });
        }
    return out;
  }

  // seller: highest SPE price. fair: seller's share of the surplus closest to 50%. Ties: fewer rounds, then list order.
  function choose(cands, objective, width) {
    const score = c => (objective === 'seller' ? -c.price : Math.abs(2 * c.sellerSurplus - width));
    return cands.reduce((best, c) => (score(c) < score(best) || (score(c) === score(best) && c.rounds < best.rounds) ? c : best));
  }

  // table (optional): (floor, cap) -> the same list candidates() returns, e.g. the spe/qtable.json lookup
  // fixed (optional): a protocol {firstMover, mode, rounds} to use as is (no auctioneer invited: the standard rules)
  const STANDARD = { firstMover: 'seller', mode: 'alternating', rounds: 4 };
  function solve({ seller, buyer, objective = 'fair', table, fixed }) {
    const lo = seller.floor, hi = buyer.cap, width = hi - lo;
    const span = [seller.floor, seller.value, buyer.value, buyer.cap];
    const pad = (Math.max(...span) - Math.min(...span)) * 0.25 || 10;
    const range = {
      minPrice: Math.max(0, Math.floor(Math.min(...span) - pad)),
      maxPrice: Math.ceil(Math.max(...span) + pad),
      step: Math.max(1, Math.round(Math.abs(width || pad) / 8)),
    };
    if (width < 0) return { objective, protocol: null, candidates: [], spe: null, benchmark: null, rules: { ...range, rounds: 0, firstMover: null, mode: null } };
    const cands = (table && table(lo, hi)) || candidates(lo, hi), pick = (fixed && cands.find(c => c.firstMover === fixed.firstMover && c.mode === fixed.mode && c.rounds === fixed.rounds)) || choose(cands, objective, width);
    cands.forEach(c => (c.chosen = c === pick));
    const protocol = { firstMover: pick.firstMover, mode: pick.mode, rounds: pick.rounds, deltaBps: DELTA_BPS };
    const band = width * 0.1;
    return {
      objective, protocol, candidates: cands,
      spe: { price: pick.price, sellerSurplus: pick.sellerSurplus, buyerSurplus: pick.buyerSurplus },
      benchmark: { low: Math.max(lo, pick.price - band), high: Math.min(hi, pick.price + band), mid: pick.price, floor: lo, cap: hi },
      rules: { ...range, rounds: pick.rounds, firstMover: pick.firstMover, mode: pick.mode },
    };
  }

  const describe = p => p ? `${p.firstMover === 'seller' ? 'Seller' : 'Buyer'} opens · ${p.mode === 'alternating' ? 'Alternating offers' : `${p.firstMover === 'seller' ? 'Seller' : 'Buyer'} keeps proposing`} · ${p.rounds} rounds` : 'No deal possible';
  const api = { solve, spePrice, candidates, describe, clampPrice, STANDARD, DELTA_BPS, ROUND_OPTIONS, DOMAIN };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Solver = api;
})(this);
