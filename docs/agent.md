# Agent 与 MCP

[返回首页](../README.md) · [运行和场景检查](usage.md)

## 使用 ChatGPT

在 **Agent** 顶部选择 **ChatGPT · Codex**。点击旁边的钥匙图标，或打开 **设置 → ChatGPT**。如果状态为 **已登录**，可以直接发送任务。如未登录，点击 **登录 ChatGPT** 并在浏览器中完成授权，再返回工作台。登录由内置的 Codex 管理，使用当前用户的 Codex 登录状态和账号用量。无需 DeepSeek 密钥或 OpenAI API Key。已有的 API Key 登录无法代替 ChatGPT 登录。

工作台使用固定的 Windows x64 Codex 运行时和 [Codex App Server](https://developers.openai.com/codex/app-server)。每轮都新建临时隔离线程，向它提供当前 Bevy MCP 进程开放的工具。未确认隔离或账号类型时会中止请求。Codex 选择当前账号的默认模型，连接后界面显示实际模型名。账号凭据由 Codex 管理，工作台不读取令牌。详见[官方登录指南](https://developers.openai.com/codex/auth)。

在游戏中勾选 **允许编辑文件** 后，可用下面的任务测试新增示例。此任务会把相关源码和工具结果发给 OpenAI，使用已有登录的 Codex 用量。

> 在 examples/kinetic_orbit.rs 新建一个 2D 星空示例，用代码生成行星、轨道和拖尾。按空格暂停，方向键调速。只新增该示例，保留主程序和清单。刷新项目目标并对新示例执行 Cargo 检查，等待结果。

任务结束后回到 **运行台**，搜索 `kinetic_orbit`，按 **F5** 运行。需要时点击 **重新扫描**。只读问题可关闭文件编辑权限。

## 内置 DeepSeek Harness

Windows x64 本地构建在应用目录的 `agent` 下随附 Node.js 24.22.3、`@deepseek-ai/dsh-sdk-client`、DSH、SDK 协议及 MCP 客户端。DSH 包由 `agent/package-lock.json` 固定到 `0.4.0-rc.1`。桌面端只按应用内的绝对路径执行 Node 和 DSH，缺文件会明确报错。无需全局安装或登录 DSH。运行时使用独立的 `sdk-minimal` 配置，关闭通用终端和文件工具，按当前项目启动同一可执行文件的 MCP 服务。

- 在 **设置 → DeepSeek API** 输入密钥，点击 **保存密钥**。应用会将它存入本机当前用户的 Windows 凭据管理器，条目名为 `dev.bevyharness.desktop/DeepSeek`。保存后输入框清空，重启或切换项目时自动使用。界面只显示保存状态。密钥不会写入项目文件、WebView 本地存储或全局 DSH 配置。
- 选择 **仅本次使用** 可为本项目临时覆盖密钥，点击 **停止使用临时密钥**、切换项目或退出后失效。**更新密钥** 可替换本机所有项目共用的密钥。点击删除按钮并确认即可移除本地凭据。两者都没有时，应用会使用启动时提供的 `BEVY_HARNESS_API_KEY` 环境变量。删除本地凭据不会撤销账户密钥或更改环境变量。
- 保存密钥时不会请求模型。发送任务时，任务内容、模型请求读取的代码及工具返回的日志等会提交给 DeepSeek。请勿将密钥粘贴进对话。

## 共用的项目工具与对话

- 默认允许读取项目文本、执行 Cargo 任务及查询 BRP。**允许编辑文件** 开放新增文本文件和唯一匹配替换。**允许控制场景** 开放修改组件和模拟输入。两项权限可在下一轮分别调整。Cargo 能执行构建脚本和项目代码，这些开关无法隔离恶意项目。请仅处理可信代码，并用版本控制审阅变更。
- 可尝试“分析这个目标的插件和系统调度，运行检查并解释第一个编译错误”。开启编辑后可继续要求“修复该错误并重新检查”。也可以要求“运行当前示例，报告实体数量和相机信息，然后停止”。工具动态显示在对话里，Cargo 结果保存在运行历史。
- 每轮使用独立的 MCP 进程，轮次结束时清理该轮启动的游戏。要跨轮次观察场景，先在运行台按 **F5**，等 BRP 连接后进入 Agent。**停止** 会中断本轮，不会撤销已经完成的文件修改。
- **Agent** 左栏按最近活动列出当前 Cargo 工作区的对话，包括旧版已保存的 DSH v4 会话。使用 **Ctrl+K** 搜索标题，点击对话恢复上下文，或点击 **新对话** 从头开始。输入框上方可切换目标。切换对话保留本次打开项目期间的草稿，重启后重新打开上次选择的对话。如需管理标题或删除对话，点击对话旁的 **…**。删除会永久移除本机这条对话，保留项目文件和独立的运行历史。
- DeepSeek 和 ChatGPT 各自保留会话。在两种服务间切换时会打开新对话，旧对话仍在左侧列表。选择旧对话会恢复对应的服务。WebView 仅记住项目的模型与对话选择，对话正文保存在 `%LOCALAPPDATA%\dev.bevyharness.desktop\agent` 下各项目的私有目录中，可能含源码和日志。
- DeepSeek 使用独立 DSH 的会话文件。ChatGPT 在 `sessions/chatgpt/` 下记录公开的问答文本、目标和工具名。续聊最多回传最近 48,000 个文本字符，不复用前一轮的权限。这里的本地对话列表与 ChatGPT 网站的历史相互独立。

## MCP 工具

在 **Agent → MCP 配置** 选择 JSON 或 Codex TOML，复制到客户端并重新加载。工作区、工具链或 BRP 端口变化后重新生成配置。

同一可执行文件支持 `--mcp --project <目录> [--toolchain default|stable|nightly] [--port 15702] [--control]`。客户端通过标准输入输出发送换行分隔的 JSON-RPC 消息。无需先打开桌面端或配置模型密钥。

默认提供下表的七个工具。内置 Agent 还会用 `--agent-read` 启用 `bevy_files` 和 `bevy_read`，或用 `--agent-edit` 额外启用 `bevy_edit`。文件工具使用相对于 Cargo 工作区的路径，跳过隐藏目录、构建产物和符号链接，文本文件上限为 1 MiB。

| 工具 | 用途 |
| --- | --- |
| `bevy_project` | 检索目标，每页 50 条，支持 search、offset。修改清单后传 refresh=true |
| `bevy_source` | 读取工作区内所选目标的 Rust 入口文件，最大 1 MiB |
| `bevy_start` | 以 run、check、test 或 frame 模式异步启动任务 |
| `bevy_status` | 获取任务状态、brpPort 和增量日志，用最后一行的 n 作为下一次的 after。waitMs 最长等待 15000 毫秒 |
| `bevy_stop` | 停止当前 MCP 会话的任务 |
| `bevy_history` | 查看已完成任务，指定 id 读取最后 150 行日志 |
| `bevy_brp` | 查询 ECS、资源、诊断、注册信息或执行显式启用的控制操作 |

代理可以先用 `bevy_project` 搜索 `bevy/example/server`，再调用 `bevy_start` 传入 `{"target":"bevy/example/server","mode":"run"}`。通过 `bevy_status` 确认启动后，调用 `bevy_brp` 传入 `{"method":"world.query","params":{"data":{}}}`，再将返回的实体 ID 交给 `world.inspect`。结束时调用 `bevy_stop`。

默认只允许读取 BRP 数据。显式添加 `--control` 才会开放 `world.mutate_components`、`input.key`、`input.click` 和 `input.type`。此限制仅约束 BRP 工具。启动 Cargo 会执行项目代码，务必选择可信项目。客户端只连接本机端口，不会校验该端口的应用是否来自当前项目，写入前应确认应用身份。
