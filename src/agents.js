// Agent brains. Each agent asks a model (OpenAI) for a decision that follows the referee's
// protocol: in its proposing turn an agent returns {pass, price, reason}; as the responder it returns {accept, reason}.
// The guardrail (delegation range) is enforced here in code and always wins over the model.
// Runs in node (server) and in the browser (offline mode with scriptedModel), so both follow the same protocol code.
(function () {
const STYLE = {
  hard: 'You are tough: you barely move until the very end.',
  soft: 'You are kind: you make fair offers early.',
  bluff: 'You are a bluffer: big talk, jumpy offers.',
  echo: 'You are a copycat: you shadow the best offer and add a little.',
  snipe: 'You are a sniper: you stay quiet and strike in the last round.',
};
const SCHEMA = {
  type: 'object',
  properties: { pass: { type: 'boolean' }, price: { type: 'integer' }, reason: { type: 'string' } },
  required: ['pass', 'price', 'reason'],
  additionalProperties: false,
};

const RESPOND_SCHEMA = {
  type: 'object',
  properties: { accept: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['accept', 'reason'],
  additionalProperties: false,
};

const r10 = p => Math.round(p / 10) * 10;

// delegation range = spending limit. Out-of-range offers are clamped and the event is recorded.
function guard(price, lo, hi) {
  const a = Math.round(price), p = r10(a);
  if (p < lo) return { price: lo, guard: 'clamped', asked: a };
  if (p > hi) return { price: hi, guard: 'clamped', asked: a };
  return { price: p, guard: 'ok' };
}

// OpenAI Responses API with a strict JSON schema (plain fetch, no SDK)
function openaiModel(key, model) {
  return async ({ system, prompt, schema = SCHEMA }) => {
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model, max_output_tokens: 1500,
        input: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        text: { format: { type: 'json_schema', name: 'decision', schema, strict: true } },
      }),
      signal: AbortSignal.timeout(+process.env.OPENAI_TIMEOUT_MS || 15000),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error?.message || 'OpenAI HTTP ' + res.status);
    const out = j.output?.find(o => o.type === 'message')?.content?.find(c => c.type === 'output_text');
    if (!out) throw new Error('no decision returned (refusal or token limit)');
    return { ...JSON.parse(out.text), source: model };
  };
}

// offline fallback: the same shape of decision, from a fixed formula
const scriptedModel = async ({ ctx }) => {
  const { round, rounds, lo, hi, toward, style, respond } = ctx, t = round / rounds;
  if (respond) { // accept when the offer meets a scripted ask that eases over time, or on the last round when it is in range
    const ask = r10(toward === 'down' ? hi + (lo - hi) * t : lo + (hi - lo) * t), p = respond.price;
    const meets = toward === 'down' ? p >= ask : p <= ask, ok = p >= lo && p <= hi;
    return { accept: meets || (round === rounds && ok), reason: 'Sticking to my plan.', source: 'scripted' };
  }
  if (style === 'snipe' && round < rounds) return { pass: true, price: 0, reason: '…', source: 'scripted' };
  const k = { hard: t ** 2.6, soft: t ** 0.5, bluff: Math.min(1, t * 0.9), echo: t * 0.7, snipe: 1 }[style] ?? t;
  const [from, to] = toward === 'up' ? [lo, hi] : [hi, lo];
  return { pass: false, price: Math.min(hi, Math.max(lo, r10(from + (to - from) * k))), reason: 'Sticking to my plan.', source: 'scripted' };
};

const money = p => '$' + p;
const historyText = (h, nm) => h.length ? h.map(e => `round ${e.round}: ${nm(e.who)} ${e.action || e.type}${e.price ? ' ' + money(e.price) : ''}`).join('\n') : 'none yet';

const sellerProposes = (rules, round) => (rules.firstMover !== 'buyer') !== (rules.mode !== 'oneSided' && round % 2 === 0);
function protocolText(rules) {
  const first = rules.firstMover === 'buyer' ? 'buyer' : 'seller';
  return `The referee's protocol: the ${first} side proposes first; ${rules.mode === 'oneSided' ? `the ${first} side proposes every round and the other side can only accept or reject` : 'after a rejection the other side proposes next (alternating offers)'}; at most ${rules.rounds} rounds; a proposal only stands for its own round.`;
}

