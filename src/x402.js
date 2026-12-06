// The referee as a paid HTTP service (x402 on Hedera, "exact" scheme, native HBAR). A ruling (the protocol, the clauses
// and the committed fair price of one matched game) costs a small fee. POST /referee/ruling answers 402 with
// PaymentRequirements; the agent's x402 client signs an HBAR transfer from its own account and retries with the
// PAYMENT-SIGNATURE header; the server verifies and settles it through a facilitator (which pays the network fee) and
// returns the ruling with a PAYMENT-RESPONSE header carrying the transaction id.
const { x402ResourceServer, HTTPFacilitatorClient } = require('@x402/core/server');
const { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } = require('@x402/core/http');
const { x402Client } = require('@x402/core/client');
const { wrapFetchWithPayment, decodePaymentResponseHeader } = require('@x402/fetch');
const { createClientHederaSigner, PrivateKey } = require('@x402/hedera');
const { ExactHederaScheme: ServerScheme } = require('@x402/hedera/exact/server');
const { ExactHederaScheme: ClientScheme } = require('@x402/hedera/exact/client');

const NETWORK = 'hedera:testnet', HBAR = '0.0.0';
const tinybars = hbar => String(Math.round(hbar * 1e8));
const txUrl = id => `https://hashscan.io/testnet/transaction/${String(id).replace('@', '-').replace(/\.(\d+)$/, '-$1')}`;

// merchant side. facilitator: an HTTP facilitator URL, or any object with getSupported/verify/settle (tests)
function refereeService({ payTo, feeHbar = 0.05, facilitator, timeoutMs = 15000 }) {
  const client = typeof facilitator === 'string' ? new HTTPFacilitatorClient({ url: facilitator, timeout: timeoutMs }) : facilitator;
  const rs = new x402ResourceServer(client).register(NETWORK, new ServerScheme());
  let ready = null;
  const reqs = new Map(); // the requirements for one fee amount (the fee is a share of the deal, so it differs per game)
  const requirements = async hbar => {
    await (ready ??= rs.initialize().catch(err => { ready = null; throw err; }));
    if (!reqs.has(hbar)) reqs.set(hbar, await rs.buildPaymentRequirements({ scheme: 'exact', payTo, network: NETWORK, price: { asset: HBAR, amount: tinybars(hbar) }, maxTimeoutSeconds: 120 }));
    return reqs.get(hbar);
  };

  // returns {status, body, headers}; hbar: this call's fee (default feeHbar); ruling(settlement) builds the paid response
  async function handle(headers, url, hbar, ruling) {
    if (typeof hbar === 'function') [hbar, ruling] = [feeHbar, hbar];
    let accepts;
    try { accepts = await requirements(hbar); } catch (err) { return { status: 503, body: { error: 'facilitator unavailable: ' + err.message } }; }
    const sig = headers['payment-signature'];
    if (!sig) {
      const pr = await rs.createPaymentRequiredResponse(accepts, { url, description: 'Auctioneer fee (10% of the deal) for the ruling: protocol, clauses and committed fair price', mimeType: 'application/json' });
      return { status: 402, body: pr, headers: { 'PAYMENT-REQUIRED': encodePaymentRequiredHeader(pr) } };
    }
    try {
      const payload = decodePaymentSignatureHeader(sig), req = rs.findMatchingRequirements(accepts, payload);
      if (!req) return { status: 402, body: { error: 'payment does not match the requirements' } };
      const v = await rs.verifyPayment(payload, req);
      if (!v.isValid) return { status: 402, body: { error: v.invalidMessage || v.invalidReason || 'invalid payment' } };
      const s = await rs.settlePayment(payload, req);
      if (!s.success) return { status: 402, body: { error: s.errorMessage || s.errorReason || 'settlement failed' } };
      return { status: 200, body: { ...ruling(s), payment: { transaction: s.transaction, payer: s.payer ?? null } }, headers: { 'PAYMENT-RESPONSE': encodePaymentResponseHeader(s) } };
    } catch (err) {
      return { status: 503, body: { error: 'facilitator unavailable: ' + err.message } };
    }
  }
  return { handle, feeHbar, payTo };
}

// agent side: one x402 client per agent account; pay(url, body) asks for a ruling and pays when the server says 402.
// Never throws: a facilitator outage or any error comes back as {paid: false, error}.
function agentPayer(accountId, key, maxHbar = 0.1) {
  const signer = createClientHederaSigner(accountId, PrivateKey.fromStringECDSA(key), { network: NETWORK });
  const client = new x402Client().register(NETWORK, new ClientScheme(signer));
  client.setSpendControls({ allowedAssets: [{ network: NETWORK, asset: HBAR, maxAmountPerPayment: tinybars(maxHbar) }] });
  const paidFetch = wrapFetchWithPayment(fetch, client);
  return async (url, body) => {
    try {
      const res = await paidFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      const j = await res.json().catch(() => ({})), h = res.headers.get('PAYMENT-RESPONSE'), s = h ? decodePaymentResponseHeader(h) : null;
      if (res.ok && s?.success) return { paid: true, tx: s.transaction, url: txUrl(s.transaction), ruling: j };
      return { paid: false, error: res.status === 503 ? 'facilitator unavailable' : j.error || 'HTTP ' + res.status };
    } catch (err) {
      return { paid: false, error: /fetch failed|timeout|abort/i.test(err.message) ? 'facilitator unavailable' : err.message };
    }
  };
}

module.exports = { refereeService, agentPayer, NETWORK, HBAR, tinybars, txUrl };
