// Agent brains for the local server. Each agent asks a model (OpenAI by default, Claude optional) for a decision:
// rivals return {pass, price, reason}; the user's champ returns {action: accept|counter|pass, price, reason}.
// The guardrail (delegation range) is enforced here in code and always wins over the model.
const CLAUDE_MODEL = 'claude-haiku-5-5';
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

const CHAMP_SCHEMA = {
  type: 'object',
  properties: { action: { type: 'string', enum: ['accept', 'counter', 'pass'] }, price: { type: 'integer' }, reason: { type: 'string' } },
  required: ['action', 'price', 'reason'],
  additionalProperties: false,
};

const r10 = p => Math.round(p / 10) * 10;

// delegation range = spending limit. Out-of-range offers are clamped and the event is recorded.
function guard(price, lo, hi) {
  const p = Math.round(price);
  if (p < lo) return { price: lo, guard: 'clamped', asked: p };
  if (p > hi) return { price: hi, guard: 'clamped', asked: p };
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
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error?.message || 'OpenAI HTTP ' + res.status);
    const out = j.output?.find(o => o.type === 'message')?.content?.find(c => c.type === 'output_text');
    if (!out) throw new Error('no decision returned (refusal or token limit)');
    return { ...JSON.parse(out.text), source: model };
  };
}

function claudeModel(client) {
  return async ({ system, prompt, schema = SCHEMA }) => {
    const res = await client.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 2000,
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    });
    if (res.stop_reason !== 'end_turn') throw new Error('model stopped: ' + res.stop_reason);
    const out = JSON.parse(res.content.find(b => b.type === 'text').text);
    return { ...out, source: CLAUDE_MODEL };
  };
}

// offline fallback: the same shape of decision, from a fixed formula
const scriptedModel = async ({ ctx }) => {
  const { round, rounds, lo, hi, toward, style, champ } = ctx, t = round / rounds;
  if (champ) { // old safe rule: accept when the best offer meets the ask, or on the last round when it clears the walk-away line
    const ask = r10(toward === 'down' ? hi + (lo - hi) * t : lo + (hi - lo) * t), up = toward === 'down', b = champ.best;
    const meets = up ? b >= ask : b <= ask, ok = up ? b >= lo : b <= hi;
    return { action: meets || (round === rounds && ok) ? 'accept' : 'counter', price: ask, reason: 'Sticking to my plan.', source: 'scripted' };
  }
  if (style === 'snipe' && round < rounds) return { pass: true, price: 0, reason: '…', source: 'scripted' };
  const k = { hard: t ** 2.6, soft: t ** 0.5, bluff: Math.min(1, t * 0.9), echo: t * 0.7, snipe: 1 }[style] ?? t;
  const [from, to] = toward === 'up' ? [lo, hi] : [hi, lo];
  return { pass: false, price: r10(from + (to - from) * k), reason: 'Sticking to my plan.', source: 'scripted' };
};

const money = p => '$' + p;
const historyText = (h, nm) => h.length ? h.map(e => `round ${e.round}: ${nm(e.who)} ${e.action || e.type}${e.price ? ' ' + money(e.price) : ''}`).join('\n') : 'none yet';

function prompts({ name, style, side, round, rules, history, best, lo, hi, goal, role, champ, nm = id => id }) {
  const reply = champ
    ? 'action ("accept" takes the best offer now and closes the deal at that price; "counter" names the price you would accept, your ask; "pass" holds without a new number), price (your ask in whole dollars), reason'
    : 'pass (true to skip this round), price (whole dollars), reason';
  const system = `You are ${name}, an AI agent negotiating on behalf of your owner in a public auction. ${STYLE[style] || ''}
Reply with a JSON decision: ${reply} (one short, playful sentence the audience will see; never reveal your limit).`;
  const prompt = `Public rules: ${rules.rounds} rounds, minimum step ${money(rules.step)}, price range ${money(rules.minPrice)}-${money(rules.maxPrice)}.
It is round ${round} of ${rules.rounds}. You are the ${side}.
Bid history:\n${historyText(history, nm)}
Best offer so far: ${best ? money(best.price) + ' by ' + nm(best.who) : 'none'}.
${role}
Your owner's private range: you may only offer between ${money(lo)} and ${money(hi)}.${goal ? ` Your owner hopes for about ${money(goal)}.` : ''}`;
  return { system, prompt };
}

async function decide(model, p, ctx) {
  let d;
  try { d = await model({ ...prompts(p), ctx, ...(p.champ && { schema: CHAMP_SCHEMA }) }); } catch (err) { d = { ...(await scriptedModel({ ctx })), error: err.message }; }
  d.reason = String(d.reason || '').slice(0, 160).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);
  if (p.champ) return { action: ['accept', 'counter', 'pass'].includes(d.action) ? d.action : 'counter', reason: d.reason, source: d.source, ...guard(d.price, p.lo, p.hi), ...(d.error && { error: d.error }) };
  if (d.pass) return { pass: true, reason: d.reason, source: d.source };
  return { pass: false, reason: d.reason, source: d.source, ...guard(d.price, p.lo, p.hi), ...(d.error && { error: d.error }) };
}

