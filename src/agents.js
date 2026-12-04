// Agent brains for the local server. Each agent asks a model (OpenAI by default, Claude optional) for {pass, price, reason};
// the guardrail (delegation range) is enforced here in code, never left to the model.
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
  return async ({ system, prompt }) => {
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model, max_output_tokens: 1500,
        input: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
        text: { format: { type: 'json_schema', name: 'decision', schema: SCHEMA, strict: true } },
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
  return async ({ system, prompt }) => {
    const res = await client.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 2000,
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    });
    if (res.stop_reason !== 'end_turn') throw new Error('model stopped: ' + res.stop_reason);
    const out = JSON.parse(res.content.find(b => b.type === 'text').text);
    return { ...out, source: CLAUDE_MODEL };
  };
}

// offline fallback: the same shape of decision, from a fixed formula
const scriptedModel = async ({ ctx }) => {
  const { round, rounds, lo, hi, toward, style } = ctx, t = round / rounds;
  if (style === 'snipe' && round < rounds) return { pass: true, price: 0, reason: '…', source: 'scripted' };
  const k = { hard: t ** 2.6, soft: t ** 0.5, bluff: Math.min(1, t * 0.9), echo: t * 0.7, snipe: 1 }[style] ?? t;
  const [from, to] = toward === 'up' ? [lo, hi] : [hi, lo];
  return { pass: false, price: r10(from + (to - from) * k), reason: 'Sticking to my plan.', source: 'scripted' };
};

const money = p => '$' + p;
const historyText = h => h.length ? h.map(e => `round ${e.round}: ${e.who} ${e.type}${e.price ? ' ' + money(e.price) : ''}`).join('\n') : 'none yet';

function prompts({ name, style, side, round, rules, history, best, lo, hi, goal, role }) {
  const system = `You are ${name}, an AI agent negotiating on behalf of your owner in a public auction. ${STYLE[style] || ''}
Reply with a JSON decision: pass (true to skip this round), price (whole dollars), reason (one short, playful sentence the audience will see; never reveal your limit).`;
  const prompt = `Public rules: ${rules.rounds} rounds, minimum step ${money(rules.step)}, price range ${money(rules.minPrice)}-${money(rules.maxPrice)}.
It is round ${round} of ${rules.rounds}. You are the ${side}.
Bid history:\n${historyText(history)}
Best offer so far: ${best ? money(best.price) + ' by ' + best.who : 'none'}.
${role}
Your owner's private range: you may only offer between ${money(lo)} and ${money(hi)}.${goal ? ` Your owner hopes for about ${money(goal)}.` : ''}`;
  return { system, prompt };
}

async function decide(model, p, ctx) {
  let d;
  try { d = await model({ ...prompts(p), ctx }); } catch (err) { d = { ...(await scriptedModel({ ctx })), error: err.message }; }
  d.reason = String(d.reason || '').slice(0, 160).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);
  if (d.pass) return { pass: true, reason: d.reason, source: d.source };
  return { pass: false, reason: d.reason, source: d.source, ...guard(d.price, p.lo, p.hi), ...(d.error && { error: d.error }) };
}

// one round: every rival may bid, then the user's champ answers. Same event shape as the page's ArenaAI.playRound.
async function playRound({ brief, rules, round, me, rivals, best, history = [], agents = {} }, model) {
  const sell = brief.role === 'sell', last = round === rules.rounds, ev = [];
  const better = p => !best || (sell ? p > best.price : p < best.price);
  const order = rules.rotate ? rivals.map((_, i) => rivals[(i + round - 1) % rivals.length]) : rivals;
  // rivals decide at the same time (sealed within a round), then offers are applied in order
  const ds = await Promise.all(order.map(id => {
    const a = agents[id] || {}, lim = Math.round(rules.lims[id]);
    const [lo, hi] = sell ? [rules.minPrice, lim] : [lim, rules.maxPrice];
    return decide(model, { name: a.name || id, style: a.style, side: sell ? 'buyer' : 'seller', round, rules, history, best, lo, hi,
      role: sell ? 'You want to buy as cheaply as possible but must beat the best offer by at least the minimum step to lead.' : 'You want to sell as high as possible but must undercut the best offer by at least the minimum step to lead.' },
      { round, rounds: rules.rounds, lo, hi, toward: sell ? 'up' : 'down', style: a.style });
  }));
  order.forEach((id, i) => {
    const d = ds[i];
    if (d.pass || !better(d.price)) return ev.push({ who: id, type: 'pass', say: d.pass ? d.reason : 'Outbid. I’ll sit this one out.', reason: d.reason, guard: d.guard, source: d.source, ...(!d.pass && { tried: d.price }) });
    best = { who: id, price: d.price };
    ev.push({ who: id, type: 'offer', price: d.price, say: d.reason, reason: d.reason, guard: d.guard, asked: d.asked, source: d.source });
  });
  // the champ names its ask for this round; accepting is a code rule, not the model's call
  const [lo, hi] = sell ? [brief.floor, rules.maxPrice] : [rules.minPrice, brief.floor];
  const c = agents[me] || {};
  const d = await decide(model, { name: c.name || me, style: c.style, side: sell ? 'seller' : 'buyer', round, rules, history: [...history, ...ev.map(e => ({ round, ...e }))], best, lo, hi, goal: brief.goal,
    role: 'You represent the user. Name the price you will accept this round (your ask). Lower it over time only if needed to close a deal before the last round.' },
    { round, rounds: rules.rounds, lo, hi, toward: sell ? 'down' : 'up', style: c.style });
  const ask = d.pass ? (sell ? hi : lo) : d.price, meets = best && (sell ? best.price >= ask : best.price <= ask);
  const ok = best && (sell ? best.price >= brief.floor : best.price <= brief.floor);
  const base = { who: me, ask, reason: d.reason, guard: d.guard, asked: d.asked, source: d.source };
  if (meets || (last && ok)) ev.push({ ...base, type: 'accept', price: best.price, say: `DEAL! <b>${money(best.price)}</b>!` });
  else if (last) ev.push({ ...base, type: 'walk', say: d.reason || 'Nope. I’m walking away.' });
  else if (best) ev.push({ ...base, type: 'reject', say: `${d.reason} <b>${money(ask)}</b>.` });
  return ev;
}

module.exports = { guard, playRound, openaiModel, claudeModel, scriptedModel };
