const test = require('node:test');
const assert = require('node:assert');
const { guard, playRound } = require('../src/agents.js');

const rules = { rounds: 3, step: 10, minPrice: 100, maxPrice: 500, lims: { a: 300, b: 250 } };
const brief = { role: 'sell', goal: 400, floor: 280 };
const stub = answers => async ({ ctx }) => answers(ctx);

test('guard clamps to the delegation range and records it', () => {
  assert.deepStrictEqual(guard(350, 100, 300), { price: 300, guard: 'clamped', asked: 350 });
  assert.deepStrictEqual(guard(80, 100, 300), { price: 100, guard: 'clamped', asked: 80 });
  assert.deepStrictEqual(guard(200, 100, 300), { price: 200, guard: 'ok' });
});

test('a rival that tries to overspend is held to its limit', async () => {
  const model = stub(c => (c.toward === 'up' ? { pass: false, price: 9999, reason: 'all in!' } : { pass: false, price: 450, reason: 'hold' }));
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['a'], best: null }, model);
  assert.deepStrictEqual([ev[0].type, ev[0].price, ev[0].guard, ev[0].asked], ['offer', 300, 'clamped', 9999]);
  assert.strictEqual(ev[1].type, 'reject');
});

test('a rival outbid in the same round passes and records the price it tried', async () => {
  const model = stub(c => ({ pass: false, price: c.toward === 'up' ? (c.style === 'soft' ? 200 : 250) : 450, reason: 'go' }));
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['b', 'a'], best: null, agents: { a: { style: 'soft' }, b: { style: 'hard' } } }, model);
  assert.deepStrictEqual([ev[1].type, ev[1].tried], ['pass', 200]);
});

test('the champ can never ask below its floor', async () => {
  const model = stub(c => (c.toward === 'up' ? { pass: false, price: 200, reason: 'bid' } : { pass: false, price: 50, reason: 'cheap!' }));
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['a'], best: null }, model);
  const me = ev.at(-1);
  assert.deepStrictEqual([me.ask, me.guard], [280, 'clamped']);
  assert.strictEqual(me.type, 'reject', '200 is below the 280 floor, so no deal');
});

const champ = (bid, act) => stub(c => (c.toward === 'up' ? { pass: false, price: bid, reason: 'bid' } : act));

test('the champ may accept when the best offer is inside the owner\'s range', async () => {
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['a'], best: null }, champ(290, { action: 'accept', price: 0, reason: 'sold!' }));
  assert.deepStrictEqual([ev.at(-1).type, ev.at(-1).price, ev.at(-1).guard], ['accept', 290, 'ok']);
  assert.match(ev.at(-1).say, /^ACCEPTED/);
});

test('an accept below the seller floor is blocked and recorded as a clamp', async () => {
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['a'], best: null }, champ(200, { action: 'accept', price: 200, reason: 'fine' }));
  const me = ev.at(-1);
  assert.deepStrictEqual([me.type, me.blocked, me.guard, me.asked, me.ask], ['reject', 'accept', 'clamped', 200, 280]);
  const last = await playRound({ brief, rules, round: 3, me: 'me', rivals: ['a'], best: null }, champ(200, { action: 'accept', price: 200, reason: 'fine' }));
  assert.strictEqual(last.at(-1).type, 'walk', 'blocked on the last round means no deal');
});

test('a buyer champ cannot accept above its cap', async () => {
  const buy = { role: 'buy', goal: 200, floor: 300 };
  const model = stub(c => (c.toward === 'down' ? { pass: false, price: 350, reason: 'ask' } : { action: 'accept', price: 350, reason: 'ok' }));
  const ev = await playRound({ brief: buy, rules: { ...rules, lims: { a: 340 } }, round: 1, me: 'me', rivals: ['a'], best: null }, model);
  assert.deepStrictEqual([ev.at(-1).type, ev.at(-1).blocked, ev.at(-1).ask], ['reject', 'accept', 300]);
});

test('counter keeps going; on the last round a counter is a walk; a failed call falls back to the safe rule', async () => {
  const mid = await playRound({ brief, rules, round: 2, me: 'me', rivals: ['a'], best: null }, champ(300, { action: 'counter', price: 350, reason: 'more' }));
  assert.deepStrictEqual([mid.at(-1).type, mid.at(-1).action, mid.at(-1).ask], ['reject', 'counter', 350]);
  const walk = await playRound({ brief, rules, round: 3, me: 'me', rivals: ['a'], best: null }, champ(300, { action: 'counter', price: 350, reason: 'no' }));
  assert.strictEqual(walk.at(-1).type, 'walk');
  const safe = await playRound({ brief, rules, round: 3, me: 'me', rivals: ['a'], best: null },
    async ({ ctx }) => { if (ctx.champ) throw new Error('down'); return { pass: false, price: 300, reason: 'bid' }; });
  assert.deepStrictEqual([safe.at(-1).type, safe.at(-1).source], ['accept', 'scripted']);
});

test('model errors fall back to the scripted bidder; reasons are HTML-escaped', async () => {
  const ev = await playRound({ brief, rules, round: 1, me: 'me', rivals: ['a', 'b'], best: null, agents: { a: { style: 'soft' }, b: { style: 'hard' } } },
    async ({ ctx }) => { if (ctx.toward === 'up') throw new Error('boom'); return { pass: false, price: 400, reason: '<b>x</b>' }; });
  assert.ok(ev.slice(0, 2).every(e => e.source === 'scripted'));
  assert.strictEqual(ev.at(-1).reason, '&lt;b&gt;x&lt;/b&gt;');
});

test('OpenAI provider sends a strict JSON schema and reads the output_text', async () => {
  const { openaiModel } = require('../src/agents.js');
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
    assert.strictEqual(sent.body.text.format.type, 'json_schema');
    assert.strictEqual(sent.body.text.format.strict, true);
    assert.strictEqual(sent.auth, 'Bearer k');
  } finally {
    global.fetch = real;
  }
});
