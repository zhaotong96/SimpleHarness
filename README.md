# SimpleHarness
最简易的 harness, 最省 token; 不为省钱, 为本地稠密模型可用。

## 默认
无参启动拉起 http 服务。

## 万物皆技能
`skills/` 只放 `.py`, 文件名即技能名, 每个文件自包含技能描述与执行入口。

## 架构边界
harness 只提供最基础接口, Agent 业务功能全部在前端。
`.agent/` 下含 `conversation/`, `sessions/`, `logs/`, `AGENTS.md`。
shell 技能真实执行、不做沙箱隔离 (预期设计, 单机单用户, 仅监听 127.0.0.1 保障网络边界)。

## 会话与账本持久化
- 工作态 (`.agent/conversation/<timestamp>.json`): 全量消息快照, 每条新消息即时落盘; 发送前按 `compact-ratio` 判定超限: 先折叠最老超长工具结果, 仍超则把最近 3 轮之前的历史压成交接摘要。用于恢复前端与当前窗口上下文。
- 账本流 (`.agent/sessions/<timestamp>.jsonl`): 只追加的不可变事件账本, 逐条保留提问、思考、工具调用与回复, 不受压缩影响, 供离线追溯与审计。
- 分支对话树 (Git Graph): 账本节点带 id/parent 构成 DAG, 前端左侧侧栏可视化; 点击任意节点 checkout 恢复快照, 新提问自动分叉。
- 空输入重发: 输入框为空且末尾是 user 时, 用现有 messages 重跑一轮, 在同一 user 节点下分叉, 账本不重复记 U。
- 原位编辑: 单击历史气泡可改正文或思考并落盘; 编辑作为 `edit` 事件追加进账本, 加载图谱时回放, 账本仍只追加不重写。
- 轮次完整: 每条新消息即时经原子替换 (唯一临时名 + `os.replace`) 落盘; 客户端断开不打断生成, 后续消息仍会继续写入。
- 零内存黑箱: 服务端不保留全局会话状态, 只做文件读写, 格式与 OpenAI messages 原生同构; 进程内唯一共享状态是"哪些会话在跑"的瞬时登记表, 重启归零, 不承载会话数据。

## 系统提示
顺序: `AGENTS.md` -> 技能清单 -> 压缩交接单 (若有) -> 用户对话正文。
技能清单由启动时遍历 `skills/` 生成, 文件名即技能名, `desc` 即说明。
`AGENTS.md` 不写死技能, 必须纯英文。

## 上下文
侧栏显示用量; 每次发送前按 `compact-ratio` (默认 0.8) 判定: 先折叠最老工具结果 (只改工作态, 账本不动), 仍超则保留最近 3 轮, 更早历史压成 system 交接单 (压缩告知 + 首轮指令 + 交接摘要 + 近三轮指令), 写进工作态并作为 `append` 事件入账本, 供分支检出重放。
上下文窗口取当前模型 `/models` 返回的 `n_ctx` (OpenRouter `context_length`, 本地 llama `meta.n_ctx`), 缺省回退服务器配置; 服务端支持前端透传 `n_ctx` 钉在 `_usage` 上。
用量只两个来源: 上游真实 `usage` 钉在该轮 assistant 节点的 `_usage` 上, 随工作态与账本落盘, restore/checkout 直接读回; 全无 `_usage` 时才退回 `estimateTokens` (与发送载荷同构, 不计被 `cleanMsgs` 剥离的 reasoning_content, 图片每张 2600 字符, 2.5 字符/token)。显示以真实消耗为分子、当前模型窗口为分母, 节点原窗口留在 `title`; 估算值带 `~` 前缀。
思考内容: 快照与账本原样保存; 同一轮工具续问随 `messages` 发回上游, 跨用户轮由 `cleanMsgs` 剥离; 压缩交接摘要不含思考内容。

