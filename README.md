# SimpleHarness
最简易的harness, 为了最节省token
不是为了省钱, 是为了本地稠密模型可用

## 默认
默认状态无参启动拉起一个http服务

## 万物皆技能
`skills/` 路径下只放`.py`文件
文件名就是技能名
每个`.py`自包含技能描述和执行入口

## 架构边界
harness只提供最基础接口支持
Agent的业务功能全部在前端实现
目录`.agent/`下包含`conversation/`,`sessions/`,`logs/`,`AGENTS.md`
shell技能真实执行且不做沙箱隔离（预期设计，单机单用户场景，网络边界由只监听127.0.0.1保障）

## 会话与账本持久化
- 工作态（`.agent/conversation/<timestamp>.json`）：全量消息快照，每条新消息即时落盘，并在发送前按 `compact-ratio` 判定超限时先折叠最老的超长工具结果、仍超限再把最近 3 轮之前的历史压成交接摘要，用于恢复前端与提供当前窗口上下文。
- 账本流（`.agent/sessions/<timestamp>.jsonl`）：仅追加（append-only）的不可变事件账本，逐条保留历史提问、思考、工具调用与回复，不受 80% 压缩影响，用于离线追溯与全量审计。
- 分支对话树（Git Graph）：账本节点附带 id 与 parent 指针构成 DAG，前端左侧侧边栏可视化呈现历史分支；点击任意历史节点即可 checkout 恢复该快照，发起新提问自动分叉生成新分支。
- 空输入重发：输入框为空且末尾节点是 user 时，直接用现有 messages 重跑一轮，在同一 user 节点下分叉出新回复，账本不重复记 U。
- 原位编辑：单击历史气泡可改正文或思考并落盘；编辑作为 `edit` 事件追加进账本，加载图谱时回放，账本仍保持只追加不重写。
- 保证轮次完整：每条新消息即时通过原子替换（唯一临时名 + `os.replace`）落盘；客户端断开不打断生成，后续消息仍会继续写入。
- 零内存黑箱：服务端不保留全局会话状态，只提供文件读写，格式与 OpenAI messages 原生同构；进程内唯一的共享状态是"此刻哪些会话在跑"的瞬时登记表，重启即归零，不承载任何会话数据。

## 系统提示
`AGENTS.md`就是system段, 排在最前: `AGENTS.md` -> 技能清单 -> 压缩交接单(若有) -> 用户对话正文
技能清单由启动时遍历`skills/`生成, 文件名即技能名, `desc`即说明
`AGENTS.md`不写死有哪些技能
`AGENTS.md`必须纯英文

## 上下文
用量显示在页面底栏, 每次发送前按`config.json`的`compact-ratio`(默认0.8)判定已用量是否超限: 先折叠最老的工具结果(只改工作态, 账本原文不动), 仍超限则保留最近3轮完整对话, 把更早历史压成一条system交接单(压缩告知 + 首轮指令 + 交接摘要 + 近三轮指令), 交接单存进工作态且固定在主system之后
用量只有两个来源: 上游每轮回报的真实`usage`由服务端钉在该轮 assistant 节点的`_usage`上, 随工作态与账本一起落盘, 刷新恢复(`restore`)与切分支(`checkout`)都直接读回它; 只有一条`_usage`都没有时才退回`estimateTokens`估算, 估算与真实发送载荷同构(不计已被`cleanMsgs`剥离的`reasoning_content`, 图片每张折2600字符, 整体2.5字符/token)

## 并发与刷新重连
同一会话同一时刻只准跑一轮: `/chat` 命中在跑的会话直接 409, 从源头杜绝两轮结果互相覆盖
`GET /status/<name>` 回报该会话此刻是否在跑; 刷新后的页面据此锁住发送按钮并每 1.5s 拉一次工作态快照增量重绘, 跑完自动解锁并回填真实用量

## 消息内容
上游已声明`multimodal`和`image`/`video`输入
`messages`的content是原样透传的, 数组形式不会被`main.py`破坏
缺的是前端入口: 图片要编码成`image_url`的content part才能进来

## 上游
`config.json`声明节点配置（host、api-key 与 current-llm），模型名启动时优先从 server.model 读取或问 `/models`
思考强度用顶层`reasoning_effort`: `none`/`low`/`high`/`xhigh`, 关闭思考用`none`
思考开启时首字约5s; 关闭时不吐reasoning增量, 工具轮次期间可静默约2min

## 已定
日志和对话不做清理
`tool-output-limit`按字符算, 不改字节
shell不做沙箱隔离, 真实执行
正经测试时另开`tests/`, 现在不开
`timeout`上限进config, 默认60分钟
markdown渲染要做
前端表现类问题(角色标签之类)不再询问, 直接定
