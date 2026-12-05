// Durable contracts. A deal becomes a contract with a permanent id (a UUID, unlike game numbers which restart) and
// immutable numbered versions; each version's body is canonical JSON and its sha256 is what the parties confirm. Each party
// confirms the same version and hash under their own login; only then is the contract confirmed. A confirmed contract whose
// parties both logged in with Moment goes on a persistent sync queue that registers its index (never the body, prices
// limits or accounts) with Moment, retrying until Moment answers. Demo runs bind Moment's synthetic ticket events to one
// frozen contract version; each event is stored once per (integration, environment, demo_run_id, event_id).
// Everything lives in one JSON file (written atomically), so a restart resumes the queue where it stopped.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const T = require('./terms.js');

const KINDS = ['venue', 'service', 'performance'];
const CONSENT = 'arena-confirm-v1'; // the wording the confirm button shows (see index.html); bump when it changes
const INTEGRATION = 'moment-auction-arena';
const uuid = () => crypto.randomUUID();
const iso = t => new Date(t).toISOString();
const cut = (s, n) => String(s ?? '').slice(0, n);

function contracts({ dir, publicUrl = 'http://localhost:8000', momentIssuer = null, env = 'dev', now = Date.now } = {}) {
  const file = dir && path.join(dir, 'contracts.json');
  let db = { contracts: {}, runs: {}, events: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => { if (!file) return; fs.mkdirSync(dir, { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, file); };
  const byGame = gid => Object.values(db.contracts).find(c => c.game === gid) || null;
  const latest = c => c.versions[c.versions.length - 1];
  const link = (c, v) => `${publicUrl.replace(/\/$/, '')}/contracts/${c.id}?version=${v}`;
  const party = (c, uid) => c.parties.find(p => p.uid === uid) || null;
  const moment = u => (u?.iss && u?.sub && u.iss === momentIssuer ? { iss: u.iss, sub: u.sub } : null);

  // a deal waiting for both confirmations: version 1 of its contract. The body holds the agreed terms only: no sealed
  // limits, no bids, no session or account data. g.done games only; one contract per game.
  function create(g, { seller, buyer, kind }) {
    if (byGame(g.id)) return byGame(g.id);
    const loot = g.brief.loot, R = g.rules, at = now();
    const parties = [{ role: 'seller', uid: seller.id, champ: seller.champ, moment: moment(seller) }, { role: 'buyer', uid: buyer.id, champ: buyer.champ, moment: moment(buyer) }];
    const body = {
      schema: 'arena.contract/v1', contract_kind: KINDS.includes(kind) ? kind : 'performance', title: cut(loot.name, 80) || 'Arena deal',
      item: { name: cut(loot.name, 40), desc: cut(loot.desc, 140), details: cut(loot.details, 280), image: /([0-9a-f]{64})\.jpg$/.exec(loot.img || '')?.[1] ?? null },
      price: { currency: 'USD', amount_minor: Math.round(g.result.price * 100) },
      clauses: (R.terms || []).map(t => ({ label: cut(t.label, 40), value: t.value === 'yes' ? 'yes' : 'no' })),
      protocol: { first_mover: R.firstMover, mode: R.mode, rounds: R.rounds, objective: R.objective },
      venue: g.brief.scene || null, parties: parties.map(p => ({ role: p.role, arena_user: p.uid, champ: p.champ, moment_user: p.moment?.sub ?? null })),
      arena_game: g.id, created_at: iso(at),
    };
    const c = { id: uuid(), game: g.id, kind: body.contract_kind, created_at: at, status: 'waiting', parties,
      versions: [{ version: 1, body, terms_sha256: T.sha256(T.canonical(body)).slice(2), created_at: at }], confirmations: [], confirmed_at: null,
      sync: { status: 'not_queued', attempts: 0, next_at: null, moment_id: null, error: null, synced_at: null }, proof: null };
    db.contracts[c.id] = c; save();
    return c;
  }

  // one party confirms one exact version + hash. Bots (demo candidates) confirm through the same path, without a session.
  function confirm(c, u, { version, terms_sha256, credential = null }) {
    const p = party(c, u.id);
    if (!p) throw new Error('not your contract');
    if (c.status !== 'waiting') throw new Error('this contract is already ' + c.status);
    const v = latest(c);
    if (+version !== v.version || String(terms_sha256 || '').replace(/^0x/, '') !== v.terms_sha256) throw new Error('the contract changed: reload and read it again');
    if (!c.confirmations.some(x => x.uid === u.id && x.version === v.version))
      c.confirmations.push({ version: v.version, terms_sha256: v.terms_sha256, uid: u.id, role: p.role, moment: moment(u), at: now(), credential_id: credential, consent_version: CONSENT });
    if (c.parties.every(q => c.confirmations.some(x => x.uid === q.uid && x.version === v.version))) {
      c.status = 'confirmed';
      c.confirmed_at = Math.max(...c.confirmations.filter(x => x.version === v.version).map(x => x.at));
      enqueue(c);
    }
    save();
    return c;
  }
  const end = (c, status) => { if (c && c.status === 'waiting') { c.status = status; save(); } return c; };
  const setProof = (gid, proof) => { const c = byGame(gid); if (c && proof) { c.proof = proof; save(); } };

  // ---- the sync queue: register the confirmed index with Moment, both parties on Moment, else it stays Arena-only ----
  function enqueue(c) {
    if (!c.parties.every(p => p.moment) || !c.confirmations.every(x => x.moment)) { c.sync = { ...c.sync, status: 'not_linked', error: 'a party did not log in with Moment' }; return; }
    c.sync = { ...c.sync, status: 'pending', next_at: now(), error: null };
  }
  // the index Moment stores: who, what kind, which exact version and hash, who confirmed when and how. Never the body.
  function indexOf(c) {
    const v = latest(c), at = x => iso(x);
    return {
      external_contract_id: c.id, external_version: v.version, contract_kind: c.kind, title: v.body.title, terms_sha256: v.terms_sha256,
      arena_url: link(c, v.version), activity_id: null,
      parties: c.parties.map(p => ({ role: p.role, moment_user_id: p.moment.sub })),
      confirmations: c.confirmations.filter(x => x.version === v.version).map(x => ({ moment_user_id: x.moment.sub, role: x.role, confirmed_at: at(x.at), credential_id: x.credential_id, consent_version: x.consent_version })),
      confirmed_at: at(c.confirmed_at), confirmation_source: 'arena_attested',
    };
  }
  const BACKOFF = [5e3, 15e3, 60e3, 3e5, 9e5, 36e5]; // then hourly, forever: a confirmed contract is never dropped
  let busy = false;
  // send(index) -> { status, json } from Moment. 201/200: synced. 409: same version, other content (stop). Other 4xx:
  // rejected (stop, needs a person). 5xx / network: retry later.
  async function drain(send) {
    if (busy || !send) return;
    busy = true;
    try {
      for (const c of Object.values(db.contracts)) {
        const s = c.sync;
        if (s.status !== 'pending' && s.status !== 'retrying') continue;
        if (s.next_at > now()) continue;
        let r;
        try { r = await send(indexOf(c)); } catch (e) { r = { status: 0, json: { error: e.message } }; }
        s.attempts++;
        if (r.status === 200 || r.status === 201) Object.assign(s, { status: 'synced', moment_id: r.json?.id ?? null, synced_at: now(), error: null, next_at: null });
        else if (r.status === 409) Object.assign(s, { status: 'conflict', error: 'Moment has this version with other content', next_at: null });
        else if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) Object.assign(s, { status: 'rejected', error: cut(r.json?.error || `HTTP ${r.status}`, 200), next_at: null });
        else Object.assign(s, { status: 'retrying', error: cut(r.json?.error || `HTTP ${r.status}`, 200), next_at: now() + BACKOFF[Math.min(s.attempts - 1, BACKOFF.length - 1)] });
        save();
      }
    } finally { busy = false; }
  }
  // a person may push a stuck (rejected/conflict) sync back on the queue once the cause is fixed on Moment's side
  const retry = c => { if (['rejected', 'conflict', 'retrying'].includes(c.sync.status)) { Object.assign(c.sync, { status: 'pending', next_at: now() }); save(); } return c; };

  // ---- demo runs: a party starts one on a confirmed, synced contract; it freezes the version, hash and on-chain target ----
  function startRun(c, u) {
    if (!party(c, u.id)) throw new Error('not your contract');
    if (c.status !== 'confirmed') throw new Error('the contract is not confirmed by both sides yet');
    if (c.sync.status !== 'synced') throw new Error('the contract index is not on Moment yet');
    const v = latest(c), id = uuid();
    db.runs[id] = { id, contract: c.id, version: v.version, terms_sha256: v.terms_sha256, moment_id: c.sync.moment_id, deal: c.proof?.deal ?? null,
      price_minor: v.body.price.amount_minor, by: u.id, at: now(), dispatch: { status: 'pending', error: null }, events: [] };
    save();
    return db.runs[id];
  }
  const runsOf = c => Object.values(db.runs).filter(r => r.contract === c.id);
  const setDispatch = (run, d) => { run.dispatch = d; save(); };

  // a signed delivery from Moment. Returns { status, body } for the HTTP answer. Persist first, then ACK; execution is async.
  function receive(p, { env: e = env } = {}) {
    const ev = p?.event, run = db.runs[p?.demo_run_id];
    if (!ev || ev.schema !== 'moment.auction-arena-demo-ticket-event/v1' || ev.mode !== 'synthetic_demo') return { status: 400, body: { error: 'not a synthetic demo ticket event v1' } };
    if (typeof ev.event_id !== 'string' || !/^[\w.:-]{1,100}$/.test(ev.event_id)) return { status: 400, body: { error: 'bad event_id' } };
    if (!Number.isSafeInteger(ev.gross_minor) || ev.gross_minor < 0 || ev.gross_minor > 1e9 || ev.currency !== 'USD') return { status: 400, body: { error: 'bad amount' } };
    if (!run) return { status: 404, body: { error: 'unknown demo run' } };
    if (p.external_contract_link_id !== run.moment_id || +p.external_version !== run.version || String(p.terms_sha256 || '').replace(/^0x/, '') !== run.terms_sha256)
      return { status: 409, body: { error: 'the event is bound to another contract version than this demo run' } };
    const key = [INTEGRATION, e, run.id, ev.event_id].join('|');
    const digest = T.sha256(T.canonical({ run: run.id, link: p.external_contract_link_id, v: run.version, h: run.terms_sha256, ev })).slice(2);
    const old = db.events[key];
    if (old) return old.digest === digest ? { status: 200, body: { ok: true, duplicate: true, status: old.status } } : { status: 409, body: { error: 'this event id was already delivered with other content' } };
    // the same fixed event replayed in a new demo run of this contract: kept, but marked as a replay (not new ticket revenue)
    const replay = Object.values(db.events).some(x => x.contract === run.contract && x.event_id === ev.event_id);
    db.events[key] = { key, digest, contract: run.contract, run: run.id, event_id: ev.event_id, delivery_id: cut(p.delivery_id, 80), scenario_id: cut(ev.scenario_id, 80),
      occurred_at: cut(ev.occurred_at, 40), gross_minor: ev.gross_minor, currency: 'USD', corrects: ev.corrects_event_id ?? null, replay,
      received_at: now(), status: 'received', attempts: 0, next_at: now(), tx: null, error: null };
    run.events.push(key);
    save();
    return { status: 202, body: { ok: true, status: 'received' } };
  }
  // execute received events: exec(event, run) -> { tx, url } (on-chain) or { simulated: true }; throws to retry
  let execBusy = false;
  async function execute(exec) {
    if (execBusy) return;
    execBusy = true;
    try {
      for (const ev of Object.values(db.events)) {
        if (!['received', 'retrying'].includes(ev.status) || ev.next_at > now()) continue;
        const run = db.runs[ev.run];
        ev.attempts++;
        try {
          const r = await exec(ev, run);
          Object.assign(ev, r.simulated ? { status: 'simulated', error: r.reason || null } : { status: 'executed', tx: r.url || r.tx || null, error: null }, { done_at: now() });
        } catch (e) {
          Object.assign(ev, ev.attempts >= 6 ? { status: 'failed' } : { status: 'retrying', next_at: now() + BACKOFF[Math.min(ev.attempts - 1, BACKOFF.length - 1)] }, { error: cut(e.message, 200) });
        }
        save();
      }
    } finally { execBusy = false; }
  }

  // ---- views: parties only ----
  function view(c, uid, version) {
    if (!c || !party(c, uid)) return null;
    const v = version == null ? latest(c) : c.versions.find(x => x.version === +version);
    if (!v) return null;
    return { id: c.id, kind: c.kind, status: c.status, version: v.version, latest: latest(c).version, terms_sha256: v.terms_sha256, body: v.body, url: link(c, v.version),
      you: party(c, uid).role, confirmations: c.confirmations.filter(x => x.version === v.version).map(x => ({ role: x.role, at: x.at, you: x.uid === uid, moment: !!x.moment })),
      confirmed_at: c.confirmed_at, sync: { status: c.sync.status, attempts: c.sync.attempts, moment_id: c.sync.moment_id, error: c.sync.error, synced_at: c.sync.synced_at },
      proof: c.proof, runs: runsOf(c).map(r => ({ id: r.id, at: r.at, version: r.version, dispatch: r.dispatch,
        events: r.events.map(k => db.events[k]).map(e => ({ event_id: e.event_id, gross_minor: e.gross_minor, currency: e.currency, replay: e.replay, status: e.status, tx: e.tx, error: e.error, received_at: e.received_at })) })) };
  }
  // the short status a record card shows: confirmed / index synced / event received / on-chain executed
  function badge(gid, uid) {
    const c = byGame(gid);
    if (!c || !party(c, uid)) return null;
    const evs = runsOf(c).flatMap(r => r.events.map(k => db.events[k]));
    return { id: c.id, version: latest(c).version, status: c.status, sync: c.sync.status, events: evs.length, executed: evs.filter(e => e.status === 'executed' || e.status === 'simulated').length, url: `/contracts/${c.id}?version=${latest(c).version}` };
  }

  return { KINDS, CONSENT, get: id => db.contracts[id] || null, byGame, latest, create, confirm, end, setProof, drain, retry, indexOf, startRun, setDispatch, run: id => db.runs[id] || null,
    receive, execute, view, badge, db: () => db };
}

module.exports = { contracts, KINDS, CONSENT };
