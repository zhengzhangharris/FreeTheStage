// Creates the HTS NFT collection for deal contracts (once) through Hedera Agent Kit and saves HTS_NFT_TOKEN_ID in .env.
// The referee's operator account is treasury and supply key. Agents associate themselves when they first sell (src/hts.js).
const env = require('./env.js');

(async () => {
  env.load();
  if (process.env.HTS_NFT_TOKEN_ID) return console.log('collection already exists:', process.env.HTS_NFT_TOKEN_ID);
  const { signer } = require('../src/kit.js');
  const r = await signer('referee')('create_non_fungible_token_tool', { tokenName: 'Arena Deal Contract', tokenSymbol: 'ARENA', supplyType: 'infinite', isSupplyKey: true });
  env.fill({ HTS_NFT_TOKEN_ID: r.tokenId });
  console.log(`token ${r.tokenId}  https://hashscan.io/testnet/token/${r.tokenId}  tx ${r.url}`);
  process.exit(0);
})().catch(err => { console.error('FAILED', err.message); process.exit(1); });
