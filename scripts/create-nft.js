// Creates the HTS NFT collection for deal contracts (once), saves HTS_NFT_TOKEN_ID in .env, and associates every agent
// account with it so the referee can send a contract NFT to whichever agent sells. The operator is treasury and supply key.
const { Client, PrivateKey, TokenCreateTransaction, TokenType, TokenSupplyType, TokenAssociateTransaction } = require('@hashgraph/sdk');
const env = require('./env.js');

const AGENTS = ['tie', 'nuo', 'gu', 'gen', 'ye'];

(async () => {
  env.load();
  const op = process.env.HEDERA_ACCOUNT_ID, key = PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY);
  const client = Client.forTestnet().setOperator(op, key);
  let token = process.env.HTS_NFT_TOKEN_ID;
  if (!token) {
    const tx = await new TokenCreateTransaction().setTokenName('Arena Deal Contract').setTokenSymbol('ARENA')
      .setTokenType(TokenType.NonFungibleUnique).setSupplyType(TokenSupplyType.Infinite).setDecimals(0).setInitialSupply(0)
      .setTreasuryAccountId(op).setSupplyKey(key).setTokenMemo('Auction Arena: one NFT per settled deal').execute(client);
    token = (await tx.getReceipt(client)).tokenId.toString();
    env.fill({ HTS_NFT_TOKEN_ID: token });
  }
  console.log(`token ${token}  https://hashscan.io/testnet/token/${token}`);
  for (const id of AGENTS) {
    const K = `AGENT_${id.toUpperCase()}`, account = process.env[K + '_ACCOUNT_ID'];
    try {
      const tx = await new TokenAssociateTransaction().setAccountId(account).setTokenIds([token]).freezeWith(client)
        .sign(PrivateKey.fromStringECDSA(process.env[K + '_PRIVATE_KEY']));
      await (await tx.execute(client)).getReceipt(client);
      console.log(`${id} ${account}: associated`);
    } catch (err) {
      console.log(`${id} ${account}: ${/ALREADY_ASSOCIATED/.test(err.message) ? 'already associated' : 'FAILED ' + err.message}`);
    }
  }
  client.close();
})().catch(err => { console.error('FAILED', err.message); process.exit(1); });
