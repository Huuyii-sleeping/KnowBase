# 回答输出修复的新来源交叉检查

6 个小型合成场景，覆盖生效日期、未批准金额与总额、局部台账边界、日期未记载、未来未知承诺和退款负号。`freeze.json` 在完整性 Prompt 首次修改前固定 `cases.json` 的字节；不要重写该冻结文件以覆盖已运行输入。

资料及复核均由同一助手编写/查看，不是盲测或独立人工金标。首次运行后这些场景即已暴露；后续候选重复使用只能称为回归/交叉检查，不能再称新保留集。每个候选的全部输出和失败分别保存在本机忽略目录，冻结信息不因失败而改动。

只将 `question` 和 `source` 传入实际生产 Prompt/Generation/模型适配器；`requiredFacts`、`forbiddenFacts`、期望状态只供复核，不作为模型请求。此检查使用预先授权的固定上下文，不运行上传、解析、检索或权限过滤，不能替代完整 HTTP 基线。

缺失生效日期不能编造；“不能编造生效日期”是复核规则，不要求答案复述这句话。负面数值在明确否定或历史说明中出现不算泄漏/错误，需复核语义，不能对 `forbiddenFacts` 做无条件字符串判错。

```sh
pnpm --filter @knowbase/api build
node --test apps/api/test/ingestion/answer-output/*.test.cjs
QUALITY_RUNTIME_ENV_FILE=/path/to/local-api.env \
node apps/api/test/ingestion/answer-output/crosscheck.cjs reports/answer-output-repairs/new-crosscheck
```

输出目录须不存在；实际调用固定请求别名 `deepseek-v4-pro`，每题重复 3 次，产生真实模型用量。命令只标记 `collected-requires-semantic-review`，不能自动把接口成功或 JSON 通过当作语义质量通过。结果解释与原有基线见 [修复路线](../../docs/ingestion-gaps-and-remediation.md)。
