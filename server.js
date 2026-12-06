// Local agent server: serves the page, keeps the space (logins, listings, sealed orders), lets the referee match buyers
// to listings and runs each negotiation: the agents decide (OpenAI with OPENAI_API_KEY, scripted agents without it, or a
// user's own endpoint), the guardrails hold, and every move goes on Hedera. Each browser only gets its own view.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { playRound, openaiModel, scriptedModel, externalModel } = require('./src/agents.js');
const { grade } = require('./src/judge.js');
const { space: makeSpace, FEE_RATE } = require('./src/space.js');
const { decisionLog } = require('./src/hcs.js');
const { contractNft } = require('./src/hts.js');
const { chain: makeChain } = require('./src/onchain.js');
const { refereeService, agentPayer } = require('./src/x402.js');
const { contracts: makeContracts } = require('./src/contracts.js');
const { momentConfig, EVENTS_PATH } = require('./src/moment.js');

if (process.env.ARENA_ENV !== 'none') try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}
const PORT = +process.env.PORT || 8000;
let model = scriptedModel, AI = 'scripted (no model key in .env)';
if (process.env.OPENAI_API_KEY) {
  AI = process.env.OPENAI_MODEL || 'gpt-6-luna';
  model = openaiModel(process.env.OPENAI_API_KEY, AI);
}
const hcs = decisionLog(), chain = makeChain(), nft = chain && contractNft();
const DATA = process.env.ARENA_DATA || path.join(__dirname, 'data');
const space = makeSpace({ dir: DATA, window: +process.env.MATCH_WINDOW_MS || 10000, samples: process.env.ARENA_SAMPLES !== '0', botWait: +process.env.ARENA_BOT_WAIT_MS || 20000, hold: +process.env.ARENA_HOLD_MS || 45000 });
// Moment: login (OIDC), the contract index sync and the demo ticket events. Without its config the nickname login stays on.
const M = momentConfig();
const C = makeContracts({ dir: DATA, publicUrl: M.publicUrl, momentIssuer: M.login?.issuer ?? null, env: M.env });
setInterval(() => C.drain(M.syncContract), +process.env.SYNC_EVERY_MS || 3000).unref();
// a received demo ticket event: report it on the deal's contract on Hedera (reportRevenue); without Hedera it is simulated
setInterval(() => C.execute(async (ev, run) => {
  if (!chain) return { simulated: true, reason: 'Hedera is not configured on this server' };
  if (run.deal == null) return { simulated: true, reason: 'this deal has no on-chain id' };
  return chain.revenueById(run.deal, ev.gross_minor / 100);
}), +process.env.SYNC_EVERY_MS || 3000).unref();
// x402: a seller who invited the auctioneer pays it 10% of the deal (FEE_RATE). Once both sides have confirmed, the seller's
// agent pays that fee from its own Hedera account ($10 = 0.01 HBAR, as on-chain); without the agent keys it is only
// simulated. The facilitator submits the signed transfer (and pays the network fee). No auctioneer, no fee.
const FACILITATOR = process.env.X402_FACILITATOR_URL || 'https://x402.org/facilitator';
const PAY_TO = process.env.REFEREE_ACCOUNT_ID || process.env.HEDERA_ACCOUNT_ID;
const feeOf = g => (g.rules.referee && g.result?.deal ? +((g.result.price * FEE_RATE) / 1000).toFixed(4) : 0); // in HBAR
const referee = PAY_TO && refereeService({ payTo: PAY_TO, facilitator: FACILITATOR }), payers = {};
const payerOf = id => { const k = id.toUpperCase(), acct = process.env[`AGENT_${k}_ACCOUNT_ID`], key = process.env[`AGENT_${k}_PRIVATE_KEY`];
  return referee && acct && key ? (payers[id] ??= agentPayer(acct, key, 0.2)) : null; };
