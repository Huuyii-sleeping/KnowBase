# M0：目标组件版本与兼容性核对

2026-12-02。以下是本次已读取的官方发布/包元数据，版本为后续实验锁定起点，**不是已安装运行通过**。固定的是 exact tag、版本、制品摘要；实施前按这些固定制品运行测试，不能自动用届时 latest 代替。出处与摘要见[机器清单](../baselines/modernization-m0-2026-12-02.json)。

| 组件                             | 固定候选                        | 核对结果及接入阶段                                                                                                                                                                                                  |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Milvus                           | 3.0.7                           | 官方 release 配套 Node SDK 3.0.11；Docker manifest 包含 linux/arm64、amd64；Apache-2.0。M1 先 FLAT/COSINE/Strong，不以默认 Bounded 作为激活屏障                                                                     |
| Node SDK                         | @zilliz/milvus2-sdk-node 3.0.11 | Apache-2.0，README Node18+；tarball SRI 已核对，包含 TS declarations/CJS 入口。声明支持输出字段、filter、consistency；未运行 Milvus server                                                                          |
| Attu                             | 3.0.2                           | 官方发行支持 Milvus3，含 arm64 制品；2.6 起为专有许可，官方 LICENSE 允许用官方 binary/build，不允许修改/分发源码。本项目只计划独立使用官方发行，不 vendoring；需要改造/再分发时另行判断条款，不视为 Apache 开源组件 |
| LiteLLM                          | 1.112.0                         | PyPI 固定 sdist SHA；Python>=3.10,<3.16，有 arm64 wheel。非 enterprise 核心 MIT，enterprise 目录另有许可。仅独立服务使用，不把业务后端转 Python；M3 固定 Python3.12 或固定镜像，先实现聊天路径                      |
| LangGraph JS                     | 1.7.6                           | MIT，Node>=18；官方 npm tarball SRI 已验证，支持 import/require，但 peer core 要求 ^1.3.4，当前1.2.5不满足，不能直接加包                                                                                            |
| LangChain core / openai          | 1.5.1 / 1.8.6                   | MIT；openai适配要求 Node>=22、core ^1.5.1，core依赖 Zod ^4.6.6。M4 成套升级，不在 M1 更改现有模型适配器                                                                                                             |
| LangChain ollama / textsplitters | 1.3.1 / 1.0.2                   | MIT，peer core ^1.0.0；与上列 core 在声明范围兼容，实际返回/取消仍待 M4 测试                                                                                                                                        |
| BGE / MinerU                     | 维持仓库 manifest / MinerU4.2.3 | M0 不改模型、不下载权重、不切分块策略；BGE 模型修订 e099d4b9cdbd291b1569d416f19aaa6523570bc3                                                                                                                        |

## 与当前项目的差异

当前锁文件 core1.2.5、openai1.5.6、ollama1.3.0、textsplitters1.0.1、Zod4.4.3，TS5.9.3。实际 M0 验证环境 Node24.16.0 arm64，API输出CommonJS；新 LangGraph 虽标注 ESM，package exports 有 require，仍须编译后 Node 加载与依赖组合测试。不要只看 npm install 成功。

本项目 engines 仍允许 Node20，未来 openai1.8.6 要求 Node22+；到 M4 必须同步收紧部署/CI/文档要求并测试 Node24，不能悄悄让支持声明与依赖不符。Attu Linux server tarball 另要求较新的 Node24（发行说明为24.22.1+），不能与当前24.16.0混用；优先官方容器或 macOS 官方 binary，M1 再验证。

## 必须保留的协议

LiteLLM 的固定版 DeepSeek transformation 源码可识别 thinking.enabled/disabled，但这不证明整条代理链透传 Flash、缓存用量、结构化响应和取消已通过。M3 必须用本地上游验证：

- 请求模型 deepseek-flash、thinking disabled、stream false、max_tokens4096 和 temperature0 不被静默丢弃或自动切供应方。
- 401/402/429/5xx、截断、非法JSON和 usage 缺失分别处理，401/402不自动付费重试；网关重试关闭，保留应用当前有界恢复。
- 请求中断及撤权后取消传播，不承诺供应方已取消计费或能撤回已发数据。
- 评测 guard 放在实际供应方发送边界，不能只统计应用到网关这一跳。Proxy 内部重试或 model alias 不得绕过 Flash 限制和硬预算。

Embedding 当前端点也参与空间指纹；如果经代理改变端点，不自动沿用老向量空间，也不默认重新嵌入全库。BGE 是自有 HTTP 协议，不因网关有 rerank 端点就假定可直接连接。

## M0 已做与未做

已做：读取官方 release、npm/PyPI 元数据、固定标签源码/SDK类型、许可证，核对两个 Docker 多架构 manifest，下载两份 npm tarball 到忽略目录并验证 SRI；没有安装到应用依赖。

未做：Milvus/Attu启动、SDK连库、LiteLLM进程或镜像启动、LangChain升级、VLM选型、Nacos/OpenSandbox部署。它们不是 M0 已完成的运行验收。

官方托管文档站 TLS 本轮部分读取失败，已用固定 tag 源码和 npm 发布包核对可确认部分；没有把不可读网页当作验证通过。LangGraph 仓库 README 当前仅转向新位置，不据此宣称持久化恢复可直接复用。M6 需要独立验证检查点存储、错误恢复和每次恢复授权。

## 官方证据入口

- [Milvus3.0.7发布与配套矩阵](https://github.com/milvus-io/milvus/releases/tag/v3.0.7)
- [Milvus Node SDK3.0.11](https://github.com/milvus-io/milvus-sdk-node/blob/v3.0.11/README.md)
- [Attu3.0.2](https://github.com/zilliztech/attu/releases/tag/v3.0.2) · [该版本许可证](https://github.com/zilliztech/attu/blob/v3.0.2/LICENSE)
- [LiteLLM1.112.0元数据](https://pypi.org/pypi/litellm/1.112.0/json) · [许可证](https://github.com/BerriAI/litellm/blob/v1.112.0/LICENSE) · [DeepSeek transformation](https://github.com/BerriAI/litellm/blob/v1.112.0/litellm/llms/deepseek/chat/transformation.py)
- [LangGraph1.7.6元数据](https://registry.npmjs.org/@langchain%2Flanggraph/1.7.6)
- [LangChain core1.5.1](https://registry.npmjs.org/@langchain%2Fcore/1.5.1) · [openai1.8.6](https://registry.npmjs.org/@langchain%2Fopenai/1.8.6)
