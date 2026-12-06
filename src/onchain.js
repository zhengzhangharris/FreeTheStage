// Runs a negotiation on the Mechanism v7 contract with each agent signing from its own Hedera account. The referee's
// protocol is stored at open and enforced by the contract; the referee commits to the SPE benchmark and verifies it after reveal.
// Game dollars map to on-chain units: $10 = 1 unit = 0.01 HBAR. The referee (operator in .env) settles.
const e = require('ethers');
const { spePrice } = require('./solver.js');
const T = require('./terms.js');

const ADDRESS = '0xD1F2111E3937C25B9B0418c2fb1817C2202cb202';
const RULES = '(uint8 rounds,bool sellerFirst,bool alternating,uint8 objective,uint16 deltaBps,uint256 minPrice,uint256 maxPrice,uint256 step)';
const ABI = [
  `function open(bool sells,address referee,${RULES} rules,bytes32 commitment,bytes32 benchmarkCommit,bytes32 termsHash) returns (uint256)`,
  'function accept(uint256 id,uint8 round,address proposer) payable',
  'function verifyBenchmark(uint256 id,address counterparty,uint256 price,bytes32 salt)',
  'function join(uint256 id,bytes32 commitment)',
  'function bid(uint256 id,uint8 round,uint256 price) payable',
  'function settle(uint256 id,address winner,bool deal,uint256 price,bytes1 sellerGrade,bytes1 buyerGrade,bytes32 finalTerms)',
  'function reveal(uint256 id,uint256 value,bytes32 salt)',
  'function reportRevenue(uint256 id,uint256 amount)',
  `event Opened(uint256 indexed id,address indexed opener,bool openerSells,address referee,${RULES} rules,bytes32 benchmarkCommit)`,
];
const WEI_PER_UNIT = 10n ** 16n; // 0.01 HBAR over JSON-RPC (18 decimals); the EVM sees 1e6 tinybars
const TOP_UP_BELOW = e.parseEther('2'), TOP_UP_TO = e.parseEther('5');
const units = p => Math.round(p / 10);
const txUrl = h => 'https://hashscan.io/testnet/transaction/' + h;

