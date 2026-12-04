// Creates the HCS topic for the agents' decision log (once) through Hedera Agent Kit and saves HCS_TOPIC_ID in .env.
const env = require('./env.js');

(async () => {
  env.load();
  if (process.env.HCS_TOPIC_ID) return console.log('topic already exists:', process.env.HCS_TOPIC_ID);
  const { signer } = require('../src/kit.js');
  const r = await signer('referee')('create_topic_tool', { topicMemo: 'Auction Arena: agent decision log' });
  env.fill({ HCS_TOPIC_ID: r.topicId });
  console.log(`topic ${r.topicId}  https://hashscan.io/testnet/topic/${r.topicId}`);
  process.exit(0);
})().catch(err => { console.error('FAILED', err.message); process.exit(1); });
