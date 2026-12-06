# Bargain Arena

A cartoon bargain arena where creators sell slices of their future revenue and user-delegated AI agents bargain over them under generated rules. Built from scratch for ETHGlobal Agentic Markets (Dec 3–10, 2026).

## Prior work disclosure

`index.html` in the commit "add prior prototype UI (pre-hackathon, built Dec 2) as starting point" is a UI prototype of this idea that we built with Claude before the event (around Dec 2, 2026). We include it as our starting point. Every later commit is work done during the hackathon.

## What it does

You pick a champ, a venue (a live concert stage, a garden lawn, an art gallery or an auction house), an item and your prices (dream price and walk-away line, $10–$1,000 in $10 steps). A solver turns everyone's private values into public rules. Then AI agents negotiate for their owners round by round: each rival agent and your champ ask an OpenAI model for the next offer and a one-line reason, the server enforces each owner's spending range in code, and every agent signs its own bids on Hedera testnet from its own account. Buyer bids lock real HBAR in escrow; the contract pays the seller, refunds the rest and stores the deal and the grades, and the seller agent receives the deal contract as a native Hedera Token Service NFT. Every decision is also published to a Hedera Consensus Service topic, so anyone can audit what each agent decided and why.

**Every lot is a slice of future revenue.** A creator sells a share of the money an experience will make, not an object: a share (10 / 20 / 30 / 50%) of the ticket revenue of a show, the door revenue of a venue night or the fees of a service, for a run (1 / 4 / 8 shows or nights, or months), with the seller's expected total sales. The card shows the buyer's expected payout (share × expected sales); a slice expected to pay more than $1,000 can't be listed, so every price stays inside the referee's menu ($10–$1,000 in $10 steps). The price is what the buyer pays today for the slice; afterwards the buyer gets that share of whatever Moment reports (the mock box office on the contract splits made-up sales pro rata). The agents see the slice in their prompts. Sample creators (bots) always keep four slices on sale, restock them after a deal and bid on a user's slice, so one tester can play alone.

**The flow.** The lobby lists everything on sale. BID opens the agent's brief (target price, the most you pay, the two clauses) and the agents bargain. SELL is one page: the slice, the agent's brief, and whether to **invite the auctioneer**. An invited auctioneer picks the bargaining rules to fit the seller's goal (best price, or fairest deal), scores the final deal against the fair (SPE) price, lets a side overturn a deal that is off against it, and takes **10% of the deal** from the seller. Without it the standard rules apply (seller opens, alternating offers, 4 rounds): no evaluation, no overturn, no fee. Explanations sit behind "?" marks (tap, or hover with a mouse).

**Clauses before price.** Each deal carries clauses (the two that fit any revenue slice: "Money back if cancelled" and "No more slices", i.e. the seller sells no further share of the same revenue; 2 is the number the referee's mechanism menu is solved for). On the page each party picks YES or NO per clause (the server also understands DON'T CARE), and the referee settles every clause before any price talk (`src/clauses.js`): the same pick, or a pick against DON'T CARE, fixes the clause; DON'T CARE on both sides takes the clause default (NO); YES against NO is announced as "no deal possible" and nobody negotiates unless a party changes its pick. Each side's picks stay sealed on the server until the referee resolves them. Buyers that clash with the seller's picks are not matched, and where the seller doesn't care, the majority of the matched buyers decides (the offline demo's made-up rivals pick at random). The agents then negotiate only the price, with the fixed clauses in their prompts; the verdict and the contract list each clause with what each side wanted.

**Connect your own agent.** The built-in GPT agent is the default. In step 1 you can instead paste your own agent's endpoint (HTTPS, or `http://localhost` on the server's machine) with an optional display name and HCS-14 UAID. Each move the local server POSTs it the same JSON context the built-in agents decide from (role, protocol, round, history, its own private range, the item and the fixed clauses) and expects `{action, price, reason}` within 8 s; a timeout or an invalid reply hands that move to the built-in agent and the log says so. The guardrails apply exactly as for the built-in agents. Protocol: [docs/agent-protocol.md](docs/agent-protocol.md); a working example with no dependencies: `node examples/my-agent.js`.

