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

## 引用项目代码

在 **运行台 → 项目文件** 中打开文件，选中要讨论的几行，按 **Ctrl+L**。工作台会打开主项目的 Agent 对话，并在输入框上方添加引用卡片。返回运行台可以继续添加其他文件的片段。点击卡片检查内容，点击 **×** 移除。写好问题后按 **Ctrl+Enter** 才会发送。引用不会打开文件编辑或场景控制权限。

| 要引用的内容 | 操作 |
| --- | --- |
| 选区 | 按 **Ctrl+L** 或右击选择 **引用选区到 Agent**。每个选区单独保留文件路径、起止行列和原文 |
| 整个文件 | 清空选区后按 **Ctrl+L**，或右击文件树中的文件选择 **引用整个文件到 Agent** |
| Rust 函数、方法或类型 | 在函数体或类型内部右击，选择 **引用所在函数或类型到 Agent**。要引用调用处对应的定义，先按 **F12** 跳过去。rust-analyzer 不可用时会尝试从当前文件的语法树中定位 |
| Lore 差异 | 在文件预览打开 **查看 Lore 差异**，或在 **版本** 页选择主项目的文件或检查点。点击 **引用差异到 Agent**，也可以在差异正文聚焦时按 **Ctrl+L** |

引用保留添加时的内容。文件变化后如需最新内容，请移除旧卡片，刷新预览并重新引用。进入 Bevy 或标准库源码后也可引用，卡片会标明只读依赖。代码引用与普通附件共用每轮 8 个附件、文本合计 256 KiB 的限制，超限时整批不添加，可以改选较短的片段。

各工作区的草稿相互隔离。引用主项目源码会切回主项目。ChatGPT 与 DeepSeek 分别保留草稿，请在发送前确认当前服务、对话及代码中没有敏感信息。

## 引用项目资产

在 **资产** 页选择以下任一操作，内容会加入主项目 Agent 草稿。点击卡片可以预览，点击 **×** 移除。检查当前服务和附件后手动发送，引用操作不会自动发送或开启编辑权限。

| 操作 | 加入草稿的内容 |
| --- | --- |
| 右击文件 → **引用到 Agent** | 项目相对路径、Bevy 加载路径、类型和大小。不会附上原始二进制文件 |
| **依赖关系 → 引用依赖到 Agent** | 文件信息和最多 24 条静态分析结果，可能包含材质槽位、源码位置、重复贴图和缺失项 |
| **原生材质 → 引用材质到 Agent** | 当前参数、适用的模型材质索引和贴图路径。ChatGPT 和 DeepSeek Flash 可附带与参数匹配的 PNG，Pro 只附文本。渲染失败时附上经筛选的错误摘要 |

暂停预览后修改了参数，如果需要对应画面，请先点 **更新预览** 并等画面更新。修改后重新引用才能更新草稿中的内容。引用与普通附件共用下方的数量和大小限制。

发送后，Agent 可通过 `bevy_read` 按工作区相对路径读取最多 1 MiB 的 UTF-8 文本，包括 `.wesl` 和 `.gltf`。这两种格式仅供读取，`bevy_edit` 不能写入。

## 添加文件和图片

点击 **Agent → 附件** 多选文件，或将文件拖入对话区。也可以在输入框按 **Ctrl+V** 粘贴截图。点击附件预览，点击 **×** 移除。按 **Ctrl+Enter** 发送。如果新对话只发附件，Agent 会默认分析附件，左栏用文件名作为对话标题。

| 内容 | 可用模型 | 每轮限制 |
| --- | --- | --- |
| UTF-8 文本，如 Rust、WGSL、TOML、JSON、Markdown 和日志 | ChatGPT、DeepSeek Flash 和 Pro | 文本合计 256 KiB |
| PNG、JPEG、WebP、GIF | ChatGPT、DeepSeek Flash | 每张 5 MiB |

每轮最多 8 个附件，合计不超过 10 MiB。暂不解析 PDF、Office 文档和压缩包。Pro 草稿含图片时，切换到 Flash 或移除图片后即可发送。切换 ChatGPT 和 DeepSeek 时，两边的草稿分别保留，关闭项目后清空。