// one round: every rival may bid, then the user's champ answers. Same event shape as the page's ArenaAI.playRound.
async function playRound({ brief, rules, round, me, rivals, best, history = [], agents = {} }, model) {
  const sell = brief.role === 'sell', last = round === rules.rounds, ev = [], nm = id => agents[id]?.name || id;
  const better = p => !best || (sell ? p > best.price : p < best.price);
  const order = rules.rotate ? rivals.map((_, i) => rivals[(i + round - 1) % rivals.length]) : rivals;
  // DUEL (two parties): the other side is a full agent too. It may accept the seller's current ask, counter, or pass.
  const duel = !!rules.duel, lastAsk = duel ? [...history].reverse().find(e => e.who === me && e.type !== 'offer' && e.price != null)?.price ?? null : null;
  const range = id => { const lim = Math.round(rules.lims[id]); return sell ? [rules.minPrice, lim] : [lim, rules.maxPrice]; };
  // rivals decide at the same time (sealed within a round), then offers are applied in order
  const ds = await Promise.all(order.map(id => {
    const a = agents[id] || {}, [lo, hi] = range(id);
    const role = duel
      ? `You represent Party B, a real person who wants to buy. ${lastAsk != null ? `The seller's current ask is ${money(lastAsk)}: "accept" buys at that price now.` : 'The seller has not named an ask yet, so do not accept yet.'} "counter" names your bid (it must beat your last bid). ${last ? 'This is the LAST round: if nobody accepts, there is no deal.' : 'Raise your bid over time only if needed.'}`
      : sell ? 'You want to buy as cheaply as possible but must beat the best offer by at least the minimum step to lead.' : 'You want to sell as high as possible but must undercut the best offer by at least the minimum step to lead.';
    return decide(model, { nm, champ: duel, name: a.name || id, style: a.style, side: sell ? 'buyer' : 'seller', round, rules, history, best, lo, hi, goal: a.goal, role },
      { round, rounds: rules.rounds, lo, hi, toward: sell ? 'up' : 'down', style: a.style, ...(duel && { champ: { best: lastAsk } }) });
  }));
  for (const [i, id] of order.entries()) {
    const d = ds[i], [lo, hi] = range(id), base = { who: id, reason: d.reason, source: d.source, ...(duel && { action: d.action }) };
    if (duel && d.action === 'accept' && lastAsk != null && lastAsk >= lo && lastAsk <= hi) {
      ev.push({ ...base, type: 'accept', price: lastAsk, guard: 'ok', say: `ACCEPTED <b>${money(lastAsk)}</b> · ${d.reason}` });
      return ev;
    }
    if (duel && d.action === 'accept') { // blocked: the ask is outside this owner's range (or there is no ask yet)
      const g = guard(lastAsk ?? d.price, lo, hi);
      Object.assign(d, { pass: false, price: g.price, guard: lastAsk != null ? 'clamped' : g.guard, asked: lastAsk ?? g.asked }, lastAsk != null && { blocked: 'accept' });
    }
    if (duel) d.pass = d.action === 'pass';
    const extra = d.blocked ? { blocked: d.blocked } : {};
    if (d.pass || !better(d.price)) { ev.push({ ...base, type: 'pass', say: d.pass ? d.reason : 'Outbid. I’ll sit this one out.', guard: d.guard, ...(d.blocked && { asked: d.asked }), ...extra, ...(!d.pass && { tried: d.price }) }); continue; }
    best = { who: id, price: d.price };
    ev.push({ ...base, type: 'offer', price: d.price, say: d.reason, guard: d.guard, asked: d.asked, ...extra });
  }
  // the champ decides: accept the best offer, counter with an ask, or pass. Code blocks any accept outside the owner's range.
  if (!best) { if (last) ev.push({ who: me, type: 'walk', action: 'pass', say: 'Nobody showed up. I’m walking away.', reason: 'No offers at all.', source: 'rule' }); return ev; }
  const [lo, hi] = sell ? [brief.floor, rules.maxPrice] : [rules.minPrice, brief.floor];
  const c = agents[me] || {};
  const d = await decide(model, { nm, champ: true, name: c.name || me, style: c.style, side: sell ? 'seller' : 'buyer', round, rules, history: [...history, ...ev.map(e => ({ round, ...e }))], best, lo, hi, goal: brief.goal,
    role: `You represent the user. The best offer is ${money(best.price)} by ${nm(best.who)}. Accept it, counter with your ask, or pass. ${last ? 'This is the LAST round: anything but accept means no deal.' : 'Lower your ask over time only if needed to close a deal.'}` },
    { round, rounds: rules.rounds, lo, hi, toward: sell ? 'down' : 'up', style: c.style, champ: { best: best.price } });
  const inRange = sell ? best.price >= lo : best.price <= hi;
  const base = { who: me, action: d.action, reason: d.reason, source: d.source };
  if (d.action === 'accept' && inRange) {
    ev.push({ ...base, type: 'accept', price: best.price, ask: best.price, guard: 'ok', say: `ACCEPTED <b>${money(best.price)}</b> · ${d.reason}` });
    return ev;
  }
  const blocked = d.action === 'accept', g = blocked ? { ...guard(best.price, lo, hi), blocked: 'accept' } : d;
  const ask = d.action === 'pass' ? (sell ? hi : lo) : g.price;
  const rest = { ...base, ask, guard: g.guard, asked: g.asked, ...(blocked && { blocked: 'accept' }) };
  if (last) ev.push({ ...rest, type: 'walk', say: d.reason || 'Nope. I’m walking away.' });
  else ev.push({ ...rest, type: 'reject', say: d.action === 'pass' ? `${d.reason} I’ll wait.` : `${d.reason} <b>${money(ask)}</b>.` });
  return ev;
}

module.exports = { guard, playRound, openaiModel, claudeModel, scriptedModel };
