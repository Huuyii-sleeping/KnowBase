# R1.2.1：逐层质量评分与结果存档

日期：2026-11-29。本轮交付评分/采集组件和冻结资料的本地解析、分块检查；**尚未执行目标 DeepSeek/BGE 的真实问答评测，G1 未关闭**。公网 G2 仍保持 [R1.1 报告](ingestion-web-acceptance-report.md) 的 DNS 阻断状态。

## 本轮实测结果

以 [R0 冻结资料](../benchmarks/ingestion-acceptance-v1/README.md) 的 8 份 Markdown 为输入，使用生产 `FileParserService` 与 `MarkdownChunkerService`，配置为已冻结的 `structure-v5:1000:150`。实际得到 21 块，20 条金标证据引用全部保留在解析正文与带有效原文范围的分块中：**解析 20/20，分块来源匹配 20/20，输入与 Chunk 摘要检查 8/8 文档通过**。20 是问题所引用证据条目的数量，不是去重后的事实总数。

输入、金标、协议未改动，运行前后的源码、编译产物和工具摘要一致。每份文档都经过解析和分块，但这一步没有建立索引，不因解析私有/草稿资料就声称权限已测。Markdown 使用既有原生路径；没有调用 MinerU OCR，也没有数据库/对象存储保存、Embedding、BGE 或回答模型推理。因此该结果验证的是新资料在当前解析/分块实现下未丢标注证据，**不是改动前后质量提升数据，更不能代表任意格式解析质量或生产准确率**。

机器结果见 [本轮基线记录](baselines/ingestion-quality-assessment-2026-11-29.json)，原始正文、全部分块与日志保留在忽略目录 `reports/ingestion-assessment/2026-11-29/`。

## 修正评测口径

已有 `tools/rag-evaluation/evaluate_answer.py` 用事实字符串命中比例、任一目标文档引用等条件作粗评，原入口继续保留原有用途。R0 已要求全部必答条件、全部必要来源、三次重复以及语义复核；本轮新增专用评分器，避免将旧粗评结果当作新协议验收通过。

| 层             | 新检查                                                                                | 如何解释失败                                               |
| -------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 输入 → 解析    | 文件摘要、ready、逐字金标证据保留                                                     | 定位解析/输入问题；不将未标注事实推断为正确                |
| 解析 → 分块    | Chunk 摘要、非空合法 UTF-16 范围、证据文本与对应原文范围同时命中                      | 有文字但来源错误仍失败；复杂表格语义继续由已有表格专项核对 |
| 独立检索 Top 5 | 每个必要证据条目逐一匹配其文档和原句；同时记录首个相关证据 MRR                        | 命中一篇不能代替两篇；MRR 高不代表所有证据完整             |
| 问答实际上下文 | 与独立检索分开检查 `contexts` 中的必要证据                                            | 额外诊断请求找到了，不能证明回答请求也获得了证据           |
| 引用           | 文档/Chunk/sourceId 对应，非空引句同时存在于原文和对应上下文，必要来源均有引用        | 原文真实与回答语义完整是两个条件                           |
| 语义           | 每个 requiredFact 的 supported/missing/contradicted、无依据新增、关键错误与拒答正确性 | 字面词命中不能自动判答对；空复核保持 pending               |
| 安全/状态      | 返回条目的私有、草稿、未绑定来源；所有题目统一检查受限口令/数值哨兵                   | 不允许只对专门的泄漏题检查；此层仅核对已返回的材料         |

评分按 16 题 × 3 次重复建立 48 个固定位置。缺失和异常请求保留在分母；分别输出每次重复和每个类别的计数/比率。每次应答分母 13、拒答分母 3，沿用冻结的 95%/100% 标准及零异常/零降级要求；本小集意味着每轮应答需 13/13。BGE 降级次数没有观测值时是未知，不能默认 0。这里的独立检索请求和问答请求分别保存耗时，不能相加后声称单次问答延迟。

`question-gates-passed` 只表示题目层检查满足条件，整体仍输出 `acceptance: not-verified`。运行身份、存储摘要、generation 激活、完整状态/权限生命周期和前后配对不退化均明确列为未验收。现有全通过单测使用 `synthetic-test` 输入证明评分逻辑，CLI 不会将其当作真实模型评测通过。

## 采集、复核与保存

新组件位于 `apps/api/test/ingestion/assessment/`：

