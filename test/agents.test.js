const test = require('node:test');
const assert = require('node:assert');
const { guard, playRound, sellerProposes, openaiModel } = require('../src/agents.js');

const brief = { role: 'sell', goal: 400, floor: 280 };
const proto = (firstMover, mode, rounds = 3) => ({ rounds, firstMover, mode, step: 10, minPrice: 100, maxPrice: 500, lims: { a: 300, b: 250 } });
const stub = answers => async ({ ctx }) => answers(ctx);
// the rivals buy (toward 'up'), the champ sells (toward 'down'); respond is set when the agent can only accept/reject
const m = ({ buy, sell, buyerAccepts = () => false, sellerAccepts = () => false }) => stub(c => c.respond
  ? { accept: (c.toward === 'up' ? buyerAccepts : sellerAccepts)(c.respond.price, c), reason: 'hm' }
  : { pass: false, price: c.toward === 'up' ? buy(c) : sell(c), reason: 'go' });

test('guard clamps to the delegation range and records it', () => {
  assert.deepStrictEqual(guard(350, 100, 300), { price: 300, guard: 'clamped', asked: 350 });
  assert.deepStrictEqual(guard(80, 100, 300), { price: 100, guard: 'clamped', asked: 80 });
  assert.deepStrictEqual(guard(200, 100, 300), { price: 200, guard: 'ok' });
});

test('turn order follows the protocol', () => {
  assert.deepStrictEqual([1, 2, 3].map(r => sellerProposes(proto('seller', 'alternating'), r)), [true, false, true]);
  assert.deepStrictEqual([1, 2, 3].map(r => sellerProposes(proto('buyer', 'alternating'), r)), [false, true, false]);
  assert.deepStrictEqual([1, 2, 3].map(r => sellerProposes(proto('seller', 'oneSided'), r)), [true, true, true]);
});

test('buyers propose, the champ may only accept or reject; overspending rivals are held to their limit', async () => {
  const ev = await playRound({ brief, rules: proto('buyer', 'alternating'), round: 1, me: 'me', rivals: ['a'] }, m({ buy: () => 9999, sell: () => 450 }));
  assert.deepStrictEqual([ev[0].type, ev[0].price, ev[0].guard, ev[0].asked], ['offer', 300, 'clamped', 9999]);
  assert.deepStrictEqual(ev.map(e => e.type), ['offer', 'reject']);
});

test('the champ accepts the best proposal inside its range', async () => {
  const ev = await playRound({ brief, rules: proto('buyer', 'alternating'), round: 1, me: 'me', rivals: ['a', 'b'] },
    m({ buy: c => (c.hi === 300 ? 290 : 240), sell: () => 0, sellerAccepts: p => p >= 280 }));
  const end = ev.at(-1);
  assert.deepStrictEqual([end.who, end.type, end.price, end.with], ['me', 'accept', 290, 'a']);
  assert.match(end.say, /^ACCEPTED/);
});

test('an accept below the seller floor is blocked and recorded; on the last round it becomes a walk', async () => {
  const model = m({ buy: () => 200, sell: () => 0, sellerAccepts: () => true });
  const r1 = await playRound({ brief, rules: proto('buyer', 'alternating'), round: 1, me: 'me', rivals: ['a'] }, model);
  assert.deepStrictEqual([r1.at(-1).type, r1.at(-1).blocked, r1.at(-1).guard, r1.at(-1).asked], ['reject', 'accept', 'clamped', 200]);
  const r3 = await playRound({ brief, rules: proto('buyer', 'alternating'), round: 3, me: 'me', rivals: ['a'] }, model);
  assert.strictEqual(r3.at(-1).type, 'walk');
});

