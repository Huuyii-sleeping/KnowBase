# 回答输出修复的新来源交叉检查

6 个小型合成场景，覆盖生效日期、未批准金额与总额、局部台账边界、日期未记载、未来未知承诺和退款负号。`freeze.json` 在完整性 Prompt 首次修改前固定 `cases.json` 的字节；不要重写该冻结文件以覆盖已运行输入。

资料及复核均由同一助手编写/查看，不是盲测或独立人工金标。首次运行后这些场景即已暴露；后续候选重复使用只能称为回归/交叉检查，不能再称新保留集。每个候选的全部输出和失败分别保存在本机忽略目录，冻结信息不因失败而改动。

只将 `question` 和 `source` 传入实际生产 Prompt/Generation/模型适配器；`requiredFacts`、`forbiddenFacts`、期望状态只供复核，不作为模型请求。此检查使用预先授权的固定上下文，不运行上传、解析、检索或权限过滤，不能替代完整 HTTP 基线。

缺失生效日期不能编造；“不能编造生效日期”是复核规则，不要求答案复述这句话。负面数值在明确否定或历史说明中出现不算泄漏/错误，需复核语义，不能对 `forbiddenFacts` 做无条件字符串判错。

```sh
pnpm --filter @knowbase/api build
node --test apps/api/test/ingestion/answer-output/*.test.cjs
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
node apps/api/test/ingestion/answer-output/crosscheck.cjs reports/answer-output-repairs/new-plan --model deepseek-flash
```

输出目录须不存在；当前命令默认仅保存计划，不读取凭据或调用模型。历史运行固定使用 `deepseek-v4-pro`、每题 3 次，原记录不变。现在须明确 `--model deepseek-flash`（Pro 等其他别名拒绝），开发模式每题 1 次；显式 `--execute` 才实际调用，完整三轮另加 `--profile acceptance`。模型、子集、轮数与用量均写入新报告，不能把 Flash/单轮/子集视为原 Pro 三轮验收。预算选项、分层运行与实测消耗见[评测 token 控制](../../docs/evaluation-token-budget.md)。采集完成仍须语义复核，结果解释与原有基线见[修复路线](../../docs/ingestion-gaps-and-remediation.md)。
