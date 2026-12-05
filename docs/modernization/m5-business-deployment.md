# M5 业务部署与旧索引重建

2026-12-05，在当前电脑已有业务数据上完成。部署固定合并提交 `f61ce374eded803b0a6ef38e721c482e0ca34e64`（PR #32），未部署工作分支上的 M6。用户明确选择独立部署，原业务目录未提交的安全改造保持原样。

## 完成结果

- 复用原 PG、Mongo、ES、RustFS、RabbitMQ 和 Neo4j 容器及数据卷；先停止容器并备份六个卷与原配置，再启动。补齐该提交的 PG 006–012、Mongo 002–004 迁移。
- 新增独立持久化 Milvus，部署 LiteLLM、BGE、API 和已构建的前端。聊天配置为 LiteLLM → DeepSeek Flash；Embedding 与 KG 继续使用本地 Ollama。
- 管理员通过正式索引升级 API 预览并重建两份已发布文档，search/rag/kg 共六个任务全部成功；沿用 Mongo 正文，不重新解析原文件。
- 正式切换 API 回读并校验两份文档后将权威路由切至 Milvus；六个当前索引 head 有效。文档版本、contentId 和正文 SHA-256 与重建前一致。
- 三个当前有效 RAG 块均有父章节元数据，正式父块读取器共读取两个邻块。两次真实混合检索返回六条有效来源，包含 Milvus 语义召回；六次来源读取均成功。Outbox 待投递为零，42 条 receipt 均完成。

[脱敏检查结果](../baselines/modernization-m5-business-2026-12-05.json)。本轮没有发起付费聊天调用，未重新声称回答质量或容量验收；父块上下文、模型与引用的既有验收保持原记录。

## 本机使用与恢复入口

业务页面：<http://127.0.0.1:5174>，沿用原有账号；API：<http://127.0.0.1:3000/api/v1/health>。

独立部署根目录为 `$HOME/.local/share/knowbase-business`。源码是上述提交的归档，依赖按锁文件安装，API 和 Web 构建均通过，API 单测 1127/1127、Web 单测 289/289 通过；业务主目录的 `.env` 后续变化不会自动同步到本部署。

```sh
# 启动既有依赖和本部署进程；重复执行不重复启动。
node "$HOME/.local/share/knowbase-business/manage.cjs" start
# 查看本部署进程及健康状态。
node "$HOME/.local/share/knowbase-business/manage.cjs" status
# 只停止本部署四个应用进程，保留数据容器。
node "$HOME/.local/share/knowbase-business/manage.cjs" stop
```

Ollama 由原有本机服务提供，启动命令会检查它是否可用。未注册系统开机自启；重启电脑后需先启动 Docker 和 Ollama，再执行上面的 start。

备份位于独立部署根目录的 `backups/20261205-134453/`；这是部署前停止写入时的六卷快照，目录和配置为私有权限。保留旧 ES 向量与原数据卷，没有删除历史内容。Milvus 日常回退仍按 [M2 操作单](m2-milvus-migration.md#回退与恢复)调用校验后的切换 API，不直接改 head 或路由表。

私有连接配置、日志、文档身份和重建完整记录只留在本机部署目录，不提交仓库。此处仅为当前电脑的业务同步，不等同于公网生产部署或 M10 全业务备份恢复验收。
