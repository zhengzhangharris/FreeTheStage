# 两天开发计划（PLAN）

写于 2026-12-04（东京时间）。标了「待核实」的内容还没有对照官方页面确认。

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
- 但会根据它生成一个**评分器**：谈判结束后，比较实际结果离基准有多远，给每个 agent 打一个等级（比如 A / B / C）。
- 只公布等级，不公布具体数字，这样别人没法从分数反推出你的估值。

这样每个人都能清楚地知道：我的 agent 到底有没有替我谈到一个合理的结果。

## 2. 这两天做什么、不做什么

| 部分 | 两天内的做法 | 以后再做 |
|---|---|---|
| 求解器 | **占位函数**：输入双方估值和委托范围，输出规则（轮数、出价顺序、价格区间）和基准结果。算法之后由 Mark 替换 | 真正的机制设计算法 |
| 保密 | **密封信封（commit-reveal）**：双方先把估值加密后的「指纹」交到链上，谈完再公开原值核对，证明没有中途改口 | TEE（可信硬件），只写进「未来方向」 |
| 公开规则 | 一个智能合约，保存规则和双方的密封信封，部署到 **Hedera 测试网** | 主网 |
| 谈判记录 | agent 每一轮出价写进 Hedera 的公开消息日志，人人可查 | |
| 合同 | 成交后铸造一枚**合同 NFT**，里面是成交条款 | 法律文本模板 |
| agent 名字 | 用 **ENS** 给每个 agent 一个名字（如 `alice-agent.eth`），合同里显示名字而不是一串地址 | |
| 评分器 | 只公布等级（A/B/C），不公布数字 | 更细的评分 |
| Moment 预言机 | **模拟**：一个假的「票务收入」按钮，按下后按合同比例分账 | 接真实的 Moment 平台 |
| Uniswap | 不做，和谈判、合同关系不大 | |

**奖项目标：** Hedera（$15,000，主攻）和 ENS（$5,000）。金额和具体要求「待核实」。

## 3. 时间表（一个功能一个提交）

每个提交做完就 push，并在 `AI_USAGE.md` 记一行。

### 第 1 天：求解器、评分器、链上规则

| # | 提交内容 |
|---|---|
| 1 | `add solver placeholder (rules + benchmark)`：求解器占位函数 |
| 2 | `add judge: grade agents against benchmark`：评分器，只输出等级 |
| 3 | `wire solver and judge into the game flow`：接进现有页面，替换原来的假数据 |
| 4 | `add commit-reveal mechanism contract`：密封信封和规则的智能合约，带测试 |
| 5 | `deploy mechanism contract to Hedera testnet`：部署，把地址写进 README |
| 6 | `connect wallet and submit sealed valuations`：页面连钱包、提交密封信封 |

### 第 2 天：合同 NFT、名字、演示

| # | 提交内容 |
|---|---|
| 7 | `log bidding rounds to Hedera public log`：每轮出价写进公开日志 |
| 8 | `mint contract NFT on deal`：成交后铸造合同 NFT |
| 9 | `add reveal step and publish grades`：公开核对信封，公布等级 |
| 10 | `show ENS names for agents`：显示 agent 的 ENS 名字 |
| 11 | `add mock Moment oracle and revenue split`：模拟收入并按合同分账 |
| 12 | `polish UI, add demo instructions to README`：收尾，README 写清楚怎么运行 |
| 13 | 录 2–4 分钟演示视频（真人讲解），在 ETHGlobal 后台提交 |

如果时间不够，按这个顺序砍：11（Moment 模拟）→ 7（公开日志）→ 10（ENS）。前 6 步加 8、9 是能讲清楚故事的最小版本。

## 4. 还没确认的事（需要 Mark 看一下）

活动页面我这边打不开，下面这些请到 ETHGlobal 的奖项详情页核对：

- [ ] **提交截止的准确时间和时区**。「两天」是按你说的来排的。
- [ ] **Hedera 奖项的具体要求**（待核实）。比如是否要求用它的某个特定服务或 AI agent 工具包。
- [ ] **ENS 奖项的具体要求**（待核实）。ENS 的名字在以太坊上，不在 Hedera 上，所以我们只读取名字来显示；要确认这样算不算符合要求。
- [ ] **Tachi 和 ParticleCS** 是什么、有没有适合我们的奖项（未知）。
- [ ] 每个项目最多能报几个赞助商奖项。

技术上的依据（来自官方文档，奖项要求除外）：

- Hedera 支持以太坊式的智能合约，可以用常见的以太坊工具部署：https://docs.hedera.com/evm/development/json-rpc
- ENS 关于 AI agent 身份的规范（ENSIP-25）：https://ens.domains/blog/post/ensip-25
- ENS 子名字：https://docs.ens.domains/web/subdomains

## 5. 关于赛前原型

`index.html` 的最初版本是赛前做的界面原型（见 README 的说明）。这份计划里的所有内容（求解器、评分器、合约、NFT、ENS、Moment 模拟）都是比赛期间新做的。
