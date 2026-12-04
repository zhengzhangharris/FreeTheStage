// Grades each side against the solver's hidden benchmark. Only letters leave this file.
(function (root) {
  const letter = d => (d <= 0 ? 'A' : d <= 1 ? 'B' : 'C');

  function grade(benchmark, { price }) {
    if (!benchmark) return price == null ? { seller: 'A', buyer: 'A' } : { seller: 'C', buyer: 'C' };
    if (price == null) return { seller: 'C', buyer: 'C' };
    const { low, high } = benchmark, w = high - low || 1;
    return { seller: letter((low - price) / w), buyer: letter((price - high) / w) };
  }

  const api = { grade };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Judge = api;
})(this);
