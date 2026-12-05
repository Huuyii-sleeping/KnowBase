# M2：Milvus 正式向量后端

M2 保留 TS/NestJS、RabbitMQ + Outbox、现有切片、Embedding、BGE 和回答模型。语义查询接入 Milvus，ES 继续负责全文、分块关键词、原文与来源范围，同时保留同 generation 向量作为迁移期回退材料。

## 正式链路

```mermaid
flowchart LR
  Q[RabbitMQ / Outbox] --> W[现有 RAG Worker]
  W --> E[ES：关键词、原文、回退向量]
  E --> ER[完整 ES 回读校验]
  ER --> M[Milvus：当前库与在建库]
  M --> MR[Strong 回读与摘要校验]
  MR --> P[持久化双库完成凭证]
  P --> H[PG 事务：来源未变、目标库凭证齐全才激活 head]
  H --> R[语义查询：Milvus]
  R --> B[同物理 ID 从 ES 回取原文]
  B --> A[最新 generation 与权限复查]
```

`RagGenerationWriter` 负责双库 staging，`VectorGenerationProofStore` 保存身份、空间、数量和 Float32 摘要。激活事务在文档行锁内持有路由共享锁，检查当前 collection 和在建 collection 的凭证；只写好其中一个库不会激活。切换与建库持有路由排他锁，不会与激活交错产生缺少向量的新 head。

`RagIndexGateway` 是正式 RAG 接口，语义查询走 PG 路由指定的物理 collection，分批查询完整授权范围后全局取 TopK；正文始终按相同物理块 ID 从 ES 回取并核验。关键词仍调用 ES。Milvus 失败明确报错，不静默切到未经核验的 ES，不假装成无答案。现有问答的生成前、中、返回前权限保护继续有效。

`kh_vector_route` 是权威路由。Milvus alias `kb_rag_vectors` 同步指向已校验 collection，便于 Attu 管理；业务用路由的物理名读取，避免 PG 和 Milvus alias 跨系统更新无法原子提交的问题。alias 成功但 PG 提交失败时，业务仍读原 PG 路由，重试可修正 alias，不影响来源身份。

## 部署与迁移步骤

代码和 `deploy/milvus.env.example` 默认 `RAG_VECTOR_BACKEND=milvus`，代表使用受管理的路由；不是启动后擅自迁移已有数据。旧部署必须先完成数据库迁移与下面的切换步骤。缺少路由返回 `VECTOR_MIGRATION_REQUIRED`，不会查一个空库并伪装成功。

1. 安装 `deploy/postgres/migrations/012_vector_backend.sql`。新部署已纳入 `init/012_vector_backend.sql`。启动默认 Compose 中的 Milvus、etcd、专用 MinIO；Attu 在 `inspect` profile，仅回环端口。业务 RustFS 不变。
2. 将 `deploy/milvus.env.example` 的配置加入现有 API 本地环境文件；核实实际 Embedding 模型不可变修订，写入既有 `EMBEDDING_MODEL_REVISION`；端点、模型、前缀和维度与旧向量保持一致。不能随便填一个修订值规避指纹检查。不一致时先重建旧链路，禁止跨空间复制。
3. 停止旧版本 API/Worker 消费者、排空在途任务，备份 PG 与 ES 的完整当前来源，记录 generation、权限、正文和空间指纹。旧 Worker 不认识双库屏障，**不能与新 Worker 混跑**。
4. 用新版本 API，管理员调用 `POST /vector-backend/prepare`。生成独立 `kb_vector_<uuid>` collection 记录；第一次路由暂为 ES，新 Worker 从此双写并验证。
5. 管理员创建升级计划：`POST /index-upgrades`，传 `{ "vectorCollection": "上一步的name", "documentIds": ["小批量文档ID"] }`，查看预览后 `POST /index-upgrades/:id/start`。成功后按相同方式建立全量计划（省略 documentIds）。复用原升级任务、Outbox、RabbitMQ、receipt、dispatch fencing 和有界重试；向量迁移只生成 rag 任务，不读取 Mongo 正文、不重新解析、Embedding 或图谱建模。
6. 检查升级状态，调用 `POST /vector-backend/switch`，传 `{ "collection": "目标name", "backend": "milvus" }`。切换会逐一回读当前所有有效 generation 的 ES/Milvus 行数和摘要；漏迁、来源变化、损坏或空间不一致会拒绝切换。验收后保留新 Worker 双写，不删除 ES 向量。
7. `GET /vector-backend` 查看实际路由；正式语义查询现在走 Milvus。不是给每次业务查询增加双读负载；对照是独立受控测试。

