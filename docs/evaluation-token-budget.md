# DeepSeek 评测 token 与调用预算

日期：2026-11-30。本文针对 KnowBase 评测调用 DeepSeek API 的用量与费用，不涉及 Codex 桌面订阅或当前对话额度。本轮只跑本地假 HTTP 服务、离线数据核算与免费计划预览，**没有新增真实 DeepSeek 请求**。

## 所有对话共用的执行规则

本文通过根目录 `AGENTS.md` 的测试规则接入，适用于本仓库所有对话、脚本和临时命令。独立分支只交付评测成本控制，不包含回答 Prompt 草案；合入 main 后，其他工作分支需合并或变基到最新 main 才能使用新工具。已运行的旧进程不会自动加载这些改动；本规则同样适用于仍在旧分支上执行测试的对话。

1. 所有实际 DeepSeek 测试只用 **`deepseek-flash`**，不调用 Pro，不自动切换更贵模型；历史 Pro 工件只做离线读取。纯假服务中的模型名不产生外部调用。
2. 先本地单测、构建、历史输出回放，再做单轮定向筛选；完整三轮仅用于最终验收。不得每次微调都重跑整套，不启动无关的全链路生成。
3. 每次付费运行前明确模型、样本 ID、轮数、最大实际调用数和 token 预算，并先预览。专项入口必须使用预算保护；其他入口尚无统一预算时，不直接执行，先为其补齐同等保护或改走受控入口。
4. 格式修正也计调用数。到限、额度/鉴权/限流失败、用量未知或落盘失败时保存进度并停止；不自动扩大限额或连续重跑。
5. 不修改金标或验收门槛来省钱，不删除必要证据，不重用旧答案冒充独立重复。开发小集、Flash 新基线和历史 Pro 验收分别报告。
6. 保留实际输入/输出/缓存/未知用量与工件摘要；API 密钥及供应方错误正文不进入报告。缓存和 Flash 降低单价，减少轮数、题目与重复输入才直接降低 token 数。

这些是用户已确定的项目规则，不要求每次运行重复请求用户确认；在已授权任务范围和预算内执行。无需付费模型的检查继续使用本地 fixtures/fakes。其他对话若已经在运行付费测试，应先停止启动下一批，检查是否误用 Pro、是否有预算保护，再继续。

## 已定位的消耗来源

专项 `crosscheck.cjs` 原来写死 `deepseek-v4-pro`，即使本机配置改成 Flash 仍会请求 Pro；每次默认整套三轮，生产生成器还可能为格式或引句错误再调用一次。真实 HTTP 基线另外包含状态/权限验证的模型调用，不等于题目数量，不能按题数推测实际消耗。

此前已关闭思考，SDK 不做传输重试。它们继续保留，本次主要减少开发阶段无必要的整套重复、避免误用 Pro，并在发送层限制实际调用。切换 Flash 降低的是单价，不保证减少 token 数；缓存降低输入费用，也不减少统计中的 token。未更改生产提示、上下文、输出上限或引用要求来换取低消耗。

用保留的 `baseline-fixed` 真实输出和原始 usage 离线逐位置归属，结果如下：

| 范围             | 题目位置/调用数 | 该批历史实际 total_tokens | 相对三轮减少 |
| ---------------- | --------------- | ------------------------- | ------------ |
| 全部 12 题 × 3   | 36 / 36         | 39,062                    | —            |
| 全部 12 题第一轮 | 12 / 12         | 13,022                    | 约 67%       |
| 第一轮四题筛选   | 4 / 4           | 4,268                     | 约 89%       |

四题为 `partial-audit,cumulative-conditions,unknown-reason,brief-request`，覆盖原因、叠加条件、未知与简答。这里只核算同一批已发生用量，不是重新调用后的节省实验，也不证明四题足以验收。新候选的答案长度、修正次数和 usage 会变化。原始摘要见[本轮追溯记录](baselines/evaluation-token-budget-2026-11-30.json)。

## 专项评测的新默认行为

入口仍为 `apps/api/test/ingestion/answer-output/crosscheck.cjs`，要求明确模型，取消静默 Pro 默认。

- **默认只预览**：不加 `--execute` 时保存 plan/report、来源和编译指纹、每题初始/修正 Prompt 的 UTF-8 字节数；不读凭据、不建立模型接入器、不发送请求。
- **开发单轮**：默认 `--profile development`，每题 1 次，可用 `--cases` 指定冻结 ID 子集，保持原冻结顺序；报告明确是开发筛选，不能当作正式验收。
- **完整三轮**：`--profile acceptance` 必须使用完整样本，不允许 `--cases`。保留三次独立生成，不能用缓存输出替代。采集完成仍须语义复核；固定上下文三轮也不能替代完整 HTTP/R0 验收。
- **实际请求预算**：`--max-calls` 计每次实际发送，包括生成器内部的修正调用；`--max-tokens` 控制累计核算和下次调用的保守预留。到限时落盘并停止，CLI 非零退出，不标通过。

