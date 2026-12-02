# 阶段 5 前端与引用定位验收

2026-12-01。在阶段 4 合并版 `467d082` 上继续开发。浏览器验收使用 Chrome、隔离服务、真实 HTTP 和 Worker，以及进程内模型替身。付费模型调用为 0。

| 场景                                             | 结果                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| TXT、Markdown、DOCX、XLSX、PPTX、文本 PDF 各一份 | 在浏览器上传、查看解析正文、提交审核、发布，三路索引均激活                                               |
| 损坏 PDF                                         | 页面提示解析失败，重试操作被接受                                                                         |
| 检索工作台及图谱                                 | 全文、语义、混合三种检索均打开文档来源。图谱查询与来源文档跳转通过                                       |
| PDF 问答引用                                     | 引用打开第 2 页。直接读取的原件字节与上传件一致，浏览器高亮与独立渲染中的原文位置对齐                    |
| Office 来源                                      | 新解析的 PPTX 样本显示第 2 张幻灯片，原生 XLSX 样本显示“费用”工作表的 `A2:B3` 数据范围。两者使用原件下载 |
| 来源失效                                         | RAG 重建后旧引用返回 409，普通读者在改版退回草稿后收到 403，已删除来源返回 404                           |
| 维护检查                                         | API 927 项、Web 263 项单测、两端构建、锁文件及 Compose 配置检查通过                                      |

浏览器记录保存在本机忽略目录 `reports/ingestion-stage5/acceptance-cells/`。各格式完成了入库全流程，PDF 完成问答端到端。搜索或问答超时及索引失败反馈复用前端维护测试。补充验收覆盖浏览器异常恢复及各格式引用，见下节。

## 2026-12-02 补充验收

- Chrome 与 Playwright WebKit 各通过 8 个问答引用场景。六种原格式均验证引用打开后取得的原件与上传件逐字节相同。旋转 PDF 跳到第 2 页并退回页级定位。图像型 PDF 进入待核对状态，人工补入正文后的引用可打开原件，并提示位置未知。
- Chrome 验证检索和问答各一次模拟 HTTP 504。页面显示超时提示，点击重试以相同参数访问真实隔离服务并成功。
- Chrome 使用生产 Worker、RabbitMQ 及隔离索引，验证向量构建中、激活异常、手动重试和恢复。测试将自动尝试上限设为一次，以稳定地覆盖手动重试。重试更替了向量 generation，全文和图谱 generation 保持原值。
- Firefox 自动化在本机启动失败，因此这轮浏览器结论覆盖 Chrome 与 WebKit。扫描件用人工核对流程验证降级，OCR 质量留给解析专项。模型替身进程外请求为 0。

补充运行的原始记录位于本机忽略目录 `reports/ingestion-stage5/stage5-review-r2/`。合并主分支后，API 927 项、Web 286 项单测、两端构建和 Compose 配置检查通过。

复跑使用 Chrome 和 Playwright WebKit。先构建 API，安装浏览器驱动到忽略目录，再从仓库根目录运行。每次使用新的输出目录。

```sh
pnpm --filter @knowbase/api build
npm install --prefix reports/ingestion-stage5/browser-tools --no-audit --no-fund playwright-core@1.65.1
node reports/ingestion-stage5/browser-tools/node_modules/playwright-core/cli.js install webkit
STAGE5_PLAYWRIGHT_MODULE="$PWD/reports/ingestion-stage5/browser-tools/node_modules/playwright-core" \
  DELIVERY_TEST_PULL_POLICY=never \
  node apps/api/test/ingestion/browser/source-acceptance.cjs \
  "$PWD/reports/ingestion-stage5/new-run"
```

评审后重新通过 16 组 Chrome/WebKit 引用及浏览器恢复回归。API 928 项、Web 287 项单测及两端构建通过。

## 定位规则

- 语义、混合检索及使用这些片段的问答引用携带文档 ID、文档版本、正文 ID、索引 generation 和该 generation 内的 chunk 序号。来源接口复查用户权限及活动 generation，使用该片段保存的 Markdown 来源范围定位。原件仍经对象票据授权。
- PDF 只有已知页码时跳页。高亮要求索引片段中的一行与原件当前页唯一的文字项匹配，并由 PDF.js 取得范围与页面坐标。旋转页、OCR、重复文字及未知坐标降级为页码或原件。
- 新 PPTX 解析依据演示关系清单核对幻灯片顺序，包括带章节和自定义幻灯片文件名的演示文稿。旧索引或缺失清单时可以打开原件，精确页号需要重新解析并发布。原生 XLSX 在行列与原工作表一致时显示命中的单元格范围。旧版本、其他解析器或无法核对的表格降级为工作表或原件。
- 每次打开引用会重新核对当前来源。来源页提供通往文档详情和解析证据的入口。全文结果按文档版本打开原件。图谱工作室的来源链接指向文档详情。无法确定精确位置时，界面提示按原件核对。

## 历史 R0 评测

PDF 预览新增前端依赖，改变了项目锁文件。CI 复用主分支的历史协议校验，并单独构建和测试当前版本。实际模型评测沿用当前预算规则和对应协议。

## 公网网页导入

使用生产抓取器的预检重新检查 example.com 和 IANA，两个样本均得到 `blocked_nonpublic_dns`。按 2026-12-02 的决定，公网正例暂缓，地址及重定向保护继续生效。[既有网页验收](ingestion-web-acceptance-report.md)