这些管理 API 需要现有管理员鉴权；prepare/switch 再从 PG 读取当前 active 管理员，不能靠过期角色修改路由。所有连接密钥只放本地环境文件，不提交到仓库或报告。

## 回退与恢复

回退调用同一个 switch API，传当前 collection 和 `backend=elasticsearch`。先逐一核验当前所有 head 在 ES 的行数、身份、空间和摘要与完成凭证一致，再改变路由。Milvus 此时可以不可用，不会阻止完整 ES 的回退；但 ES 缺块或过期必须先恢复，不能直接改环境变量绕过检查。

`RAG_VECTOR_BACKEND=elasticsearch` 只给尚未迁移的旧部署与历史 ES 测试保留，不能当作迁移后的日常回退方式；它不提供双写保障。切到受管理模式后，后端抉择统一存储在 PG。

最小恢复材料：PG 的文档/账号/权限、head、collection/route/凭证表，ES 完整 `_source`（包括向量、retrieval_text、ingestion 原文范围），以及空间指纹/模型修订、schema 与摘要清单。不能只备份 Milvus 行数，不能把 30 天 TTL 向量缓存当作永久恢复来源。

本轮恢复演练在隔离环境执行：`pg_dump → 新 PG 数据库恢复 → 核对来源身份和权限 → 删除 ES 整个分块索引 → 原 mapping 与完整 _source 恢复 → 校验后回退 ES → 删除 Milvus collection → 新 collection 从 ES 回填 → 再切 Milvus`。没有重新解析、Embedding、聊天生成；这仅是向量切换相关恢复，不代替 M10 全业务跨库恢复。

生产恢复要先停止消费者、排空或隔离在途任务，按同一时间点恢复 PG 与 ES，再通过完整校验开放查询。不能将不同时间的 head 和正文拼接后直接启用。恢复到新 collection 完成后再切换，不直接在正在服务的 collection 上覆盖新向量空间。

## 已知边界

- FLAT/COSINE/Strong 延续 M1 验证方案；没有同时试验 HNSW。每文档回读上限 5,000 块，超过会明确失败；不静默截断。
- 在建 collection 一次只允许一个。迁移过程中新的正常 RAG 任务双写当前和在建库；若建库发生在某任务取目标列表之后，其激活会因缺少新库凭证拒绝，通过现有重试重新构建。
- 任务中断后的未激活行不可查询；已知 generation 可通过受控清理重试，head 仍引用的 generation 会拒绝删除。不会为了清理未确认 COMMIT 的数据而删除可能已激活的行。
- 一个 collection 只接受一个空间；跨 Embedding 空间迁移不在本轮。新增或切换空间不一致的在建库会让正常写入失败，必须先完成独立模型迁移设计。
- 本轮没有开启新付费模型评测，也没有提高生成质量的声明。真实 HTTP 来源与回答状态用确定性模型 fixture 验证；实际 DeepSeek/BGE 质量仍沿用已验收方案。
- 上一条为 M2 原始交付范围；其后启动的真实模型补充、停止状态及剩余验收项见[全链路补充验收](m2-fullchain-acceptance.md)。
- 默认配置和正式代码已接通；测试容器与卷会清理。是否已迁移用户当前部署必须单独记录，不能把隔离验收冒充业务环境已切换。

## 可复跑验收

```sh
pnpm --filter @knowbase/api test:vector-migration
LIFECYCLE_VECTOR_BACKEND=milvus node --test --test-concurrency=1 apps/api/test/access-lifecycle/scenarios.test.cjs
# 用 M1 固定向量文件，报告路径必须不存在
M2_VECTOR_FIXTURE="$PWD/reports/modernization-m1/2026-12-02/vectors.json" \
M2_CORPUS_REPORT="$PWD/reports/modernization-m2/corpus.json" \
node --test apps/api/test/vector-migration/corpus.test.cjs
```

这些测试只启动各自 project 的隔离依赖，结束清理容器和卷。单元测试包括 Schema/状态码、双库回读、来源身份、路由与管理员、切换失败、查询分批和缺少凭证；真实环境包括 RabbitMQ 重试/重复、子进程 SIGKILL、物理清理、恢复和 HTTP 访问生命周期。最终计数与结果见阶段验收报告。
