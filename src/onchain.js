// Runs a negotiation on the Mechanism v4 contract with each agent signing from its own Hedera account.
// Game dollars map to on-chain units: $10 = 1 unit = 0.01 HBAR. The referee (operator in .env) settles.
const e = require('ethers');

const ADDRESS = '0xfd3eCCfE55667EB3183bb431fbd6869d87D4F549';
const RULES = '(uint32 rounds,uint256 minPrice,uint256 maxPrice,uint256 step)';
const ABI = [
  `function open(bool sells,address referee,${RULES} rules,bytes32 commitment) returns (uint256)`,
  'function join(uint256 id,bytes32 commitment)',
  'function bid(uint256 id,uint8 round,uint256 price) payable',
  'function settle(uint256 id,address winner,bool deal,uint256 price,bytes1 sellerGrade,bytes1 buyerGrade)',
  'function reveal(uint256 id,uint256 value,bytes32 salt)',
  'function reportRevenue(uint256 id,uint256 amount)',
  `event Opened(uint256 indexed id,address indexed opener,bool openerSells,address referee,${RULES} rules)`,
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

  const send = async (run, label, fn) => {
    try {
      const tx = await fn();
      run.txs.push({ label, hash: tx.hash, url: txUrl(tx.hash) });
      await tx.wait();
      return tx;
    } catch (err) {
      run.errors.push(`${label}: ${err.shortMessage || err.message}`);
    }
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
    const run = { key, me, rivals, sells, salt, value, r, escrow: {}, txs: [], errors: [], queue: Promise.resolve(), id: null, done: false };
    runs.set(key, run);
    step(run, async () => {
      await topUp([me, ...rivals]);
      const tx = await send(run, 'Rules + sealed envelope (open)', () => as(me).open(sells, referee.address, [rules.rounds, r.min, r.max, Math.max(1, units(rules.step))], seal(me)));
      const rc = tx && await provider.getTransactionReceipt(tx.hash);
      const log = rc?.logs.map(l => { try { return as(me).interface.parseLog(l); } catch { return null; } }).find(l => l?.name === 'Opened');
      if (!log) throw new Error('open failed');
      run.id = log.args.id;
      await Promise.all(rivals.map(id => send(run, `${id} joins with a sealed envelope`, () => as(id).join(run.id, seal(id)))));
    }).catch(err => run.errors.push(err.message));
    return run;
  }

  // every offer and every ask is a bid from the agent's own account; buyer-side bids carry escrow
  function bids(run, round, events) {
    step(run, async () => {
      if (run.id == null) return;
      await Promise.all(events.filter(ev => ev.type === 'offer' || ev.ask != null).map(ev => {
        const who = ev.who, p = Math.min(run.r.max, Math.max(run.r.min, units(ev.price ?? ev.ask)));
        const buyer = (who === run.me) !== run.sells;
        const extra = buyer ? Math.max(0, p - (run.escrow[who] || 0)) : 0;
        if (buyer) run.escrow[who] = Math.max(run.escrow[who] || 0, p);
        return send(run, `round ${round}: ${who} bids ${p} units${extra ? ` (+${extra / 100} HBAR escrow)` : ''}`,
          () => as(who).bid(run.id, round, p, { value: BigInt(extra) * WEI_PER_UNIT }));
      }));
    });
  }

  function settle(run, { winner, deal, price, grades }) {
    return step(run, async () => {
      if (run.id == null) return;
      const p = deal ? Math.min(run.r.max, Math.max(run.r.min, units(price))) : 0;
      await send(run, deal ? 'Settlement: pay seller, refund the rest, mint contract NFT' : 'Settlement: no deal, refund all escrow',
        () => as('referee').settle(run.id, deal ? wallet(winner).address : e.ZeroAddress, deal, p, e.hexlify(e.toUtf8Bytes(grades.seller)), e.hexlify(e.toUtf8Bytes(grades.buyer))));
      await Promise.all([run.me, ...run.rivals].map(id => send(run, `${id} reveals its envelope`, () => as(id).reveal(run.id, units(run.value[id]), run.salt[id]))));
      run.done = true;
    });
  }

  const revenue = (run, amount) => step(run, () => run.id != null && send(run, 'Moment box office (mock): revenue report', () => as('referee').reportRevenue(run.id, units(amount))));

  const status = run => ({ id: run.id?.toString() ?? null, done: run.done, txs: run.txs, errors: run.errors,
    nft: run.done && run.id != null ? `https://hashscan.io/testnet/contract/${ADDRESS}` : null });

  return { ADDRESS, runs, open, bids, settle, revenue, status, address: id => wallet(id).address };
}

module.exports = { chain, units };
