# AI usage

AI tools used: **Claude (Claude Code / Claude projects)**.

| Commit / feature | How AI was used | Human role |
|---|---|---|
| _e.g. bidding round logic_ | _generated first draft from our spec_ | _wrote spec, reviewed, fixed X_ |
| index.html prior prototype (pre-hackathon) | Claude generated the 3D phone UI from Mark's design requests | Mark: concept, design direction, review |
| Responsive desktop layout and mouse support | Claude drafted the CSS media query, hover styles and Enter/Esc keys from the spec | Mark: spec, review |
| PLAN.md two-day plan | Claude wrote the plan from Mark's concept and agreed direction | Mark: product concept, direction, approval |
| Solver placeholder (src/solver.js) + node tests | Claude drafted code from spec | Mark: spec, review; real solver to replace it |
| Judge (src/judge.js): A/B/C grades only + tests | Claude drafted code from spec | Mark: spec, review |
| Solver + judge wired into index.html (rules card, grades on contract) | Claude drafted code from spec | Mark: spec, review |
| Commit-reveal Mechanism.sol + Foundry tests | Claude drafted code from spec | Mark: spec, review |
| .env.example template for Hedera testnet | Claude drafted from spec | Mark: spec, fills in .env locally |
| Hedera testnet deploy (scripts/deploy.sh, README Deployments) | Claude ran the deploy and wrote the script from spec | Mark: testnet account, spec, review |
| Wallet connect + sealed valuation on Hedera (src/chain.js, index.html) | Claude drafted code from spec and tested it on testnet | Mark: spec, testnet account, review |
| commitFor + one-tx open() in Mechanism.sol, tests | Claude drafted code from spec | Mark: spec, review |
| Bid event log in the single settle tx, tests | Claude drafted code from spec | Mark: spec, review |
| Minimal ERC-721 contract NFT minted in settle on deal, on-chain tokenURI, tests | Claude drafted code from spec | Mark: spec, review |
| Redeploy Mechanism v2 to Hedera testnet, README + chain.js address | Claude ran the deploy | Mark: testnet account, review |
| Page on-chain flow: one-tx open, one-tx settle (bids, grades, NFT), reveal button | Claude drafted code from spec and tested it on testnet | Mark: spec, testnet account, review |
| Mock Moment box office: reportRevenue event (v3 redeploy) + page step | Claude drafted code from spec and tested it on testnet | Mark: spec, testnet account, review |
| PLAN.md revised for Smartest DeFi Agent | Claude rewrote the plan from Mark's approved direction | Mark: direction, prize reading, approval |
| .env.example: Claude key, agent account and HCS topic entries | Claude drafted from spec | Mark: spec, fills ANTHROPIC_API_KEY |
| Local agent server (server.js, src/agents.js): Claude decides offers, code-enforced guardrail, scripted fallback, stubbed-model tests | Claude drafted code from spec | Mark: spec, review, Claude API key |
| scripts/create-agents.js: one funded ECDSA testnet account per agent, keys only in .env | Claude drafted and ran the script | Mark: spec, operator account |
| Mechanism v4: agent-signed open/join/bid, HBAR escrow, payout + refunds, NFT, grades; forge tests; testnet deploy | Claude drafted code from spec and tested it on testnet | Mark: spec, testnet account, review |
| HCS decision log: topic script, src/hcs.js, server submits one message per decision | Claude drafted code from spec and tested it on testnet | Mark: spec, operator account |
| Agents decide with OpenAI (Responses API, strict JSON schema); Claude optional; scripted fallback | Claude drafted code and tests from spec | Mark: spec, OpenAI key |
| Live arena: page plays GPT agent decisions from the local server (reasons, guardrail clamps), agents sign open/bids/settle/reveals on Hedera from their own accounts, contract screen links every tx and the HCS log; MetaMask path removed | Claude drafted code from spec and ran it end to end on testnet | Mark: spec, OpenAI key, testnet account |
| README: setup steps, architecture diagram, how agents decide (prompt inputs, code guardrails, judge vs benchmark, HCS audit), sample testnet run | Claude drafted the docs from the code and the testnet run | Mark: spec, review |
| Champ agent decides accept/counter/pass with the model; code blocks accepts outside the owner's range and records them as clamps; safe-rule fallback; ACCEPTED · reason in page, log and HCS; tests; testnet run | Claude drafted code, tests and docs from spec and ran it on testnet | Mark: spec |
| DUEL mode: Party A and Party B each enter a private brief (hand-over screen), two GPT agents negotiate live with per-side guardrails, either side may accept; contract reveals both envelopes; tests and testnet run | Claude drafted code, tests and docs from spec and ran it on testnet | Mark: spec |
| Referee solver (placeholder): objectives (seller / fair), 16 candidate protocols, backward-induction SPE per protocol in integer math, protocol choice, shared test vectors | Claude drafted code and tests from spec | Mark: spec, real solver to come |
| Mechanism v5: protocol stored at open and enforced per bid/accept, on-chain accept, public spePrice() cross-tested with the solver, benchmark commit + verifyBenchmark after reveal; forge tests; testnet deploy | Claude drafted the contract and tests from spec and deployed to testnet | Mark: spec, testnet account |
| Referee goal tiles (max seller revenue / fairest), referee announcement card, agents (GPT and offline scripted, one shared engine) follow the chosen protocol; server moves to v5 with on-chain accept, reveals and benchmark verification | Claude drafted code and tests from spec and ran it on testnet | Mark: spec |
| Referee VERDICT screen before signing: deal-zone bar with every protocol's SPE price, chosen protocol's fair price, the realised deal, gap and surpluses, grades, on-chain benchmark verification link; SIGN THE CONTRACT then settles | Claude drafted code from spec | Mark: spec |
| Referee details panel (rules card + verdict): goal and why the protocol won, inputs and SPE prices only after reveal, all 16 candidates, plain-language SPE explanation, on-chain links | Claude drafted code from spec | Mark: spec |
| HTS contract NFT: scripts/create-nft.js (collection + agent associations), src/hts.js mints after settle and sends to the seller agent, page links the serial on HashScan | Claude read the HTS docs, wrote and ran it on testnet | Mark: spec (Hedera bonus) |
| Hedera Agent Kit v4 as the execution layer: src/kit.js (HederaAgentAPI per signer, AUTONOMOUS), decision log via submit_topic_message_tool signed by each agent's own account; package.json also adds standards-sdk and the Hiero DID registrar for the HCS-14 commit | Claude read the Agent Kit docs and hedera-skills, wired and tested it on testnet | Mark: asked for Hedera's official tooling |
| Contract NFT through Hedera Agent Kit: collection 0.0.11725480 created with create_non_fungible_token_tool; after settle the referee mints and transfers, the seller agent associates from its own account | Claude wired and tested it on testnet | Mark: asked for Agent Kit as the execution layer |
| HCS-14 identities with @hashgraphonline/standards-sdk (createDidWithUaid, did:hedera via the Hiero DID registrar) for 5 agents + referee; UAIDs shown on champ/match cards and the details panel and carried in every HCS log message | Claude read the standards-sdk source, ran the registration on testnet and wired the page | Mark: asked for HCS-14 via standards-sdk |
| Mechanism v6: removed the hand-written ERC-721 (each deal gets only the native HTS NFT), forge tests updated, redeployed to testnet; README lists only the current contract | Claude removed, tested and deployed | Mark: asked to delete legacy code |
| Removed unused exports and helpers, dropped @hashgraph/sdk (setup scripts now use Agent Kit create_topic_tool and @hiero-ledger/sdk), fixed a stale comment | Claude checked each removal with grep and tests | Mark: asked to delete legacy code |
| README and PLAN brought in line with the current design (v6, Agent Kit, HTS NFT, HCS-14, accept/reject protocol, audit fields), stale items removed, new sample GPT run on v6 | Claude audited and rewrote | Mark: asked to keep only the latest logic and results |
| Removed the Claude fallback provider (@anthropic-ai/sdk, claudeModel, ANTHROPIC_API_KEY); without an OpenAI key the server uses the scripted agents | Claude removed and tested | Mark: decided to drop the Claude fallback |
| Custom loot: name, description, details and a photo (shrunk in the browser, stored by the server under uploads/, shown in the arena, rules card and contract; agents see the item in their prompts) | Claude implemented and tested offline and via the server with an uploaded photo at both sizes | Mark: asked for custom loot with an image; decided the limits (512 px, 300 KB) |
| Negotiable clauses: editable labels (up to 6), YES/NO/DON'T CARE per party, resolved by the referee before price (conflict = no deal); DUEL picks hidden until resolution, ARENA rivals pick at random and clashing agents leave; clauses in agent prompts, verdict, contract and details | Claude implemented, wrote the resolution-table tests, tested DUEL (with a clash and an edit) and ARENA offline and on testnet at both sizes | Mark: designed the clause rules (hard constraints before price, default on don't care/don't care, conflict announcement) |
| Deal terms on-chain: contract v7 stores termsHash (item + clauses) at open and finalTerms at settle; the referee publishes the full canonical terms JSON on HCS (chunked) and the HTS NFT points to it; redeployed v7 | Claude implemented, added forge and node tests, deployed v7 and verified on testnet that sha256(HCS message) equals finalTerms and termsHash | Mark: asked for the full terms on-chain and the v7 redeploy |
| Connect your own agent: endpoint URL + name + UAID per party; the server POSTs the same JSON context the built-in agents use, 8 s timeout or invalid reply falls back to the built-in agent for that move, guardrails unchanged; docs/agent-protocol.md and examples/my-agent.js | Claude implemented, wrote tests (context, timeout and invalid-reply fallback, guardrail on an out-of-range own agent) and ran DUELs with my-agent.js and with an unreachable endpoint | Mark: asked for bring-your-own-agent with fallback to the built-in agent |
| README sample run replaced with the v7 testnet DUEL (custom loot, three clauses, Party B on examples/my-agent.js) | Claude ran it on testnet and verified the terms hashes against the contract | Mark: asked for one real run with these features |
| Clause attribution: when the user cares and every agent that stays picked the same, the clause reads 'both sides agreed' | Claude found it in the two-browser test, fixed and added a test | - |

Specs and prompts that directed the AI are kept in `docs/`.
