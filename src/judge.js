// Grades each side against the solver's hidden benchmark. Only letters leave this file.
// estimate(): the referee's estimate band for the verdict, from the SPE prices of the mechanism menu; standing(): where a
// deal price sits against that band from one side's own point of view (below = worse for that side than the band).
(function (root) {
  const letter = d => (d <= 0 ? 'A' : d <= 1 ? 'B' : 'C');

  function grade(benchmark, { price }) {
    if (!benchmark) return price == null ? { seller: 'A', buyer: 'A' } : { seller: 'C', buyer: 'C' };
    if (price == null) return { seller: 'C', buyer: 'C' };
    const { low, high } = benchmark, w = high - low || 1;
    return { seller: letter((low - price) / w), buyer: letter((price - high) / w) };
  }

  // The band runs from the lowest to the highest SPE price of the protocols in the menu where both sides can counter
  // (alternating offers). One-sided protocols hand one side the whole surplus (their SPE is the floor or the cap), so with
  // them the band would always be the whole deal zone and no deal could ever fall outside it. ONE_SIDED_TOO switches them back in.
  const ONE_SIDED_TOO = false;
  function estimate(candidates) {
    const all = (candidates || []).filter(c => Number.isFinite(c?.price));
    const two = all.filter(c => c.mode === 'alternating'), use = ONE_SIDED_TOO || !two.length ? all : two;
    if (!use.length) return null;
    const ps = use.map(c => c.price);
    return { low: Math.min(...ps), high: Math.max(...ps) };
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
