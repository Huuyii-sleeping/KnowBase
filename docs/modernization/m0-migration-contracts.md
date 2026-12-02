# M0：架构决策与迁移契约

2026-12-02。决策状态：设计已确定，M1 尚未启动。源码基线为 `60c0803c11019b1dd7f0d26c02907b7079093def`；M0 不改业务代码、依赖、数据库、运行配置或已有模型。

## 1. 保留与替换

| 现有模块/职责                                                  | 目标与迁移阶段                                      | 必须保留的边界                                                                 | 旧实现退出条件                                                             |
| -------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `pipeline/vector-index` 同时处理 ES 文档、分块关键词、分块向量 | M1 在旁路增加 Milvus reader/writer；M2 仅切语义后端 | ES 全文、关键词分块、原正文和当前混合候选预算                                  | ES 向量只在可恢复/可回退且所有发布版本迁完后退役；全文及其分块不能一起删除 |
| `RagPipelineService` 生成向量并发布 rag head                   | 由小型应用服务协调 ES 关键词产物与 Milvus 向量产物  | `capture → stage → 可查询校验 → activate`；文档行锁、runId、版本及删除墓碑     | 双库完成条件、失败补偿、恢复验证后才移除旧向量写入                         |
| `RagQueryService` 候选复查                                     | 共用规范化候选契约，适配不同向量库                  | 最新发布状态、用户权限、版本，来源身份和候选裁剪                               | 不退役；新工具不得绕过                                                     |
| `hybrid-candidates` 与 BGE                                     | M1–M3 原样保留；M4 做接口适配                       | keyword/semantic 分数分开；2:1 正文保护、规则锚点、忙碌回退和原文保持          | 没有新效果试验时不替换                                                     |
| ChatModel / model-transport                                    | M3 聊天接 LiteLLM；M4 复用 LangChain JS 接口        | Flash 测试限制、关闭思考、4096 输出预算、超时、取消、唯一恢复额度、结构化 JSON | 网关默认路径接线与故障对照通过后，直连只留明确迁移回退                     |
| parser / evidence / content                                    | 持续使用 MinerU 与格式专用解析器                    | OCR/原生值/视觉描述分开；候选核对、人工采用、来源摘要和删除清理                | M4 不重新引入通用 Loader 替代既有证据链                                    |
| delivery / message-queue                                       | 不替换，继续承载持久任务                            | 发布与 Outbox 同事务、至少一次投递、幂等/租约/fencing                          | 不因 LangGraph 安装而退役                                                  |
| answer / authorization                                         | M6 LangGraph 编排原用例                             | 生成前/中监测、发送前共享行锁、原引用契约；故障不伪装为无答案                  | 状态规则不交给 LLM 自主决定                                                |
| Neo4j / Wiki                                                   | M8 强化、M9 新领域                                  | 所有贡献来源和派生结论的当前权限；跨用户不得复用未重新授权的状态               | 图谱增强不得改变普通问答的来源边界                                         |

## 2. 当前身份链与兼容差异

当前 PG 文档绑定 `id/version/contentId/status/permissions`；`kh_index_head` 绑定 pipeline、generation、version、deleted。ES chunk 的物理 ID 是 `documentId:vN:cK:generation`，字段含 document_id/document_version/generation_id/chunk_index/content/retrieval_text/embedding/ingestion。`ingestion` 保存结构策略、正文 hash、标题路径、范围和 Embedding 指纹，不是可直接筛选的 ES 字段。

注意：基线的 ES chunk 没有独立 contentId 字段，`RagQueryService` 在发布版本复查后可从文档元数据构造来源快照。不能在回填时只按 documentId 取“最新正文”冒充旧版本来源。chunk reader 当前返回的 `id` 可能已经包含 generation；M1 必须保存明确 `physicalId` 和 `logicalChunkId` 映射，不能再次拼接或靠分隔符猜身份。

本机另一工作分支已有来源定位实现，未纳入本基线。M1 开始前检查它是否合入；如果 API/来源契约有变化，做增量基线，不覆盖 M0 历史。当前缺少的 `sourceReference` 在混合合并中的保留能力也不能被本文件写成已验证；在相应接入提交补回归。

### 目标内部候选（设计契约，尚无生产实现）

| 字段                                     | 规则                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| documentId / documentVersion / contentId | 文档/已采用正文快照；必须同时核对发布状态与访问权限                                                    |
| logicalChunkId / physicalId / chunkIndex | 业务分块身份与库主键分开；跨库配对用显式映射，generation 内下标不作永久引用                            |
| generation / pipeline                    | 明确为 rag 的完整构建批次；未激活/墓碑批次不得消费                                                     |
| embeddingSpaceId                         | 绑定提供方、端点身份、模型修订、维度、前缀和预处理；端点若变指纹须显式迁移，不能因为数值维度相同就混查 |
| contentHash / ranges / headingPath       | 指向原正文的内容摘要和结构；不把包含标题的 retrieval_text 当原文位置                                   |
| rawScore / score / route / backend       | 保留 Milvus 原始 COSINE；提供 ES 兼容分数，禁止与其他路径的原分数混用                                  |
| schemaVersion / correlation              | 标明契约版本；诊断用 requestId/runId，不能把全部正文写进日志                                           |

Milvus 首版：固定 768 维 FLOAT_VECTOR、COSINE、VARCHAR 主键，主键由明确来源元组摘要生成并保留原身份字段，autoId=false、禁用未定义动态字段；collection 对应单一向量空间。M1 默认使用 FLAT 作为小语料精确对照，不先调 HNSW；切索引算法须单独记录效果和成本。

