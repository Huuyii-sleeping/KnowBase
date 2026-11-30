# 有依据的说明性回答对照

12 个不同业务的合成场景，在本轮候选 Prompt 修改和首次模型调用前固定字节与判定规则。覆盖直接原因、肯定依据、叠加条件、例外、原文未说明原因、用户只要简答、生效日、未批准金额、负数与未来未知值。与原有 R0 资料及 6 题交叉检查分开记录，不修改旧金标或门槛。

同一助手编写与复核，属于已查看合成样本，不是盲测、独立人工评审或生产准确率。首次运行后即为已暴露回归集。`requiredFacts` 和 `forbiddenFacts` 仅供语义复核，明确否定中的数值不能用字符串命中判错；简答请求优先，不能以多写原因获得通过。

仅问题和原文进入生产生成器。每题 3 轮，必须分别检查答案正文是否说明原文支持的理由/条件、未知原因是否编造、状态与引句是否正确。判定规则见 `freeze.json`，不在看到输出后调整。

```sh
pnpm --filter @knowbase/api build
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
node apps/api/test/ingestion/answer-output/crosscheck.cjs \
reports/answer-explanations/new-plan benchmarks/answer-explanations-v1 \
--model deepseek-flash
```

输出目录须不存在。以上为免费计划预览；开发筛选、显式执行与完整三轮的命令见[评测 token 控制](../../docs/evaluation-token-budget.md)。开发单轮/子集不满足本套预先冻结的三轮验收，模型变更也不能与历史 Pro 输出混算。真实模型调用产生用量，凭据不进入报告。固定授权上下文不验证解析、检索和权限，完整 HTTP 回归仍按 R0 执行。
