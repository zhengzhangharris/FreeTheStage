// PLACEHOLDER solver. Mark replaces this with the real mechanism-design / SPE solver.
// Loaded as a classic script in the browser (works on file://) and via require() in node.
(function (root) {
  const DELTA = 0.9; // fixed discount factor for the alternating-offers split
  const ROUNDS = 5;

  function solve({ seller, buyer }) {
    const lo = seller.floor, hi = buyer.cap, width = hi - lo;
    const span = [seller.floor, seller.value, buyer.value, buyer.cap];
    const pad = (Math.max(...span) - Math.min(...span)) * 0.25 || 10;
    const rules = {
      rounds: ROUNDS,
      order: ['buyer', 'seller'],
      minPrice: Math.max(0, Math.floor(Math.min(...span) - pad)),
      maxPrice: Math.ceil(Math.max(...span) + pad),
      step: Math.max(1, Math.round(Math.abs(width || pad) / 8)),
    };
    if (width < 0) return { rules, benchmark: null };
    // Rubinstein: the first proposer (buyer) keeps 1/(1+δ) of the surplus
    const mid = hi - width / (1 + DELTA), band = width * 0.1;
    return { rules, benchmark: { low: Math.max(lo, mid - band), high: Math.min(hi, mid + band), mid } };
  }

  const api = { solve };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Solver = api;
})(this);