function prompts({ name, style, side, round, rules, history, lo, hi, goal, task, respond, loot, nm = id => id }) {
  const reply = respond ? 'accept (true to take the offer now and close the deal at that price), reason' : 'pass (true to make no proposal this round), price (whole dollars), reason';
  const system = `You are ${name}, an AI agent negotiating on behalf of your owner. ${STYLE[style] || ''}
Reply with a JSON decision: ${reply} (one short, playful sentence the audience will see; never reveal your limit).`;
  const item = loot ? `The item: ${loot.name}${loot.desc ? ` (${loot.desc})` : ''}${loot.details ? `. Details: ${loot.details}` : ''}.\n` : '';
  const terms = rules.terms?.length ? `Clauses already fixed by the referee (not negotiable, part of the deal): ${rules.terms.map(t => `${t.label}: ${t.value}`).join('; ')}. Only the price is open.\n` : '';
  const prompt = `${item}${terms}${protocolText(rules)}
Public price range ${money(rules.minPrice)}-${money(rules.maxPrice)}, minimum step ${money(rules.step)}.
It is round ${round} of ${rules.rounds}. You are the ${side}.
History:\n${historyText(history, nm)}
${task}${round === rules.rounds ? ' This is the LAST round: if no proposal is accepted now, there is no deal.' : ''}
Your owner's private range: you may only agree between ${money(lo)} and ${money(hi)}.${goal ? ` Your owner hopes for about ${money(goal)}.` : ''}`;
  return { system, prompt };
}

// The JSON context an agent decides from (docs/agent-protocol.md). A connected agent receives exactly this; the built-in
// agents get the same facts as a prompt. It holds only this agent's own private range, never the other side's.
function contextOf(p, ctx) {
  const r = p.rules;
  return {
    protocol: 'arena-agent/1', task: p.respond ? 'respond' : 'propose', you: { name: p.name, side: p.side }, round: p.round,
    rules: { firstMover: r.firstMover === 'buyer' ? 'buyer' : 'seller', mode: r.mode === 'oneSided' ? 'oneSided' : 'alternating', rounds: r.rounds, minPrice: r.minPrice, maxPrice: r.maxPrice, step: r.step, text: protocolText(r) },
    item: p.loot ? { name: p.loot.name, desc: p.loot.desc || '', details: p.loot.details || '' } : null,
    clauses: (r.terms || []).map(t => ({ label: t.label, value: t.value })),
    history: p.history.map(e => ({ round: e.round, who: p.nm(e.who), type: e.type, price: e.price ?? null })),
    range: { min: p.lo, max: p.hi }, goal: p.goal ?? null, offer: ctx.respond ? { price: ctx.respond.price } : null,
  };
}

// A user's own agent at an HTTPS (or localhost) endpoint. It gets contextOf() and must answer within timeoutMs with
// {action: 'propose'|'pass'|'accept'|'reject', price, reason}. A timeout, an error or an invalid reply hands that one
// move to the built-in model. Either way the guardrail in decide() still applies.
function externalModel(url, name, fallback, timeoutMs = 8000) {
  return async req => {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req.context), signal: AbortSignal.timeout(timeoutMs) });
      const j = await res.json().catch(() => null), a = j?.action, reason = String(j?.reason ?? '');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      if (req.ctx.respond) { if (a === 'accept' || a === 'reject') return { accept: a === 'accept', reason, source: name }; }
      else if (a === 'pass') return { pass: true, price: 0, reason, source: name };
      else if (a === 'propose' && Number.isFinite(j.price)) return { pass: false, price: j.price, reason, source: name };
      throw new Error('invalid reply');
    } catch (err) {
      const why = err.name === 'TimeoutError' ? 'timed out' : err.message, d = await fallback(req);
      console.warn(`own agent ${name}: ${why}; the built-in agent made this move`);
      return { ...d, source: `${d.source} (fallback: ${name} ${why})` };
    }
  };
}

const esc = r => String(r || '').slice(0, 160).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);
async function decide(model, p, ctx) {
  let d;
  try { d = await model({ ...prompts(p), ctx, context: contextOf(p, ctx), ...(p.respond && { schema: RESPOND_SCHEMA }) }); } catch (err) { console.error('model failed:', err.message); d = { ...(await scriptedModel({ ctx })), error: err.message }; }
  const base = { reason: esc(d.reason), source: d.source, ...(d.error && { error: d.error }) };
  if (p.respond) return { ...base, accept: !!d.accept };
  if (d.pass) return { ...base, pass: true };
  return { ...base, pass: false, ...guard(d.price, p.lo, p.hi) };
}

