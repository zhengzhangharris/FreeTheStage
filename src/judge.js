// Grades each side against the solver's hidden benchmark. Only letters leave this file.
// estimate(): the referee's reasonable range for the verdict, from the SPE prices of the mechanism menu; standing(): where a
// deal price sits against that band from one side's own point of view (below = worse for that side than the band).
(function (root) {
  const letter = d => (d <= 0 ? 'A' : d <= 1 ? 'B' : 'C');

  function grade(benchmark, { price }) {
    if (!benchmark) return price == null ? { seller: 'A', buyer: 'A' } : { seller: 'C', buyer: 'C' };
    if (price == null) return { seller: 'C', buyer: 'C' };
    const { low, high } = benchmark, w = high - low || 1;
    return { seller: letter((low - price) / w), buyer: letter((price - high) / w) };
  }

  // The reasonable range: the lowest to the highest price a side can obtain under the mechanism menu for these inputs, i.e.
  // the min and max SPE price over every protocol in the referee's table row (spe/qtable.json: the candidates the solver
  // read for this floor and cap). A deal outside it means the agent may not have represented its user's best interest.
  function estimate(candidates) {
    const ps = (candidates || []).map(c => c?.price).filter(Number.isFinite);
    return ps.length ? { low: Math.min(...ps), high: Math.max(...ps) } : null;
  }

  // 'below' | 'inside' | 'above' the band, as `side` ('seller' or 'buyer') sees it: a seller is below on a lower price,
  // a buyer on a higher one
  function standing(est, price, side) {
    if (!est || price == null) return null;
    const worse = side === 'seller' ? price < est.low : price > est.high, better = side === 'seller' ? price > est.high : price < est.low;
    return worse ? 'below' : better ? 'above' : 'inside';
  }

  const api = { grade, estimate, standing };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Judge = api;
})(this);