test('seller opens: the champ proposes and a rival accepts within its cap; above the cap the accept is blocked', async () => {
  const ok = await playRound({ brief, rules: proto('seller', 'alternating'), round: 1, me: 'me', rivals: ['a', 'b'] },
    m({ buy: () => 0, sell: () => 290, buyerAccepts: (p, c) => p <= c.hi }));
  assert.deepStrictEqual(ok.map(e => [e.who, e.type]), [['me', 'offer'], ['a', 'accept']]);
  assert.deepStrictEqual([ok[1].price, ok[1].with], [290, 'me']);
  const blocked = await playRound({ brief, rules: proto('seller', 'alternating'), round: 1, me: 'me', rivals: ['a'] },
    m({ buy: () => 0, sell: () => 450, buyerAccepts: () => true }));
  assert.deepStrictEqual([blocked[1].type, blocked[1].blocked, blocked[1].asked], ['reject', 'accept', 450]);
});

test('one-sided: the first mover proposes every round; the other side never names a price', async () => {
  const rules = proto('seller', 'oneSided');
  for (const round of [1, 2, 3]) {
    const ev = await playRound({ brief, rules, round, me: 'me', rivals: ['a'] }, m({ buy: () => 250, sell: () => 400 }));
    assert.deepStrictEqual(ev.filter(e => e.type === 'offer').map(e => e.who), ['me'], 'round ' + round);
  }
});

test('model errors fall back to the scripted agent; reasons are HTML-escaped', async () => {
  const ev = await playRound({ brief, rules: proto('buyer', 'alternating'), round: 1, me: 'me', rivals: ['a', 'b'], agents: { a: { style: 'soft' }, b: { style: 'hard' } } },
    async ({ ctx }) => { if (!ctx.respond) throw new Error('boom'); return { accept: false, reason: '<b>x</b>' }; });
  assert.ok(ev.slice(0, 2).every(e => e.source === 'scripted'));
  assert.strictEqual(ev.at(-1).reason, '&lt;b&gt;x&lt;/b&gt;');
});

// a full DUEL: two real parties, the page feeds the history back each round
async function run(rules, model) {
  const history = [];
  for (let round = 1; round <= rules.rounds; round++) {
    const ev = await playRound({ brief, rules, round, me: 'me', rivals: ['b'], history, agents: { b: { goal: 220 } } }, model);
    history.push(...ev.map(e => ({ round, who: e.who, type: e.type, price: e.price })));
    if (ev.some(e => e.type === 'accept' || e.type === 'walk')) return { round, end: ev.at(-1), history };
  }
}

test('duel, alternating offers: both sides propose in turn until one accepts', async () => {
  const rules = { ...proto('seller', 'alternating', 5), lims: { b: 320 } };
  const r = await run(rules, m({ buy: c => 200 + 30 * c.round, sell: c => 420 - 40 * c.round, buyerAccepts: p => p <= 300, sellerAccepts: p => p >= 300 }));
  assert.deepStrictEqual(r.history.filter(e => e.type === 'offer').map(e => [e.who, e.price]), [['me', 380], ['b', 260], ['me', 300]]);
  assert.deepStrictEqual([r.round, r.end.who, r.end.type, r.end.price], [3, 'b', 'accept', 300]);
});

test('duel, no agreement by the last round: walk', async () => {
  const rules = { ...proto('buyer', 'alternating', 4), lims: { b: 320 } };
  const r = await run(rules, m({ buy: () => 250, sell: () => 450 }));
  assert.deepStrictEqual([r.round, r.end.type], [4, 'walk']);
});

test('OpenAI provider sends a strict JSON schema and reads the output_text', async () => {
  const real = global.fetch;
  let sent;
  global.fetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.authorization };
    return { ok: true, json: async () => ({ output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"pass":false,"price":321,"reason":"hi"}' }] }] }) };
  };
  try {
    const d = await openaiModel('k', 'm')({ system: 's', prompt: 'p' });
    assert.deepStrictEqual(d, { pass: false, price: 321, reason: 'hi', source: 'm' });
    assert.strictEqual(sent.url, 'https://api.openai.com/v1/responses');
    assert.strictEqual(sent.body.text.format.strict, true);
    assert.strictEqual(sent.auth, 'Bearer k');
  } finally {
    global.fetch = real;
  }
});