ES indexed cosine `_score` 按其查询方式核对为 `(1 + cosine) / 2`；Milvus raw COSINE 不应直接替换它。M1 用已知向量（同向、正交、反向）、真实 ES 和 Milvus 验证分数/排序，确认映射后才进入现有融合。并列名次按固定 identity 配对报告，不能把合法同分换序当成证据正确性失败。

每条写入前验证维度、有限值、非零范数、正文 hash 和版本指纹；ES 取回向量时确认 FLOAT 精度与 `_source` 实际配置。Mongo 向量缓存有 30 天 TTL，不能作为永远存在的备份。缓存或 ES 向量不可用时明确停止该项或按固定模型重算并报告，不能换模型补齐。

## 3. M1 影子生命周期

1. 用受授权的测试账号清点当前已发布版本及有效 rag head，锁定 manifest 的 contentId、generation 和空间。
2. 分页导出相同 generation 的 ES 行及向量；导出过程中版本/head 变化则该文档标记 stale，不能混装成新快照。
3. Milvus 使用独立 collection 和影子进度清单，按确定性主键幂等 upsert；记录成功、失败、跳过及摘要。影子失败不改变正式 head。
4. count 只作辅助，逐身份/内容摘要核对；写返回成功不等于可查。加载 collection 并使用显式 Strong read 对照完整行集，再记录 ready。
5. 同一查询向量、同一授权文档版本范围、同一候选预算比较 ES/Milvus；先过滤活动 generation/空间，再在应用层复查权限/版本和 head。大范围过滤分页或分批需全局合并预算，不静默截断。
6. 对比所有阶段的金标证据和丢失/新增项。业务仍走 ES；影子请求只来自受控实验，不每个用户请求都自动翻倍。
7. 删除和更新故障用原私有 IPC/真实 Worker 测试，残留行不得进入重排、模型或响应；后台物理删除与访问不可见分别验收。

Milvus Bounded 默认可能有陈旧窗口，不能靠默认最终一致满足“写完才能激活”。Strong 是 M1 固定起点，后续如需调整一致性需重新评测。SDK 状态码必须显式检查，不把 Promise resolve 当作业务成功；截止时间、错误、重复 ID 与部分批次失败均要覆盖。

### M1 交付拆分（本轮不执行）

- M1.1：固定镜像/SDK，小隔离环境验证健康、Schema、写读、分数、删除、错误和关闭；不接正式消费者。
- M1.2：影子 manifest、ES 向量回填和失败恢复；测试旧 generation 不会改变 PG head。
- M1.3：同一查询向量的跨库候选/证据对照及权限交错；交付采用条件与真实差异。

## 4. 追踪字段

已有问答 requestId、阶段 spans、modelCalls、retries 和 token 使用继续使用；入库继续用 task/runId、outboxId 和 generation。M0 不新增无用途日志字段，只冻结未来接线契约：

- M1 每次配对记录 comparisonRunId、queryId、backend、spaceId、版本清单 hash、generation、候选身份/排名/原始和兼容分数、拒绝计数、耗时与错误分类。
- 公开 API 不新增未经授权候选、过滤原因详情或私人文档名；原始调试正文只在受控忽略目录保存。
- M3 每次实际供应方发送计数，禁止应用重试 × 网关重试叠加；缓存 token 不从 total 扣除，未知用量阻止后续评测。
- M6 Graph 步骤是输入、工具、来源身份、决策标签与预算，非隐藏思维记录。检查点恢复重新授权，重试不能重新获得预算。

## 5. 分阶段回退与隔离

| 阶段  | 默认路径                                            | 失败/回退动作                                                         | 必须验证                                                       |
| ----- | --------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------- |
| M1    | ES 正式、Milvus 影子                                | 关闭影子运行器，删除本次拥有的 collection/任务，不改正式 head         | 未完成影子不影响问答，清理可重试                               |
| M2    | 切换前验证两库完成条件；切后 Milvus 语义、ES 关键词 | 只允许回退到空间和有效 generation 完整的 ES；否则停止切换、补齐再恢复 | 更新/删除交错、进程退出、缓存缺失、回退读到当前事实            |
| M3    | 通过后 LiteLLM 成为默认                             | 固定供应方和模型的直连适配器，禁用自动付费升级                        | cancel/timeout/usage/thinking/错误码保持；直连不是无限自动重试 |
| M4/M6 | 先等价链路再加策略                                  | 恢复上次固定流程版本，不恢复旧权限检查点                              | 引用准入、预算与时限不变化                                     |
| M5/M7 | 父块/图像分开验收                                   | 关闭新增补充，继续已授权原文/OCR/原图入口                             | 来源变化后派生证据不继续消费                                   |
| M8/M9 | 图谱/主题页依赖来源版本                             | 回退混合检索，Wiki stale 不读；任务幂等恢复                           | 所有贡献来源授权，旧摘要不能转公开                             |

M1 独立 Compose project、随机宿主端口、命名卷和测试凭据；Milvus 元数据/对象依赖按官方 release Compose 固定，不能复用业务 PostgreSQL 或 RustFS 路径。端口仅回环，Attu 只连接该隔离 Milvus。固定镜像 digest 并检查 arm64；M0 只查 manifest，不拉取、安装或启动。

Milvus 3.0.7 release 附件使用 `.yaml`，仓库同 tag 下的 Compose 文件还写 3.0.6，本轮已核对到差异；M1 采用 release 附件校验 SHA，不照抄 stale 路径。官方 Compose 内固定 container_name、宿主目录及默认凭据必须在测试 overlay 去掉/覆盖。最终停止消费者、排空、备份恢复在 M2/M10 验证，不把删除测试卷等同业务恢复。
