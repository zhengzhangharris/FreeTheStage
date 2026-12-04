// A minimal negotiating agent for Auction Arena (protocol: docs/agent-protocol.md). Plain node, no dependencies.
// Run: node examples/my-agent.js   then paste http://localhost:8787 as "your own agent" in the page.
const http = require('node:http');
const PORT = +process.env.PORT || 8787;
const r10 = p => Math.round(p / 10) * 10;

// start at my owner's goal (or the best edge of my range) and concede linearly; on the last round, take anything in range
function decide({ task, you, round, rules, range, goal, offer }) {
  const seller = you.side === 'seller', t = rules.rounds > 1 ? (round - 1) / (rules.rounds - 1) : 1;
  const best = goal ?? (seller ? range.max : range.min), worst = seller ? range.min : range.max;
  const ask = r10(best + (worst - best) * t);
  if (task === 'respond') {
    const inRange = offer.price >= range.min && offer.price <= range.max;
    const good = seller ? offer.price >= ask : offer.price <= ask;
    return inRange && (good || round === rules.rounds)
      ? { action: 'accept', reason: `Deal at $${offer.price}.` }
      : { action: 'reject', reason: `$${offer.price}? Not yet.` };
  }
  return { action: 'propose', price: ask, reason: `My agent says $${ask}.` };
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    let out;
    try { out = decide(JSON.parse(body)); } catch (err) { res.writeHead(400); return res.end(JSON.stringify({ error: err.message })); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
}).listen(PORT, () => console.log(`my-agent listening on http://localhost:${PORT}`));
