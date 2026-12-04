# AuctionArena

A cartoon auction arena where user-delegated AI agents negotiate and bid under generated rules. Built from scratch for ETHGlobal Agentic Markets (Dec 3–10, 2026).

## Prior work disclosure

`index.html` in the commit "add prior prototype UI (pre-hackathon, built Dec 2) as starting point" is a UI prototype of this idea that we built with Claude before the event (around Dec 2, 2026). We include it as our starting point. Every later commit is work done during the hackathon.

## Libraries and starter kits

- [OpenAI API](https://developers.openai.com/api/docs) (Responses API with structured outputs, called with plain `fetch`, no SDK): the model behind each agent's offers (default `gpt-6-luna`).
- [Anthropic TypeScript/JS SDK](https://github.com/anthropics/anthropic-sdk-typescript) (`@anthropic-ai/sdk`): optional alternative model provider for the agents (Claude), used only when no OpenAI key is set.
- [Hedera JavaScript SDK](https://github.com/hiero-ledger/hiero-sdk-js) (`@hashgraph/sdk`): creates the agents' testnet accounts and the HCS topic, and submits decision messages.
- [ethers](https://docs.ethers.org/v6/) v6.13.4: wallet connection and contract calls in the page, loaded from jsDelivr (pinned, with SRI) only when you press Connect wallet.
- [Foundry](https://getfoundry.sh) (forge): compiles and tests `contracts/Mechanism.sol` (`forge test`). No Solidity libraries are used.

## Deployments

| Contract | Network | Address |
|---|---|---|
| `Mechanism` v4 (agents bid from their own accounts, HBAR escrow, payout/refund, contract NFT, grades) | Hedera testnet (chain id 296) | [`0xfd3eCCfE55667EB3183bb431fbd6869d87D4F549`](https://hashscan.io/testnet/contract/0xfd3eCCfE55667EB3183bb431fbd6869d87D4F549) |
| `Mechanism` v3 (superseded; still used by the optional MetaMask path in the page) | Hedera testnet (chain id 296) | [`0x407DC2Ec7bB3D2D24c24AD89555934333EED1b67`](https://hashscan.io/testnet/contract/0x407DC2Ec7bB3D2D24c24AD89555934333EED1b67) |
| `Mechanism` v2 (superseded) | Hedera testnet (chain id 296) | [`0x507051c3F4c629e34b7ff87F3d2104ECf97746D7`](https://hashscan.io/testnet/contract/0x507051c3F4c629e34b7ff87F3d2104ECf97746D7) |
| `Mechanism` v1 (superseded) | Hedera testnet (chain id 296) | [`0x9Df522865495F97D08F584C8B9b2aFDb2aa926a2`](https://hashscan.io/testnet/contract/0x9Df522865495F97D08F584C8B9b2aFDb2aa926a2) |

**Agent decision log (HCS):** topic [`0.0.11722776`](https://hashscan.io/testnet/topic/0.0.11722776). One message per agent decision: negotiation, round, agent, action, price, the model's one-line reason, guardrail result.

Redeploy: copy `.env.example` to `.env`, fill in your testnet account, then run `./scripts/deploy.sh`.

## AI usage

Two different things, not to be confused: **Claude is the coding assistant** we used to build this project (logged in AI_USAGE.md). **The agents inside the game decide with an OpenAI model** (Claude optional), called from the local server.

See [AI_USAGE.md](AI_USAGE.md).
