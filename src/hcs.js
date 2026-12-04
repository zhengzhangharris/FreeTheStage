// Decision audit trail: one HCS message per agent decision, submitted through Hedera Agent Kit by the deciding agent's own
// account (the referee's account for referee messages, including the full deal terms at settlement; long messages are
// split into HCS chunks by the SDK). Optional: does nothing without HCS_TOPIC_ID.
const { signer } = require('./kit.js');
const ids = require('./agent-ids.js');

function decisionLog() {
  const topic = process.env.HCS_TOPIC_ID;
  if (!topic) return null;
  let queue = Promise.resolve();
  const submit = (msg, by = 'referee') => (queue = queue.then(() => signer(by)('submit_topic_message_tool', { topicId: topic, message: typeof msg === 'string' ? msg : JSON.stringify(msg) }))
    .catch(err => console.error('HCS submit failed:', err.message)));
  // one compact message per decision in a round, signed by the agent that made it
  // own[id] = {name, uaid} when the owner connected their own agent: its UAID goes in the message, the champ's account still signs
  const logRound = (negotiation, round, events, own = {}) => Promise.all(events.map(e => submit({
    n: negotiation, r: round, agent: e.who, uaid: own[e.who]?.uaid ?? ids[e.who]?.uaid ?? null, ...(own[e.who] && { own: own[e.who].name }), act: e.type, ...(e.with && { with: e.with }), price: e.price ?? null,
    why: (e.reason || '').slice(0, 120), by: e.source || null,
  }, process.env[`AGENT_${String(e.who).toUpperCase()}_PRIVATE_KEY`] ? e.who : 'referee')));
  // a clamp would tell the other side where the owner's limit is, so the guardrail record goes on the log only once the
  // game is over (one referee message with every clamp and blocked accept)
  const logGuards = (negotiation, rounds) => {
    const g = rounds.flatMap((ev, i) => ev.filter(e => e.guard === 'clamped').map(e => ({ r: i + 1, agent: e.who, guard: e.guard || null, asked: e.asked ?? null, price: e.price ?? null, ...(e.blocked && { blocked: e.blocked }) })));
    return submit({ n: negotiation, act: 'guardrails', events: g });
  };
  return { topic, url: `https://hashscan.io/testnet/topic/${topic}`, submit, logRound, logGuards };
}

module.exports = { decisionLog };