function chain() {
  const env = process.env;
  const keyOf = id => env[`AGENT_${id.toUpperCase()}_PRIVATE_KEY`];
  if (!env.HEDERA_PRIVATE_KEY || !keyOf('tie')) return null;
  const provider = new e.JsonRpcProvider(env.HEDERA_RPC_URL || 'https://testnet.hashio.io/api');
  const referee = new e.Wallet(env.HEDERA_PRIVATE_KEY, provider);
  const wallets = {}, wallet = id => (wallets[id] ??= new e.Wallet(keyOf(id), provider));
  const as = id => new e.Contract(ADDRESS, ABI, id === 'referee' ? referee : wallet(id));
  const runs = new Map();
  let onChange = () => {};

  const send = async (run, label, fn) => {
    try {
      const tx = await fn();
      run.txs.push({ label, hash: tx.hash, url: txUrl(tx.hash) });
      await tx.wait();
      return tx;
    } catch (err) {
      run.errors.push(`${label}: ${err.shortMessage || err.message}`);
    } finally { onChange(); }
  };
  // jobs for one negotiation run strictly in order; jobs inside one step run in parallel
  const step = (run, fn) => (run.queue = run.queue.then(fn));

  async function topUp(ids) {
    for (const id of ids) {
      const bal = await provider.getBalance(wallet(id).address);
      if (bal < TOP_UP_BELOW) await (await referee.sendTransaction({ to: wallet(id).address, value: TOP_UP_TO - bal })).wait();
    }
  }

  function open({ brief, rules, me, rivals }) {
    const key = e.hexlify(e.randomBytes(8)), sells = brief.role === 'sell';
    const salt = Object.fromEntries([me, ...rivals].map(id => [id, e.hexlify(e.randomBytes(32))]));
    const value = { [me]: brief.floor, ...Object.fromEntries(rivals.map(id => [id, Math.round(rules.lims[id])])) };
    const seal = id => e.solidityPackedKeccak256(['uint256', 'bytes32'], [units(value[id]), salt[id]]);
    const r = { min: Math.floor(rules.minPrice / 10), max: Math.ceil(rules.maxPrice / 10) };
    // the benchmark: SPE price of the protocol between the champ and the best-placed rival (the solver's counterparty)
    const cp = rivals.reduce((a, b) => ((sells ? value[b] > value[a] : value[b] < value[a]) ? b : a));
    const [floor, cap] = sells ? [units(value[me]), units(value[cp])] : [units(value[cp]), units(value[me])];
    const sellerFirst = rules.firstMover === 'seller', alternating = rules.mode !== 'oneSided', DELTA = 9000;
    const price = spePrice(floor, cap, sellerFirst, alternating, rules.rounds, DELTA);
    const bench = { cp, floor, cap, price, salt: e.hexlify(e.randomBytes(32)) };
    const benchCommit = price == null ? e.ZeroHash : e.solidityPackedKeccak256(['uint256', 'uint256', 'uint256', 'bytes32'], [price, floor, cap, bench.salt]);
    const terms = T.opening(brief, rules), termsHash = T.sha256(T.canonical(terms));
    const run = { key, me, rivals, sells, salt, value, r, bench, rules, terms, termsHash, escrow: {}, txs: [], errors: [], queue: Promise.resolve(), id: null, done: false };
    runs.set(key, run);
    step(run, async () => {
      await topUp([me, ...rivals]);
      const tx = await send(run, 'Protocol + sealed envelope + benchmark commitment (open)', () => as(me).open(sells, referee.address,
        [rules.rounds, sellerFirst, alternating, rules.objective === 'seller' ? 0 : 1, DELTA, r.min, r.max, Math.max(1, units(rules.step))], seal(me), benchCommit, termsHash));
      const rc = tx && await provider.getTransactionReceipt(tx.hash);
      const log = rc?.logs.map(l => { try { return as(me).interface.parseLog(l); } catch { return null; } }).find(l => l?.name === 'Opened');
      if (!log) throw new Error('open failed');
      run.id = log.args.id;
      await Promise.all(rivals.map(id => send(run, `${id} joins with a sealed envelope`, () => as(id).join(run.id, seal(id)))));
    }).catch(err => run.errors.push(err.message));
    return run;
  }

  const isBuyer = (run, who) => (who === run.me) !== run.sells;
  const backed = (run, who, p) => { // buyer escrow top-up so the contract sees the price fully backed
    if (!isBuyer(run, who)) return 0n;
    const extra = Math.max(0, p - (run.escrow[who] || 0));
    run.escrow[who] = Math.max(run.escrow[who] || 0, p);
    return BigInt(extra) * WEI_PER_UNIT;
  };
  const clampU = (run, price) => Math.min(run.r.max, Math.max(run.r.min, units(price)));

  // proposals are bids from the proposer's own account (the contract checks it is their turn); an accept is its own tx
  function bids(run, round, events) {
    step(run, async () => {
      if (run.id == null) return;
      await Promise.all(events.filter(ev => ev.type === 'offer').map(ev => {
        const p = clampU(run, ev.price), v = backed(run, ev.who, p);
        return send(run, `round ${round}: ${ev.who} proposes ${p} units${v ? ` (+${Number(v / WEI_PER_UNIT) / 100} HBAR escrow)` : ''}`, () => as(ev.who).bid(run.id, round, p, { value: v }));
      }));
      const acc = events.find(ev => ev.type === 'accept');
      if (acc) {
        const p = clampU(run, acc.price), v = backed(run, acc.who, p);
        await send(run, `round ${round}: ${acc.who} accepts ${p} units from ${acc.with}`, () => as(acc.who).accept(run.id, round, wallet(acc.with).address, { value: v }));
      }
    });
  }

  // after the last move: every agent opens its envelope, then the referee reveals the benchmark and the contract recomputes it
  function finish(run) {
    return (run.finishing ??= step(run, async () => {
      if (run.id == null) return;
      await Promise.all([run.me, ...run.rivals].map(id => send(run, `${id} reveals its envelope`, () => as(id).reveal(run.id, units(run.value[id]), run.salt[id]))));
      const b = run.bench;
      if (b.price != null && await send(run, 'Benchmark verified on-chain (spePrice recomputed from the envelopes)',
        () => as('referee').verifyBenchmark(run.id, wallet(b.cp).address, b.price, b.salt))) run.verified = true;
      run.revealed = true;
    }));
  }

  // the full terms JSON is hashed into the settle tx; after(ok, units, json) publishes it (HCS) and mints the contract NFT
  // (HTS) inside the same step, before the run is marked done
  function settle(run, { winner, deal, price, grades }, after) {
    finish(run);
    return step(run, async () => {
      if (run.id == null) return;
      const p = deal ? clampU(run, price) : 0, other = deal ? winner : null;
      const json = T.canonical(T.settled(run.terms, { contract: ADDRESS, id: run.id.toString(), deal, price, units: p, rules: run.rules, grades,
        seller: run.sells ? run.me : other, buyer: run.sells ? other : run.me }));
      run.finalTerms = T.sha256(json);
      const ok = await send(run, deal ? 'Settlement: pay seller, refund the rest, record the deal and the terms hash' : 'Settlement: no deal, refund all escrow, record the terms hash',
        () => as('referee').settle(run.id, deal ? wallet(winner).address : e.ZeroAddress, deal, p, e.hexlify(e.toUtf8Bytes(grades.seller)), e.hexlify(e.toUtf8Bytes(grades.buyer)), run.finalTerms));
      await after?.(!!ok, p, json).catch(err => run.errors.push(err.message));
      run.done = true;
    });
  }

  const revenue = (run, amount) => step(run, () => run.id != null && send(run, 'Moment box office (mock): revenue report', () => as('referee').reportRevenue(run.id, units(amount))));

  // a Moment demo ticket event for a settled deal, by its on-chain id (works after a restart, when the run is gone)
  const revenueById = async (id, dollars) => {
    const tx = await as('referee').reportRevenue(BigInt(id), units(dollars));
    await tx.wait();
    return { tx: tx.hash, url: txUrl(tx.hash) };
  };

  const status = run => ({ id: run.id?.toString() ?? null, done: run.done, txs: run.txs, errors: run.errors,
    benchmark: run.verified ? { price: run.bench.price, floor: run.bench.floor, cap: run.bench.cap, unit: '$10' } : null,
    contract: run.done && run.id != null ? `https://hashscan.io/testnet/contract/${ADDRESS}` : null, nft: run.nft || null,
    terms: { open: run.termsHash, final: run.finalTerms || null } });

  // a run as plain JSON (kept on disk with its game) and back: after a restart the referee can still settle or refund it
  const snap = key => { const run = runs.get(key); return run ? (({ queue, finishing, ...r }) => ({ ...r, id: r.id?.toString() ?? null }))(run) : null; };
  const restore = s => { const run = { ...s, id: s.id == null ? null : BigInt(s.id), queue: Promise.resolve(), ...(s.revealed && { finishing: Promise.resolve() }) }; runs.set(run.key, run); return run; };

  return { ADDRESS, runs, open, bids, finish, settle, revenue, revenueById, status, snap, restore, set onChange(f) { onChange = f; } };
}

module.exports = { chain };
