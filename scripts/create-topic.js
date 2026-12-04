// Creates the HCS topic for the agents' decision log (once) and saves HCS_TOPIC_ID in .env.
const { Client, PrivateKey, TopicCreateTransaction } = require('@hashgraph/sdk');
const env = require('./env.js');

(async () => {
  env.load();
  if (process.env.HCS_TOPIC_ID) return console.log('topic already exists:', process.env.HCS_TOPIC_ID);
  const client = Client.forTestnet().setOperator(process.env.HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY));
  const tx = await new TopicCreateTransaction().setTopicMemo('Auction Arena: agent decision log').execute(client);
  const topicId = (await tx.getReceipt(client)).topicId.toString();
  env.fill({ HCS_TOPIC_ID: topicId });
  console.log(`topic ${topicId}  https://hashscan.io/testnet/topic/${topicId}`);
  client.close();
})().catch(err => { console.error('FAILED', err.message); process.exit(1); });