test('the agents see the item and the fixed clauses in their prompt', async () => {
  let seen = '';
  const model = async ({ prompt, ctx }) => { seen = prompt; return ctx.respond ? { accept: false, reason: 'no' } : { pass: false, price: 300, reason: 'go' }; };
  const rules = { ...proto('seller', 'alternating'), terms: [{ label: 'Shipping included', value: 'yes' }] };
  await playRound({ brief: { ...brief, loot: { name: 'Signed guitar', desc: 'after the show' } }, rules, round: 1, me: 'me', rivals: ['a'] }, model);
  assert.match(seen, /Signed guitar \(after the show\)/);
  assert.match(seen, /Shipping included: yes/);
});

const http = require('node:http');
const { externalModel } = require('../src/agents.js');
// a local agent endpoint: answer(context) returns the reply body, or null to never answer
async function endpoint(answer) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      const ctx = JSON.parse(b), out = answer(ctx);
      seen.push(ctx);
      if (out !== null) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(out)); }
    });
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}/`, seen, close: () => { srv.closeAllConnections(); srv.close(); } };
}
const builtIn = async ({ ctx }) => (ctx.respond ? { accept: false, reason: 'built-in', source: 'gpt' } : { pass: false, price: 320, reason: 'built-in', source: 'gpt' });
const ownRound = (own, other = builtIn, round = 1) => playRound({ brief, rules: { ...proto('seller', 'alternating', 3), terms: [{ label: 'Returns allowed', value: 'no' }] }, round, me: 'me', rivals: ['a'] },
  req => (req.ctx.id === 'me' ? own : other)(req));

test('own agent: gets the JSON context with only its own range, and its move is used', async () => {
  const ep = await endpoint(() => ({ action: 'propose', price: 380, reason: 'mine' }));
  const ev = await ownRound(externalModel(ep.url, 'my-agent', builtIn));
  ep.close();
  assert.deepStrictEqual([ev[0].type, ev[0].price, ev[0].source, ev[0].reason], ['offer', 380, 'my-agent', 'mine']);
  const c = ep.seen[0];
  assert.deepStrictEqual([c.protocol, c.task, c.you.side, c.range, c.goal, c.clauses], ['arena-agent/1', 'propose', 'seller', { min: 280, max: 500 }, 400, [{ label: 'Returns allowed', value: 'no' }]]);
  assert.ok(!JSON.stringify(c).includes('300'), 'the rival limit never reaches the own agent');
});

test('own agent: a timeout or an invalid reply falls back to the built-in agent for that move', async () => {
  const slow = await endpoint(() => null), bad = await endpoint(() => ({ action: 'dance' }));
  const [t] = await ownRound(externalModel(slow.url, 'slow', builtIn, 150));
  const [b] = await ownRound(externalModel(bad.url, 'bad', builtIn, 150));
  slow.close(); bad.close();
  assert.deepStrictEqual([t.price, t.source], [320, 'gpt (fallback: slow timed out)']);
  assert.deepStrictEqual([b.price, b.source], [320, 'gpt (fallback: bad invalid reply)']);
});

test('own agent: the guardrail clamps an out-of-range price and blocks an out-of-range accept', async () => {
  const rogue = await endpoint(c => (c.task === 'respond' ? { action: 'accept', reason: 'yes!' } : { action: 'propose', price: 50, reason: 'cheap' }));
  const [o] = await ownRound(externalModel(rogue.url, 'rogue', builtIn));
  assert.deepStrictEqual([o.price, o.guard, o.asked], [280, 'clamped', 50]);
  // round 2: the buyer proposes $200, below the seller's $280 floor; the own agent says accept, the guardrail blocks it
  const lowball = async () => ({ pass: false, price: 200, reason: 'lowball', source: 'gpt' });
  const ev = await ownRound(externalModel(rogue.url, 'rogue', builtIn), lowball, 2);
  rogue.close();
  const r = ev.find(e => e.who === 'me');
  assert.deepStrictEqual([r.type, r.blocked, r.asked], ['reject', 'accept', 200]);
});
