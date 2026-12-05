// Local agent server: serves the page, keeps the space (logins, listings, sealed orders), lets the referee match buyers
// to listings and runs each negotiation: the agents decide (OpenAI with OPENAI_API_KEY, scripted agents without it, or a
// user's own endpoint), the guardrails hold, and every move goes on Hedera. Each browser only gets its own view.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { playRound, openaiModel, scriptedModel, externalModel } = require('./src/agents.js');
const { grade } = require('./src/judge.js');
const { space: makeSpace } = require('./src/space.js');
const { decisionLog } = require('./src/hcs.js');
const { contractNft } = require('./src/hts.js');
const { chain: makeChain } = require('./src/onchain.js');
const { refereeService, agentPayer } = require('./src/x402.js');

if (process.env.ARENA_ENV !== 'none') try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}
const PORT = +process.env.PORT || 8000;
let model = scriptedModel, AI = 'scripted (no model key in .env)';
if (process.env.OPENAI_API_KEY) {
  AI = process.env.OPENAI_MODEL || 'gpt-6-luna';
  model = openaiModel(process.env.OPENAI_API_KEY, AI);
}
const hcs = decisionLog(), chain = makeChain(), nft = chain && contractNft();
const space = makeSpace({ dir: process.env.ARENA_DATA || path.join(__dirname, 'data'), window: +process.env.MATCH_WINDOW_MS || 10000 });
// x402: each matched agent pays the referee for its ruling from its own Hedera account; without the agent keys the fee
// is only simulated. The facilitator submits the signed transfers (and pays the network fee).
const FEE = +process.env.REFEREE_FEE_HBAR || 0.05, FACILITATOR = process.env.X402_FACILITATOR_URL || 'https://x402.org/facilitator';
const PAY_TO = process.env.REFEREE_ACCOUNT_ID || process.env.HEDERA_ACCOUNT_ID;
const referee = PAY_TO && refereeService({ payTo: PAY_TO, feeHbar: FEE, facilitator: FACILITATOR }), payers = {};
const payerOf = id => { const k = id.toUpperCase(), acct = process.env[`AGENT_${k}_ACCOUNT_ID`], key = process.env[`AGENT_${k}_PRIVATE_KEY`];
  return referee && acct && key ? (payers[id] ??= agentPayer(acct, key, FEE * 2)) : null; };
