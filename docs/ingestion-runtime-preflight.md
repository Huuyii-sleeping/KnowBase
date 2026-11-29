# R1.2.2：真实服务身份与运行前预检

日期：2026-11-29。**服务预检已实际通过 10/10，完整问答质量尚未执行，G1 保持开放。** 本轮承接 [逐层评分与存档](ingestion-quality-assessment.md)，没有修改生产模块、冻结模型/金标或主工作区环境。

## 实际恢复与核对

初次检查的缓存目录没有 BGE 权重，继续追溯历史运行脚本后，在既有临时模型目录找到固定权重和对应 Python 环境。使用原有文件启动独立本机服务，没有重新下载模型或安装依赖，也没有更换重排器。

| 检查            | 本轮证据                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| MinerU 本地身份 | 对当前 Python 包和模型文件重新生成快照；摘要仍为 `5ac1b90c8761385768caf3354d4ca7fcf8fcb1c7c98d0f71f7de0b8e292a152b`，包版本 4.2.3 |
| BGE 本地身份    | 重新读取服务 Python 的 5 个固定依赖版本，逐一计算 manifest 中全部 8 个文件摘要；全部匹配，包括约 2.27 GB 权重                     |
| MinerU 服务     | 临时 loopback API，Flash、关闭图片分析，`/openapi.json` 返回 200 且含 `/v1/tasks`                                                 |
| Ollama          | `/api/tags` 返回的 nomic Embedding 和 Qwen KG 摘要均与 R0 完全一致                                                                |
| BGE 服务        | 原 manifest 启动校验及预热完成，MPS 设备，`/health` 返回 ready 与准确模型 ID                                                      |
| 预检选择        | 仅当前预检进程显式选择 `deepseek-v4-pro`、DeepSeek provider 和 BGE，不改变主工作区仍配置的 `deepseek-flash`                       |
| 回答服务发现    | 使用已有本机凭据调用 `/models`，HTTP 200，列表包含冻结请求别名 `deepseek-v4-pro`；地址只保存摘要                                  |

以上展开为两个本地身份、三个选择配置、MinerU API、两个 Ollama 模型、BGE 健康、回答模型发现，共 **10 个检查全部通过**。首次外部发现请求失败，完整保留为 `blocked-runtime`；复跑后通过，没有将首次失败覆盖。失败原因尚未确证，不能因复跑通过宣称外部连接长期稳定。

这一步没有发送合成业务问题、上传业务资料或调用回答生成。BGE 启动按已有实现执行一次固定预热推理，不能将其当作业务相关性评测。MinerU 仅验证 API，不证明 OCR 在本轮完成了解析。模型列表包含别名也不证明实际生成响应的模型版本或不可变修订；这些仍需逐请求观测。

本轮临时服务使用独立端口与任务目录，结束时核对 PID/启动命令后停止，并确认两个监听均移除。共享 Ollama 保持原状态，没有停止其他任务的进程、删除既有模型或改动全局网络。

机器结果见 [本轮记录](baselines/ingestion-runtime-preflight-2026-11-29.json)。完整包/权重快照、首次失败、复跑报告、服务日志与退出检查留在忽略的 `reports/ingestion-runtime/2026-11-29/`。报告绑定当时 commit/dirty、工具及快照摘要；后补 CLI 失败路径测试不改变已执行预检模块。

## 新工具与复现

`apps/api/test/ingestion/runtime-check/` 按职责拆分：Python 只测实际依赖/权重，`identity.cjs` 核对快照与冻结 manifest，`preflight.cjs` 做有界服务探测，CLI 负责读取配置与排他写报告。MinerU 继续复用既有 `complex-quality/snapshot_runtime.py`。快照与当前服务是否属于同一进程尚无自动证明，因此报告不会把本地摘要加健康接口直接升级成整体验收。

服务请求期限 5 秒、响应上限 1 MiB、禁止重定向。拒绝带 userinfo/query/fragment 的服务地址；只在目标回答服务的模型发现请求中发送凭据。报告仅保存地址摘要、白名单错误类别、状态和固定身份，不保存完整 `.env`、端点、Authorization 或服务错误正文。读配置/解析失败也写入固定错误分类，不把可能包含本机路径和凭据的异常直接输出。

```sh
# 两个输出文件须不存在；必须使用对应服务实际使用的 Python。
/path/to/mineru-python apps/api/test/ingestion/complex-quality/snapshot_runtime.py \
  /path/to/mineru-models /path/to/new-mineru-snapshot.json
/path/to/bge-python apps/api/test/ingestion/runtime-check/snapshot_bge.py \
  services/reranker/knowbase_reranker/manifest.json \
  /path/to/model-root /path/to/new-bge-snapshot.json

# 先按既有 MinerU/BGE 操作说明启动服务，以下命令不负责启动服务。
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
MINERU_BASE_URL=http://127.0.0.1:18084 \
BGE_RERANK_URL=http://127.0.0.1:18085 \
DEEPSEEK_MODEL=deepseek-v4-pro CHAT_MODEL_PROVIDER=deepseek RAG_RERANKER=bge \
QUALITY_MINERU_SNAPSHOT=/path/to/new-mineru-snapshot.json \
QUALITY_BGE_SNAPSHOT=/path/to/new-bge-snapshot.json \
node apps/api/test/ingestion/runtime-check/run-preflight.cjs reports/ingestion-runtime/new-run
```

环境文件是显式可选输入，进程环境优先；未配置密钥时只记录 missing-key，不请求外部模型发现。这个 CLI 只核对服务可达性、列出的身份与三个模式选择，**没有验证完整 API 有效配置、隔离数据库、运行资源或执行任何入库操作**。输出目录须不存在。仅 `services-preflight-passed` 返回 0，其余返回 1；两者的 `modelEvaluation` 均为 `not-run`、`acceptance` 均为 `not-verified`。启动 BGE 参见 [BGE 操作说明](rerank.md)。

Node 专项 **9/9**、Python 权重快照专项 **3/3**，覆盖固定摘要/包版本、快照内容篡改、模型/模式不匹配、无密钥、HTTP/JSON/读取失败、响应上限、危险 URL、凭据不落报告、CLI 输入失败、已有输出拒绝覆盖、缺失/符号链接权重。普通 CI 只跑小夹具，不加载模型或联网。

API **734/734**、Web **256/256**、入库工具 **71/71**、检索工具 **49/49**、Python 专项 **3/3**，两端构建通过。R0 冻结、offline frozen lockfile、部署 Compose、变更文件格式/链接/diff 检查通过；Web 保留已有 bundle size 提示。

## 仍需执行的 R1.2.2 内容

接下来启动独立 HTTP/Worker 与六类基础服务，在同一冻结配置下导入全部资料，检查原件/正文摘要、三条索引 generation、团队/私有/草稿/换版/候选/重建/删除状态；然后接入逐请求模型身份/用量和实际 BGE 降级观测，再执行 16 题 × 3 次的检索/问答采集与语义复核。本轮服务预检不能代替上述操作，主线实际模型质量仍未验收。

主机 CPU/总内存作为本轮快照保留；容器资源上限、并行负载、供应方不可变回答修订以及前后配对仍未测。R1.1 公网 DNS 阻断也没有因回答接口预检成功而解除。不得据此关闭 G1/G2、宣称生产容量或扩大到线上重建。