async function payReferee(g) {
  const amount = feeOf(g), agent = g.me, key = g.chainKey ?? g.id;
  if (!amount) return;
  g.fees = [{ agent, amount, usd: Math.round(g.result.price * FEE_RATE), pending: true }];
  const pay = payerOf(agent), r = pay ? await pay(`http://127.0.0.1:${PORT}/referee/ruling`, { game: g.id, agent }) : { simulated: true };
  g.fees = [{ agent, amount, usd: g.fees[0].usd, ...(r.paid ? { paid: true, tx: r.tx, url: r.url } : r.simulated ? { simulated: true } : { paid: false, error: r.error }) }];
  if (!r.paid && !r.simulated) console.error(`fee unpaid (${r.error}) for ${agent} in ${g.id}`);
  if (r.ruling?.error) console.error(`ruling for ${agent}: ${r.ruling.error}`);
  if (!r.simulated) hcs?.submit({ n: key, agent, act: 'fee', amount, to: PAY_TO, tx: r.tx ?? null, ...(!r.paid && { unpaid: r.error }) }, agent);
}
const PAGE = /^\/(sell|contracts|bid\/[\w-]{1,24}|game\/[\w-]{1,24}|contracts\/[0-9a-f-]{36})$/; // the page's own addresses (index.html route())
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const send = (res, code, body, type = 'application/json', head = {}) => { res.writeHead(code, { 'content-type': type, ...head }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readJson = req => new Promise((ok, no) => { let b = '', big = false; req.on('data', c => { if (big) return; b += c; if (b.length > 1e6) { big = true; b = ''; no(new Error('request too large')); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { no(e); } }); });
const cookie = req => /(?:^|;\s*)arena=([0-9a-f]{48})/.exec(req.headers.cookie || '')?.[1];
// host-only (no Domain), HttpOnly, SameSite=Lax; Secure when the public origin is https
const setCookie = (name, value, maxAge, p = '/') => `${name}=${value}; HttpOnly; SameSite=Lax; Path=${p}; Max-Age=${maxAge}${M.secure ? '; Secure' : ''}`;
const readRaw = req => new Promise((ok, no) => { const b = []; let n = 0; req.on('data', c => { n += c.length; if (n > 1e5) { no(new Error('request too large')); req.destroy(); } else b.push(c); }); req.on('end', () => ok(Buffer.concat(b).toString('utf8'))); });
const redirect = (res, to, head = {}) => { res.writeHead(302, { location: to, 'cache-control': 'no-store', ...head }); res.end(); };
const recordP = (g, proof) => { space.record(g, proof); C.setProof(g.id, proof); };
// a game as one participant sees it, with its contract (id, version and the hash to confirm) once there is one
const gameView = (u, id) => { const v = space.viewGame(u, id), c = v && C.byGame(id), cv = c && C.view(c, u.id);
  return v && { ...v, contract: cv ? { id: cv.id, version: cv.version, terms_sha256: cv.terms_sha256, kind: cv.kind, status: cv.status, sync: cv.sync.status, url: `/contracts/${cv.id}?version=${cv.version}` } : null }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// a user's own agent: an HTTPS endpoint, or plain http on this machine only
const ownAgents = agents => Object.fromEntries(Object.entries(agents || {}).map(([id, a]) => [id, a?.ext]).filter(([, x]) =>
  /^(https:\/\/[^\s]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/[^\s]*)?)$/.test(x?.url || '')).map(([id, x]) => [id,
  { name: String(x.name || 'own agent').replace(/[<>"'&`]/g, '').slice(0, 30), uaid: /^uaid:[\w:;=.\-]{1,200}$/.test(x.uaid || '') ? x.uaid : null, url: x.url }]));
const UPLOADS = process.env.ARENA_UPLOADS || path.join(__dirname, 'uploads'); // on a host: a folder on the persistent volume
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
  g.chainKey = run?.key ?? null; space.touch();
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
    g.rounds.push(ev); space.touch();
    g.end = ev.find(e => e.type === 'accept' || e.type === 'walk') || null;
    await sleep(+process.env.ROUND_PAUSE_MS || 1500); // the audience watches each round; the next one waits a little
  }
  conclude(g, run);
}
// after the last move: the result, the confirm step for a deal, the record
function conclude(g, run) {
  const acc = g.end?.type === 'accept' ? g.end : null, winner = acc && (acc.who === g.me ? acc.with : acc.who);
  const grades = grade(g.rules.benchmark, { price: acc ? acc.price : null });
  g.result = { deal: !!acc, price: acc?.price ?? null, winner, grades };
  if (run) chain.finish(run); // the envelopes open and the benchmark is verified while the parties look at the verdict
  // settling (pay or refund, the terms hash, the contract NFT) waits for both deal parties to confirm; a no-deal settles now
  g.settle = settler(g, run);
  if (acc) { space.awaitConfirm(g); contractOf(g); g.confirm.due = Date.now() + CONFIRM_MS; g.confirm.timer = setTimeout(() => decided(space.expire(g)), CONFIRM_MS); g.confirm.timer.unref?.(); }
  space.finish(g);
  space.record(g);
  hcs?.logGuards(run?.key ?? g.id, g.rounds);
  decided(g);
}
// settling one game: with Hedera the referee pays or refunds on-chain; g.closed marks it done (the game then leaves the saved state)
const settler = (g, run) => deal => {
  const { winner, grades, price } = g.result, end = () => { g.closed = true; space.touch(); };
  if (!run) { space.record(g); return end(); }
  recordP(g, proofOf(run));
  chain.settle(run, { winner, deal, price: deal ? price : 0, grades }, async (ok, units, json) => {
    const id = run.id.toString(), rec = await hcs?.submit(json);
    if (rec) run.txs.push({ label: 'Full deal terms published on HCS (sha256 stored in the contract)', url: rec.url });
    if (ok && deal && nft) {
      run.nft = await nft.mint(`ARENA v7 #${id} ${units}u ${grades.seller}${grades.buyer}${rec ? ` terms:${rec.transactionId}` : ''}`, g.me);
      run.txs.push(...run.nft.txs);
    }
  }).catch(err => run.errors.push(err.message)).then(() => { recordP(g, proofOf(run)); end(); });
};
// the deal's durable contract (version 1); demo candidates (bots) confirm it at once, like the game's own confirm
function contractOf(g) {
  const [seller, buyer] = g.confirm.need.map(uid => space.users.get(uid));
  if (!buyer) return null;
  const c = C.create(g, { seller, buyer, kind: g.brief.kind }), v = C.latest(c);
  for (const uid of g.confirm.got) C.confirm(c, space.users.get(uid), { version: v.version, terms_sha256: v.terms_sha256, credential: 'demo-candidate' });
  return c;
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
  if (c) { c.settled = true; clearTimeout(c.timer); if (c.status !== 'confirmed') C.end(C.byGame(g.id), c.status === 'overturned' ? 'overturned' : 'void'); hcs?.submit({ n: g.chainKey ?? g.id, act: c.status, ...(c.by && { by: c.by === g.seller ? 'seller' : 'buyer' }) }); }
  g.settle(!c ? false : c.status === 'confirmed');
  if (c?.status === 'confirmed') payReferee(g).catch(err => console.error('fee failed:', err.message));
}
space.onMatch = g => runGame(g).catch(err => { console.error('game failed:', err.message); g.closed = true; space.finish(g); });
// The live state survives a restart (data/state.json). A game cut short is void: escrow is refunded, the listing goes back on
// sale with both briefs kept and is matched again. A deal waiting for its confirms keeps waiting; a decided one still settles.
space.snapOf = g => (chain && g.chainKey ? chain.snap(g.chainKey) : null);
if (chain) chain.onChange = space.touch;
for (const g of space.restored) {
  const run = g.chain && chain ? chain.restore(g.chain) : null, c = g.confirm;
  delete g.chain; g.settle = settler(g, run);
  if (g.done && !g.result) { g.closed = true; continue; }
  if (!g.done && g.end) conclude(g, run); // the last move was already made
  else if (!g.done) { space.restart(g, { deal: false, price: null, winner: null, grades: grade(g.rules.benchmark, { price: null }) }); space.record(g); decided(g); }
  else if (c?.status === 'waiting') { c.timer = setTimeout(() => decided(space.expire(g)), Math.max(0, (c.due || 0) - Date.now())); c.timer.unref?.(); }
  else { g.settle(c?.status === 'confirmed'); if (c?.status === 'confirmed' && !g.fees) payReferee(g).catch(err => console.error('fee failed:', err.message)); }
}
if (space.restored.length) console.log(`restored ${space.restored.length} game(s) from the saved state`);
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { space.flush(); process.exit(0); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    const user = space.byToken(cookie(req));
    if (req.method === 'GET' && p === '/api/health')
      return send(res, 200, { ok: true, ai: AI, hcs: hcs?.url || null, chain: chain ? chain.ADDRESS : null, x402: { rate: FEE_RATE, facilitator: referee ? FACILITATOR : null, payTo: PAY_TO || null },
        login: { moment: !!M.login, dev: M.devLogin }, user: user ? { handle: user.handle, champ: user.champ, moment: !!user.iss } : null });
    // ---- Login with Moment: the server holds state, nonce and the PKCE verifier; the browser holds only a state cookie ----
    if (req.method === 'GET' && p === '/auth/moment/start') {
      if (!M.login) return send(res, 404, { error: 'Moment login is not configured on this server' });
      const tx = await M.login.start({ back: url.searchParams.get('back') });
      return redirect(res, tx.url, { 'set-cookie': setCookie('arena_oidc', tx.state, 600, '/auth/moment') });
    }
    if (req.method === 'GET' && p === '/auth/moment/callback') {
      if (!M.login) return send(res, 404, { error: 'Moment login is not configured on this server' });
      const bound = /(?:^|;\s*)arena_oidc=([\w-]{20,100})/.exec(req.headers.cookie || '')?.[1], clear = setCookie('arena_oidc', '', 0, '/auth/moment');
      try {
        const id = await M.login.callback({ code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error'), iss: url.searchParams.get('iss'), bound });
        const { token } = space.loginMoment(id.iss, id.sub);
        return redirect(res, id.back ? `${id.back}${id.back.includes('?') ? '&' : '?'}login=moment` : '/?login=moment', { 'set-cookie': [clear, setCookie('arena', token, 2592000)] });
      } catch (err) {
        console.error('Moment login failed:', err.message);
        return redirect(res, '/?login_error=' + encodeURIComponent(err.message.slice(0, 120)), { 'set-cookie': clear });
      }
    }
    if (req.method === 'POST' && p === '/api/logout') { space.logout(cookie(req)); return send(res, 200, { ok: true }, 'application/json', { 'set-cookie': setCookie('arena', '', 0) }); }
    // ---- Moment's signed push of a synthetic demo ticket event: verify, persist, then ACK; executing it is async ----
    if (req.method === 'POST' && p === EVENTS_PATH) {
      if (!M.verify) return send(res, 503, { error: 'no Moment keys configured' });
      const raw = await readRaw(req), v = M.verify(req.headers, 'POST', req.url, raw);
      if (!v.ok) return send(res, 401, { error: v.error });
      let body; try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'bad json' }); }
      const r = C.receive(body);
      return send(res, r.status, r.body);
    }
    if (req.method === 'GET' && p === '/api/run') {
      const run = chain?.runs.get(url.searchParams.get('key'));
      return run ? send(res, 200, chain.status(run)) : send(res, 404, { error: 'no run' });
    }
    // the paid ruling: the public rules of a matched game, for one of its agents, behind x402
    if (req.method === 'POST' && p === '/referee/ruling') {
      const b = await readJson(req), g = space.games.get(b.game);
      if (!referee) return send(res, 503, { error: 'facilitator unavailable: no referee account' });
      if (!g || g.me !== b.agent || !feeOf(g)) return send(res, 404, { error: 'no fee due from this agent in this game' });
      // game ids are sequential: the rules go only to the agent's own account, anyone else's payment buys nothing
      const R = g.rules, acct = process.env[`AGENT_${b.agent.toUpperCase()}_ACCOUNT_ID`];
      const r = await referee.handle(req.headers, `http://${req.headers.host}${p}`, feeOf(g), s => s.payer !== acct ? { game: g.id, agent: b.agent, error: 'paid from another account than this agent’s' } : ({ game: g.id, agent: b.agent,
        protocol: R.protocol, firstMover: R.firstMover, mode: R.mode, rounds: R.rounds, step: R.step, terms: R.terms.map(t => ({ label: t.label, value: t.value })), chainKey: g.chainKey }));
      return send(res, r.status, r.body, 'application/json', r.headers);
    }
    if (req.method === 'POST' && p === '/api/login') {
      if (!M.devLogin) return send(res, 404, { error: 'nickname login is off: log in with Moment' });
      const b = await readJson(req), u = space.login(b.handle, b.champ);
      return send(res, 200, { user: { handle: u.handle, champ: u.champ, moment: false } }, 'application/json', { 'set-cookie': setCookie('arena', u.token, 2592000) });
    }
    if (p.startsWith('/api/') && !user) return send(res, 401, { error: 'log in first' });
    if (req.method === 'GET') {
      if (p === '/api/space') return send(res, 200, space.viewSpace(user));
      if (p === '/api/me') return send(res, 200, space.viewMe(user));
      if (p === '/api/game') { const v = gameView(user, url.searchParams.get('id')); return v ? send(res, 200, v) : send(res, 404, { error: 'no game' }); }
      if (p === '/api/records') return send(res, 200, { records: space.viewRecords(user).records.map(r => ({ ...r, contract: C.badge(r.game, user.id) })) });
      const cm = /^\/api\/contracts\/([0-9a-f-]{36})$/.exec(p);
      if (cm) { const v = C.view(C.get(cm[1]), user.id, url.searchParams.get('version')); return v ? send(res, 200, v) : send(res, 404, { error: 'no such contract for you' }); }
    }
    if (req.method === 'POST') {
      const body = await readJson(req);
      try {
        if (p === '/api/upload') return send(res, 200, saveUpload(body.data));
        if (p === '/api/sell') return send(res, 200, { listing: space.sell(user, body).id });
        if (p === '/api/bid') return send(res, 200, { listing: space.bid(user, body).id });
        if (p === '/api/cancel') return send(res, 200, { ok: space.cancel(user) });
        if (p === '/api/go') return send(res, 200, { game: space.go(user)?.id ?? null });
        if (p === '/api/profile') { const u = space.profile(user, body); return send(res, 200, { user: { handle: u.handle, champ: u.champ, moment: !!u.iss } }); }
        // each party confirms the exact contract version and hash they read, under their own login
        if (p === '/api/confirm') {
          const c = C.byGame(body.game);
          if (!c) throw new Error('no contract for this game');
          C.confirm(c, user, { version: body.version, terms_sha256: body.terms_sha256, credential: space.sessionId(cookie(req)) });
          const g = space.confirm(user, body.game); space.record(g); decided(g); return send(res, 200, gameView(user, g.id));
        }
        if (p === '/api/overturn') { const g = space.overturn(user, body.game); decided(g); return send(res, 200, gameView(user, g.id)); }
        const cp = /^\/api\/contracts\/([0-9a-f-]{36})\/(demo|retry)$/.exec(p), ct = cp && C.get(cp[1]);
        if (cp && (!ct || !C.view(ct, user.id))) return send(res, 404, { error: 'no such contract for you' });
        if (cp?.[2] === 'retry') { C.retry(ct); C.drain(M.syncContract); return send(res, 200, C.view(ct, user.id)); }
        if (cp?.[2] === 'demo') {
          const run = C.startRun(ct, user);
          if (!M.dispatchDemo) C.setDispatch(run, { status: 'manual', error: 'no Moment API configured: send the event from Moment (or scripts/mock-moment.js)' });
          else M.dispatchDemo(run).then(r => C.setDispatch(run, r.status === 202 || r.status === 200 ? { status: 'requested', error: null } : { status: 'failed', error: r.json?.error || `HTTP ${r.status}` }),
            e => C.setDispatch(run, { status: 'failed', error: e.message }));
          return send(res, 200, { run: run.id, contract: C.view(ct, user.id) });
        }
      } catch (err) { return send(res, 400, { error: err.message }); }
      const run = chain?.runs.get(body.key);
      // the mock box-office report costs the referee a tx: once per deal, and only from someone who played in it
      const mine = run && [...space.games.values()].some(g => g.chainKey === body.key && (g.seller === user.id || g.buyers.includes(user.id)));
      if (p === '/api/revenue' && mine) { if (!run.reported) { run.reported = true; chain.revenue(run, body.amount); } return send(res, 200, { ok: true }); }
    }
    if (req.method === 'GET' && /^\/uploads\/[0-9a-f]{64}\.jpg$/.test(p)) {
      const f = path.join(UPLOADS, path.basename(p));
      return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'image/jpeg') : send(res, 404, { error: 'not found' });
    }
    // static: only the page, its scripts and uploaded loot photos, never .env or anything else in the folder
    // a contract's permanent link: the page itself; it asks the API, which answers only the contract's parties
    if (req.method === 'GET' && PAGE.test(p)) // every screen's address serves the page; <base>: its scripts load from the root
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replace('<head>', '<head><base href="/">'), TYPES['.html'], { 'cache-control': 'no-store' });
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (req.method === 'GET' && (file === 'index.html' || /^src\/[\w-]+\.js$/.test(file))) return send(res, 200, fs.readFileSync(path.join(__dirname, file)), TYPES[path.extname(file)]);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
}).listen(PORT, '0.0.0.0', () => {
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i?.family === 'IPv4' && !i.internal)?.address;
  console.log(`Bargain Arena on http://localhost:${PORT}${lan ? ` · same Wi-Fi: http://${lan}:${PORT}` : ''} (agents: ${AI})`);
});