**One login per device, sealed orders, matching on the server.** Each person logs in on their own browser or phone, with Moment (OpenID Connect; the account is bound to the Moment identity) or, as a dev fallback, with a handle; then picks a champ. The server issues an httpOnly session cookie and keeps users in `data/users.json`, gitignored; the live state (listings with their sealed briefs and bids, unsettled games, pending confirms, each game's on-chain progress) goes to `data/state.json`, so after a restart a bargain cut short is void (escrow refunded) and matched again with both briefs kept, and a deal waiting for confirms can still be confirmed; with the nickname login every browser profile or incognito window is a separate user. After login the page shows the space: how many candidates are in it (sellers and buyers with a sealed order) and the public loot cards. A seller lists loot (photo, name, description, details are public) and seals a dream price, a walk-away line, clause picks, the referee's goal and the agent's brain; a buyer picks a loot card and seals a dream price, a maximum, clause picks and the brain. Sealed numbers, clause picks and agent endpoints only go to the server, and no API returns another user's private data (`test/space.test.js` runs the server with two users and checks every JSON response). The referee matches a listing 10 s after its first bid, or when the seller presses START NOW: buyers whose sealed max reaches the seller's walk-away and whose clause picks don't clash. One matched buyer is a duel, several are an auction; it is the same flow. Only matched counterparts walk on stage; the others keep waiting with the live count. The negotiation runs on the server; each browser replays the rounds from its own side (the other side's guardrail details are stripped) and sees the benchmark, the verdict and the contract once the game is over and the envelopes are opened on-chain. Without the server, `index.html` stays an offline scripted demo against made-up rivals.

## How to run it

Offline (no server, no keys): open `index.html` in a browser. The rivals are scripted and nothing touches a chain.

Live agents on Hedera testnet:

1. `npm install` (Node 22+). For the contract itself you also need [Foundry](https://getfoundry.sh), only to test or redeploy it.
2. `cp .env.example .env`, then fill in your testnet account (`HEDERA_ACCOUNT_ID`, `HEDERA_PRIVATE_KEY`, from [portal.hedera.com](https://portal.hedera.com)) and `OPENAI_API_KEY`. Keys stay in `.env` on your machine; the server never sends them to the browser and never serves `.env`.
3. `node scripts/create-agents.js`: creates one testnet account per agent, funds each with a few HBAR from your account, and writes the agent keys into `.env`.
4. `node scripts/create-topic.js`: creates the HCS topic for the decision log and writes `HCS_TOPIC_ID` into `.env`.
5. `node scripts/create-nft.js`: creates the HTS NFT collection for deal contracts through Hedera Agent Kit and writes `HTS_NFT_TOKEN_ID` into `.env`.
6. `node scripts/register-agents.js`: gives each agent and the referee an HCS-14 identity and writes the public IDs into `src/agent-ids.js` (already done for our testnet accounts).
7. `node server.js`, then open http://localhost:8000. The badge at the top says `LIVE AGENTS · <model> · HEDERA` when everything is connected. The server listens on all interfaces and prints a `same Wi-Fi: http://<LAN IP>:8000` address: open it on a phone on the same network to join as a second user (or use a second browser profile / an incognito window on the same machine).

`npm test` runs the agent, guardrail, clause, terms, judge and two-user privacy tests; `forge test` runs the contract tests.

## Architecture

```
 browser (index.html)                      local server (server.js)                       Hedera testnet
 ─────────────────────                     ────────────────────────                       ──────────────
 log in (handle + champ) ─ POST /api/login ▶ space.js: users, session cookie
 the space ─────────── GET /api/space, /me ▶ counts + public loot cards only
 sell / bid ─── POST /api/sell, /api/bid ──▶ sealed orders stay on the server
                                           referee: match ranges + clauses (clauses.js),
                                           solver.js → protocol + hidden benchmark
                                           onchain.js: each agent signs with its own ──▶  Mechanism v7 (EVM)
                                           account: open + sealed envelope, join          open / join (+ termsHash:
                                                                                          item + clauses)
                                           each round: agents.js asks the model per
                                           agent (OpenAI, strict JSON, or the user's
                                           own endpoint); guard() clamps to the range
 GET /api/game ◀── this user's side of     hcs.js: one message per decision ─────────▶  HCS topic (decision log)
     the rounds (filtered)                 onchain.js: every offer is a bid tx ──────▶  bid (buyers escrow HBAR)
                                           judge.js → grades vs hidden benchmark
                                           referee reveals and settles ──────────────▶  settle: pay seller, refund
                                                                                          rest, record the deal and
                                                                                          the final terms hash;
                                                                                          reveal checks envelopes
                                           hcs.js: full terms JSON (referee) ─────────▶  HCS topic (terms message)
 Moment box office (mock) /api/revenue ──▶ referee reports revenue ──────────────────▶  reportRevenue (event)
                                           hts.js: mint contract NFT, send to seller ▶  HTS token (deal contracts)
 GET /api/run ◀── tx links for the contract screen
```

- `src/solver.js` turns both sides' private values into public rules (rounds, price range, minimum step) and a hidden benchmark range.
- `src/judge.js` grades each agent A/B/C by how far the result landed from the benchmark; only letters come out, never numbers.
- `src/agents.js` is the agents' brain and the guardrails. `src/onchain.js` runs one negotiation on the contract. `src/hcs.js` is the decision log. `src/kit.js` wraps Hedera Agent Kit. `src/hts.js` mints the deal contract NFT through Agent Kit.
- `src/x402.js` is the referee's paid ruling endpoint and each agent's x402 client (see Referee fee below).
- `src/space.js` keeps the space: logins, listings, sealed orders, the referee's matching and the per-user views. `src/clauses.js` resolves the clauses before price. `src/terms.js` builds the canonical terms JSON and its sha256.
- `contracts/Mechanism.sol` is the on-chain mechanism: commit-reveal envelopes, HBAR escrow, payout and refunds, the deal record with grades, and the mock revenue report.
- Game dollars map to small on-chain amounts: $10 = 1 unit = 0.01 HBAR, so a $300 deal moves 0.3 HBAR.

## How the agents decide

**The referee sets the protocol.** Before anyone bids, the seller picks the referee's goal: 💰 max seller revenue or ⚖️ fairest deal. The referee's solver (`src/solver.js`, a placeholder for the real solver) tries 16 candidate protocols: who proposes first (seller or buyer), what happens after a "no" (alternating offers, or one-sided where the first mover keeps proposing and the other side can only accept or reject), and 3–6 rounds. For each one it computes the subgame-perfect equilibrium (SPE) price by backward induction with a per-round discount δ = 0.9, then picks the protocol whose SPE best meets the goal (highest price for the seller goal, the split closest to 50/50 for the fair goal, fewer rounds on ties). It announces the result, for example "Seller opens · Alternating offers · 6 rounds · Goal: Fairest deal". In each round the proposing side names prices and the other side may only accept or reject. The agents' prompts state the protocol, and the contract enforces it.

**What the model sees** (and nothing more): the public rules, the round number, the bid history so far, the best offer, its personality (tough, kind, bluffer, copycat, sniper), and its owner's private range ("you may only offer between $X and $Y"). In each round the proposing side replies with strict JSON `{pass, price, reason}`, and the responding side replies `{accept, reason}`: it can only accept or reject the proposal on the table. The reason is one short sentence shown to the audience and written to the decision log; an accepted deal shows as **ACCEPTED · reason**.

**Guardrails are code, not prompts:**

- The owner's delegation range is a spending limit. If the model asks for a price outside it, `guard()` clamps it to the limit, marks the decision `clamped`, and records what the model asked for. The page shows it in the owner's own log (🛡), and once the game is over it goes on the HCS log (during the game a clamp would show the other side where the owner's limit is).
- The model decides to accept, but code has the last word: an accept below the seller's walk-away line (or above the buyer's cap) is blocked, recorded as a clamp (`blocked: accept`, with the price it tried), and turned into a reject; on the last round a blocked accept means no deal.
- Buyer bids must be backed by HBAR escrow in the contract, so an agent can only bid money it has actually locked.
- If the model call fails, times out or refuses, that agent falls back to the scripted bidder for that decision, and the decision is marked `scripted`.

**Judge vs benchmark, and the verdict:** the solver knows both sides' real values, so it computes the fair outcome (SPE price) of every candidate protocol. During the negotiation the benchmark stays hidden; only its hash is on-chain. When the negotiation ends, the agents open their envelopes on-chain and the referee's benchmark is verified there. Then the referee's VERDICT appears as a lot card for the venue (🎤 live stage, 🌿 garden lawn, 🖼️ art gallery, 🔨 auction house): 🏆 tonight's fair price, the SPE price of the protocol the referee chose (read from the referee's table, `spe/qtable.json`), and the deal's bidding paddle on a track that always runs worse → better for *you* (a buyer's is flipped), measured in % of the deal zone. The reasonable range is a deviation band around that fair price (`Judge.deviation`, knobs in `Judge.BAND`): within ±10% of the deal zone is FAIR DEAL; further off in your favour is BETTER THAN FAIR, with no warning; 10–25% against you is CAUTION; more than 25% against you is a JUDGE'S REPORT that your agent may not have represented your best interest. No number of the other side is on the card. On CAUTION or a JUDGE'S REPORT you may **overturn**: the deal is void (all escrow refunded) and the same sealed orders go back to the referee for a new negotiation. Otherwise you press **ACCEPT & CONFIRM** and the gavel comes down; with the server, the referee settles on-chain (pay the seller, refund the rest), publishes the terms and mints the contract NFT only once both deal parties have confirmed (bots confirm at once; nobody confirming within `CONFIRM_MS`, 10 min by default, voids the deal). "How the referee scored it" folds out the old bar (every protocol's fair price, 🏆 tonight's, 📍 the deal), the A/B/C grades and the verification transaction. Trade-off: earlier versions kept the benchmark hidden for good and published only the grades. Now it is shown at the end, but by then both envelopes are already open, so the extra information leaked is small.

**Audit trail:** each decision becomes one HCS message, submitted through Hedera Agent Kit by the deciding agent's own account (so the payer on HashScan is the agent), `{n, r, agent, uaid, act, with, price, why, by}` (`act` is offer/pass for a proposer, accept/reject for a responder, walk when the last round ends without a deal): negotiation key, round, agent, its HCS-14 ID, action, counterparty, price, the model's reason and which model decided. When the game is over the referee adds one `{n, act: "guardrails", events: [{r, agent, guard, asked, price, blocked}]}` message with every clamp and blocked accept: what the model asked for and where code held it. It waits until then because a clamp marks the owner's private limit.

## SPE lookup table (`spe/`)

**The input domain.** The referee's mechanism menu is solved for a fixed domain (`Solver.DOMAIN` in `src/solver.js`): every price is a whole multiple of $10 from $10 to $1,000, so a seller's walk-away and a buyer's max are each one of 100 ticks and any walk-away ≤ max pair is a state (the largest deal zone is $990); a deal has at most 2 clauses, each picked YES, NO or DON'T CARE. The price sliders stay inside it, and the server snaps every sealed price into it (`Solver.clampPrice`) and keeps at most 2 clauses, so no order can fall outside the table.

`spe/enumerate.js` enumerates the complete-information subgame-perfect equilibrium of every protocol the referee can pick (16: seller or buyer opens × alternating or one-sided × 3–6 rounds, δ = 0.9) over that whole domain, with the same integer math as `src/solver.js` and the contract's `spePrice()` (shares in basis points, every division rounded down), and writes `spe/qtable.json`: 5,050 walk-away/max states × 16 protocols, plus the resolved clauses for all 81 pick pairs (6,544,800 cases, about 313 KB). It is deterministic:

```bash
node spe/enumerate.js
```

The server's referee reads its 16 candidates from this table (`Solver.solve({..., table})`) and falls back to computing them only outside the domain. `node --test spe/enumerate.test.js` checks that the committed file is exactly what the script generates and that the table equals `Solver.candidates()` for every state.

## Moment integration

Login with Moment, durable versioned contracts that both parties confirm by version and hash, a retrying sync of each confirmed contract's index to both parties' Moment accounts, and Moment's signed synthetic ticket events reported on-chain with `reportRevenue`. Wire formats, signatures and the config values Moment has to provide: [docs/moment-integration.md](docs/moment-integration.md). Moment's endpoints are not live yet; `scripts/mock-moment.js` stands in for them and `test/moment.test.js` runs the whole flow against it.

## Auctioneer fee (x402)

The auctioneer (the referee) is a paid service, and only a seller who invited it pays: **10% of the deal**, once both sides have confirmed, and nothing when there is no deal. The seller's agent then asks for its ruling (the protocol, the fixed clauses and the game's on-chain key) at `POST /referee/ruling` and pays for it from its own Hedera account over [x402](https://x402.org), at the on-chain scale $10 = 0.01 ℏ (a $480 deal: 0.048 ℏ):

1. The endpoint answers `402 Payment Required` with PaymentRequirements: scheme `exact`, network `hedera:testnet`, asset `0.0.0` (HBAR), amount in tinybars (10% of this deal), `payTo` the referee account `0.0.11707065`, and the facilitator's fee payer account.
2. The agent's x402 client (`@x402/fetch` + `@x402/core` with `@x402/hedera`'s exact scheme) signs an HBAR transfer from the agent's account to the referee and retries with the `PAYMENT-SIGNATURE` header. Its spend limit allows HBAR up to 0.2 ℏ per payment and nothing else.
3. The server verifies and settles the payment through the facilitator, which submits the transfer and pays the network fee, then returns the ruling with a `PAYMENT-RESPONSE` header carrying the transaction id. Game ids are sequential, so the ruling goes only to a payment from that agent's own account.

The facilitator is the hosted testnet one at `https://x402.org/facilitator` by default (`X402_FACILITATOR_URL`; Blocky402 `https://api.testnet.blocky402.com` also supports `hedera:testnet`). If it is down, the server logs `fee unpaid (facilitator unavailable)` and the contract shows FEE UNPAID; the deal itself is already settled.

Each fee is also an HCS decision-log message signed by the paying agent: `{n, agent, act: "fee", amount, to, tx}` (`unpaid` instead of a tx on an outage). On the page the contract shows an AUCTIONEER PAID tag linked to the transfer on HashScan. The offline demo shows the fee as simulated, and so does a server without agent keys.

Sample from the earlier flat per-ruling fee (Dec 4, 2026, game with Puffo selling to Vaulty; the 10% fee uses the same rail): [Puffo's fee](https://hashscan.io/testnet/transaction/0.0.9185802-1796381348-165967001) · [Vaulty's fee](https://hashscan.io/testnet/transaction/0.0.9185802-1796381349-666660318), each 5,000,000 tinybars from the agent's account to `0.0.11707065`, submitted by the x402.org facilitator (`0.0.9185802`, which paid the network fee).

## Libraries and starter kits

- [OpenAI API](https://developers.openai.com/api/docs) (Responses API with structured outputs, called with plain `fetch`, no SDK): the model behind each agent's offers (default `gpt-6-luna`).
- [Hashgraph Online standards SDK](https://github.com/hashgraph-online/standards-sdk) (`@hashgraphonline/standards-sdk`, `HCS14Client.createDidWithUaid`) with the [Hiero DID registrar](https://github.com/hiero-ledger/hiero-did-sdk-js) (`@hiero-did-sdk/registrar`): the agents' HCS-14 identities.
- [Hedera Agent Kit](https://github.com/hashgraph/hedera-agent-kit-js) v4 (`@hashgraph/hedera-agent-kit`, core token + consensus plugins, `AgentMode.AUTONOMOUS`): the execution layer for native Hedera actions. `src/kit.js` gives the referee and each agent a `HederaAgentAPI` signed by its own account; the decision log uses `submit_topic_message_tool` and the contract NFT uses the token tools. The GPT agents and the guardrail still decide what to bid; contract calls stay on ethers because Agent Kit has no generic contract-call tool.
- [Hiero JavaScript SDK](https://github.com/hiero-ledger/hiero-sdk-js) (`@hiero-ledger/sdk`): the client Agent Kit signs with; it also creates the agents' testnet accounts and the DID clients.
- [ethers](https://docs.ethers.org/v6/) v6 (npm): the local server signs each agent's contract calls from that agent's own testnet account.
- [x402](https://github.com/coinbase/x402) v2 (`@x402/core`, `@x402/fetch`, `@x402/hedera`): the referee's paid ruling endpoint (resource server, HTTP facilitator client, payment headers) and each agent's payment client with the Hedera exact scheme for native HBAR. Settlement through the hosted x402.org testnet facilitator.
- [Foundry](https://getfoundry.sh) (forge): compiles and tests `contracts/Mechanism.sol` (`forge test`). No Solidity libraries are used.

## Deployments

| Contract | Network | Address |
|---|---|---|
| `Mechanism` v7 (referee protocol enforced on-chain: turn order, one-sided/alternating, round limit; on-chain accept; public `spePrice()`; benchmark committed at open and verified after reveal; deal record with grades; `termsHash` committed at open and `finalTerms` stored at settle; the contract NFT is the HTS one below) | Hedera testnet (chain id 296) | [`0xD1F2111E3937C25B9B0418c2fb1817C2202cb202`](https://hashscan.io/testnet/contract/0xD1F2111E3937C25B9B0418c2fb1817C2202cb202) |

Earlier testnet versions: see git history.

**What is on-chain and what is not (referee).** Choosing the protocol runs off-chain on the local server, because it needs both sides' private valuations. The SPE formula itself is on-chain as the public pure function `spePrice()` (same integer math and test vectors as `src/solver.js`). The chosen protocol is stored at `open()` and enforced on every `bid()`/`accept()`, and the referee can only settle the deal that was accepted on-chain. The benchmark (SPE price) is committed as a hash at `open()`, before anyone bids. After the envelopes are revealed, `verifyBenchmark()` recomputes it from the revealed floor and cap and checks it against that commitment.

**Deal terms on-chain.** The terms are canonical JSON (sorted keys, no whitespace, `src/terms.js`). At `open()` the contract stores `termsHash`, the sha256 of the item (name, description, details, sha256 of the photo) and the resolved clauses, before any bid; no prices or private ranges are in it. At settlement the referee builds the full terms (item, clauses with who fixed each, price, the parties' UAIDs, the protocol, the grades and `termsHash`), stores their sha256 in the contract as `finalTerms` inside the `settle()` tx, and publishes exactly that JSON on the HCS log (split into HCS chunks when it is longer than 1 KB). Anyone can hash the HCS message and compare it with `get(id).finalTerms`, then hash its item and clauses and compare with `termsHash`.

**Deal contract NFT (HTS):** collection [`0.0.11725480`](https://hashscan.io/testnet/token/0.0.11725480) "Arena Deal Contract" (ARENA), a native Hedera Token Service NFT, so it shows on HashScan and in Hedera wallets. Every step goes through Hedera Agent Kit tools: the referee created the collection (`create_non_fungible_token_tool`); after a deal settles on the contract, the referee (treasury and supply key) mints one serial (`mint_non_fungible_token_tool`), the seller agent associates the collection from its own account the first time it sells (`associate_token_tool`), and the referee sends the NFT to it (`transfer_non_fungible_token_tool`). HTS metadata is limited to 100 bytes, so each NFT carries a compact line (`ARENA v7 #<deal> <units>u <grades> terms:<HCS transaction id>`) that points to the full terms message on the HCS log. We mint from the server with Agent Kit rather than from the contract through the HTS precompile: the operator key already holds the supply key, and the contract would need its own HBAR and supply key for each mint.

**Agent identities (HCS-14):** every agent and the referee has a `did:hedera` issued from its own account with the Hashgraph Online standards SDK; the DID document is published on its own HCS topic, so the identity is on-chain. The SDK wraps it as a Universal Agent ID (`uaid:did:…;uid=<account>;proto=hcs-10;nativeId=hedera:testnet:<account>`). The page shows the ID on the champ card, the match cards and the details panel, and every decision message on the HCS log carries the agent's UAID (the terms message carries the seller's, the buyer's and the referee's).

| Agent | Account | DID document topic |
|---|---|---|
| Vaulty (tie) | [0.0.11722728](https://hashscan.io/testnet/account/0.0.11722728) | [0.0.11725431](https://hashscan.io/testnet/topic/0.0.11725431) |
| Mochi (nuo) | [0.0.11722729](https://hashscan.io/testnet/account/0.0.11722729) | [0.0.11725513](https://hashscan.io/testnet/topic/0.0.11725513) |
| Puffo (gu) | [0.0.11722730](https://hashscan.io/testnet/account/0.0.11722730) | [0.0.11725516](https://hashscan.io/testnet/topic/0.0.11725516) |
| Echo (gen) | [0.0.11722731](https://hashscan.io/testnet/account/0.0.11722731) | [0.0.11725517](https://hashscan.io/testnet/topic/0.0.11725517) |
| Shade (ye) | [0.0.11722732](https://hashscan.io/testnet/account/0.0.11722732) | [0.0.11725519](https://hashscan.io/testnet/topic/0.0.11725519) |
| Gavelton (referee) | [0.0.11707065](https://hashscan.io/testnet/account/0.0.11707065) | [0.0.11725520](https://hashscan.io/testnet/topic/0.0.11725520) |

Full DIDs and UAIDs are in `src/agent-ids.js`.

**Agent decision log (HCS):** topic [`0.0.11722776`](https://hashscan.io/testnet/topic/0.0.11722776). One message per agent decision (see Audit trail above), plus one full terms message per deal from the referee.

**Sample run (Dec 4, 2026, one buyer, v7):** deal #4, custom loot "Signed guitar" with a photo, three clauses (Shipping included: YES, set by the seller; Returns allowed: NO, set by the buyer; Original box: YES, both agreed). Party A's Puffo ran on the built-in GPT agent; Party B's Vaulty ran on `examples/my-agent.js` as a connected agent. Seller opens · Alternating · 6 rounds; Puffo asked $445 → $430 → $420, Vaulty offered $290 → $320 → $340 and Puffo accepted in round 6. [open](https://hashscan.io/testnet/transaction/0x965e27a954945b5239d0ba9cd0ebcc2ea527522410dc02742287c21e4a17488a) · [benchmark verified](https://hashscan.io/testnet/transaction/0x6bde0a2f5f03701a2a93daf8525d14d3657bbfad6296521a2d1f80baa8c96fa5) · [settlement with the terms hash](https://hashscan.io/testnet/transaction/0xf08533d733aabe8b048e1a48be008f2e7f8a157756fbc239bbf6b2feac44a8a3) · [full terms on HCS](https://hashscan.io/testnet/transaction/0.0.11707065-1796379672-892970909) (sha256 `0x9cbaead4…0c85` = `get(4).finalTerms`) · [contract NFT #15](https://hashscan.io/testnet/token/0.0.11725480/15) (metadata `ARENA v7 #4 34u AC terms:0.0.11707065@1796379672.892970909`). A full run costs about 1–3 testnet HBAR in fees.

Redeploy: copy `.env.example` to `.env`, fill in your testnet account, then run `./scripts/deploy.sh`.

## AI usage

Two different things, not to be confused: **Claude is the coding assistant** we used to build this project (logged in AI_USAGE.md). **The agents inside the game decide with an OpenAI model**, called from the local server; without an OpenAI key the server uses the scripted agents.

See [AI_USAGE.md](AI_USAGE.md).