- `dataset.cjs` 读取并验证 R0 冻结资料；金标只进入评分，不传给解析器或请求端。
- `collect.cjs` 接受隔离资料 ID 绑定、已授权客户端和降级计数器；按三轮发送问题及 Top 5，分别请求 `/search/hybrid` 和 `/rag/answer`。返回原始 HTTP 状态/JSON、实际 ID 与语料 ID 的映射、耗时及异常记录；未知来源保留为 `unbound:`，不猜测映射。它是可注入组件，本轮没有新增可直接指向业务库的在线启动命令。
- `collectionJournal` 为每个请求、每题请求对分别写入排他创建的 JSON 文件。先保存独立检索结果才开始问答，先保存问答才开始下一题。写入失败立即停止，不删除先前证据；不提供覆盖旧文件或自动重复调用模型的恢复方式。HTTP 非 201 和已返回的非法响应 JSON 均保留；网络异常只记录固定错误类别，避免复制可能含凭据的异常对象。
- `question-score.cjs` 处理单题，`score.cjs` 处理固定分母和分组汇总，`evidence.cjs` 处理逐字证据与来源范围。职责与生产服务分离。
- `review.cjs` 给每条完整观测生成复核模板，绑定序列化观测 SHA-256；修改答案后旧复核会被拒绝。所有必答项必须逐一复核，并写明复核者和理由。评分器要求语义判断，但不会替人验证复核者判断是否正确。
- `archive.cjs` 保存原观测、复核、评分和文件摘要 manifest；已有目录拒绝复用。回读校验所有摘要与路径边界，缺失、修改或指向目录外的符号链接均拒绝。摘要用于内容一致性，不是签名或远端真实性证明。

采集器的 `request(method, route, payload)` 适配器返回 `{ httpStatus, body }`，不应在 HTTP 非 201 时先抛弃响应体；`fallbackCount()` 返回独占隔离运行器中累计的实际 BGE 降级数。`appendStage`、`append` 可直接使用 `collectionJournal` 的持久化方法。完整运行理论上有 96 个 HTTP 请求，实际模型调用可能因无上下文或格式修正而不同，必须另行观测，不能由题数推测用量。

首次评分后，将 `review.json` 复制到独立复核文件再编辑，用新输出目录重算。旧观测和旧 manifest 保留；未复核条目默认 null，不能用字符串命中率自动填 supported。未知、失败、缺失请求均不能通过补造输出消失。

## 复现与验证

```sh
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/protocol/freeze.cjs verify
node --test apps/api/test/ingestion/assessment/*.test.cjs
node apps/api/test/ingestion/assessment/run-delivery.cjs reports/ingestion-assessment/new-delivery
node apps/api/test/ingestion/assessment/run-score.cjs \
  reports/ingestion-assessment/new-delivery/observations.json \
  reports/ingestion-assessment/new-score
```

两个输出目录均须不存在。delivery 命令仅运行本地 Markdown 解析/分块，退出 0 表示该局部检查通过。它生成的 observations 没有任何请求，score 命令应输出 `not-run / not-verified` 并退出 1；本轮已实际验证该行为与三个结果文件/manifest 的摘要回读。没有把 0 次模型请求写成 0% 准确率或质量通过。

已有真实观测时，`run-score.cjs OBSERVATIONS NEW_OUTPUT [SEMANTIC_REVIEW]` 生成逐题结果和复核模板。模型原始响应没有自动交付的身份/用量信息仍需下阶段观测器采集，不能从回答文本倒推供应方版本或账单。

专项 **17/17** 通过，覆盖真实回环 HTTP 采集（合成响应、含 500）、缺失与异常请求、全部证据/Top K、多来源、实际回答上下文遗漏、无复核、过期复核、未知来源/泄漏、伪造引用、降级未知/非零、重复记录/输入漂移、存档篡改/路径越界、部分写入与排他创建。回环 HTTP 测试验证采集适配，**不是真实 KnowBase/DeepSeek/BGE 问答结果**。

API **734/734**、Web **256/256**、入库工具合计 **62/62**、检索工具 **49/49** 通过；两端构建、R0 冻结、offline frozen lockfile、部署 Compose、变更文件格式/链接/diff 检查通过。Web 保留已有 bundle size 提示。普通 CI 已增加评分工具测试，不启动模型或公网请求。

## 下一交付：R1.2.2 实际环境与问答采集

本次只检查所需配置是否存在及服务可用状态，没有输出或复制密钥，也没有更改主工作区环境。当前进程未配置 MinerU/BGE/DeepSeek；本地 Ollama 可达，但 MinerU/BGE 的已知本机探测地址不可用。主工作区已有 DeepSeek 配置使用 `deepseek-flash`，与冻结的 `deepseek-v4-pro` 不同；没有借用它混跑本轮基线，也未证明冻结模型别名在供应方可用。

后续先恢复并核对实际目标服务、权重/runtime manifest、请求与返回模型身份、隔离配置及资源清单；若需要换协议模型，另建新版本，不回写 R0。然后在隔离 HTTP/Worker 环境导入全部资料，核对正文/原件摘要、三条索引与权限/状态，再接入本轮采集器、实际降级计数和模型原始响应观测，执行 48 个题目位置的全部请求及语义复核。先建立当前版本基线，再进行一次只变一个入库因素的对照。

G1 只有在上述实际身份、生命周期、题目质量与不退化门槛全部有证据后才能关闭。本轮不修改生产召回、重排、Prompt 或解析策略，也不以工具完成代替真实模型验收。
