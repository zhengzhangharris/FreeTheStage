// Decision audit trail: one HCS message per agent decision. Optional: does nothing without HCS_TOPIC_ID.
const { Client, PrivateKey, TopicMessageSubmitTransaction } = require('@hashgraph/sdk');

function decisionLog() {
  const topic = process.env.HCS_TOPIC_ID;
  if (!topic) return null;
  const client = Client.forTestnet().setOperator(process.env.HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY));
  let queue = Promise.resolve();
  const submit = msg => (queue = queue.then(async () => {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(JSON.stringify(msg)).execute(client);
    return (await tx.getReceipt(client)).topicSequenceNumber.toNumber();
  }).catch(err => console.error('HCS submit failed:', err.message)));
  // one compact message per decision in a round
  const logRound = (negotiation, round, events) => Promise.all(events.map(e => submit({
    n: negotiation, r: round, agent: e.who, act: e.action === 'counter' || e.action === 'pass' ? e.action : e.type, price: e.price ?? e.ask ?? e.tried ?? null,
    why: (e.reason || '').slice(0, 120), guard: e.guard || null, asked: e.asked ?? null, ...(e.blocked && { blocked: e.blocked }), by: e.source || null,
  })));
  return { topic, url: `https://hashscan.io/testnet/topic/${topic}`, submit, logRound, flush: () => queue };
}

module.exports = { decisionLog };