## 并发与刷新重连
同一会话同一时刻只准跑一轮: `/chat` 命中在跑的会话直接 409。
`GET /status/<name>` 回报是否在跑; 刷新后页面据此锁发送并每 1.5s 拉工作态快照增量重绘, 跑完解锁并回填真实用量。

## 消息内容
上游已声明 `multimodal` 与 `image`/`video` 输入; `messages` 的 content 原样透传, 数组形式不被 `main.py` 破坏。
前端入口: 图片编码成 `image_url` content part。

## 上游
`config.json` 声明节点 (host、api-key、current-llm); 模型名优先取 server.model, 否则问 `/models`。
思考强度用顶层 `reasoning_effort`: `none`/`low`/`high`/`xhigh`, 关闭用 `none`。
思考开启首字约 5s; 关闭时不吐 reasoning 增量, 工具轮次期间可静默约 2min。

## 已定
日志与对话不清理; `tool-output-limit` 按字符不改字节; shell 不做沙箱; 测试另开 `tests/`, 现在不开; `timeout` 上限进 config, 默认 60 分钟; markdown 渲染要做; 前端表现类问题 (角色标签之类) 直接定, 不再询问。

## 规范

高可读性: KISS, 奥卡姆剃刀; 全仓库不为容错和兼容多写任何一行代码; 注释一律中文, 每函数至少一行且随改随维护。
高可维护性: Unix-like 文件标记, 禁止内存状态黑箱; 总是遍历真实文件, 禁止保存全局状态; 配置项全部收进 config.json, 不写在 .py。
展示层: 样式与展示逻辑尽量全写在 style.css, app.js 只保留行为与计算值; 充分利用现代 CSS 特性 (field-sizing、translate、calc 变量、生成内容), 不得把展示逻辑堆进 app.js; CSS 变量是布局与色盘的唯一事实源。
根目录只放 harness 文件; Agent 的文件内容一律在 `.agent/`。
自定义村规必须在 `.agent/AGENTS.md` 声明, 不靠报错文案反推; 规则写指示 (Directives) 而非机制说明, 严禁硬编码运行时配置数值。
`skills/` 只放技能文件, 不放别的 `.py`; 技能代码必须按契约写, 崩了自负。

## TODO

### 会话与上下文
- [ ] 对话切换: `/conversation` 已有列表, 前端只加载最新一个
- [ ] 对话删除/重命名接口与 UI
- [ ] 压缩判定移到新提问入列之后, 计入本轮输入与附件
- [ ] 上下文窗口取 provider 端点实际值: 目录 `context_length` 可能高估 (nemotron 标 1M, 端点实际 262k)
- [ ] 思考内容跨轮保留策略: 缓存命中 vs 上下文成本, 需实测
- [ ] 进程被杀时的流式片段: 增量日志, 与 SPEC 极简原则冲突
- [ ] 前端驱动轮次: 与断连续跑承诺冲突, 先定方案
- [ ] 实测一轮真实回复: 核对 `_usage`/`n_ctx` 落盘与压缩后 `~` 估算显示 (OpenRouter 免费额度恢复或有可用付费模型)

### 前端
- [ ] 停止本轮: `busy` 时只能等待, 需要服务端取消机制
- [ ] Markdown 补齐链接、表格、嵌套列表、分隔线
- [ ] 代码块复制按钮与语法高亮
- [ ] 视频输入的前端入口 (上游已声明 video, 前端只编码图片)
- [ ] 统一 `.hidden` 规则, 去掉 `#watch-hint`/`#lightbox` 重复定义
- [ ] 图谱曲线常量 (13/-10) 与 `--row-h` 解耦
- [ ] 图谱节点键盘可达、分界线键盘调整宽度与焦点管理
- [ ] 侧栏宽度/收起状态持久化 (`localStorage`)

### 工程
- [ ] `docs/` 旧架构分析与演进蓝图复核更新或删除
- [ ] 完善 MCP 接口: 最低优先级