async function payReferee(g) {
  const ids = [g.me, ...g.rivals], key = g.chainKey ?? g.id;
  g.fees = ids.map(agent => ({ agent, amount: FEE, pending: true }));
  await Promise.all(ids.map(async (agent, i) => {
    const pay = payerOf(agent);
    const r = pay ? await pay(`http://127.0.0.1:${PORT}/referee/ruling`, { game: g.id, agent }) : { simulated: true };
    g.fees[i] = { agent, amount: FEE, ...(r.paid ? { paid: true, tx: r.tx, url: r.url } : r.simulated ? { simulated: true } : { paid: false, error: r.error }) };
    if (!r.paid && !r.simulated) console.error(`fee unpaid (${r.error}) for ${agent} in ${g.id}`);
    if (r.ruling?.error) console.error(`ruling for ${agent}: ${r.ruling.error}`);
    if (!r.simulated) hcs?.submit({ n: key, agent, act: 'fee', amount: FEE, to: PAY_TO, tx: r.tx ?? null, ...(!r.paid && { unpaid: r.error }) }, agent);
  }));
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const send = (res, code, body, type = 'application/json', head = {}) => { res.writeHead(code, { 'content-type': type, ...head }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readJson = req => new Promise((ok, no) => { let b = '', big = false; req.on('data', c => { if (big) return; b += c; if (b.length > 1e6) { big = true; b = ''; no(new Error('request too large')); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { no(e); } }); });
const cookie = req => /(?:^|;\s*)arena=([0-9a-f]{48})/.exec(req.headers.cookie || '')?.[1];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// a user's own agent: an HTTPS endpoint, or plain http on this machine only
const ownAgents = agents => Object.fromEntries(Object.entries(agents || {}).map(([id, a]) => [id, a?.ext]).filter(([, x]) =>
  /^(https:\/\/[^\s]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/[^\s]*)?)$/.test(x?.url || '')).map(([id, x]) => [id,
  { name: String(x.name || 'own agent').replace(/[<>"'&`]/g, '').slice(0, 30), uaid: /^uaid:[\w:;=.\-]{1,200}$/.test(x.uaid || '') ? x.uaid : null, url: x.url }]));
const UPLOADS = path.join(__dirname, 'uploads');
// a custom loot photo: a JPEG data URL already shrunk in the browser; stored once under uploads/<sha256>.jpg
function saveUpload(data) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data || ''), buf = m && Buffer.from(m[1], 'base64');
  if (!buf || buf[0] !== 0xff || buf[1] !== 0xd8 || buf.length > 300 * 1024) throw new Error('expected a JPEG up to 300 KB');
  const sha = require('node:crypto').createHash('sha256').update(buf).digest('hex');
  fs.mkdirSync(UPLOADS, { recursive: true });
  fs.writeFileSync(path.join(UPLOADS, sha + '.jpg'), buf);
  return { url: `/uploads/${sha}.jpg`, sha };
}

// One matched game, run by the referee on the server: open on-chain, play the rounds, then reveal and settle. The full
// terms JSON (its sha256 is in the settle tx) goes on the HCS log, and the contract NFT points to that message.
async function runGame(g) {
  const run = chain?.open({ brief: g.brief, rules: g.rules, me: g.me, rivals: g.rivals });
  g.chainKey = run?.key ?? null;
  await payReferee(g);
  const own = ownAgents(g.agents);
  for (const o of Object.values(own)) o.model = externalModel(o.url, o.name, model);
  const routed = req => (own[req.ctx.id]?.model || model)(req), history = [];
  for (let round = 1; round <= g.rules.rounds && !g.end; round++) {
    let ev;
    try { ev = await playRound({ brief: g.brief, rules: g.rules, round, me: g.me, rivals: g.rivals, history, agents: g.agents }, routed); }
    catch (err) { console.error('round failed:', err.message); ev = await playRound({ brief: g.brief, rules: g.rules, round, me: g.me, rivals: g.rivals, history, agents: g.agents }, scriptedModel); }
    hcs?.logRound(run?.key ?? g.id, round, ev, own);
    if (run) chain.bids(run, round, ev);
    history.push(...ev.map(e => ({ round, who: e.who, type: e.type, price: e.price })));
    g.rounds.push(ev);
    g.end = ev.find(e => e.type === 'accept' || e.type === 'walk') || null;
    await sleep(+process.env.ROUND_PAUSE_MS || 1500); // the audience watches each round; the next one waits a little
  }
  const acc = g.end?.type === 'accept' ? g.end : null, winner = acc && (acc.who === g.me ? acc.with : acc.who);
  const grades = grade(g.rules.benchmark, { price: acc ? acc.price : null });
  g.result = { deal: !!acc, price: acc?.price ?? null, winner, grades };
  if (run) chain.finish(run); // the envelopes open and the benchmark is verified while the parties look at the verdict
  // settling (pay or refund, the terms hash, the contract NFT) waits for both deal parties to confirm; a no-deal settles now
  g.settle = deal => {
    if (!run) return space.record(g);
    space.record(g, proofOf(run));
    chain.settle(run, { winner, deal, price: deal ? acc.price : 0, grades }, async (ok, units, json) => {
      const id = run.id.toString(), rec = await hcs?.submit(json);
      if (rec) run.txs.push({ label: 'Full deal terms published on HCS (sha256 stored in the contract)', url: rec.url });
      if (ok && deal && nft) {
        run.nft = await nft.mint(`ARENA v7 #${id} ${units}u ${grades.seller}${grades.buyer}${rec ? ` terms:${rec.transactionId}` : ''}`, g.me);
        run.txs.push(...run.nft.txs);
      }
    }).catch(err => run.errors.push(err.message)).then(() => space.record(g, proofOf(run)));
  };
  if (acc) { space.awaitConfirm(g); g.confirm.timer = setTimeout(() => decided(space.expire(g)), CONFIRM_MS); g.confirm.timer.unref?.(); }
  space.finish(g);
  space.record(g);
  hcs?.logGuards(run?.key ?? g.id, g.rounds);
  decided(g);
}
// the on-chain proof of one deal for its contract record: links to the settlement, the full terms on HCS and the NFT
const proofOf = run => ({ deal: run.id?.toString() ?? null, contract: `https://hashscan.io/testnet/contract/${chain.ADDRESS}`,
  settle: run.txs.find(t => t.label.startsWith('Settlement'))?.url ?? null, terms: run.txs.find(t => t.label.startsWith('Full deal terms'))?.url ?? null,
  nft: run.nft?.url ?? null, termsHash: run.finalTerms ?? null });
// once the parties decide: confirmed settles the deal; overturned or expired voids it (all escrow refunded)
const CONFIRM_MS = +process.env.CONFIRM_MS || 10 * 60 * 1000;
function decided(g) {
  const c = g.confirm;
  if (c && (c.status === 'waiting' || c.settled)) return;
  if (c) { c.settled = true; clearTimeout(c.timer); hcs?.submit({ n: g.chainKey ?? g.id, act: c.status, ...(c.by && { by: c.by === g.seller ? 'seller' : 'buyer' }) }); }
  g.settle(!c ? false : c.status === 'confirmed');
}
space.onMatch = g => runGame(g).catch(err => { console.error('game failed:', err.message); space.finish(g); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    const user = space.byToken(cookie(req));
    if (req.method === 'GET' && p === '/api/health')
      return send(res, 200, { ok: true, ai: AI, hcs: hcs?.url || null, chain: chain ? chain.ADDRESS : null, x402: { fee: FEE, facilitator: referee ? FACILITATOR : null, payTo: PAY_TO || null }, user: user ? { handle: user.handle, champ: user.champ } : null });
    if (req.method === 'GET' && p === '/api/run') {
      const run = chain?.runs.get(url.searchParams.get('key'));
      return run ? send(res, 200, chain.status(run)) : send(res, 404, { error: 'no run' });
    }
    // the paid ruling: the public rules of a matched game, for one of its agents, behind x402
    if (req.method === 'POST' && p === '/referee/ruling') {
      const b = await readJson(req), g = space.games.get(b.game);
      if (!referee) return send(res, 503, { error: 'facilitator unavailable: no referee account' });
      if (!g || ![g.me, ...g.rivals].includes(b.agent)) return send(res, 404, { error: 'no such agent in this game' });
      // game ids are sequential: the rules go only to the agent's own account, anyone else's payment buys nothing
      const R = g.rules, acct = process.env[`AGENT_${b.agent.toUpperCase()}_ACCOUNT_ID`];
      const r = await referee.handle(req.headers, `http://${req.headers.host}${p}`, s => s.payer !== acct ? { game: g.id, agent: b.agent, error: 'paid from another account than this agent’s' } : ({ game: g.id, agent: b.agent,
        protocol: R.protocol, firstMover: R.firstMover, mode: R.mode, rounds: R.rounds, step: R.step, terms: R.terms.map(t => ({ label: t.label, value: t.value })), chainKey: g.chainKey }));
      return send(res, r.status, r.body, 'application/json', r.headers);
    }
    if (req.method === 'POST' && p === '/api/login') {
      const b = await readJson(req), u = space.login(b.handle, b.champ);
      return send(res, 200, { user: { handle: u.handle, champ: u.champ } }, 'application/json', { 'set-cookie': `arena=${u.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` });
    }
    if (p.startsWith('/api/') && !user) return send(res, 401, { error: 'log in first' });
    if (req.method === 'GET') {
      if (p === '/api/space') return send(res, 200, space.viewSpace(user));
      if (p === '/api/me') return send(res, 200, space.viewMe(user));
      if (p === '/api/records') return send(res, 200, space.viewRecords(user));
      if (p === '/api/game') { const v = space.viewGame(user, url.searchParams.get('id')); return v ? send(res, 200, v) : send(res, 404, { error: 'no game' }); }
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      try {
        if (p === '/api/upload') return send(res, 200, saveUpload(body.data));
        if (p === '/api/sell') return send(res, 200, { listing: space.sell(user, body).id });
        if (p === '/api/bid') return send(res, 200, { listing: space.bid(user, body).id });
        if (p === '/api/cancel') return send(res, 200, { ok: space.cancel(user) });
        if (p === '/api/go') return send(res, 200, { game: space.go(user)?.id ?? null });
        if (p === '/api/confirm') { const g = space.confirm(user, body.game); space.record(g); decided(g); return send(res, 200, space.viewGame(user, g.id)); }
        if (p === '/api/overturn') { const g = space.overturn(user, body.game); decided(g); return send(res, 200, space.viewGame(user, g.id)); }
        if (p === '/api/demo') { space.setDemo(body.on); return send(res, 200, { demo: !!body.on }); }
      } catch (err) { return send(res, 400, { error: err.message }); }
      const run = chain?.runs.get(body.key);
      // the mock box-office report costs the referee a tx: once per deal, and only from someone who played in it
      const mine = run && [...space.games.values()].some(g => g.chainKey === body.key && (g.seller === user.id || g.buyers.includes(user.id)));
      if (p === '/api/revenue' && mine) { if (!run.reported) { run.reported = true; chain.revenue(run, body.amount); } return send(res, 200, { ok: true }); }
    }
    if (req.method === 'GET' && /^\/uploads\/[0-9a-f]{64}\.jpg$/.test(p)) {
      const f = path.join(__dirname, p);
      return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'image/jpeg') : send(res, 404, { error: 'not found' });
    }
    // static: only the page, its scripts and uploaded loot photos, never .env or anything else in the folder
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (req.method === 'GET' && (file === 'index.html' || /^src\/[\w-]+\.js$/.test(file))) return send(res, 200, fs.readFileSync(path.join(__dirname, file)), TYPES[path.extname(file)]);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
}).listen(PORT, '0.0.0.0', () => {
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i?.family === 'IPv4' && !i.internal)?.address;
  console.log(`Auction Arena on http://localhost:${PORT}${lan ? ` · same Wi-Fi: http://${lan}:${PORT}` : ''} (agents: ${AI})`);
});
