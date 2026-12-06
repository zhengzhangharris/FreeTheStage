// The space: who is logged in, the public loot listings, every user's sealed order and the referee's matching.
// Sealed numbers, clause picks and agent endpoints live only here. Clients only ever get the view* functions' output,
// which never holds another user's private data (test/space.test.js checks every JSON response of the server).
// Accounts: a Moment login binds one account to the verified (iss, sub) of its ID token (src/oidc.js); the nickname login
// (a handle and a champ) stays as a dev fallback. Sessions are random tokens kept only as sha256 hashes, with an expiry.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Solver = require('./solver.js');
const Clauses = require('./clauses.js');
const Judge = require('./judge.js');
const ids = require('./agent-ids.js');
const Q = require('../spe/enumerate.js');

const CHAMPS = { tie: { name: 'Vaulty', style: 'hard' }, nuo: { name: 'Mochi', style: 'soft' }, gu: { name: 'Puffo', style: 'bluff' }, gen: { name: 'Echo', style: 'echo' }, ye: { name: 'Shade', style: 'snipe' } };
// A lot is a slice of future revenue of an experience good: share % of the ticket / door / fee money of an event, for a
// run, with the seller's expected total sales. The buyer pays the price today and gets that share of what Moment reports.
const WHAT = { performance: 'ticket revenue', venue: 'door revenue', service: 'service fees' };
const SHARES = [10, 15, 20, 25, 30, 40, 50], FEE_RATE = 0.1; // the auctioneer's fee: 10% of the deal, paid by the seller who invited it
function sliceOf(x) {
  if (!x || !WHAT[x.kind]) return null;
  const share = SHARES.includes(+x.share) ? +x.share : 20, runs = /^\d{1,2} (show|night|month)s?$/.test(x.runs || '') ? x.runs : '1 show';
  const est = Math.min(10000, Math.max(100, Math.round((+x.est || 1000) / 100) * 100));
  return { kind: x.kind, share, runs, est, payout: Math.round((share * est) / 100) };
}
const sliceText = s => `${s.share}% of the ${WHAT[s.kind]} · ${s.runs} · expected sales $${s.est.toLocaleString('en-US')}`;
const cut = (s, n) => String(s ?? '').trim().slice(0, n);
const KINDS = ['venue', 'service', 'performance'];
const SESSION_MS = 30 * 24 * 3600e3;
const r10 = p => Math.round(p / 10) * 10;
// a sealed price: a number, snapped into the mechanism menu's domain ($10–$1,000 in $10 steps, Solver.DOMAIN)
const price = v => { if (!Number.isFinite(Number(v))) throw new Error('bad number'); return Solver.clampPrice(v); };

