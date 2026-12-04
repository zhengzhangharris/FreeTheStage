# 开发计划（PLAN）

最初写于 2026-12-04（东京时间），同一天按新的奖项目标改过一次。标了「待核实」的内容还没有对照官方页面确认。

## 1. 产品是什么

一个给艺术家和创作者用的 **agent 交易市场**：你把买卖或合作谈判交给自己的 AI agent，它替你去拍卖、讨价还价，而你可以放心，因为规则是公开的、结果是可检查的。

整个流程分五步：

1. **各自告诉求解器（solver）**。A、B 双方把自己的估值（这东西对我值多少）和委托范围（agent 最多能让到哪）告诉求解器。
2. **求解器生成一套公平的规则**。规则写成智能合约放在链上，谁都能看到，谈判只能按这套规则进行。
3. **agent 按规则谈判**，直到成交或流拍。
4. **成交结果变成一份合同 NFT**，存在链上，双方各持有一份凭证。
5. **Moment 负责执行合同**。Moment 相当于一个「预言机」：把线下的票务和真实收入同步到链上。只有通过 Moment 发布的活动，收入才会按合同自动分配。

### 怎么知道 agent 谈得好不好

求解器手里有双方的真实信息，所以它能算出「如果双方都完全理性、信息完全公开，结果应该落在哪个范围」。这个理想结果叫**基准**。

- 基准本身**不公开**（否则等于泄露双方底牌）。
- 但会根据它生成一个**评分器**：谈判结束后，比较实际结果离基准有多远，给每个 agent 打一个等级（A / B / C）。
- 只公布等级，不公布具体数字，这样别人没法从分数反推出你的估值。

## 2. 奖项目标（已改）

**主攻：Hedera「Smartest DeFi Agent」，$7,000。** 官方要求有三条：

1. 做一个 **AI agent，自己做决定，并在 Hedera 测试网上真的执行至少一个 DeFi 动作**。我们的做法：agent 用 OpenAI 的模型决定每一轮出价，买方 agent 把出价的 HBAR **托管**在合约里，成交时合约把钱付给卖方、多的退回，流拍全部退回。这就是真实发生在链上的资金动作。
2. **README 要讲清楚**：怎么安装运行、整体架构、agent 是怎么做决定的。
3. **演示视频不超过 5 分钟**。注意：ETHGlobal 总规则（见 `../HACKATHON_RULES.md`）要求视频 2–4 分钟，所以按 **2–4 分钟**录，两边都满足。

**我们争取的加分项：**

- **多个 agent 互相竞争**：每个对手都是独立的 agent，各有自己的估值和自己的 Hedera 账户。
- **护栏（guardrail）**：委托范围就是「花钱上限」。agent 出价超出范围时，由代码直接拦下（不是靠模型自觉），并且记下来。
- **决策审计记录**：每一次出价的决定（谁、第几轮、出多少、模型给的一句理由、护栏有没有拦）都写进 Hedera 的公共消息服务（HCS），谁都能查。

**为什么不选另外两个 Hedera 奖：**

- 「Most Profitable」比的是赚多少钱，适合做交易机器人；我们做的是谈判和合同，没有「收益率」可比。（具体评法待核实）
- 「Built on Hedera」是泛泛的「用 Hedera 做的项目」，和主攻奖方向重叠，不值得分散精力。（具体要求待核实）

**ENS 只作为加分的「有余力再做」：** ENS 奖要求名字在 Sepolia 上真的能解析、名字在产品里有实际作用（不能只是好看）、还要有能直接打开的在线演示链接。这三条都要额外花时间，所以排在最后。

## 3. 已经做完的

| # | 提交 | 状态 |
|---|---|---|
| 1 | `add solver placeholder (rules + benchmark)` 求解器占位函数 | ✅ |
| 2 | `add judge: grade agents against benchmark` 评分器，只输出等级 | ✅ |
| 3 | `wire solver and judge into the game flow` 接进页面 | ✅ |
| 4 | `add commit-reveal mechanism contract` 密封信封合约 | ✅ |
| 5 | `deploy mechanism contract to Hedera testnet` 部署到测试网 | ✅ |
| 6 | `connect wallet and submit sealed valuations` 页面连钱包、提交密封信封 | ✅ |
| 7 | `log bidding rounds to Hedera public log` 每轮出价写进合约事件 | ✅ |
| 8 | `mint contract NFT on deal` 成交后铸造合同 NFT | ✅ |
| 9 | `add reveal step and publish grades` 公开核对信封，公布等级 | ✅ |
| 11 | `add mock Moment oracle and revenue split` 模拟票务收入并按合同分账 | ✅ |