// One protocol round. The proposing side names prices; the responding side may only accept or reject.
// Accepting outside the owner's range is blocked in code and recorded as a clamp. Event shapes:
// offer {who, price}, pass {who}, accept {who, price, with}, reject {who}, walk {who} (last round, no deal).
async function playRound({ brief, rules, round, me, rivals, history = [], agents = {} }, model) {
  const sell = brief.role === 'sell', last = round === rules.rounds, ev = [], nm = id => agents[id]?.name || id;
  const champProposes = sellerProposes(rules, round) === sell;
  const range = id => {
    if (id === me) return sell ? [brief.floor, rules.maxPrice] : [rules.minPrice, brief.floor];
    const lim = Math.round(rules.lims[id]);
    return sell ? [rules.minPrice, lim] : [lim, rules.maxPrice];
  };
  const sideOf = id => ((id === me) === sell ? 'seller' : 'buyer');
  const toward = id => (sideOf(id) === 'seller' ? 'down' : 'up');
  const ask = (id, extra) => {
    const a = agents[id] || {}, [lo, hi] = range(id);
    return { nm, name: a.name || nm(id), style: a.style, side: sideOf(id), round, rules, history: [...history, ...ev.map(e => ({ round, ...e }))], lo, hi, goal: id === me ? brief.goal : a.goal, loot: brief.loot, ...extra };
  };
  const ctx = (id, extra) => { const [lo, hi] = range(id); return { id, round, rounds: rules.rounds, lo, hi, toward: toward(id), style: agents[id]?.style, ...extra }; };
  const respond = async (id, offer) => {
    const d = await decide(model, ask(id, { respond: true, task: `${nm(offer.who)} proposes ${money(offer.price)}. You may only accept or reject.` }), ctx(id, { respond: { price: offer.price } }));
    const [lo, hi] = range(id), ok = offer.price >= lo && offer.price <= hi, base = { who: id, reason: d.reason, source: d.source };
    if (d.accept && ok) return { ...base, type: 'accept', price: offer.price, with: offer.who, guard: 'ok', say: `ACCEPTED <b>${money(offer.price)}</b> · ${d.reason}` };
    if (d.accept) return { ...base, type: 'reject', guard: 'clamped', blocked: 'accept', asked: offer.price, say: `${d.reason}` };
    return { ...base, type: 'reject', say: d.reason };
  };
  const walk = () => ev.push({ who: me, type: 'walk', say: 'No deal. I’m walking away.', reason: 'The last round ended without a deal.', source: 'rule' });

  if (champProposes) {
    const prev = [...history].reverse().find(e => e.who === me && e.type === 'offer')?.price;
    const d = await decide(model, ask(me, { task: 'This round you propose: name the price you want.' }), ctx(me));
    const [lo, hi] = range(me), g = d.pass ? { price: prev ?? (sell ? hi : lo), guard: 'ok' } : d;
    const offer = { who: me, type: 'offer', price: g.price, say: d.reason, reason: d.reason, guard: g.guard, asked: g.asked, source: d.source };
    ev.push(offer);
    const rs = await Promise.all(rivals.map(id => respond(id, offer)));
    for (const r of rs) { ev.push(r); if (r.type === 'accept') return ev; }
    if (last) walk();
    return ev;
  }
  // the rivals propose at the same time (sealed within the round); the champ answers the best proposal
  const ds = await Promise.all(rivals.map(id => decide(model, ask(id, { task: 'This round you propose: name your price.' }), ctx(id))));
  let best = null;
  rivals.forEach((id, i) => {
    const d = ds[i], base = { who: id, reason: d.reason, source: d.source };
    if (d.pass) return ev.push({ ...base, type: 'pass', say: d.reason });
    ev.push({ ...base, type: 'offer', price: d.price, say: d.reason, guard: d.guard, asked: d.asked });
    if (!best || (sell ? d.price > best.price : d.price < best.price)) best = { who: id, price: d.price };
  });
  if (!best) { if (last) walk(); return ev; }
  const r = await respond(me, best);
  ev.push(r.type === 'reject' && last ? { ...r, type: 'walk' } : r);
  return ev;
}

const api = { guard, playRound, sellerProposes, openaiModel, scriptedModel, externalModel, contextOf };
if (typeof module === 'object' && module.exports) module.exports = api;
else globalThis.Agents = api;
})();