function space({ dir, table = Q.table(), window = 10000, now = Date.now, rnd = Math.random, samples = false, botWait = 20000, hold = 0 } = {}) {
  const file = dir && path.join(dir, 'users.json');
  const users = new Map(), listings = new Map(), games = new Map();
  let seq = 0, demo = false;
  if (samples) setTimeout(() => setDemo(true), 0);
  const id = p => `${p}${++seq}`;
  try { for (const u of JSON.parse(fs.readFileSync(file, 'utf8'))) { users.set(u.id, u); seq = Math.max(seq, +u.id.slice(1) || 0); } } catch {}
  // each user's own contract records (one per game they played in), kept on disk: only their side, never the other's limits
  const recFile = dir && path.join(dir, 'records.json'), records = new Map();
  try { for (const [uid, list] of Object.entries(JSON.parse(fs.readFileSync(recFile, 'utf8')))) records.set(uid, list); } catch {}
  // ids keep counting after a restart (game ids key the records and the contracts, so they must never repeat)
  for (const list of records.values()) for (const r of list) seq = Math.max(seq, +String(r.game).slice(1) || 0);
  // the live state, kept on disk: listings with their sealed briefs and bids, games not settled yet, the sample creators
  const stateFile = dir && path.join(dir, 'state.json'), restored = [];
  let dirty = null, snapOf = () => null;
  const dump = () => {
    const live = [...games.values()].filter(g => !g.closed), keep = new Set(live.map(g => g.listing));
    return { seq, bots: [...users.values()].filter(u => u.bot).map(({ id, handle, champ }) => ({ id, handle, champ })),
      listings: [...listings.values()].filter(l => l.status !== 'closed' || keep.has(l.id)).map(({ timer, due, bids, ...l }) => ({ ...l, bids: [...bids] })),
      games: live.map(({ settle, seen, confirm, ...g }) => ({ ...g, seen: [...(seen || [])], confirm: confirm && (({ timer, ...c }) => c)(confirm), chain: snapOf(g) })) };
  };
  const write = () => { dirty = null; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(stateFile + '.tmp', JSON.stringify(dump())); fs.renameSync(stateFile + '.tmp', stateFile); };
  const touch = () => { if (stateFile && !dirty) (dirty = setTimeout(write, 100)).unref?.(); };
  const flush = () => { if (dirty) { clearTimeout(dirty); write(); } };
  const saveRecords = () => { if (recFile) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(recFile, JSON.stringify(Object.fromEntries(records))); } };
  const save = () => { if (!file) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify([...users.values()].filter(u => !u.bot).map(({ id, handle, champ, iss, sub }) => ({ id, handle, champ, ...(iss && { iss, sub }) })))); };
  // sessions: sha256(token) -> { uid, exp }; the token itself is only ever in the browser's cookie
  const sessFile = dir && path.join(dir, 'sessions.json'), sessions = new Map(), hashT = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  try { for (const [h, x] of Object.entries(JSON.parse(fs.readFileSync(sessFile, 'utf8')))) if (x.exp > now() && users.has(x.uid)) sessions.set(h, x); } catch {}
  for (const u of users.values()) if (u.token) { sessions.set(hashT(u.token), { uid: u.id, exp: now() + SESSION_MS }); delete u.token; } // users.json from before sessions
  const saveSessions = () => { if (sessFile) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(sessFile, JSON.stringify(Object.fromEntries(sessions))); } };
  function newSession(u) {
    for (const [h, x] of sessions) if (x.exp <= now()) sessions.delete(h);
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(hashT(token), { uid: u.id, exp: now() + SESSION_MS }); saveSessions();
    return token;
  }
  const cleanHandle = h => cut(String(h ?? '').replace(/[<>"'&`]/g, ''), 20);

  // the nickname login (dev fallback): a new account every time
  function login(handle, champ) {
    if (!CHAMPS[champ]) throw new Error('pick a champ');
    const u = { id: id('u'), handle: cleanHandle(handle) || 'guest', champ };
    users.set(u.id, u); save();
    u.token = newSession(u);
    return u;
  }
  // a verified Moment identity: the same (iss, sub) always gets the same account; a new one picks its champ afterwards
  function loginMoment(iss, sub) {
    let u = [...users.values()].find(x => x.iss === iss && x.sub === sub);
    if (!u) { u = { id: id('u'), handle: null, champ: null, iss, sub }; users.set(u.id, u); save(); }
    return { user: u, token: newSession(u) };
  }
  function profile(u, b) {
    if (b.champ != null) { if (!CHAMPS[b.champ]) throw new Error('pick a champ'); if (orderOf(u)) throw new Error('finish your order first'); u.champ = b.champ; }
    if (b.handle != null) u.handle = cleanHandle(b.handle) || u.handle || (u.iss ? null : 'guest');
    if (!u.handle) u.handle = 'moment-' + crypto.createHash('sha256').update(u.sub || u.id).digest('hex').slice(0, 4);
    save();
    return u;
  }
  const byToken = t => { const x = t && sessions.get(hashT(t)); return x && x.exp > now() ? users.get(x.uid) || null : null; };
  const sessionId = t => (t ? hashT(t).slice(0, 16) : null);
  const logout = t => { if (t && sessions.delete(hashT(t))) saveSessions(); };

  // the user's current order (one at a time): the listing they sell, or the listing they bid on
  const orderOf = u => [...listings.values()].find(l => l.status !== 'closed' && (l.seller === u.id || l.bids.has(u.id))) || null;
  const extOf = x => (x && /^https?:\/\/\S+$/.test(x.url || '') ? { url: cut(x.url, 200), name: cut(x.name, 30) || 'own agent', uaid: cut(x.uaid, 200) } : null);
  const picksOf = (p, n) => Array.from({ length: n }, (_, i) => (Clauses.PICKS.includes(p?.[i]) ? p[i] : 'any'));

  const needChamp = u => { if (!CHAMPS[u.champ]) throw new Error('pick your champ first'); };
  function sell(u, b) {
    needChamp(u);
    const old = orderOf(u);
    if (old && (old.seller !== u.id || old.status !== 'open')) throw new Error('you already have an order');
    const img = /^\/uploads\/[0-9a-f]{64}\.jpg$/.test(b.loot?.img || '') ? b.loot.img : null, slice = sliceOf(b.loot?.slice);
    if (slice && slice.payout > Solver.DOMAIN.max) throw new Error('that slice is expected to pay more than $1,000: pick a smaller share or a shorter run');
    const loot = { key: 'custom', name: cut(b.loot?.name, 40) || 'Mystery slice', desc: slice ? sliceText(slice) : cut(b.loot?.desc, 140), details: cut(b.loot?.details, 280), img, ...(slice && { slice }) };
    const clauses = (Array.isArray(b.clauses) ? b.clauses : Clauses.DEFAULTS).slice(0, Clauses.MAX).map(c => ({ label: cut(c?.label, 40) || 'Untitled clause', def: 'no' }));
    const floor = price(b.floor), goal = Math.max(floor, price(b.goal));
    const sealed = { goal, floor, picks: picksOf(b.picks, clauses.length), obj: b.obj === 'seller' ? 'seller' : 'fair', ref: b.ref !== false, ext: extOf(b.ext) };
    if (old) { Object.assign(old, { sealed }, !old.bids.size && { loot, scene: cut(b.scene, 8), kind: slice?.kind || old.kind }); old.hold = 0; clearTimeout(old.timer); old.timer = null; if (old.bids.size) schedule(old); touch(); return old; }
    const l = { id: id('l'), seller: u.id, loot, clauses, scene: cut(b.scene, 8), kind: slice?.kind || (KINDS.includes(b.kind) ? b.kind : 'performance'), at: now(), status: 'open', bids: new Map(), timer: null, game: null, sealed };
    listings.set(l.id, l); touch();
    if (demo && !u.bot) botsBid(l);
    return l;
  }

  function bid(u, b) {
    const l = listings.get(b.listing);
    if (!l || l.status !== 'open') throw new Error('that listing is gone');
    if (l.seller === u.id) throw new Error('that is your own listing');
    needChamp(u);
    if (orderOf(u)) throw new Error('you already have an order');
    const cap = price(b.cap);
    if (!u.bot) { for (const uid of [...l.bids.keys()]) if (users.get(uid).bot) l.bids.delete(uid); clearTimeout(l.timer); l.timer = null; }
    l.bids.set(u.id, { goal: Math.min(cap, price(b.goal)), cap, picks: picksOf(b.picks, l.clauses.length), ext: extOf(b.ext), at: now() });
    schedule(l); touch();
    return l;
  }

  function cancel(u) {
    const l = orderOf(u);
    if (!l || l.status !== 'open') return false;
    touch();
    if (l.seller === u.id) { l.status = 'closed'; clearTimeout(l.timer); for (const b of l.bids.keys()) note(b, 'The seller took that listing down.'); }
    else l.bids.delete(u.id);
    return true;
  }

  const notes = new Map(), note = (uid, text) => notes.set(uid, text);
  let onMatch = () => {};
  // the referee matches a listing `window` ms after its first bid (or at once when the seller says go)
  // after a no deal the listing is back on sale: matching holds a little so both sides can adjust their briefs first
  function schedule(l) { if (!l.timer) { const w = Math.max(window, (l.hold || 0) - now()); l.due = now() + w; l.timer = setTimeout(() => referee(l), w); } }

  // Matching (demo mode): everyone who bid is matched, nothing is filtered. Clauses: the seller's pick stands; where the
  // seller doesn't care, the buyers' majority stands (a tie takes the default). Ranges that don't overlap still negotiate
  // (the guardrails make it a no deal). Each champ appears once per game: a clash gets a stand-in champ (humans keep theirs
  // first), up to 5 agents. One matched buyer is a duel, several make an auction: the same flow.
  const champOf = (g, uid) => g?.cast?.[uid] ?? users.get(uid).champ;
  function cast(uids) {
    const out = {}, used = new Set(), order = [...uids].sort((a, b) => !!users.get(a).bot - !!users.get(b).bot);
    for (const uid of order) {
      const c = [users.get(uid).champ, ...Object.keys(CHAMPS)].find(c => !used.has(c));
      if (c) { out[uid] = c; used.add(c); }
    }
    return out;
  }
  function referee(l) {
    clearTimeout(l.timer); l.timer = null; l.hold = 0;
    if (l.status !== 'open') return null;
    const sealed = l.sealed, C0 = cast([l.seller, ...l.bids.keys()]);
    const kept = [...l.bids].filter(([uid]) => C0[uid]), ch = uid => C0[uid];
    for (const uid of l.bids.keys()) if (!C0[uid]) { l.bids.delete(uid); note(uid, `“${l.loot.name}” was full (5 agents max). Try another listing.`); }
    if (!kept.length) return null;
    const side = l.clauses.map((c, i) => {
      if ((sealed.picks[i] || 'any') !== 'any') return 'any';
      const n = v => kept.filter(([, b]) => b.picks[i] === v).length, y = n('yes'), no = n('no');
      return !y && !no ? 'any' : y > no ? 'yes' : no > y ? 'no' : c.def || 'no';
    });
    const C = Clauses.resolve(l.clauses, sealed.picks, side);
    const lims = Object.fromEntries(kept.map(([uid, b]) => [ch(uid), b.cap]));
    const [, top] = kept.reduce((a, b) => (b[1].cap > a[1].cap ? b : a));
    const sol = Solver.solve({ seller: { value: sealed.goal, floor: sealed.floor }, buyer: { value: top.goal, cap: Math.max(top.cap, sealed.floor) }, objective: sealed.obj, table, fixed: sealed.ref ? null : Solver.STANDARD });
    const rules = { referee: sealed.ref, objective: sealed.obj, protocol: sol.protocol, candidates: sol.candidates, spe: sol.spe, benchmark: sol.benchmark, firstMover: sol.rules.firstMover, mode: sol.rules.mode,
      rounds: sol.rules.rounds, step: Math.max(10, r10(sol.rules.step)), minPrice: sol.rules.minPrice, maxPrice: sol.rules.maxPrice, lims, clauses: l.clauses, terms: C.terms,
      otherPicks: Object.fromEntries(kept.map(([uid, b]) => [ch(uid), b.picks])) };
    const sc = ch(l.seller);
    const g = { id: id('g'), listing: l.id, seller: l.seller, buyers: kept.map(([uid]) => uid), rules, rounds: [], done: false, end: null, chainKey: null, result: null,
      brief: { role: 'sell', goal: sealed.goal, floor: sealed.floor, obj: sealed.obj, loot: l.loot, own: sealed.ext, scene: l.scene, kind: l.kind }, me: sc, rivals: kept.map(([uid]) => ch(uid)), cast: C0,
      agents: Object.fromEntries([[sc, { ...CHAMPS[sc], ext: sealed.ext }], ...kept.map(([uid, b]) => [ch(uid), { ...CHAMPS[ch(uid)], goal: b.goal, ext: b.ext }])]) };
    g.at = now(); g.bidsAt = Object.fromEntries(kept.map(([uid, b]) => [uid, { cap: b.cap }]));
    l.status = 'playing'; l.game = g.id; games.set(g.id, g); touch();
    onMatch(g);
    return g;
  }
  // After a deal both deal parties confirm before the referee settles it on-chain and mints the contract (bots confirm at
  // once). A party whose deal deviates from the chosen SPE against its own side by more than the normal band may overturn
  // instead (Judge.deviation): the
  // deal is void and the same sealed orders go back to the referee for a new negotiation.
  function awaitConfirm(g) {
    const buyer = g.result?.winner && g.buyers.find(uid => champOf(g, uid) === g.result.winner), need = [g.seller, buyer].filter(Boolean);
    const got = need.filter(uid => users.get(uid).bot);
    touch();
    return (g.confirm = { need, got, status: got.length === need.length ? 'confirmed' : 'waiting', by: null, next: null });
  }
  const sideOf = (g, uid) => (uid === g.seller ? 'seller' : 'buyer');
  const devOf = (g, uid) => Judge.deviation(g.rules.benchmark, g.result?.price ?? null, sideOf(g, uid));
  function decide(u, gid) {
    const g = games.get(gid), c = g?.confirm;
    if (!c || !c.need.includes(u.id)) throw new Error('not your deal to confirm');
    if (c.status !== 'waiting') throw new Error('this deal is already decided');
    return g;
  }
  function confirm(u, gid) {
    const g = decide(u, gid), c = g.confirm;
    if (!c.got.includes(u.id)) c.got.push(u.id);
    if (c.need.every(uid => c.got.includes(uid))) c.status = 'confirmed';
    touch();
    return g;
  }
  function overturn(u, gid) {
    const g = decide(u, gid), c = g.confirm;
    if (!g.rules.referee || !devOf(g, u.id)?.overturn) throw new Error('only a deal off the fair price against your side can be overturned');
    c.status = 'overturned'; c.by = u.id;
    const l = listings.get(g.listing); l.status = 'open'; l.game = null;
    for (const uid of c.need) if (uid !== u.id) note(uid, `The ${sideOf(g, u.id)} overturned the deal on “${l.loot.name}”: it was off the fair price against their side. The agents negotiate again.`);
    c.next = referee(l)?.id ?? null; touch();
    return g;
  }
  const expire = g => { if (g.confirm?.status === 'waiting') g.confirm.status = 'expired'; touch(); return g; };
  const go = u => { const l = orderOf(u); if (l && l.seller === u.id && l.bids.size) return referee(l); return null; };
  // a deal closes the listing; a no deal puts it back on sale with no bids, so either side can adjust and try again
  function finish(g, keep) {
    g.done = true; touch();
    const l = listings.get(g.listing), bot = users.get(g.seller).bot;
    if (g.result && !g.result.deal) { l.status = 'open'; l.game = null; if (keep) { if (l.bids.size) schedule(l); } else { l.bids.clear(); l.hold = now() + hold; } if (demo && !bot) botsBid(l); }
    else l.status = 'closed';
    if (bot) setTimeout(restock, 3000).unref?.();
  }

  // A contract record as one participant keeps it: the item, price, counterpart, clauses, venue, the verdict against the
  // fair (SPE) price from their own side, the status and the on-chain proof. Their own limit is theirs to see; the other
  // side's limit never goes in. proof = { deal, contract, settle, terms, nft } (links), from the server.
  function recordFor(g, uid, proof) {
    const sell = g.seller === uid, u = users.get(uid), res = g.result || {}, c = g.confirm;
    const winner = res.winner ? g.buyers.find(b => champOf(g, b) === res.winner) : null;
    const lost = !sell && res.deal && winner !== uid;
    const other = sell ? (winner ? [winner] : g.buyers) : [g.seller];
    const status = !g.done ? 'playing' : lost ? 'lost' : !res.deal ? 'no deal' : !c ? 'confirmed' : c.status === 'expired' ? 'void' : c.status;
    const dev = res.deal && !lost && g.rules.referee ? Judge.deviation(g.rules.benchmark, res.price, sell ? 'seller' : 'buyer') : null;
    const own = sell ? g.brief : null, bid = !sell ? g.bidsAt?.[uid] : null;
    return { game: g.id, at: g.at || now(), role: sell ? 'sell' : 'buy', champ: champOf(g, uid), item: { name: g.brief.loot.name, key: g.brief.loot.key, img: g.brief.loot.img || null },
      venue: g.brief.scene || null, counterparts: other.map(x => pub(x, g)).map(({ handle, champ, bot }) => ({ handle, champ, bot })),
      price: res.deal ? res.price : null, status, by: c?.by ? (c.by === uid ? 'you' : 'other') : null, next: c?.next ?? null,
      clauses: (g.rules.terms || []).map(t => ({ label: t.label, value: t.value })), protocol: { firstMover: g.rules.firstMover, mode: g.rules.mode, rounds: g.rules.rounds },
      referee: !!g.rules.referee, fee: res.deal && !lost && g.rules.referee ? Math.round(res.price * FEE_RATE) : 0, slice: g.brief.loot.slice || null,
      fairPrice: g.done && g.rules.referee ? g.rules.benchmark?.mid ?? null : null, verdict: dev && { level: dev.level, pct: Math.round(Math.abs(dev.d) * 100) },
      yourLimit: sell ? own.floor : bid?.cap ?? null, proof: proof || null };
  }
  // write (or update) the record of game g for every user who played in it
  function record(g, proof) {
    if (!g.done) return;
    for (const uid of [g.seller, ...g.buyers]) {
      if (users.get(uid)?.bot) continue;
      const list = records.get(uid) || [], r = recordFor(g, uid, proof ?? list.find(x => x.game === g.id)?.proof), i = list.findIndex(x => x.game === r.game);
      if (i >= 0) list[i] = r; else list.push(r);
      records.set(uid, list);
    }
    saveRecords();
  }
  const viewRecords = u => ({ records: [...(records.get(u.id) || [])].reverse() });

  // demo candidates: bot users that list loot and bid on new listings with random sealed numbers around the item's value
  const BOTS = [['@luna', 'gu'], ['@rio', 'tie'], ['@kai_07', 'gen'], ['@mila', 'ye'], ['@zora', 'nuo'], ['@pixel', 'tie'], ['@mr.fox', 'gu']];
  // the sample creators' slices (the first four bots keep one listed each): [event, kind, share, runs, expected sales, auctioneer]
  const SAMPLES = [['Neon Nights Tour', 'performance', 20, '4 shows', 3000, true], ['Friday Jazz · Blue Room', 'venue', 15, '8 nights', 4000, false],
    ['Live Portrait Sessions', 'service', 30, '3 months', 1500, true], ['Open-air Poetry Night', 'performance', 50, '1 show', 800, false]];
  function setDemo(on) {
    demo = !!on;
    if (!demo) return;
    for (const [handle, champ] of BOTS) if (![...users.values()].some(u => u.bot && u.handle === handle)) { const u = login(handle, champ); u.bot = true; logout(u.token); delete u.token; }
    restock();
    for (const l of listings.values()) if (l.status === 'open' && !users.get(l.seller).bot) botsBid(l);
  }
  // the demo sellers keep a guitar and a robot listed: a sold one comes back
  function restock() {
    if (!demo) return;
    const bots = [...users.values()].filter(u => u.bot);
    SAMPLES.forEach(([name, kind, share, runs, est, ref], i) => {
      const b = bots[i];
      if (!b || orderOf(b)) return;
      const base = (share * est) / 100, f = r10(base * (0.6 + rnd() * 0.15));
      sell(b, { loot: { name, slice: { kind, share, runs, est } }, floor: f, goal: r10(f * 1.3), picks: Clauses.randomPicks(2, rnd), obj: i % 2 ? 'fair' : 'seller', ref,
        scene: { performance: 'concert', venue: 'garden', service: 'gallery' }[kind] });
    });
  }
  function botsBid(l) {
    const base = l.loot.slice?.payout || 300, people = () => [...l.bids.keys()].some(uid => !users.get(uid).bot);
    const go = () => {
      if (l.status !== 'open' || people()) return;
      const free = [...users.values()].filter(u => u.bot && !orderOf(u) && u.id !== l.seller).sort(() => rnd() - 0.5).slice(0, 1 + Math.floor(rnd() * 2));
      free.forEach((u, k) => setTimeout(() => { if (l.status === 'open' && !orderOf(u) && !people()) { const cap = Solver.clampPrice(base * (0.8 + rnd() * 0.25)); l.bids.set(u.id, { goal: r10(cap * 0.8), cap, picks: Clauses.randomPicks(l.clauses.length, rnd), ext: null, at: now() }); schedule(l); touch(); } }, 800 + k * 900).unref?.());
    };
    setTimeout(go, botWait).unref?.();
  }

  // ---- views: the only data that leaves the server ----
  const pub = (uid, g) => { const u = users.get(uid), c = champOf(g, uid); return { handle: u.handle, champ: c, bot: !!u.bot, uaid: ids[c]?.uaid ?? null }; };
  function viewSpace(u) {
    const open = [...listings.values()].filter(l => l.status === 'open');
    const sellers = open.length, buyers = open.reduce((n, l) => n + l.bids.size, 0);
    return { demo, counts: { total: sellers + buyers, sellers, buyers, online: [...users.values()].filter(x => !x.bot).length },
      listings: open.map(l => ({ id: l.id, loot: l.loot, clauses: l.clauses.map(c => c.label), ref: !!l.sealed.ref, kind: l.kind, seller: pub(l.seller), bidders: l.bids.size, mine: l.seller === u.id, joined: l.bids.has(u.id) })) };
  }
  function viewMe(u) {
    const l = orderOf(u), g = l?.game ? games.get(l.game) : [...games.values()].reverse().find(x => x.seller === u.id || x.buyers.includes(u.id));
    const own = l && (l.seller === u.id ? { role: 'sell', listing: l.id, ...l.sealed, loot: l.loot, clauses: l.clauses } : { role: 'buy', listing: l.id, ...l.bids.get(u.id), loot: l.loot, clauses: l.clauses });
    return { user: { handle: u.handle, champ: u.champ, moment: !!u.iss }, order: own || null, status: l ? (l.status === 'open' ? 'waiting' : 'playing') : 'none',
      bidders: l && l.seller === u.id ? l.bids.size : null, due: l?.timer ? l.due : null, game: g && !(g.done && g.seen?.has(u.id) && !(g.confirm?.status === 'waiting' && g.confirm.need.includes(u.id) && !g.confirm.got.includes(u.id))) ? g.id : null, note: notes.get(u.id) || null };
  }
  // one game as one participant sees it: their own side, the counterparts, public moves; prices of the protocols, the
  // benchmark and the envelopes only once the game is over (they are revealed on-chain then)
  // the referee's x402 income: every fee an agent paid for a ruling, in all games (public on Hedera anyway)
  const income = () => { const paid = [...games.values()].flatMap(g => g.fees || []).filter(f => f.paid); return { hbar: +paid.reduce((n, f) => n + f.amount, 0).toFixed(8), fees: paid.length }; };
  function viewGame(u, gid) {
    const g = games.get(gid);
    if (!g || (g.seller !== u.id && !g.buyers.includes(u.id))) return null;
    const sell = g.seller === u.id, me = champOf(g, u.id), seller = champOf(g, g.seller), R = g.rules;
    const hide = e => (e.who === me ? e : (({ guard, asked, blocked, ...rest }) => rest)(e));
    const mine = ev => ev.flatMap(e => {
      if (sell) return [hide(e)];
      if (e.type === 'accept' && e.who !== me && e.with !== me) return [{ who: seller, type: 'sold', price: e.price, say: 'Sold to another buyer!', source: 'rule' }];
      return e.who === me || e.who === seller ? [hide(e)] : [];
    });
    const open = g.done;
    const rules = { referee: !!R.referee, objective: R.objective, protocol: R.protocol, firstMover: R.firstMover, mode: R.mode, rounds: R.rounds, step: R.step, minPrice: R.minPrice, maxPrice: R.maxPrice,
      clauses: R.clauses, terms: R.terms, left: {}, otherPicks: open ? R.otherPicks : {},
      candidates: R.candidates.map(c => (open ? c : { firstMover: c.firstMover, mode: c.mode, rounds: c.rounds, chosen: c.chosen })),
      ...(open && { benchmark: R.benchmark, spe: R.spe }) };
    const counterparts = (sell ? g.buyers : [g.seller]).map(x => pub(x, g));
    if (open) (g.seen ??= new Set()).add(u.id);
    const c = g.confirm, confirm = c && { status: c.status, party: c.need.includes(u.id), mine: c.got.includes(u.id), by: c.by ? (c.by === u.id ? 'you' : 'other') : null, next: c.next,
      level: c.need.includes(u.id) ? devOf(g, u.id)?.level ?? null : null };
    return { id: g.id, role: sell ? 'sell' : 'buy', me, own: u.champ, counterparts, confirm, loot: g.brief.loot, scene: g.brief.scene, rules, rounds: g.rounds.map(mine), done: g.done, result: g.result, chainKey: g.chainKey,
      fees: g.fees || [], income: income() };
  }

  // a game cut short by a restart is void: its listing goes back on sale with every sealed brief kept, and is matched again
  function restart(g, result) {
    g.result = result;
    for (const uid of [g.seller, ...g.buyers]) note(uid, 'The server restarted during your bargain. Your brief is kept: the agents start again.');
    finish(g, true);
  }
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    seq = Math.max(seq, s.seq || 0);
    for (const b of s.bots) users.set(b.id, { ...b, bot: true });
    for (const l of s.listings) if (users.has(l.seller)) listings.set(l.id, { ...l, bids: new Map(l.bids.filter(([uid]) => users.has(uid))), timer: null });
    for (const g of s.games) if (listings.has(g.listing) && g.buyers.every(uid => users.has(uid))) restored.push(games.set(g.id, { ...g, seen: new Set(g.seen) }).get(g.id));
    for (const l of listings.values()) {
      if (l.status === 'playing' && !games.has(l.game)) { l.status = 'open'; l.game = null; }
      if (l.status === 'open' && l.bids.size) schedule(l);
    }
  } catch (err) { if (stateFile && err.code !== 'ENOENT') console.error('state not restored:', err.message); }

  return { restored, restart, touch, flush, set snapOf(f) { snapOf = f; }, CHAMPS, users, listings, games, login, loginMoment, profile, logout, sessionId, byToken, sell, bid, cancel, go, referee, finish, awaitConfirm, confirm, overturn, expire, setDemo, viewSpace, viewMe, viewGame, record, viewRecords,
    set onMatch(f) { onMatch = f; } };
}

module.exports = { space, CHAMPS, FEE_RATE };
