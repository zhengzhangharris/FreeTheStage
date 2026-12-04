// Creates one Hedera testnet account per agent (ECDSA key made here, saved only to .env),
// funded from the operator account in .env. Prints account IDs and EVM addresses only.
const { Client, PrivateKey, AccountCreateTransaction, Hbar } = require('@hiero-ledger/sdk');
const env = require('./env.js');

const AGENTS = ['tie', 'nuo', 'gu', 'gen', 'ye'];
const FUND = +(process.argv[2] || 5);

(async () => {
  env.load();
  const client = Client.forTestnet().setOperator(process.env.HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY));
  for (const id of AGENTS) {
    const K = `AGENT_${id.toUpperCase()}`;
    if (process.env[K + '_ACCOUNT_ID']) { console.log(`${id}: already has ${process.env[K + '_ACCOUNT_ID']}`); continue; }
    const key = PrivateKey.generateECDSA();
    const tx = await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(FUND)).execute(client);
    const accountId = (await tx.getReceipt(client)).accountId.toString();
    env.fill({ [K + '_ACCOUNT_ID']: accountId, [K + '_PRIVATE_KEY']: '0x' + key.toStringRaw() });
    console.log(`${id}: ${accountId}  evm 0x${key.publicKey.toEvmAddress()}  funded ${FUND} HBAR`);
  }
  client.close();
})().catch(err => { console.error('FAILED', err.message); process.exit(1); });