发送时，所选服务会收到文件名和内容。附件不会自动导入项目，也无需开启编辑权限。请先检查文件和截图中有没有密钥或隐私信息。对话记录中的附件只显示名称和大小。

- ChatGPT 的本地会话仅记录附件名称、类型和大小，续聊需要原文件时请重新添加。
- DeepSeek 的 DSH 会在本机项目对应的私有目录保存文本内容和图片。图片可供续聊使用，删除会话后 DSH 的共享图片缓存可能仍会保留。

## 共用的项目工具与对话

ChatGPT 和 DeepSeek 在编写或更新游戏开发文档时默认使用 **Foam Markdown**。各工作区的新对话、续聊都适用。直接说“把闪避规则写进战斗文档，并补到玩法总览里”即可。Agent 会参考已有目录、标题和链接，用 `[[战斗#闪避]]` 等双链串联相关内容。新建一套文档时默认以 `docs/index.md` 为总览。需要其他格式或路径时，在当次请求中指定即可。

在 [游戏文档](usage.md#在文档页和-agent-对话) 点击 **文档 Agent**，可直接使用主项目对话，选择模型、引用文档、追问和修改。整篇引用只带入工作区相对路径，章节引用还带入标题，选文引用会附上所选文字。这些信息随消息发送并进入对话记录，Agent 可用文件工具读取最新正文。发送前请检查选文中是否含有敏感信息。

侧栏默认只读，勾选 **生成修改建议** 可在本轮为主项目的 Markdown 文档提出修改。侧栏只提供项目查询、文件读取和可选的文档建议工具。收起侧栏、切换模型或对话后，需要建议时请重新勾选。点击放大按钮可以在 **Agent** 页继续同一对话，发送前请核对该页的权限。

无论从哪个页面发起，文件工具对 `.md` 的新建和修改都要在[文档页逐篇审阅](usage.md#审阅-agent-的修改)。原文和建议暂存在本机应用数据目录，处理后移除。停止任务或删除对话不会自动处理已生成的建议。每条建议都会标明所属工作区。

- **Agent** 页默认允许读取项目文本、执行 Cargo 任务、查询 BRP 和获取游戏画面。**允许编辑文件** 开放新增文本文件和唯一匹配替换，其他受支持的文本文件会直接写入。**允许控制场景** 开放暂停、单步、恢复、修改组件、创建和删除实体、模拟输入。两项权限可在下一轮分别调整。Cargo 能执行构建脚本和项目代码，这些开关无法隔离恶意项目。请仅处理可信代码，并用版本控制审阅变更。
- 可尝试“分析这个目标的插件和系统调度，运行检查并解释第一个编译错误”。开启编辑后可继续要求“修复该错误并重新检查”。也可以要求“运行当前示例，报告实体数量和相机信息，然后停止”。工具动态显示在对话里，Cargo 结果保存在运行历史。
- 每轮使用独立的 MCP 进程，轮次结束时清理该轮启动的游戏。主项目要跨轮次观察场景，先在运行台按 **F5**，等 BRP 连接后进入 Agent。**停止** 会中断本轮，不会撤销已经完成的文件修改。
- **Agent** 左栏按最近活动列出当前 Cargo 工作区的对话，包括旧版已保存的 DSH v4 会话。使用 **Ctrl+K** 搜索标题，点击对话恢复上下文，或点击 **新对话** 从头开始。输入框上方可切换目标。切换对话保留本次打开项目期间的草稿，重启后重新打开上次选择的对话。如需管理标题或删除对话，点击对话旁的 **…**。删除会永久移除本机这条对话，保留项目文件和独立的运行历史。
- DeepSeek 和 ChatGPT 各自保留会话。在两种服务间切换时会打开新对话，旧对话仍在左侧列表。选择旧对话会恢复对应的服务。WebView 仅记住项目的模型与对话选择，对话正文保存在 `%LOCALAPPDATA%\dev.bevyharness.desktop\agent` 下各项目的私有目录中，可能含源码和日志。
- DeepSeek 使用独立 DSH 的会话文件。ChatGPT 在 `sessions/chatgpt/` 下记录公开的问答文本、目标和工具名。续聊最多回传最近 48,000 个文本字符，不复用前一轮的权限。这里的本地对话列表与 ChatGPT 网站的历史相互独立。

## 预览 ATOM 插件接入

在 **Agent** 页选中游戏的主程序，可以问“这个游戏能接入 ATOM 地形吗？会新增哪些文件？”ChatGPT 和 DeepSeek 都可以用 `bevy_atom` 查询。无需开启文件编辑或场景控制。文档侧栏不提供此工具。

先用 `bevy_project` 查找目标键。假设目标为 `demo/bin/demo`，传入 `{"target":"demo/bin/demo"}` 可分别预览技能、数据表和地形。只查地形时传入 `{"target":"demo/bin/demo","plugin":"terrain"}`。可选的 `plugin` 还支持 `ability` 和 `data`。

结果的 `plugins` 按插件名分组，包含接入状态、诊断、版本、依赖插件、本次需复制的 crate、入口、文件相对路径和是否支持自动注册。工具不返回 ATOM 源码目录或源码内容。每项都按当前项目独立计算。安装一个插件后，请刷新项目再查询其余插件。

预览不会写文件。需要安装时，等待 Agent 本轮结束并停止运行中的任务，再到[工作台插件面板](plugins.md)核对接入计划并确认。

## 并行开发

Agent 默认在主项目工作，无需安装 Lore。要同时试验两种改法，或让多个 Agent 分别修改同一个文件，可以从同一个检查点创建多个独立工作区。每个新工作区都是同一 Lore 仓库的独立实例，使用本机默认共享存储和单独的 `agent-<工作区名>-<标识>` 分支。

1. 在工作台根目录运行 `npm run lore:install` 安装 [Lore CLI](usage.md#用-lore-管理游戏版本)。已有游戏尚未启用 Lore 时，进入 **版本 → 主项目**，点 **启用本机 Lore**。把 `Cargo.toml`、源码和所需资产保存到检查点，确认 **文件变更** 已清空。需要做视觉回归时，先在主项目[建立视觉基准](usage.md#多实例与自动化视觉回归)。
2. 在 **Agent → 新建 Lore 工作区** 核对分支和检查点，分别创建 `combat` 和 `ui`。名称可用 1 到 36 个小写字母、数字、连字符或下划线。工作区保存在游戏的同级目录，例如 `demo-agent-combat`。也可以运行 `bevy-harness.exe --agent-copy D:\games\demo combat` 后重新打开主项目。该命令与 Agent 页的创建条件相同。
3. 选中一个工作区，选择模型、目标和本轮权限后发送任务。切到另一个工作区继续发任务，之前的 Agent 在后台运行。每个工作区同时执行一轮，编辑权限默认关闭。工作台会拒绝第二个 Agent 同时占用同一工作区的编辑权限。
4. 可要求 Agent “重跑所有视觉基准，报告每项的实际差异和阈值，查看失败截图并说明原因”。独立工作区只能连接自己启动的托管实例。游戏、截图、构建目录、对话和运行历史按工作区区分。**任务** 页可按工作区停止 Agent，回到对应标签的 **运行结果** 查看已结束任务的日志、截图和结论。
5. 在 **版本** 页切换工作区，检查变更和历史，或从 Agent 工具栏打开编辑器。将审阅通过的改动保存为检查点。停止运行任务，等 Agent 完成后，进入 [**版本 → 分支合并**](usage.md#将工作区分支合入主项目)，选择来源工作区，核对差异并处理冲突。只有你确认后才会合入主项目，来源工作区和分支会保留。

要保留手头的改动并试验旧版，可在 **版本 → 主项目** 选择历史检查点，点 **恢复到新工作区**。主项目未暂存的变更会留在原目录。无论从哪个入口创建，工作台都从所选检查点取出游戏文件。共享引擎沿用原路径，项目独立引擎的源码和已批准的视觉基准从当前主项目另行复制，之后不会自动同步。

**已登记的旧副本仍可打开**，工作台不会自动迁移或覆盖已有目录。没有启用 Lore 时，工作台不会通过复制游戏目录来创建新工作区。

独立构建需要额外磁盘空间。各工作区仍共享机器资源。只运行可信项目，游戏自己使用的固定网络端口、绝对路径和外部服务需要另行区分。

### Agent 与 Lore

在启用 Lore 的项目中，可以问“本次变更涉及哪些 Rust 文件？检查玩家移动代码的差异”。内置 Agent 用 `bevy_lore` 查看当前工作区的分支、版本和可读文本变更，`offset` 用于翻页，指定 `path` 可查看单个变更文件的差异。它不会返回历史提交说明。

在独立的 Lore 分支上开启 **允许编辑文件** 后，可以明确要求“完成修改并验证后，把本轮改动的源码保存为检查点”。`bevy_checkpoint` 只接受本轮通过 `bevy_edit` 写入、原先干净且没有被其他操作改写的文本文件。主项目、普通外部 MCP 和文档侧栏没有此工具。其他改动仍由你在版本页选择和提交，Agent 不会自动合并、推送或切换主项目的版本。

## 查询和编辑运行中的游戏

在 **运行台** 按 **F5**，等 **BRP 已连接** 后进入 **Agent**。有多个游戏时，先在 **任务** 选中要检查的实例。ChatGPT 和 DeepSeek 都能读取当前连接。可以直接问“游戏现在处于哪个状态，虚拟时间暂停了吗？”或“找出 Player 的父级、子实体、碰撞体和当前坐标，列出 Update 中移动系统的依赖”。使用文档侧栏时不提供场景工具。

游戏使用带资产检查的 `harness` 引擎时，可让 Agent 查询“哪个实体在使用这张贴图，它还用了哪些材质？”。只读工具 `bevy_brp` 支持 `{"method":"assets.inspect","params":{"path":"models/FlightHelmet/FlightHelmet.gltf"}}`，使用相对于 `assets/` 的路径，省略子资产标签。再用返回的完整实体 ID 查询，例如 `{"method":"assets.inspect","params":{"entity":"12v0"}}`。结果包含组件、槽位、路径、标签和可识别的材质索引。无需开启场景控制。

以下是只读工具 `bevy_scene` 的常用参数。列表返回 `total`、`offset` 和 `items`，用 `search` 搜索名称或类型，用 `offset` 翻页。`limit` 默认为 25，最多 100。实体 ID 要保留代数，示例中的 `12v0` 需要换成当前实例返回的完整 ID。

| 想查的内容 | 参数示例 | 如何读结果 |
| --- | --- | --- |
| 实体与组件 | `{"view":"entities","search":"Player"}`、`{"view":"components","entity":"12v0"}` | 先取 ID，再列出组件。添加 `component` 完整类型名查看值。不指定实体时列出已注册的反射组件，指定类型可看元数据 |
| 父子层级 | `{"view":"hierarchy","entity":"12v0"}` | `ancestors` 从根到直接父级，`children` 是按场景顺序排列的直接子实体。用 `component` 筛选也可看到不具备该组件的祖先 |
| Resource | `{"view":"resources","search":"Score"}` | `present` 表示当前是否存在，旧引擎无法判断时为 `null`。`registered` 表示是否注册反射。把返回的 `resource` 传回同一视图可读值 |
| 调度与系统 | `{"view":"schedule"}`、`{"view":"schedule","schedule":"PostUpdate","search":"propagate_transforms"}` | 先列标签，再查系统和系统集。`dependencies` 从 `from` 指向 `to`，`membership` 说明集合包含关系。两者都保留指向当前页以外的端点 |
| 碰撞体、摄像机、光源 | `{"view":"colliders"}`、`{"view":"cameras"}`、`{"view":"lights"}` | `matched` 列出命中的组件，`components` 包含能序列化的值和局部 `Transform`。全局环境光单列在 `globalAmbientLight` |
| 游戏状态 | `{"view":"state"}`、`{"view":"state","resource":"game::Score"}` | `items` 列出当前 `State<S>` 和名为 `GameState` 的资源。另有应用信息、世界统计、诊断、单步状态和可用时的 `virtualTime`。可加项目自己的资源名 |

碰撞体按组件类型名识别，如 `Collider`、`BoxCollider`、`Collider2d`。项目使用其他命名时可传 `component` 完整路径。引擎能列出类型但无法反射的碰撞体只计入 `unreflectedCounts`，这个统计覆盖整个世界。组件存在但缺少序列化值时，可用 `components` 视图按 ID 和类型检查。自定义类型需注册反射才能读取字段。使用 Bevy 状态机时，可为实现了 `Reflect` 的状态注册 `app.register_type_mutable_state::<Gameplay>()`。没有读到状态值时不能据此判断游戏处于哪一关。

**允许控制场景** 默认关闭。启用后可以要求“在当前场景创建名为 Probe 的实体，挂上 Transform，把 translation.x 改成 3 并读回”。`bevy_brp` 使用以下方法，外部 MCP 需要显式启用 `--control`。

| 方法 | `params` 示例 |
| --- | --- |
| `world.spawn_entity` | `{"components":{"bevy_ecs::name::Name":"Probe","bevy_transform::components::transform::Transform":{"translation":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]}}}` |
| `world.mutate_components` | `{"entity":"12v0","component":"bevy_transform::components::transform::Transform","path":"translation.x","value":3}` |
| `world.despawn_entity` | `{"entity":"12v0"}` |

创建后用返回的 `entity` 在同一实例读回。**删除父实体可能连带删除子实体**，请先核对层级和关系。场景操作立即影响运行中的游戏，不会改写项目源码。正在运行的系统也可能在下一帧覆盖字段。查询结果会交给当前选择的模型服务，请避免在可读取的字段中存放敏感信息。

## 游戏画面验证

可在运行台按 **F5**，等 **BRP 已连接** 后告诉 Agent “截取当前游戏画面，检查角色是否出现在相机视野里”。也可以让它“离屏运行当前目标，截取第 120 帧，与上次测试同一帧比较并解释变化”。截图由本地引擎生成，调用工具时会把 PNG 交给当前所选服务的运行时。处理敏感画面前请注意这一点。视觉判断需要支持图像输入的模型。

- 实时取图用 `bevy_screenshot`，参数为 `{}`。定帧测试先用 `bevy_start` 传入 `{"target":"bevy/example/3d_scene","mode":"frame","headless":true,"capture":true,"frames":120}`。轮询 `bevy_status`，确认任务成功且有 `summary.screenshot` 后，将 `summary.id` 作为 `bevy_screenshot` 的 `id`。历史任务也可通过 `bevy_history` 查找。
- 截图工具的 `baselineId` 可指向同一工作区的历史截图或以 `ref-` 开头的已批准基准。工具分别返回 PNG 和包含帧号、尺寸、纯色标记及差异统计的文本。优先选同一目标、尺寸和帧号，结合 `image.solid` 和 `comparison.changedPercent` 判断。自动化回归只接受已批准的基准。
- 当前内置运行时可向 ChatGPT 和 DeepSeek Flash 传递游戏图像。DeepSeek V4 Pro 只收到文本统计，可用于核对帧号和差异比例。需要辨认角色、界面或遮挡关系时请选择支持看图的模型。
- 调用 `bevy_brp` 的 `stepping.status` 可查看暂停状态及下一个系统。勾选 **允许控制场景** 后，可使用 `stepping.enable` 暂停、`stepping.step_frame` 运行一个系统、`stepping.continue_frame` 运行至本轮结束或下一个断点、`stepping.disable` 恢复。每次操作后重新查询状态。调试结束时恢复原来的暂停状态。
- 用 `bevy_brp` 调用 `harness.performance` 读取最近最多 240 帧的统计和 ECS 计数，调用 `harness.camera_status` 查看可用视角。`harness.pick` 的参数 `{"x":0.5,"y":0.5}` 表示当前游戏画面中心。坐标从截图左上角开始，范围为 0 到 1。拾取按当前场景计算，命中后可用返回的 `entity` 查询组件。这三项只需读取权限。
- 开启 **允许控制场景** 后，使用 `harness.camera` 并传 `{"action":"enable","session":"debug-view-1"}`。实际使用时请为每个会话生成独立的 UUID。后续请求沿用该 `session`、返回的 `camera` 和同一任务的 `runId`。用 `focus` 搭配 `entity` 聚焦，`pan` 或 3D 的 `orbit` 搭配 `dx`、`dy` 移动，`zoom` 搭配 `delta` 缩放。取图后用 `disable` 释放相机。连续 8 秒没有控制命令或 `heartbeat` 时自动释放。

## 创作并导入美术资产

1. 在工作台打开游戏，在 **Agent** 选择目标和模型。点击输入区的 **美术工具**，查看本机 Blender 和 FFmpeg 是否可用。Windows 可自动发现 Blender Foundation 的常规安装目录。其他安装方式可将可执行文件所在目录加入 `PATH` 后重启工作台。两款工具可以单独使用。
2. 勾选 **本轮允许编辑文件** 和 **本轮允许创作并导入资产**，点击 **应用**。编辑权限允许修改项目源码和清单。在弹窗中临时开启的权限只对下一次发送有效，切换模型、对话或目标时也会清除。原本在输入区勾选的文件编辑权限仍由输入区控制。
3. 可以点击松树示例，或直接描述需求。例如“用 Blender 做一盏低多边形路灯，给灯头添加轻微摆动动画。导入当前项目，把它放到主场景的路边，检查能否编译。”只想生成文件时可说“渲染透明背景的宝石图标，再用 FFmpeg 缩放到 128 × 128，仅导入资产，不修改游戏代码”。

Blender Python API 支持基本几何体、自定义顶点与面、位置、旋转、缩放、倒角、材质和变换关键帧。模型按 Z 轴向上、米和角度描述场景，GLB 导出为 Y 轴向上。透明精灵以第一帧渲染为 512 × 512 的 PNG。FFmpeg 读取该包 `assets/` 下的静态 PNG，输出宽高各为 1 到 2048 像素。

工具在临时目录生成并检查文件，再新增到所选 Cargo 目标所属包的 `assets/generated/`。同名文件保留。导入结果含工作区相对路径、供 `AssetServer` 使用的路径和加载代码。要让资产出现在游戏里，明确要求 Agent 将加载代码接入场景。使用自定义资源根目录的项目需要相应调整。停止任务会保留已经导入的文件和已完成的源码编辑。

### 用 Computer Use 调整造型

在同一弹窗勾选 **本轮允许 Computer Use**。例如“先在 Blender 草稿中查看正面和顶面，选中树冠，把树冠稍微向上移，再导出 GLB”。Agent 可在新开的专用 Blender 窗口中查看 3D 视口、点击选择、拖动环绕、滚轮缩放、切换视角，以及按轴移动、旋转和缩放。它无法通过这个工具操作其他窗口或截取整个桌面。请勿在该窗口打开自己的文件或输入私密信息。

视口截图和物体状态会交给本轮所选服务的运行时处理。支持图像的模型可接收截图，文本模型可使用物体中心坐标、选中状态和变换数据。DeepSeek 的 DSH 本地会话可能保留工具结果。无需视口时可只允许后台创作。新草稿会替换旧草稿，导出或结束本轮后关闭专用窗口，未导出的更改不会保留。

## MCP 工具

在 **Agent → MCP 配置** 选择 JSON 或 Codex TOML，复制到客户端并重新加载。工作区、工具链或 BRP 端口变化后重新生成配置。

同一可执行文件支持 `--mcp --project <目录> [--toolchain default|stable|nightly] [--port 15702] [--control]`。客户端通过标准输入输出发送换行分隔的 JSON-RPC 消息。无需先打开桌面端或配置模型密钥。

默认提供下表的十一个工具。内置 Agent 还会用 `--agent-read` 启用 `bevy_files` 和 `bevy_read`，或用 `--agent-edit` 额外启用 `bevy_edit`。文件工具使用相对于 Cargo 工作区的路径，跳过隐藏目录、构建产物和符号链接，文本文件上限为 1 MiB。

| 工具 | 用途 |
| --- | --- |
| `bevy_project` | 检索目标，每页 50 条，支持 search、offset。修改清单后传 refresh=true |
| `bevy_atom` | [只读预览 ATOM 插件接入](#预览-atom-插件接入)，必填 `target`，可选 `plugin` |
| `bevy_source` | 读取工作区内所选目标的 Rust 入口文件，最大 1 MiB |
| `bevy_start` | 以 run、check、test 或 frame 模式异步启动任务，已有任务时用 `parallel: true` 另开实例。目标的 `trace` 非空时，run 和 frame 可加 `perfetto: true` 采集性能数据 |
| `bevy_status` | 用 list: true 列出会话内任务，指定 runId 获取状态、brpPort 和增量日志。每个任务独立记录 after，waitMs 最长 15000 毫秒 |
| `bevy_stop` | 用 runId 停止当前会话的一个任务 |
| `bevy_history` | 查看已完成任务，指定 id 读取最后 150 行日志 |
| `bevy_brp` | 查询实体、资产引用、关系、系统调度、资源、诊断、注册信息或执行显式启用的控制操作 |
| `bevy_screenshot` | 获取实时或历史游戏 PNG，可传入 baselineId 做像素比较 |
| `bevy_regression` | 传入 {} 列出已批准的视觉基准，传入 baselineId 重跑该项，可选 parallel: true |
| `bevy_scene` | [按视图查询实时游戏状态、ECS 和系统调度](#查询和编辑运行中的游戏)，只读 |

将启动结果的 `id` 作为实时操作的 `runId` 传给状态、停止、场景查询、BRP 和截图工具。存在多个活动任务时，未指定编号的实时请求会被拒绝。查看归档截图时用 `id`。回归判定见 `summary.regression`。工具不能修改基准。使用 `--isolated` 启动的进程只使用本会话的动态连接，构建目录固定在所选项目内。

代理可以先用 `bevy_project` 搜索 `bevy/example/server`，再调用 `bevy_start` 传入 `{"target":"bevy/example/server","mode":"run"}`。通过 `bevy_status` 确认启动后，调用 `bevy_brp` 传入 `{"method":"world.query","params":{"data":{}}}`，再将返回的实体 ID 交给 `world.inspect`。结束时调用 `bevy_stop`。

要采集性能数据，可将 `{"target":"bevy/example/server","mode":"frame","frames":45,"perfetto":true}` 传给 `bevy_start`。结束后，`bevy_status` 和 `bevy_history` 会在 `summary.trace` 返回原始字节数、计时事件数和是否部分采集。跟踪正文留在本机，在对应项目的 **历史** 中打开或导出。

检查关系时，把 `{"entity":"1v0","include_relationships":true}` 中的 ID 换成实际值，作为 `world.inspect` 的 `params`。支持该扩展的应用会返回 `relationships`。查询调度时先调用 `schedule.list`，再把可用的标签传给 `schedule.graph`，例如 `{"method":"schedule.graph","params":{"schedule_label":"Update"}}`。结果中 `schedule_data.dependency` 是执行依赖，`schedule_data.hierarchy` 是集合包含关系。这些查询无需 `--control`。

默认只允许读取 BRP 数据。显式添加 `--control` 才会开放暂停、单步、恢复、`harness.camera`、`world.mutate_components`、`world.spawn_entity`、`world.despawn_entity`、`input.key`、`input.click` 和 `input.type`。此限制仅约束 BRP 工具。启动 Cargo 会执行项目代码，务必选择可信项目。客户端只连接本机端口，不会校验该端口的应用是否来自当前项目，写入前应确认应用身份。
