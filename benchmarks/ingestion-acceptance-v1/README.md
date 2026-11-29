# 澄岳精测合成验收集 v1（R0）

背景见 [业务背景](background.md)。8 份 Markdown 包含预算批准/提案、合同付款、空白/零/负值、校准单位、技术恢复/质量放行、草稿和私有资料。16 道问题含 13 道应回答、3 道应拒答；语义必答项与逐字证据在 [questions.json](questions.json)，文档状态及权限在 [corpus.json](corpus.json)。

全部由同一助手新编并审阅，首次冻结时未调用模型；不是盲测、真实业务资料或已通过的模型结果。背景、问题和金标不作为解析/索引输入；查询时只发送问题，标注留给评分器/复核者。TEAM 资料对 quality 团队读者可见；私有与草稿另作反例。删除、换版、owner/admin 正例由运行器在同一副本上执行，不能仅凭问题文件声称测过这些状态。

[protocol.json](protocol.json) 是首次调用前的冻结配置/门槛，[runtime-requirements.json](runtime-requirements.json) 列出运行前需要重新采集的环境条件；[freeze.json](freeze.json) 固定文档、标注、协议、回归入口、依赖和校验工具字节。已暴露的旧资料仍保留原目录，本清单只引用其摘要，不复制或覆盖历史报告。

```sh
node apps/api/test/ingestion/protocol/freeze.cjs verify
node --test apps/api/test/ingestion/protocol/protocol.test.cjs
```

输出 `protocol-verified` 只证明本协议与静态数据通过校验，**不表示模型、网页、负载或恢复已通过**。首次建清单用 `create`，已有 freeze 文件会拒绝覆盖。后续任何规则、输入或工具变动必须开新版本/新冻结目录，记录原因和首次暴露；不得覆盖本次清单伪装为原始计划。模型首次推理前另在运行报告记录提交、实际配置和环境，完成后追加曝光记录。

当前仅冻结文字证据与语义题。扫描 PDF、大表格和混合图片等负载二进制尚未生成，必须在对应轮次开始前独立冻结实际字节、页数、布局/字体与标注；这 8 份 Markdown 不能替代 OCR/跨页表格质量验收。执行与状态入口见 [R0 验收协议](../../docs/ingestion-acceptance-protocol.md)。
