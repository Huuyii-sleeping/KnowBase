# R1.1：公网网页补测与拒绝路径验收

日期：2026-11-29。**部分完成：拒绝路径已验证，公网正例仍被运行环境 DNS 阻断，G2 未关闭。** 本轮未修改生产解析、抓取或地址策略，未调用 MinerU/Embedding/KG 推理，也未重新评测问答质量。下一阶段见 [缺口路线](ingestion-gaps-and-remediation.md)。

## 与历史结果的比较

| 检查                  | 2026-11-27                   | 本轮                                        |
| --------------------- | ---------------------------- | ------------------------------------------- |
| example.com DNS       | `198.18.0.118`，生产抓取拒绝 | 仍为 `198.18.0.118`，实际 HTTP 导入返回 400 |
| IANA 公开页面         | 未单列                       | `198.18.1.107`，实际 HTTP 导入返回 400      |
| 公网完整入库正例      | 未通过                       | 未运行，不能计为通过                        |
| HTTP 拒绝后的保存检查 | 未形成独立专项               | 7/7 通过，五类存储检查无变化                |
| 重定向和响应边界      | 已有抓取单测                 | 新增 14 项回归，抓取测试合计 17/17          |

两项实际解析均处于 `198.18.0.0/15` 基准测试保留网段。这与代理 Fake-IP 行为一致，但没有读取代理配置确认成因。隔离 `node:24-alpine` 容器的默认 DNS 和显式 `1.1.1.1` DNS 诊断也未获得真实公网地址；没有修改主机 DNS、代理或关闭地址保护。curl 能返回 200 不能代替应用实际使用的 Node DNS 与固定目标地址抓取。

历史失败继续保留在 [2026-11-27 清单](baselines/ingestion-web-recheck-2026-11-27.json)。新运行及摘要见 [本轮机器记录](baselines/ingestion-web-recheck-2026-11-29.json)。本轮新增的是可复跑的验收与失败证据，不代表公网可用性或解析准确率已有提升。

## 已完成的验证

`apps/api/test/ingestion/web/` 按职责分为网络预检、HTTP 拒绝与存储检查、运行编排及独立单测。预检复用生产 URL/地址策略；域名解析正常后才调用生产抓取器，再进入已有真实生命周期验收。报告区分 DNS 保留地址、抓取失败和生命周期结果；任何异常与部分验收均以非零退出码结束，不让环境阻断显示为成功。

实际启动隔离 NestJS HTTP/Worker 和 PostgreSQL、MongoDB、RabbitMQ、RustFS、Elasticsearch、Neo4j。以登录用户调用 `/documents/import-web`，验证以下 7 个输入返回 400：

- 回环 `127.0.0.1`、元数据地址 `169.254.169.254`、保留地址 `198.18.0.118`。
- `file:` 协议、非允许端口 `8080`。
- 当时 DNS 被阻断的 example.com 与 IANA 页面。

每次请求前后核对 PG 文档/任务/Outbox/receipt/head 数量，Mongo 正文/资源/证据/分块/向量缓存数量，RustFS bucket 与对象列表、ES 两个索引存在性/文档数量、Neo4j 节点数。7 次前后均一致：无文档/任务/消息账本/正文/资源/证据/索引新增，对象 bucket 未创建。该空环境拒绝验证没有覆盖已有业务资料的内容一致性，也不能替代后续保存中途失败或删除生命周期验收。测试结束已移除本次服务与卷。

抓取器单测通过替身传输验证：混合私网解析、IPv4 映射 IPv6、相对公开重定向、每跳地址检查、最大 3 次跳转、原始/最终 URL、空正文、非 UTF-8、压缩响应、非 HTML、非 200 和超过 5 MiB。**这些是单元回归，不是实际公开服务器验收。** 测试钩子原先返回 mock 函数，Vitest 会将其作为清理回调调用，造成多一次 DNS 调用；改为不返回值后断言通过，没有放宽调用次数。

拒绝工具独立测试会故意制造 PG/Mongo/对象/ES/图谱残留，确保验收确实失败；另测查询异常后的图谱 session 关闭、存储不存在及异常 HTTP。预检测试确保抓取异常不被另一条 DNS 阻断掩盖，也不将抓取成功直接计为生命周期成功。普通 CI 只运行这些无外网/无模型测试。

## 检查结果与复现

API 全量 **734/734**、Web **256/256**、入库工具 **45/45**、检索工具 **49/49**，两端构建通过。网页相关测试为其中的 **21** 项 API 单测与 **12** 项工具单测。R0 冻结校验、offline frozen lockfile、部署 Compose 配置、变更文件格式、链接与 diff 检查通过；Web 构建保留已有 bundle size 提示。完整日志留在忽略的 `reports/ingestion-web/2026-11-29/`。

工具第一轮与 Nest 构建重叠，构建清空 dist 时出现模块不存在；改为等待构建完成再运行工具，最终 45 项通过。早期日志保留，不把测试执行顺序错误归因为产品缺陷。执行时必须先完成构建，不能边构建边运行依赖 dist 的工具或 HTTP 场景。

```sh
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/protocol/freeze.cjs verify
node --test apps/api/test/ingestion/web/*.test.cjs
WEB_ACCEPTANCE_OUTPUT=reports/ingestion-web/new-run \
DELIVERY_TEST_PULL_POLICY=never \
node apps/api/test/ingestion/web/run.cjs
```

输出目录须不存在。`never` 要求已具备隔离服务镜像。当前环境应输出 `blocked_network`、7 个拒绝、0 个生命周期，退出 1；这是未完成整体验收的信号。没有配置模型服务也能运行当前网络阻断下的拒绝检查。

公网恢复后，需先启动并核对固定 MinerU/Ollama，配置 `MINERU_BASE_URL`、`QUALITY_MINERU_REVISION`、`QUALITY_EMBEDDING_REVISION`、`QUALITY_KG_REVISION`，取值沿用 [原完整链路报告](ingestion-acceptance-report.md) 并重新核对实际运行身份。运行器复用已有 `runScenario` 验证 example.com 快照 → 核对采用 → 发布/三索引 → 权限/原件 → 重解析候选 → 删除。这里的本地模型仅作链路验证，不替代 R1.2 的 DeepSeek/BGE 质量验收。

## 尚未完成

1. 正常公网 DNS 环境中的实际网页完整生命周期和快照摘要回读。
2. 可控公开服务器的正常重定向，以及空正文、非 UTF-8、非 HTML、超大小、私网重定向等实际 HTTP 拒绝与无残留验证。当前运行器未实现这一可控公开 origin，因此即使 example.com 通过仍返回 `partial_public_validation` 和退出 1。
3. 正常网页的脚本排除、外链图片处理与完整删除清理复查。

以上满足前，G2 保持待环境验证。已有本地 HTML 文件验收结论不变。后续可继续准备 R1.2 的固定输入、逐层评分和原始输出存档；没有实际目标服务时保留未验证，不使用规则重排或本地小模型关闭 G1。
