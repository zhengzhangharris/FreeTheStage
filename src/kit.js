// Hedera Agent Kit (v4) is the execution layer for native Hedera actions. Each signer, the referee (operator in .env) or an
// agent (its own account), gets a HederaAgentAPI in AUTONOMOUS mode with the core token + consensus plugins, and we call
// its tools by name. What to bid is decided by the GPT agents and the code guardrail; contract calls stay on ethers.
const { Client, PrivateKey } = require('@hiero-ledger/sdk');
const { HederaAgentAPI, AgentMode } = require('@hashgraph/hedera-agent-kit');
const { coreTokenPlugin, coreConsensusPlugin } = require('@hashgraph/hedera-agent-kit/plugins');

// 0.0.1@1700000000.123 -> HashScan's transaction-id URL form 0.0.1-1700000000-123
// Agent Kit returns ids and serials as serialised SDK objects ({shard, realm, num} / Long): turn them back into plain values
const low = v => (v && typeof v === 'object' ? v.low : v);
const plain = v => (v && typeof v === 'object' && 'num' in v ? [v.shard, v.realm, v.num].map(low).join('.') : v);
const txUrl = id => `https://hashscan.io/testnet/transaction/${String(id).replace('@', '-').replace(/\.(\d+)$/, '-$1')}`;

function kit(accountId, key) {
  const client = Client.forTestnet().setOperator(accountId, PrivateKey.fromStringECDSA(key));
  const context = { accountId, mode: AgentMode.AUTONOMOUS };
  const api = new HederaAgentAPI(client, context, [coreTokenPlugin, coreConsensusPlugin].flatMap(p => p.tools(context)));
  return async (tool, args) => {
    const { raw, humanMessage } = JSON.parse(await api.run(tool, args));
    if (raw?.status !== 'SUCCESS') throw new Error(`${tool}: ${humanMessage || raw?.error || raw?.status}`);
    return { ...raw, tokenId: plain(raw.tokenId), topicId: plain(raw.topicId), accountId: plain(raw.accountId), serials: (raw.serials || []).map(x => Number(low(x))), url: txUrl(raw.transactionId) };
  };
}

const kits = {};
// 'referee' signs with the operator account; any agent id ('tie', 'gu', ...) signs with that agent's own account
const signer = id => (kits[id] ??= id === 'referee'
  ? kit(process.env.HEDERA_ACCOUNT_ID, process.env.HEDERA_PRIVATE_KEY)
  : kit(process.env[`AGENT_${id.toUpperCase()}_ACCOUNT_ID`], process.env[`AGENT_${id.toUpperCase()}_PRIVATE_KEY`]));

module.exports = { kit, signer, txUrl };