## 4. 接下来要做的（按顺序，一个功能一个提交）

每个提交做完就 push，并在 `AI_USAGE.md` 记一行。没有服务器、没有钱包时，页面要照样能离线玩。

| # | 提交内容 |
|---|---|
| P | `update plan: target Smartest DeFi Agent`：就是这次对本文件的修改 |
| E | `add env entries for Claude and agent accounts`：`.env` 里加上模型密钥（后来改成 OpenAI，见下面的说明）和各个 agent 账户要用的位置 |
| 1 | `add local agent server with Claude bidding`：一个小的本地服务器。每个 agent 每一轮问一次模型「下一口出多少、为什么」；护栏在代码里检查；没有模型密钥时退回到现有的脚本出价，离线演示不受影响 |
| 2 | `give each agent its own Hedera account`：脚本给每个 agent 建一个测试网账户，从 Mark 的账户各转几个 HBAR，私钥只存在本机 `.env` |
| 3 | `escrow bids and settle on-chain`：合约改成由 agent 自己的账户开局和出价，买方出价时托管 HBAR，成交付款、退差额、铸造合同 NFT、记录等级，流拍全退。金额很小（价格 1 单位 = 0.01 HBAR） |
| 4 | `log agent decisions to HCS`：建一个 HCS 主题，每个决定发一条消息 |
| 5 | `show live agent decisions in the arena`：有服务器时，页面播放真实的 agent 谈判，每个气泡显示出价和 agent 的一句理由；合同页面链接到结算交易、NFT 和 HCS 主题 |
| 6 | `document setup, architecture and agent decision-making`：README 写清楚安装、架构、agent 怎么做决定 |
| 7 | 在测试网完整跑一次谈判，记录交易哈希和花费 |
| 8 | 录 2–4 分钟演示视频（真人讲解），在 ETHGlobal 后台提交 |
| 9 | （有余力再做）ENS 名字 |

如果时间不够，按这个顺序砍：9（ENS）→ 5 里的动画细节 → 4（HCS）。1、2、3、6 是满足奖项要求的最小版本。

### 关于 agent 用的模型（12-04 改）

Mark 手上有的是 OpenAI 的密钥，所以 agent 做决定用的是 **OpenAI 的模型**（默认 `gpt-6-luna`，在 `.env` 的 `OPENAI_MODEL` 里可以换）。Claude 作为备选保留：只填 `ANTHROPIC_API_KEY` 也能跑。两个都不填时，用脚本出价，离线演示照常。

注意区分两件事：**写代码的助手是 Claude**（记录在 `AI_USAGE.md`），**比赛里替人谈判的 agent 用的是 OpenAI 的模型**。

## 5. 还没确认的事（需要 Mark 看一下）

- [ ] **提交截止的准确时间和时区**。按以往规则推算是 12 月 11 日凌晨 02:00（东京时间），待核实。
- [ ] 「Most Profitable」和「Built on Hedera」两个奖的具体评法（待核实，只影响「为什么不选」的说明）。
- [ ] **赛前原型的影响**：ETHGlobal 总规则写着，赛前做的项目专属代码会让作品失去赞助商奖资格（见 `../HACKATHON_RULES.md` 第 3 节）。`index.html` 的最初版本是赛前原型，README 里已经如实说明。主攻的是赞助商奖，所以请 Mark 尽快确认这条对我们的影响（例如问主办方，或者考虑把界面在比赛期间重写）。

技术上的依据（来自官方文档）：

- Hedera 支持以太坊式的智能合约，可以用常见的以太坊工具部署：https://docs.hedera.com/evm/development/json-rpc
- ENS 关于 AI agent 身份的规范（ENSIP-25）：https://ens.domains/blog/post/ensip-25
- ENS 子名字：https://docs.ens.domains/web/subdomains

## 6. 关于赛前原型

`index.html` 的最初版本是赛前做的界面原型（见 README 的说明）。这份计划里的所有内容（求解器、评分器、合约、NFT、agent 服务器、HCS 记录、Moment 模拟）都是比赛期间新做的。
