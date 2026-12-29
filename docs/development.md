# 开发与验证

[工作台](../README.md) · [使用指南](usage.md) · [Agent 与 MCP](agent.md) · [协作约定](../AGENTS.md)

## 运行环境

Windows x64，Rust MSVC，Visual Studio 的 C++ 桌面开发工具，WebView2，Git 和 Node.js。桌面端使用 Tauri 2、React 和 TypeScript。当前验证环境使用 Node.js 26、Rust 1.101.0。引擎所需最低 Rust 版本以对应检出的 `Cargo.toml` 为准。

```powershell
npm ci
npm run desktop
```

`npm run desktop` 会检查 `agent/package.json` 中固定的依赖，必要时在 `agent/` 下执行独立安装，再运行 Vite 和 Tauri。可用 `npm run agent:install` 修复不完整的运行时。开发服务器监听 `localhost:1420`。编译 Rust 与生成的临时目录已排除在 Vite 监听范围外。

## 本地联调

常规构建从 [qiboda/bevy 的 harness 分支](https://github.com/qiboda/bevy/tree/harness) 浅克隆。共享引擎默认位于工作台根目录的 `engines/harness/bevy`，本仓库的 `target/release` 构建会向上找到源码根目录。单独部署时以可执行文件所在目录为准。该目录需要写入权限。独立引擎位于游戏的 `.bevy-harness/bevy`。后端在复用前核对 Git 来源和当前分支。两个位置不自动复制、拉取或删除对方的内容。

调试构建在共享模式下会查找与 `bevy-harness` 同级的 `bevy`。这条路径用于两边同时修改源码和验证协议。若尚未检出，在工作台根目录运行以下命令。

```powershell
git clone --branch harness https://github.com/qiboda/bevy.git ../bevy
git -C ../bevy status --short --branch
npm run desktop
```

已有检出时先检查工作树和当前分支，避免覆盖其他人的本地改动。当前验证基线为 [官方提交 257d66e43](https://github.com/bevyengine/bevy/commit/257d66e43afe776153eedb680bbf9171cd712f27) 和 [接入提交 7f8736482](https://github.com/qiboda/bevy/commit/7f87364829a809145c23f2251760bd26aea7e542)。分支会继续演进。

### 检查同步状态

工作台和引擎分别提交。引擎的 `main` 跟随官方 `main`。自定义特性、插件和动态端口发现保留在 `harness`。远端别名可能不同，先查看实际地址。以下命令只比较分支，不改变当前工作树。

```powershell
git -C ../bevy remote -v
git -C ../bevy ls-remote https://github.com/bevyengine/bevy.git refs/heads/main
git -C ../bevy ls-remote https://github.com/qiboda/bevy.git refs/heads/main refs/heads/harness
git -C ../bevy log --oneline main..harness
```

同步时先获取官方和个人仓库的最新引用。确认可以快进后更新 `main`，再将新的基线合并进 `harness` 并验证自动接入。分支有独立提交时先审阅差异，不用强推抹掉这些提交。

## 模块与数据流

| 位置 | 责任 |
| --- | --- |
| `src/Launcher.tsx`、`src/main.tsx` | 项目首页、会话级状态、目标选择、快捷键、任务和端口轮询 |
| `src/ContextMenu.tsx`、`src/menu.ts`、`src/context-menu.css` | 右键菜单、键盘导航、选区复制、窗口边界定位。各面板提供针对所点对象的操作 |
| `src/Sidebar.tsx`、`Run.tsx`、`Console.tsx` | 目标浏览、参数、运行输出和编译诊断定位 |
| `crates/harness/src/source.rs`、`src/SourceFiles.tsx`、`Source.tsx`、`CodeView.tsx`、`sourceNavigation.ts`、`useSourceBrowser.ts` | 项目文本目录、CodeMirror 只读预览、Rust 声明查询、文件与位置历史 |
| `crates/harness/src/assets.rs`、`src/AssetPage.tsx`、`AssetPreview.tsx`、`ModelPreview.tsx`、`assets.ts` | 资产目录扫描、受限读取、KTX2 解码、浏览与预览 |
| `crates/harness/src/assets/dependencies.rs`、`assets/dependencies/`、`src/AssetRelationsPanel.tsx`、`assetRelations.ts`、`RuntimeAssets.tsx` | 目录静态依赖、检查、源码定位和运行时双向查询 |
| `crates/harness/src/material.rs`、`material/`、`crates/harness/templates/material_preview.*`、`src/MaterialPreview.tsx`、`material*.ts`、`MaterialPresets.tsx`、`MaterialScene.tsx` | 贴图配对、glTF 材质与模型暂存、常驻 Bevy 离屏预览、参数预设和项目场景帧测试 |
| `src/EcsPage.tsx`、`BrpConnection.tsx`、`Inspector.tsx`、`EntityTree.tsx`、`hierarchy.ts`、`relationships.ts` | ECS 视图切换、连接入口、实体层级与筛选、关系跳转、组件检查与修改 |
| `src/SchedulePage.tsx`、`ScheduleCanvas.tsx`、`schedule.ts`、`schedule.worker.ts`、`scheduleLayout.ts` | 系统调度查询、图结构、后台布局、画布与节点详情 |
| `src/Tools.tsx` | 历史恢复、外部 MCP 配置 |
| `crates/harness/src/plugins.rs`、`src/plugins.ts`、`usePlugins.ts`、`PluginPage.tsx`、`PluginPanel.tsx` | 项目插件发现、清单校验、按项目启停、面板渲染与运行预设 |
| `crates/harness/src/plugins/atom.rs`、`crates/harness/src/plugins/atom/`、`crates/harness/templates/atom_plugin.rs`、`src/AtomPanel.tsx`、`src/AtomInstall.tsx` | ATOM 技能与数据表浏览，数据表、技能和体素地形的依赖预览与游戏接入 |
| `src/AtomScriptView.tsx`、`AtomCanvas.tsx`、`atom.worker.ts`、`atomScript.ts`、`atomLayout.ts`、`atomGraph.ts` | 技能与 Buff 解析、节点布局、连线、画布交互和文本定位 |
| `crates/harness/src/foam.rs`、`src/FoamPage.tsx`、`foam.ts`、`foam.worker.ts`、`NoteReferences.tsx` | 只读文档扫描、本机图片、Markdown 预览、双链索引和 Agent 文档引用 |
| `crates/harness/src/review.rs`、`src/DocumentReview.tsx`、`documentDiff.ts` | 文档建议暂存、版本校验、对比和逐篇接受或拒绝 |
| `crates/harness/src/perfetto.rs`、`src/Perfetto.tsx` | 按任务校验和压缩 Chrome Trace、导出与嵌入式查看器 |
| `src/TaskCenter.tsx`、`crates/harness/src/tasks.rs`、`regression.rs` | 运行实例选择、任务所有权、基准管理、回归队列和命令行 |
| `src/LorePage.tsx`、`src/lore.ts`、`crates/harness/src/lore.rs`、`crates/harness/templates/loreignore` | 游戏本机版本、文件选择、检查点和差异预览 |
| `src/LoreMergePanel.tsx`、`src/loreMerge.ts`、`crates/harness/src/lore/merge.rs` | 分支对比、冲突选择和合并确认 |
| `src/AgentWorkspaces.tsx`、`crates/harness/src/branches.rs` | Lore 实例与分支、编辑锁、各工作区的 Agent 任务和结果 |
| `src/GameView.tsx`、`src/StepBar.tsx`、`crates/harness/src/visual.rs` | 实时游戏画面、调度单步、PNG 校验、历史和像素比较 |
| `src/SceneViewport.tsx`、`src/sceneDebug.ts` | 实时画面拾取、ECS 跳转、调试相机和会话释放 |
| `src/PerformancePage.tsx`、`src/PerformancePanel.tsx`、`src/performance.ts` | 实例连接、性能采样、趋势图和诊断 |
| `src/Agent.tsx`、`Conversations.tsx`、`Settings.tsx` | 对话、模型与权限、凭据管理界面 |
| `src-tauri/src/main.rs` | 系统目录、文件选择、引擎策略、IPC 和进程生命周期 |
| `crates/harness/src/scaffold.rs`、`crates/harness/templates/` | 游戏清单生成和两种起始场景 |
| `crates/harness/src/engine.rs` | 下载和校验引擎，计算相对路径，切换引擎位置并在校验失败时还原清单 |
| `crates/harness/src/project.rs`、`runner.rs` | Cargo 工作区发现、命令预览、进程组管理、日志归档与帧测试 |
| `crates/harness/src/brp.rs`、`mcp.rs`、`workspace.rs` | 本机协议、stdio 工具和受限文件访问 |
| `crates/harness/src/mcp/scene.rs`、`mcp/scene/schedule.rs` | Agent 和 MCP 共享的场景查询、Resource 与状态识别、调度依赖和系统集查询 |
| `src-tauri/src/agent.rs`、`sessions.rs`、`credentials.rs`、`agent/bridge.mjs`、`agent/chatgpt.mjs` | DSH、Codex App Server、会话文件、登录、凭据与事件流 |
| `agent/instructions.mjs` | 两种 Agent 共享的每轮指令，包括游戏文档默认格式和权限说明 |

新建时，界面传入父目录、项目名、模板、引擎位置选项 `shared` 或 `project` 和 `useLore`。后端决定引擎位置，在临时目录生成独立工作区，用 `cargo metadata --no-deps --offline` 检查目标。移入目标目录后，若启用 Lore，先创建初始检查点。此步失败会保留游戏，用户可从已有项目入口重新打开。桌面和每个工具进程各自持有 `Tasks`，每个实例独占一个 `Runner`。日志和停止按任务编号定位，托管连接同时核对编号和端口。独立工作区由主项目的本地登记记录解析，Agent 取消操作同时核对工作区和轮次。

ECS 的层级与筛选参考同级引擎的 `crates/bevy_inspector/src/remote/source.rs` 和 `entity_tree.rs`。工作台用一次 `world.query` 可选读取 `Name`、`ChildOf` 和 `Children`，按完整实体 ID 关联父级，按 `Children` 排列同级。父级缺失或属于其他组时在组内列为根实体。组件筛选用 `data.has` 标记匹配项，避免 `filter.with` 提前排除祖先。只有选中的实体需要 `world.inspect`。

同级引擎的 `crates/bevy_remote/src/builtin_methods.rs` 支持 `include_entity_kind: true`。每行的 `entity_kind` 由 ECS 的 `IsResource`、`Observer`、`SystemIdMarker` 决定，资源和观察者的 `kind_name` 分别来自资源组件类型和观察者系统名。开启分类并在 `data.has` 指定 `bevy_ecs::entity_disabling::Disabled` 时，查询使用 `Allow<Disabled>` 纳入已禁用实体。省略扩展参数时保持原行为。旧引擎按返回的组件标记分组，不能根据实体名称推断分类。

同级引擎的 `crates/bevy_remote/src/inspection_methods.rs` 在 `include_relationships: true` 时使用 ECS 的 `related_by_id` 和 `relationship_sources_by_id` 返回端点。省略参数时保留原响应。基线 `7f8736482` 没有此扩展，使用它的应用需重新编译含扩展的引擎才能返回未反射的关系。响应缺少 `relationships` 时，工作台通过 `registry.schema` 中的 `componentInfo.relationshipKind` 和已序列化的组件值识别关系，不从调试字符串推断实体。

ECS 只挂载当前视图，**实体** 和 **调度图** 共用所选实例的 BRP 连接。调度图使用 `schedule.list` 和 `schedule.graph`，数据结构对应引擎的 `crates/bevy_dev_tools/src/schedule_data/serde.rs`。系统和系统集分别按类型和索引定位。Bevy 可能在查询时初始化发生变更的调度。Dagre 在 Web Worker 中分别布局各连通分量，Vite 启动时预构建依赖，避免首次打开页面触发重载。

[`bevy_scene`](agent.md#查询和编辑运行中的游戏) 在一次工具调用中固定 `Tasks::connection`，逐次校验托管端口，所有子请求只读。多个 BRP 请求可能跨帧。资源列表按 `entity_kind`、`kind_name` 和 `world.list_resources` 区分现存与已注册类型，必要时用 `registry.component_metadata` 对齐调试名与反射路径。状态查询仅展开当前状态、虚拟时钟和明确指定的资源。碰撞体等对象按已注册组件路径检索，另从原型统计里计算缺少反射的类型数量。写操作沿用 `bevy_brp` 的方法白名单和 `--control`，文档侧栏不能调用这两个工具。

## 验证

在工作台根目录运行常规检查。

```powershell
npm run build
node --test scripts/assets.test.mjs scripts/material.test.mjs scripts/hierarchy.test.mjs scripts/relationships.test.mjs scripts/schedule.test.mjs scripts/attachments.test.mjs scripts/foam.test.mjs scripts/document-diff.test.mjs scripts/navigation.test.mjs scripts/menu.test.mjs scripts/plugins.test.mjs scripts/atom.test.mjs scripts/atom-script.test.mjs scripts/atom-graph.test.mjs scripts/lore.test.mjs scripts/lore-merge.test.mjs
cargo fmt --all --check
rustfmt --edition 2024 --check crates/harness/templates/game_2d.rs crates/harness/templates/game_3d.rs crates/harness/templates/game_terrain.rs crates/harness/templates/atom_plugin.rs crates/harness/templates/material_preview.rs
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

修改引擎的实体检查扩展后，在同级引擎根目录检查相关 crate。

```powershell
cargo fmt -p bevy_remote --check
cargo clippy --locked -p bevy_remote -p bevy_transform --features bevy_transform/multi_threaded --all-targets --no-deps -- -D warnings
cargo test --locked -p bevy_remote -p bevy_transform --features bevy_transform/multi_threaded --lib
```

引擎下载集成测试会访问 GitHub，在临时目录用指定分支创建项目独立的 3D 游戏，检查嵌套工作区隔离及 `bevy/bevy_harness` 特性发现，再创建复用检出的 2D 游戏。常规测试会在两款游戏间验证共享、双向切换、原文件保护和失败回滚，无需网络。

```powershell
cargo test --locked -p bevy-harness-core download_and_use_engine -- --ignored
```

### 项目文件预览

桌面 `source_files`、`source_file` 和 `source_definitions` 先核对当前项目，再在后台处理相对路径。目录扫描不读取正文，最多检查 60,000 个目录项、列出 12,000 个文件。单文件读取重新校验路径和 1 MiB 上限。语义服务不可用时，`source_definitions` 用 Tree-sitter 查找当前项目的同名 Rust 声明。扫描预算为 64 MiB、约 5 秒、最多 64 个结果。文件预览和 Agent 文件权限彼此独立。

`source_navigate` 通过 `crates/harness/src/analyzer.rs` 按项目复用本机 rust-analyzer，支持定义、声明、类型定义、实现和引用。IPC 使用从 1 开始的行号和 UTF-16 列号，后端读取磁盘源码核对位置，再转为 LSP 的零基坐标。分析与运行共用 `Spec::enabled_features`。默认关闭过程宏和构建脚本。切换项目、调用 `source_stop` 或退出时清理语言服务进程组。

Cargo 离线解析依赖，1.97 起重定向到临时锁文件，旧版传入 `--locked`。外部跳转只接受语言服务返回且属于本机依赖或标准库的 Rust 源文件。`source_file` 只识别当前项目已授权的依赖文件标识，每次重新核对路径。下面的真实语言服务测试需先为对应工具链安装 `rust-analyzer` 和 `rust-src`，并使用 Cargo 1.97 或更新版本。

```powershell
node --test scripts/source.test.mjs scripts/codePosition.test.mjs scripts/attachments.test.mjs
cargo test --locked -p bevy-harness-core source::tests
cargo test --locked -p bevy-harness-core analyzer::
cargo test --locked -p bevy-harness-core --test analyzer -- --ignored
```

在桌面端用带多个模块的临时游戏检查 [项目文件预览](usage.md#预览项目文件)。分别测试入口、同名函数、嵌套模块、超大文件和缺失文件。用 **Ctrl+P** 打开 `src/main.rs:5:3`，检查查找、跳行、后退、前进和返回入口。打开 Lore 差异时核对当前路径。最大化控制台，从编译错误位置跳到源码，确认实际运行目标和命令保持不变。切换目标后检查旧文件与历史已经清空。

项目文件的 **Ctrl+L** 从 CodeMirror 提取选区或整个文件。`source_symbol` 使用同一语言服务的 `textDocument/documentSymbol` 查找光标所在声明，返回从 1 开始、终点不含的 UTF-16 范围。前端核对磁盘内容后再截取。Lore 引用从已显示的差异中提取。通过 `src/attachments.ts` 生成文本附件，依赖路径去掉内部标识。只把引用交给主项目恢复完成的对话草稿，发送时剔除界面字段。

在桌面端按 [引用项目代码](agent.md#引用项目代码) 分别添加选区、整个文件、方法、结构体和 Lore 差异。验证预览、移除、重复引用、超限提示、模型和工作区间草稿隔离，以及回到源码后光标还原。常规验证使用本地模拟服务，不向真实模型发送源码。

### 游戏版本与 Lore

[安装脚本](../scripts/install-lore.ps1) 从 Epic Games 下载 Windows x64 版 Lore CLI 0.16.0，校验压缩包及安装文件的 SHA-256。后端优先使用 `%LOCALAPPDATA%\BevyHarness\tools\lore-0.16.0\lore.exe`，也会查找 `PATH` 中的 CLI。工作台和引擎继续使用各自的 Git 仓库。

```powershell
npm run lore:install
node --test scripts/lore.test.mjs scripts/lore-merge.test.mjs
cargo test --locked --offline -p bevy-harness-core lore_ -- --ignored
```

需要 Lore CLI 的 Rust 集成测试以 `lore_` 开头，常规测试会跳过，需用上面的 `--ignored` 命令单独运行。测试使用临时项目和本机共享存储，无需 Lore 服务器。工作台传入 `--offline --json --non-interactive`，以 `repository create --use-shared-store` 创建仓库。版本页的写操作取得对应工作区的编辑锁。提交前重新扫描当前版本和文件，暂存后再核对文件集合。

新建 Agent 工作区只支持 Lore 本机默认共享存储。桌面端预览主项目的仓库、分支和检查点，创建前在编辑锁内重新核对。`--agent-copy` 保留原命令名，和 Agent 页一样要求已保存检查点且主项目没有待保存的变更。历史恢复单独核对指定检查点，允许保留主项目未暂存的修改。

在同级临时目录创建同仓库的新实例，预检检查点路径，取出游戏文件，再单独复制项目独立引擎源码。校验 Cargo 工作区、新分支和版本后，用 `repository instance move` 移入未占用的同级目录 `<游戏名>-agent-<工作区名>`。登记工作区后另行复制视觉基准。已登记的旧副本沿用原目录，不自动迁移。

**分支合并** 以已登记的工作区为来源，以主项目当前分支为目标。确认时重新核对双方检查点、共同祖先和冲突选择。在同仓库的临时实例中执行 `branch merge start --no-commit`，按文件用 `branch merge resolve mine` 或 `branch merge resolve theirs` 解决冲突，再用 `commit` 创建包含两个父版本的检查点。同步前预检主项目的文件变更。若同步失败，保留已创建的检查点并提示编号。

在 `npm run desktop` 中按[游戏版本说明](usage.md#用-lore-管理游戏版本)验证以下流程。

1. 新建游戏并保留 Lore 默认选项，核对初始检查点的文件清单。再取消勾选创建另一款游戏，确认主项目 Agent 仍可使用。尝试 **新建 Lore 工作区** 时应提示启用 Lore，不应自动初始化或复制游戏。到 **版本** 页点 **启用本机 Lore**，检查尚未保存首个检查点时也不能创建工作区，再将初始文件保存到检查点。
2. 同时修改两个文件，只勾选一个并保存，核对历史差异与剩余变更。主项目有未保存变更时，在 Agent 页创建工作区应提示先保存检查点。从版本页选中较早的检查点并点 **恢复到新工作区**，核对新工作区的源码和主项目保留的未提交改动。
3. 保存剩余变更后，在 **Agent → 新建 Lore 工作区** 核对分支与检查点。创建后切换 **版本** 页工作区，在新分支保存检查点，核对主项目的分支、版本和文件保持不变。再用已占用的目录名尝试创建，检查原目录未被改写。
4. 在两个分支分别修改同一文件的不同行，再对另一个文件的同一行作不同修改，分别保存检查点。进入 [**版本 → 分支合并**](usage.md#将工作区分支合入主项目)，验证自动合并、冲突筛选、逐文件选择和取消。确认合并后核对主项目文件、两个父版本和来源工作区，重复对比应无待合并的变更。
5. 分别在有未保存变更、运行任务或 Agent 尚未结束、预览后检查点变化时尝试合并，确认主项目文件保持原样。检查同步失败提示能定位已经创建的检查点。

### 桌面回归

1. 在首次启动、已有最近项目和引擎缺失三种状态下检查项目首页。创建共享和独立的 2D 与 3D 项目。在项目菜单来回切换引擎，检查已有目录和无效名称不会覆盖文件。
2. 在 1360 × 880 和 940 × 640 下检查搜索、收藏、入口源码、最大化、参数和历史筛选。测试 `Ctrl+K` 在运行台与 Agent 之间的焦点切换。
3. 给示例填入程序参数，切到检查模式确认命令不含参数，再切回运行验证参数仍在。按 `F5`，切换目标后核对输出归属，点击顶部任务名返回，按 `F6` 停止。
4. 从 **ECS → 实体** 启动 `server`，确认等待端口时不会跳页。检查实体和 `Transform`，再运行帧测试并从历史恢复配置。
5. 运行 `animated_transform`，在 **ECS → 实体** 检查各组计数之和与实体总数相同，展开资源、观察者查看完整名称。收起全部分支后搜索 `satellite`，检查三级路径和清空搜索后的折叠状态。按 `bevy_mesh::components::Mesh3d` 查询，确认中间的 `orbit_controller` 仍在路径上且不计入匹配数。开启实时读取，检查选中实体和展开状态能否保持。运行 `entity_disabling`，点击图形后刷新检查 **已禁用**，按空格启用后再刷新。
6. 搜索 `planet` 后通过 **实体关系** 打开 `orbit_controller`，检查筛选已清空，验证 `ChildOf` 与 `Children` 两个方向。使用含扩展的引擎时，检查 `Window`、`Monitor` 之间的 `OnMonitor` 和 `HasWindows`。
7. 从 **ECS → 调度图** 启动示例，在 `PostUpdate` 搜索 `propagate_transforms`，依次检查聚焦、执行依赖和集合层级，拖动并缩放画布。切换到 `Update` 并刷新，检查调度选择。在 **实体** 和 **调度图** 之间切换，确认连接端口不变。按 `Ctrl+R` 确认仍在调度图，按 `F6` 停止后确认旧图消失。
8. 从 **资产** 搜索 `Fox.glb` 并切换动画，查看 `FlightHelmet.gltf` 的外部贴图和 `AnisotropyBarnLamp.gltf` 的 KTX2 贴图。检查缩略图、图片缩放、音频、字体试写、文本和路径复制。在多包工作区切换同名资产，修改或移除文件后刷新，验证不会沿用旧预览。
9. 在空闲项目打开第二篇文档，按 `Ctrl+R`，核对项目、标签和文档。启动任务并切到另一个目标，刷新后核对浏览目标与任务日志各自的归属，按 `F6` 停止。重新扫描后检查日志仍在。主动返回项目首页再刷新，应保留 **返回工作台** 入口。退出应用再启动时应显示项目首页。
10. 右击未选中的目标、资产、文档链接和历史记录，核对菜单标题与实际操作对象。启动测试任务，核对 PID 后用右键停止。验证选中文字、日志行、输入框、窗口右下角和 `Shift+F10`。确认按 `Esc` 或点击外部只关闭菜单，文档起草不会自动发送。

在 Agent 页面多选源码和图片，验证拖放、粘贴截图、预览和移除。切到 DeepSeek V4 Pro 时，有图片的草稿应保留并禁止发送。切回 Flash 后可发送。切到 ChatGPT 时，应看不到 DeepSeek 草稿。Windows 使用 WebView2 的 HTML 文件拖放，保留 `dragDropEnabled: false`。

附件只通过 `agent_turn` 传递名称、类型、大小和内容。界面在 `src/attachments.ts` 读取文件，桌面端在 `src-tauri/src/attachments.rs` 复核。修改 `agent/attachments.mjs` 的文本块头时，须同步检查 `sessions.rs` 解析 DSH 记录的逻辑，避免在标题和对话视图中展开附件正文。

### 资产依赖与运行时定位

桌面端首次打开依赖面板或资产检查时调用 `asset_dependencies`。同一次目录扫描内共享请求，刷新后重新查询。Rust 端在资产目录内匹配路径，按包划分 Rust 源码，使用 tree-sitter 查找加载位置。分析不执行项目代码，也不跟随引用读目录外的文件。扫描时间预算 10 秒，模型和着色器合计 128 MiB，Rust 源码 64 MiB，按大小预筛后参与逐字节比较的贴图 64 MiB。结果最多 20,000 条关系、8,192 个材质。超过预算时检查 `truncated`。

运行时查询走当前任务的 BRP 连接。引擎实现位于同级 `../bevy/crates/bevy_internal/src/default_plugins/harness/assets.rs`，由启用了资产支持的 Harness 插件注册。只读 `assets.inspect` 可传完整 `entity` 或不带标签的默认资产源相对 `path`。最多遍历 65,536 个实体，`limit` 为 1 到 256，默认 128。响应包含 `references` 和 `truncated`。按实体查询时，无路径句柄返回 `path: null`。前端只通过目录内的条目打开文件，按连接和实体代次隔离跳转。

在工作台根目录运行以下检查。同级 Bevy 需包含这次引擎改动和示例资产，冒烟测试需要图形设备及空闲的 15702 端口。

```powershell
cargo test --locked -p bevy-harness-core --lib assets::dependencies::tests -- --include-ignored
node --test scripts/asset-relations.test.mjs scripts/attachments.test.mjs
cargo build --locked -p bevy-harness
node scripts/smoke.mjs target/debug/bevy-harness.exe ../bevy --assets
Push-Location ../bevy
cargo test --locked -p bevy_internal --features bevy_harness,bevy_pbr,bevy_sprite_render,bevy_ui,bevy_gltf,multi_threaded,bevy_audio --lib assets
Pop-Location
```

按[资产依赖与检查](usage.md#资产依赖与检查)在 `load_gltf` 中从基础色贴图查找 Rust 加载行，跳到实体，再回到原生材质。验证断开连接、切换实例、目录内外同名文件和最小窗口。用临时项目检查大小写、缺失和重复贴图，核对[资产草稿](agent.md#引用项目资产)中的参数、错误和 PNG 对应同一个预览版本。测试只使用模拟模型服务。

### 原生材质预览

`model_materials` 列出模型材质。`preview_material` 接收 `id`、`session`、`target` 和 `spec`，通过二进制 IPC 返回 PNG。`materialFrames.ts` 同时只发一个请求，连续编辑时只保留最后一次待处理的参数。每帧有独立的请求编号。更换资产或重新加载时使用新会话，旧帧不会覆盖新会话。取消操作只针对本轮编号，不使用游戏停止或 BRP 接口。

首次预览在本机应用缓存的 `material/` 工作区用受管引擎和固定模板编译。锁覆盖构建和复制可执行文件。每个项目会话使用独立临时目录，预览器通过标准输入接收单行 JSON，请求包含 `revision` 和暂存后的 `spec`。写完 `preview.png` 后通过标准输出返回以 `HARNESS_FRAME ` 开头的结果。空闲时阻塞等待读取，不驱动 Bevy 更新。切换项目、重载 WebView 或退出工作台时释放进程。渲染中断或预览器报错时丢弃该进程，下次请求重新启动。

资产先经过 `assets::read` 校验。原模型会重写 glTF 图像和缓冲区引用，使用私有目录内的生成文件名。会话、目标或输入文件改变时才更新 `assets/<revision>/`。原模型切换材质索引复用场景，几何体切换材质需要重新提取贴图。`materialStorage.ts` 按项目与材质校验本机命名预设。项目自定义管线走 **材质场景**，复用现有的 `start`、`poll`、`stop` 和按任务编号归档的截图。

在有同级开发引擎和图形设备的机器上执行以下测试。检查常驻进程编号、输入版本、原模型调色和视角变化、GLB、WESL 与 WGSL 的切换、着色器重载及 PBR 画面。像素比较沿用游戏截图回归测试的通道容差。

```powershell
cargo test --locked -p bevy-harness-core native_material_smoke -- --ignored --nocapture
node --test scripts/material.test.mjs
```

在桌面按[原生材质预览](usage.md#原生材质预览)检查贴图配对、GLB 内嵌材质、片元着色器及错误反馈。连续拖动、暂停、手动更新并保存预设。切换材质后确认预设隔离，重新进入同一材质后载入并检查视角和颜色。编译或渲染时取消，随后切换资产和项目，确认没有错误复用截图。最小窗口下检查参数滚动和操作按钮。另选用支持离屏的目标运行 **材质场景**，确认停止和历史截图归属于正确任务。

### 工作台插件

插件入口和字段见[插件指南](plugins.md)。桌面命令 `list_plugins` 只接收桌面状态，从当前项目读取候选清单。内置、本机和项目清单在 `src/plugins.ts` 使用同一套 Zod 校验。渲染器只展开白名单字段。预设由界面应用到指定目标的 `Spec`，后续沿用 `taskSpec`、`preview` 和 `start`。扩展字段时同步更新校验、文档、样例和测试，保持 CSP 与桌面权限不变。

1. 在双目标临时项目的 `harness-plugins/` 中放入[示例](../examples/plugins/quick-check.json)和一份损坏的 JSON。核对错误文件名，启用示例，按 **Ctrl+R** 后检查是否恢复。
2. 运行目标 A，右击 B，应用 **发布检查**。确认预览为 B 的 `cargo check` 且含 `--release`，A 继续运行。按 **F6** 停止 A，再按 **F5** 检查 B，并从历史恢复参数。
3. 更改示例的一个预设但保留版本号，重新扫描，应要求重新启用。换一个项目，从 **安装插件** 导入示例，检查启停、替换和卸载。切回原项目确认两个项目互不影响。

### ATOM 接入验证

技能图对同一份资产文本做静态解析，在 Web Worker 中生成节点和 Dagre 布局。语法参考同级 ATOM 的 `crates/atom_ability_core/src/script/`，游戏专属的类型和参数仍由运行时校验。改动解析器或布局后，用 `graph_dump.ability` 验证分支和并行数据线，用 `ignite.buff` 验证多个出口指向同一节点。在最小窗口与全屏下试验拖动、缩放、点击行号查看文本、切回图和还原布局。

内置面板按来源和 ID 识别。`atom.data`、`atom.ability`、`atom.terrain` 分别请求 `data`、`ability`、`terrain` 的接入计划。脚本和词表复用资产 IPC，`atom_table` 复用同一读取边界。只有这三个内置面板能发起接入确认。项目 JSON 清单即使使用相同的 ID，也不会获得安装权限。

安装器读取同级 `../atom/plugins/catalog.toml`（`schema = 1`）。使用其他源码目录时设置 `BEVY_HARNESS_ATOM_ROOT` 为绝对路径。`requires` 决定依赖顺序，`crates` 的第一项是游戏直接依赖的库，`sources` 与 `assets` 限定复制范围，`features` 补充入口库需要的 Bevy 特性。`install/catalog.rs` 从 ATOM 根清单及各 crate 的 `Cargo.toml` 提取运行依赖并展开工作区版本。输出到游戏的 `plugins/atom/<crate>/`，所有库继承游戏的 Bevy 路径。清单中的 `example` 和 `test` 是开发参考，工作台不会执行其中的命令。

桌面 `atom_status` 和只读 MCP 工具 [`bevy_atom`](agent.md#预览-atom-插件接入) 共用接入检查。MCP 只返回状态、注册方式和计划信息，省略本机源码目录、源文件内容和确认标识。内置 Agent 使用本轮独立的 MCP 进程，文档侧栏无法调用该工具。检查两个模型的模拟请求时，确认 `--atom-root` 及其值没有进入模型输入。

用户在对应面板确认后，`install_atom` 核对项目、目标、插件、预览标识和自动注册选项。运行任务和 Agent 均结束后才能写入。后端取得工作区编辑锁，重新检查依赖和文件冲突。自动注册只匹配原版模板及工作台生成的组合。地形模板见 [game_terrain.rs](../crates/harness/templates/game_terrain.rs)，技能入口见 [atom_plugin.rs](../crates/harness/templates/atom_plugin.rs)。自定义入口保留原文。写入后重新运行离线 Cargo metadata，失败时还原本次写入并保留并发修改。

准备可信的同级 `../bevy` 和 `../atom` 后，在工作台根目录执行下面的测试。第一项在临时游戏中编译 2D 技能和 3D 地形与技能组合，模拟输入验证脉冲脚本加载、Buff 生效和到期复原。第二项需要支持计算着色器和间接绘制的 GPU，在新建 3D 游戏中依次安装地形、数据表和技能。使用工作台运行器截取第 120 帧，验证非纯色并打印截图路径。

```powershell
cargo test --locked -p bevy-harness-core atom_runtime_smoke -- --ignored --nocapture
cargo test --locked -p bevy-harness-core atom_terrain_frame_smoke -- --ignored --nocapture
```

桌面端按[接入步骤](plugins.md#接入游戏)分别验证以下场景。每次先取消预览，确认项目未变，再执行接入。

| 项目 | 操作和预期结果 |
| --- | --- |
| 原版 2D | 单装数据表，再接技能。第二次复用同版本数据表，运行后按 **Q** 观察脉冲。体素地形应提示不支持，保留游戏原样 |
| 原版 3D | 在两个新项目中分别先接地形再接技能、先接技能再接地形。技能自动补齐数据表。核对 WGSL、相机锚点和加载中心。启动后检查地形与脉冲，切换引擎后核对游戏和插件仍共用一个 Bevy 路径 |
| 自定义入口 | 确认框应提示手动注册。核对 `src/main.rs` 保持原文，按面板说明接入，确保 `DataRegistryPlugin` 仅注册一次 |
| 冲突和过期预览 | 分别准备同名文件、不同版本的已有依赖，或在预览后修改输入。核对接入被拒绝、原文件保留，重新检查时显示最新计划 |

### 文档预览与性能采集

游戏文档格式由 `agentInstructions` 统一提供，原始用户消息中无需拼接 Foam 提示。用下文的本地模拟测试检查 ChatGPT 的 `baseInstructions` 与 DeepSeek 的 `personaPrefix`。DSH 恢复对话时可能追加更新后的系统指令，需检查当前轮的规则和可用工具。

用临时项目验证 **文档**。在 `docs/index.md` 引用 `[[角色/游侠#技能|主角]]`，在 `docs/角色/游侠.md` 写入对应标题和工作区内的相对图片。检查文档跳转、反向链接、返回、正文搜索和窄窗口。修改文件后刷新。Markdown 索引在 Worker 中运行，Vite 需要使用不依赖 DOM 的字符实体解码器。

1. 点击 **文档 Agent**，确认文档页仍可操作，当前文档路径只加入主项目草稿。选中正文点 **引用选文**，右击另一篇文档的双链引用对应章节，检查选文预览、去重、移除和草稿保留。在 940 × 640 下用 **Ctrl+K** 搜索并切换文档。
2. 在侧栏切换模型和对话，检查草稿、附件和引用按对话及服务隔离。展开到 **Agent** 页再返回，确认共用主项目会话，独立工作区不接收引用。关闭侧栏应保留草稿，不能自动发送、授予编辑权限或停止任务。
3. 用本地模拟的 Codex App Server 检查 **生成修改建议** 和只读续聊。侧栏发送时 `documentsOnly` 为 `true`，`control`、`art`、`computer` 均为 `false`。MCP 用 `--documents-only` 限制工具列表和实际调用。验证主项目结束时即使其他工作区仍在运行也会刷新索引，停止只影响当前主项目轮次。
4. 同一轮连续两次用 `bevy_edit` 修改一篇 Markdown，再新建一篇。`bevy_read` 应能在本轮读回建议，磁盘原文和目录保持不变。检查主项目与独立工作区的同名文档分别展示、刷新或重开后继续审阅、接受后刷新正文、拒绝后文件不变。在审阅期间外部改写原文，确认接受失败且保留外部改动。

文件工具将 Markdown 的原文和建议暂存在规范化工作区对应的本机 `document-reviews` 目录。桌面用 `document_reviews` 列出元数据，用 `document_review` 按版本加载对比。`decide_document_review` 只接收工作区标识、路径、版本和决定。接受前取得工作区编辑锁并校验原文，写入内容来自已审阅版本。模型没有接受工具。

性能采集复用 Bevy 的 `trace_chrome` 和 `TRACE_CHROME`，无需改引擎。运行结束后校验事件并将 gzip 内容存为历史同名的 `.trace` 文件。桌面读取和导出时复核工作区、任务 ID 和摘要。只有点击查看器后才载入远程框架。按 [Perfetto 嵌入协议](https://perfetto.dev/docs/visualization/embedding-the-ui) 校验来源、窗口和 `PONG` 后再传递所选跟踪。不要为远程页面添加 Tauri 权限。

```powershell
cargo build --locked -p bevy-harness
node scripts/smoke.mjs target/debug/bevy-harness.exe ../bevy --perfetto
```

此测试需要同级引擎、图形设备和空闲的手动 BRP 端口。首个任务对 `server` 采集 45 帧，检查命令、事件数、字节数与完整标记。下一次运行不开采集，继续验证场景查询和停止。桌面端另用没有个人信息的测试数据核对 **历史 → Perfetto** 的时间线、**导出 JSON** 与恢复运行参数。

### 游戏截图和调试

使用同级引擎的 `bevy_harness_visual` 特性。引擎入口是 `crates/bevy_internal/src/default_plugins/harness.rs`。自动连接时注册 `harness.screenshot`，由渲染器异步读回。离屏运行使用 `BEVY_HARNESS_HEADLESS=1` 让 `bevy_winit` 改用调度循环并让主相机渲染到纹理。定帧任务通过每次运行独立的 `BEVY_HARNESS_CAPTURE_PATH` 和 `BEVY_HARNESS_CAPTURE_FRAME` 传递临时文件和帧号。成功需要退出码、帧号标记和可解码的 RGB8 PNG。历史 JSON 只保存元数据，同名 PNG 随历史清理。

```powershell
node --test scripts/performance.test.mjs scripts/scene-debug.test.mjs
node scripts/visual-smoke.mjs target/debug/bevy-harness.exe ../bevy agent --debug-tools
node scripts/parallel-smoke.mjs target/debug/bevy-harness.exe agent
Push-Location ../bevy
cargo test --locked -p bevy_internal --features bevy_harness,bevy_pbr,bevy_sprite_render,bevy_ui,bevy_gltf,multi_threaded,bevy_audio --lib default_plugins::harness
Pop-Location
```

`visual-smoke.mjs` 需要图形设备。使用模拟的 Codex App Server 并行运行真实示例，覆盖同一会话多实例、跨会话端口隔离、定帧截图、历史比较、暂停时的实体坐标、单步游标、权限和模型输入中的 PNG。纯 UI 示例 `borders` 验证离屏 UI 相机。窗口模式用下文的 `smoke.mjs` 验证。

加 `--debug-tools` 会在 `3d_scene` 检查帧统计、拾取、聚焦和旋转缩放后再次拾取，并核对相机会话、实例隔离和释放。桌面端在 940 × 640 下用 `mesh2d` 和 `3d_scene` 验证暂停、平移、缩放、重置、跳转 ECS 和退出后暂停状态。切换任务后确认性能曲线、选框及相机会话都未沿用。

同级引擎的 `default_plugins/harness/performance.rs` 在 `First` 的 `TimeSystems` 后记录最近 240 个有效帧间隔。只读 `harness.performance` 才计算分位数和查询已有诊断。前端上次请求返回约 500 毫秒后再轮询，离开页面停止请求。渲染应用另注册 `harness.pick`、`harness.camera_status` 和 `harness.camera`。前两项只读，最后一项属于 MCP 控制权限。使用同一任务 ID 和端口调用，避免托管启动期间落到手动端口。

`picking.rs` 以整张截图左上角为原点，按归一化坐标选择视口和图层。命中返回带代次的实体、相机、位置、距离、边框和判定方式，未命中返回 `null`。`camera.rs` 在变换传播后、可见性计算前应用调试视角，在下一帧进入 `First` 前还原。帧尾系统可观察到临时的 `GlobalTransform` 和 `Frustum`，可见性结果会保留到下一次剔除。相机客户端串行发送命令，合并相邻增量，每 2 秒续期，离开时释放，超时 8 秒自动失效。

`parallel-smoke.mjs` 需要 [Lore CLI 0.16.0](#游戏版本与-lore)，无需图形设备或模型账号。脚本用临时 Rust 项目和已知像素的 PNG，验证未启用 Lore 时 `--agent-copy` 拒绝创建，再从同一检查点创建两个实例，检查仓库和版本相同、分支各自独立。两个模拟 Agent 并行改同一路径、分别编译和回归。验证互相查询或停止任务被拒绝，差异 0% 和 50% 分别对应退出码 0 和 1，缺少基准或并发数越界时返回 2，并核对主项目未改动。

桌面端用最小窗口启动两个离屏实例，切换查看日志、暂停其中一个，按 **F6** 确认另一个仍可取图。检查 **画面** 页的自动刷新、复制、并排和差异视图，从 **历史** 恢复离屏和帧测试参数。建立两个基准，在 **任务** 页全部重跑并核对结果。另用已保存检查点的临时项目，在 **Agent** 页创建两个 Lore 工作区，检查各自的运行结果和独立连接。

### 美术工具与 Computer Use

`crates/harness/src/art/` 提供两个模型共用的工具。内置 Agent 的 MCP 进程在 `--agent-edit` 基础上用 `--agent-art <目标键>` 开放 `bevy_blender` 和 `bevy_texture`。再加 `--agent-computer` 才能使用草稿和 `bevy_computer`。普通 MCP、只读 Agent 和单独的 `--control` 均不开放美术工具。每轮重新获取工具。通过 `art_status` 检测可执行文件。

Blender 使用随 Rust 程序嵌入的固定 Python 脚本，FFmpeg 使用固定参数和数值尺寸。模型仅提供结构化数据。视口由 Blender 自身的事件队列和区域截图驱动。除重新截图外，每个操作都要携带上次观察返回的 `frame`。不要把任意脚本、可执行路径、键序列或桌面截图加入接口。

以下测试使用临时工作区和真实的本机工具，模型端使用本地模拟服务。需要 Blender，已在 Windows 上用 5.2.2 验证。`--ffmpeg` 需要 PATH 中的 FFmpeg。`--computer` 会短暂打开 Blender 窗口，需要图形桌面。去掉此参数可测试无视口模式，模型脚本对应改为 `--art`。

```powershell
cargo build --locked -p bevy-harness
node scripts/art-smoke.mjs target/debug/bevy-harness.exe --ffmpeg --computer
node scripts/chatgpt-smoke.mjs target/debug/bevy-harness.exe agent --computer
node scripts/agent-smoke.mjs target/debug/bevy-harness.exe agent --computer
node scripts/agent-smoke.mjs target/debug/bevy-harness.exe agent --computer --pro
node scripts/art-smoke.mjs target/debug/bevy-harness.exe --bevy
```

最后一项需要同级开发引擎、图形环境和 Cargo 依赖。它用返回的加载代码启动临时游戏，等待模型网格和精灵贴图实际加载。可在该测试进程中设置 `CARGO_TARGET_DIR` 复用同级引擎的构建缓存。

### 本地构建与冒烟测试

`npm run pack` 生成 `target/release/bevy-harness.exe` 和同级的 `agent/`，不会向 GitHub 上传任何内容。Windows 正在使用该可执行文件时可能阻止覆盖。复制构建结果时保留整个 `agent/`。`npm run installer` 可在本机生成 NSIS 安装包。

```powershell
npm run pack
node scripts/chatgpt-smoke.mjs target/release/bevy-harness.exe target/release/agent
node scripts/agent-smoke.mjs target/release/bevy-harness.exe target/release/agent
node scripts/agent-smoke.mjs target/release/bevy-harness.exe target/release/agent --pro
node scripts/agent-smoke.mjs target/release/bevy-harness.exe target/release/agent ../bevy
node scripts/ports.mjs target/release/bevy-harness.exe ../bevy
node scripts/smoke.mjs target/release/bevy-harness.exe ../bevy --control
```

`chatgpt-smoke.mjs` 在临时项目中使用模拟的 Codex App Server 和真实的 MCP、Cargo，验证未登录和隔离失败时拒绝执行、工具权限、生成示例及历史恢复。它还检查 `turn/start` 的文本与图片输入，以及续聊不会重发附件正文。不访问模型服务。ChatGPT 运行时使用 `@openai/codex` 的 Windows x64 包 `0.180.0-win32-x64`。升级时同步核对 `thread/start` 的 `isolatedDynamicTools`、动态工具调用、账号类型和事件结构。没有隔离确认时不执行任务。

DeepSeek 测试在回环地址模拟 Files 上传和 Messages 流式响应，通过真实 SDK、DSH 和 MCP 执行工具，无需 API Key。临时项目测试验证混合附件、读写、编译、续聊与权限切换，`--pro` 验证纯文本附件。传入 `../bevy` 后启动本地 Bevy 的 `3d_scene`，通过 `bevy_scene` 读取状态、摄像机和光源。端口测试并行启动两个示例。图形测试需要 GPU，最后一步还要求 15702 端口空闲。`smoke.mjs` 验证 `server` 的 Resource、系统集、场景对象和状态，加 `--control` 后创建临时实体、写入并读回 Transform、复原、删除和验证消失，最后模拟按键。可用 `HARNESS_TOOLCHAIN` 指定最后一步的测试工具链。

移动到其他 Bevy 提交后，如遇协议不兼容，优先对照目标源码的 `crates/bevy_remote/src/lib.rs` 和 `crates/bevy_dev_tools/src/ci_testing`。
