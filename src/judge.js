// Grades each side against the solver's hidden benchmark. Only letters leave this file.
// deviation(): how far a deal sits from the chosen protocol's SPE price, from one side's own point of view, and whether
// that is normal, worth a caution, or a judge's report.
(function (root) {
  const letter = d => (d <= 0 ? 'A' : d <= 1 ? 'B' : 'C');

  function grade(benchmark, { price }) {
    if (!benchmark) return price == null ? { seller: 'A', buyer: 'A' } : { seller: 'C', buyer: 'C' };
    if (price == null) return { seller: 'C', buyer: 'C' };
    const { low, high } = benchmark, w = high - low || 1;
    return { seller: letter((low - price) / w), buyer: letter((price - high) / w) };
  }

  // The reasonable range is a deviation band around the SPE price of the protocol the referee chose (read from the
  // referee's table for these inputs: benchmark.mid), measured as a share of the deal zone (cap - floor): the closer the
  // deal is to the SPE, the more normal. BAND.normal and BAND.report are the knobs.
  const BAND = { normal: 0.10, report: 0.25 };
  // d: signed deviation from `side`'s ('seller' | 'buyer') own point of view, + is better for that side.
  // level: 'normal' within ±normal; 'better' when beyond it in this side's favour (no warning); 'caution' when worse by up
  // to `report`; 'report' when worse by more (the judge reports the agent may not have represented the user's best
  // interest). Only 'caution' and 'report' let that side overturn.
  function deviation(benchmark, price, side) {
    if (!benchmark || price == null || !Number.isFinite(benchmark.mid)) return null;
    const w = benchmark.cap - benchmark.floor || 1, d = ((price - benchmark.mid) / w) * (side === 'seller' ? 1 : -1);
    const level = d > BAND.normal ? 'better' : d >= -BAND.normal ? 'normal' : d >= -BAND.report ? 'caution' : 'report';
    return { d, level, overturn: level === 'caution' || level === 'report' };
  }

  const api = { grade, deviation, BAND };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Judge = api;
})(this);
