# M3：LiteLLM 聊天网关

用户已于 2026-12-04 接受实测边界，代码默认使用 LiteLLM；已有显式 `CHAT_MODEL_PROVIDER=deepseek` 配置不会被代码覆盖，部署时须按下文修改。

本阶段保留 TypeScript API，LiteLLM 在独立 Python 3.12 进程或容器运行。只迁移聊天，不迁移 Embedding、BGE、视觉或 KG，不改变向量空间、Prompt、引用合约或来源权限。

## 调用边界

```text
AnswerGenerationService
  → ChatModelService
  → LiteLlmChatModelService
  → OpenAiChatModel（现有 LangChain OpenAI 协议与有界恢复）
  → LiteLLM 1.112.0
  → DeepSeek Flash
```

适配器只管理各自配置；共享协议传输与参数校验拆成小模块。生成服务继续拥有最多一次格式/引句修正，`model-transport` 继续拥有应用唯一的有界传输恢复。网关、SDK 的自动重试均为 0；没有自动转更贵模型或失败后直接绕过网关。

`services/model-gateway/config.json` 只注册一个精确 `deepseek-flash` 路由，无 wildcard、fallback、上下文超限升级或响应缓存；不静默丢弃不支持参数。网关显式开启 `cancel_on_disconnect`，把 API 因用户断开、撤权或超时而产生的取消继续传到上游；不能保证供应方撤回已发送数据或免除已发生计费。

保留关闭思考、非流式、temperature 0、输出上限 4096 和原 30 秒单调用/45 秒总时限。网关不得额外排长队，或重试放大超过应用预算。固定版会把供应方 `Retry-After` 改名为 `llm_provider-retry-after`，网关专用 fetch 将它恢复给现有重试分类器；既有标准头优先，不改状态或正文。

## 配置与启动

原 `.env.example` 属历史冻结材料，配置补充单独放在 `deploy/litellm.env.example`。不要把网关或 DeepSeek 密钥提交到 Git。

1. 网关环境设置供应方 `DEEPSEEK_API_KEY`、原 `DEEPSEEK_BASE_URL`，并生成独立强随机 `LITELLM_MASTER_KEY`。
2. API 设置 `CHAT_MODEL_PROVIDER=litellm`、`LITELLM_API_KEY`（同网关 key）、`LITELLM_BASE_URL=http://127.0.0.1:4000/v1`、`LITELLM_MODEL=deepseek-flash`。API 无需供应方 key。
3. 用独立 Compose 启动，端口只绑定回环，不复用业务数据库，也不执行 `/health` 的模型调用式检查。

```sh
docker compose --env-file /absolute/path/to/gateway.env \
  -f deploy/docker-compose.litellm.yml up --build -d
```

如果在容器内运行 API，使用同网络内服务名设置地址，不直接套用宿主回环地址。网关只作为可信应用内部入口，不能把主密钥发给前端；公网接入、租户配额与管理界面不在本阶段。

明确回退时改为 `CHAT_MODEL_PROVIDER=deepseek` 并提供原供应方配置，保持同一模型；不是异常发生后的自动 fallback。Ollama 显式选项保留。没有自动修改用户业务 `.env`、重启 API 或迁移 Milvus 业务文档。

## 观测与评测

沿用现有 requestId、modelCalls、重试、错误分类与 token 统计。模型事件补充约定的网关修订（固定配置值，不是实时版本探测）、实际返回模型和可用缓存命中 token；缺失用量保持未知，缓存命中不从总 tokens 扣除。网关路由返回的模型名不符时明确报配置错误。供应方模型名不是可核验权重摘要；DeepSeek 未提供不可变修订时不能凭网关版本冒充模型修订。

真实评测 guard 在 LiteLLM 之后的供应方 relay：每次实际发送均查模型、关闭思考、调用数和 token 预留；两条路径共用预算，代理内部请求也不能绕过。未知用量、支付/鉴权/限流或落盘失败立即停止，不扩额，不自动续跑。relay 只用于隔离评测，不是新增生产服务。

本地契约使用真实固定版 LiteLLM 进程和假 HTTP 上游；真实 DeepSeek 对照使用已授权合成固定上下文，分别报告范围与语义复核，不能冒充完整检索或生产容量验证。

执行结果及默认切换状态以 M3 验收报告为准；仅安装或应用假 HTTP 测试通过不能标记网关验收通过。

网关后续 TODO 统一维护在[总路线的 M3 小节](../rag-modernization-execution-plan.md#todo网关后续完善)。

## 本地复跑

```sh
pnpm --filter @knowbase/api build
M3_GATEWAY_PYTHON=/path/to/pinned-python3.12/bin/python \
node --test --test-concurrency=1 apps/api/test/model-gateway/contract.test.cjs
M3_GATEWAY_PYTHON=/path/to/pinned-python3.12/bin/python \
SOURCE_ACCESS_MODEL_PROVIDER=litellm \
node --test --test-concurrency=1 apps/api/test/answer/source-access.test.cjs
```

这两项只使用假供应方。`compare.cjs` 默认只预览，不读凭据或启动网关；真实比较需显式 Flash、轮数、最大调用与 token 预算，且先通过上述契约。异常批次不能自动重启；显式批准的续测使用新目录、独立预算及原报告 hash，只补未完成轮次。