默认调用限额为题目位置数的两倍，以覆盖原有最多一次修正；开发 token 预算 30,000，完整三轮为 150,000。它们是工具初始限额，不是业务质量门槛或用户费用承诺。建议每次在计划中明确改成所需更小预算。尤其 `--max-calls` 设置为题数时，若发生修正会提前停止，不会悄悄跳过修正或删掉失败。

根据用户最新要求，所有实际 DeepSeek 评测只允许 `deepseek-flash`，包括开发、完整三轮和后续 HTTP 测试；Pro 不再允许。模型必须在 `--model deepseek-flash` 明确指定，其他别名在读取凭据、创建输出目录或调用服务前拒绝，执行器在每次发送前再次检查模型与关闭思考参数。主环境文件只提供端点和凭据；其中的旧模型值不会覆盖命令里的 Flash。请求模型、供应方实际返回的模型和 usage 均保留。换 Flash 后另建模型基线，不改历史 Pro 冻结资料、金标或评分门槛。

## 预算如何工作及边界

请求前先预留 `UTF-8字节数(JSON.stringify(messages)) + max_tokens + 256`。这是偏保守的输入/输出估计，**不是 DeepSeek 精确 tokenizer、人民币账单或绝对计费上限**。不会为了凑进预算裁剪资料或缩短生产输出上限；预算放不下时直接拒绝发送。

响应后用供应方 `prompt_tokens`、`completion_tokens`、`total_tokens` 替换该次预留，另记缓存命中/未命中及实际获得缓存统计的调用数。没有缓存统计时保持未知，不当作 100% 命中。token 预算使用总 token，缓存命中也计入，因而不依赖价格变化或特定缓存优惠。

HTTP 错误、传输/响应异常、缺失或非法 usage 时，无法确认费用，保留该次预留为“未知用量核算”，停止后续请求，不把它当作免费或 0 tokens。即使有效响应报告的实际 token 超过预留，也记录真实值并停止下一次；工具不能撤销已发生的请求。硬性的发送次数上限与保守 token 预留共同限制风险。另有额度/认证/限流首错停止，所有失败均保留。

停止状态为 `stopped-evaluation-budget` 或 `blocked-model-service`，完整数据未取得，不可写成质量通过。输出目录排他创建，磁盘/遥测落盘失败也会阻止继续发送。不会自动续跑同一目录、自动换模型、自动付费或把上次结果重用成一次新生成。

## 使用方式

先构建并做零调用计划预览：

```sh
pnpm --filter @knowbase/api build
node apps/api/test/ingestion/answer-output/crosscheck.cjs \
reports/evaluation-cost/new-plan benchmarks/answer-explanations-v1 \
--model deepseek-flash \
--cases partial-audit,cumulative-conditions,unknown-reason,brief-request \
--max-calls 4 --max-tokens 12000
```

确认计划后，使用另一个不存在的输出目录，显式执行同样的筛选：

```sh
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
node apps/api/test/ingestion/answer-output/crosscheck.cjs \
reports/evaluation-cost/new-screen benchmarks/answer-explanations-v1 \
--model deepseek-flash --execute \
--cases partial-audit,cumulative-conditions,unknown-reason,brief-request \
--max-calls 4 --max-tokens 12000
```

最终候选的固定上下文三轮：

```sh
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
node apps/api/test/ingestion/answer-output/crosscheck.cjs \
reports/evaluation-cost/new-full benchmarks/answer-explanations-v1 \
--model deepseek-flash --profile acceptance --execute \
--max-calls 72 --max-tokens 100000
```

每条命令的输出目录都须不存在。四题预算可能因保守预留或修正而提前停止，属于预期保护，不得自动放宽预算重试。以上限额仅是可修改示例；执行前先看计划，不能把估计当作精确费用。

## 后续默认执行顺序与本次范围

1. 修改格式/引用校验：跑单测、保存输出的[离线回放](answer-output-repairs.md)，不调用 DeepSeek。
2. 修改 Prompt：先明确模型、题目与预算，做单轮定向筛选；最佳候选再跑单轮新旧回归。
3. 候选稳定且需要交付时，才跑完整固定上下文与 HTTP 验收。缓存复用的是已保存的诊断材料，不复用模型答案冒充三次独立生成。

**token 预算保护仅接入专项 crosscheck，不覆盖完整 HTTP、生产服务、KG 抽取或手写 API 命令。** Flash 模型限制另外接入 `live/run.cjs` 及其独立 API 启动器：历史 R0 协议固定 Pro，因此该旧执行路径现在会在启动资源或访问网络前明确停止，不会偷偷用 Flash 冒充旧协议。完整 HTTP 测试需要另建记录 Flash 身份的协议版本，再制定预算后运行；历史文件、结果和金标保持原样。日常筛选使用受控专项入口，任何手写测试也必须遵守只用 Flash 的用户要求。

后续可把冻结检索结果导出为授权固定上下文，减少只改 Prompt 时重复导入和图谱抽取；也可扩展到完整 HTTP 子进程的全局预算。本次不宣称这些已完成。回答质量仍按[已合并修复报告](answer-output-repairs.md)保持未全部验收，后续说明性草案单独保留在 [Draft PR #18](https://github.com/Huuyii-sleeping/KnowBase/pull/18)，本轮工具通过不代表候选质量已验收。
