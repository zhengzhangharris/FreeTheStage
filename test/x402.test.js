// The x402 flow end to end on a local HTTP server with a stubbed facilitator: 402 with HBAR requirements, the agent's
// x402 client signs a Hedera transfer and retries, the server verifies and settles, the ruling comes back with the tx id.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { PrivateKey } = require('@x402/hedera');
const { refereeService, agentPayer, tinybars } = require('../src/x402.js');

const FEE_PAYER = '0.0.9185802', REFEREE = '0.0.11707065', AGENT = '0.0.11722728';
function stubFacilitator({ down = false } = {}) {
  const calls = [];
  return {
    calls,
    async getSupported() { if (down) throw new Error('fetch failed'); return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'hedera:testnet', extra: { feePayer: FEE_PAYER } }], extensions: [], signers: {} }; },
    async verify(payload, req) { calls.push(['verify', payload, req]); return { isValid: true, payer: AGENT }; },
    async settle(payload, req) { calls.push(['settle', payload, req]); return { success: true, transaction: `${FEE_PAYER}@1796380000.000000001`, network: 'hedera:testnet', payer: AGENT }; },
  };
}
async function serve(service) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    seen.push({ sig: !!req.headers['payment-signature'] });
    const r = await service.handle(req.headers, 'http://local/referee/ruling', () => ({ protocol: 'Seller opens · Alternating offers · 6 rounds' }));
    res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.body));
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}/referee/ruling`, seen, close: () => srv.close() };
}
const key = PrivateKey.generateECDSA().toStringRaw();

test('x402: 402 with HBAR requirements, then pay from the agent account and retry', async () => {
  const fac = stubFacilitator(), s = await serve(refereeService({ payTo: REFEREE, feeHbar: 0.05, facilitator: fac }));
  const first = await fetch(s.url, { method: 'POST', body: '{}' });
  assert.strictEqual(first.status, 402);
  const pr = await first.json(), acc = pr.accepts[0];
  assert.ok(first.headers.get('PAYMENT-REQUIRED'));
  assert.deepStrictEqual([acc.scheme, acc.network, acc.asset, acc.amount, acc.payTo, acc.extra.feePayer], ['exact', 'hedera:testnet', '0.0.0', tinybars(0.05), REFEREE, FEE_PAYER]);

  const r = await agentPayer(AGENT, key)(s.url, { game: 'g1', agent: 'tie' });
  s.close();
  assert.strictEqual(r.paid, true, r.error);
  assert.strictEqual(r.tx, `${FEE_PAYER}@1796380000.000000001`);
  assert.match(r.url, /hashscan\.io\/testnet\/transaction\/0\.0\.9185802-1796380000-000000001$/);
  assert.strictEqual(r.ruling.protocol, 'Seller opens · Alternating offers · 6 rounds');
  assert.deepStrictEqual(s.seen.map(x => x.sig), [false, false, true], 'probe, 402, then the paid retry');
  const [[, payload, req]] = fac.calls;
  assert.strictEqual(req.amount, '5000000');
  assert.ok(payload.payload.transaction, 'a signed Hedera transfer for the facilitator to submit');
});

test('x402: a facilitator outage never stalls the game, the fee is just marked unpaid', async () => {
  const s = await serve(refereeService({ payTo: REFEREE, facilitator: stubFacilitator({ down: true }) }));
  const r = await agentPayer(AGENT, key)(s.url, { game: 'g1', agent: 'tie' });
  s.close();
  assert.deepStrictEqual(r, { paid: false, error: 'facilitator unavailable' });
});

test('x402: the agent refuses to pay more than its spend limit', async () => {
  const s = await serve(refereeService({ payTo: REFEREE, feeHbar: 5, facilitator: stubFacilitator() }));
  const r = await agentPayer(AGENT, key, 0.1)(s.url, {});
  s.close();
  assert.strictEqual(r.paid, false);
});
