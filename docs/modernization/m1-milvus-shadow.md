# M1：Milvus 影子向量检索

本阶段只建立独立的影子向量库和验证入口。生产 `RagQueryService`、索引 Worker、BGE、Embedding 和正式 `kh_index_head` 继续沿用现有实现。正式向量后端切换属于 M2。

## 数据怎么流转

```mermaid
flowchart LR
  PG[PG：最新权限、已发布版本、有效 rag generation] --> S[锁定来源快照]
  S --> ES[只读 ES：分页导出已有向量与正文]
  ES --> V[核对身份、空间、维度、正文 hash]
  V --> MV[独立 Milvus collection：幂等写入]
  MV --> R[Strong 回读：逐行摘要一致]
  R --> C[再次检查权限与版本]
  C --> M[独立影子账本：ready]
  M --> Q[受控对照查询]
  Q --> H[按 physicalId 从 ES 取回同版本正文]
  H --> A[返回前重新授权]
```

`documentId + version + contentId + generation` 是完整来源快照；逻辑块 ID 与带 generation 的物理 ID 分开保存。Milvus 主键是完整来源与物理块 ID 的 SHA-256，同一批重跑不会新增重复块。collection 名由 runId 唯一推导，禁止操作其他 collection。

每个 collection 只容纳一个向量空间。指纹复用现有 `EmbeddingService`：提供方、端点、模型、不可变修订、维度、任务前缀和预处理共同决定；维度相同不能代表可以混用。

首版固定 `FLOAT_VECTOR / FLAT / COSINE / Strong`。不同时试验 HNSW 或新的模型。原始余弦分数保留为 `rawScore`，兼容现有 ES 分数为 `score = (1 + rawScore) / 2`。ES 默认向量索引带量化近似计算，因此 indexed kNN 分数和精确余弦不要求逐值相等。已知向量另用 ES 精确脚本和独立 Float32 余弦核对转换公式；正式配对保留 ES 原索引，记录真实分数、排序和证据差异。写成功后必须回读比较数量和 Float32 摘要，才能标记 ready；查询只接受 ready 且最新授权的快照。

Milvus 保存一份用于核对的分块正文与 hash；返回正文仍按同 generation 的 ES 物理 ID 回取并核验，不能按文档 ID 取到新版本内容。这使 M1 可以验证来源契约，M2 再决定正式正文回取边界。

## 中断、失败和来源变化

影子账本 `kh_vector_shadow` 的状态为 `writing → ready`，或 `stale / failed / cleanup_failed`。按 runId 与 documentId 持有 PostgreSQL 会话级 advisory lock，避免两个回填同时更新同一文档。

重跑先把账本改为 writing，再清理本 run collection 内该文档的旧行，重新导出、写入和校验。写入、回读或 ready 持久化失败时尝试删除本快照；清理失败保持不可查询并记录 cleanup_failed，下次重跑清理。未完成任务不会改动正式 head 或删除 ES 数据。影子暂时不可用不影响正式问答。

回填导出前、写入前、回读后均核对来源；查询前后重新读取当前账号、权限、发布版本和有效 head。旧行即使残留也不能进入影子结果。ES 原文缺失、hash 不符、空间不一致、无效 SDK 状态和部分写入一律失败，不继续生成答案。

## 如何运行

先构建 API。环境独立部署，端口只绑定回环，卷由 Compose project 隔离。Attu 只用于检查该 Milvus，不进入业务请求。该隔离、回环端口环境显式 `ATTU_AUTH_MODE=none`，不作为共享或生产部署配置。

```sh
pnpm --filter @knowbase/api build
docker compose -p knowbase-m1-dev -f deploy/docker-compose.milvus-shadow-test.yml \
  --profile inspect up -d --wait
```

新环境需先安装现有文档/账号、index head 表，再显式安装影子账本。影子 migration 未加入生产默认初始化：

```sh
docker compose -p knowbase-m1-dev -f deploy/docker-compose.milvus-shadow-test.yml \
  exec -T postgres psql -v ON_ERROR_STOP=1 -U shadow_test -d shadow_test \
  -f /schema/migrations/011_vector_shadow.sql
```

实际回填配置由操作者提供，不自动读取业务 `.env`。包含 `runId`、`userId`、明确 `documentIds`、`spaceId`、`dimensions`、`esIndex`、`postgresUrl`、`esNode`、`milvusAddress`，可选 `milvusToken`。连接配置仅在本地忽略目录保存。生产来源 PG 只读已有业务表，唯一额外写入是影子账本；ES 完全只读。应使用受授权的测试账号和最小范围。

`queries` 是可选固定查询数组：`{ id, vector, spaceId, topK }`。向量须来自相同空间；工具不重新调用 Embedding，不进行聊天生成。最多 1,000 个显式文档、每文档 5,000 块、100 个查询、TopK 1–100，超过限制明确停止，不静默截断；逐文档、逐查询串行执行。SDK 单次 RPC 10 秒、ES 15 秒，加载 collection 另有 30 秒总时限。

```sh
# 默认仅预览，不连接数据库
node tools/modernization/run-m1.cjs local-config.json reports/modernization-m1/plan.json
# 使用不同报告文件执行；报告不允许覆盖
node tools/modernization/run-m1.cjs local-config.json reports/modernization-m1/run.json --execute
```

输出逐文档状态、配对身份、排名、分数、增加/丢失项和耗时，不输出完整私有正文和凭据。报告与向量文件留在忽略目录；正式提交只保存汇总和可复现代码。中断后可沿用 runId、空间与来源配置重跑，但报告路径须新建。失败配置不得以新模型或新指纹自动补齐。

## 验证方式

- Vitest：适配器 Schema、分数、非法向量、SDK 失败、导出游标、来源访问、并发互斥和失败补偿。
- 真实隔离 PG + ES + Milvus：写读、删除、幂等、独立进程恢复、失败后的清理，更新/重建/删除/撤权/停用账号，Strong 可见性及原 head 不变。
- 冻结的 40 文档、32 题：原切片与标题章节处理，固定本地 nomic 修订生成一组 768 维向量，先写入 ES，再从 ES 回填到 Milvus。同一查询向量和候选预算比较结果。这是合成、已暴露的迁移回归，不是盲测，也不是答案质量或生产容量验收。

```sh
mkdir -p reports/modernization-m1/local
node tools/modernization/prepare-m1-fixture.cjs reports/modernization-m1/local/vectors.json
M1_VECTOR_FIXTURE="$PWD/reports/modernization-m1/local/vectors.json" \
M1_COMPARISON_REPORT="$PWD/reports/modernization-m1/local/comparison.json" \
node --test --test-concurrency=1 apps/api/test/milvus-shadow/consistency.test.cjs
```

准备工具只使用本机已安装、digest 匹配的 `nomic-embed-text`，不下载模型，不发送付费请求。集成测试自动建立并清理自己的 Compose project 和卷；运行前需备齐固定镜像并预留足够磁盘空间；本机首次导入曾因磁盘耗尽截断镜像，清理本轮临时重复文件并重新导入后，以库文件 SHA-256 与下载归档核对恢复。不得复用损坏镜像或把环境启动失败记为业务通过。

最终结果见本阶段验收报告。M2 需要继续做正式写入屏障、别名切换、恢复/回退与任务交错验证，不能把 M1 的影子回填当作已上线迁移。
