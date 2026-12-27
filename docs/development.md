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
| `src/Sidebar.tsx`、`Run.tsx`、`Source.tsx`、`Console.tsx` | 目标浏览、参数、入口预览、运行输出 |
| `src/Inspector.tsx`、`Tools.tsx` | BRP 实体查询与修改、历史恢复、外部 MCP 配置 |
| `src/Agent.tsx`、`Conversations.tsx`、`Settings.tsx` | 对话、模型与权限、凭据管理界面 |
| `src-tauri/src/main.rs` | 系统目录、文件选择、引擎策略、IPC 和进程生命周期 |
| `crates/harness/src/scaffold.rs`、`crates/harness/templates/` | 游戏清单生成和两种起始场景 |
| `crates/harness/src/engine.rs` | 下载和校验引擎，计算相对路径，切换引擎位置并在校验失败时还原清单 |
| `crates/harness/src/project.rs`、`runner.rs` | Cargo 工作区发现、命令预览、进程组管理、日志归档与帧测试 |
| `crates/harness/src/brp.rs`、`mcp.rs`、`workspace.rs` | 本机协议、stdio 工具和受限文件访问 |
| `src-tauri/src/agent.rs`、`sessions.rs`、`credentials.rs`、`agent/bridge.mjs`、`agent/chatgpt.mjs` | DSH、Codex App Server、会话文件、登录、凭据与事件流 |

新建时，界面只传入父目录、项目名、模板和位置选项 `shared` 或 `project`。后端决定引擎位置，在临时目录生成独立工作区，用 `cargo metadata --no-deps --offline` 检查目标。成功后再调用与打开已有项目相同的入口。启动、停止和日志轮询只针对当前桌面任务。每个 MCP 进程有独立的 Runner。

## 验证

在工作台根目录运行常规检查。

```powershell
npm run build
cargo fmt --all --check
rustfmt --edition 2024 --check crates/harness/templates/game_2d.rs crates/harness/templates/game_3d.rs
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

引擎下载集成测试会访问 GitHub，在临时目录用指定分支创建项目独立的 3D 游戏，检查嵌套工作区隔离及 `bevy/bevy_harness` 特性发现，再创建复用检出的 2D 游戏。常规测试会在两款游戏间验证共享、双向切换、原文件保护和失败回滚，无需网络。

```powershell
cargo test --locked -p bevy-harness-core download_and_use_engine -- --ignored
```

### 桌面回归

1. 在首次启动、已有最近项目和引擎缺失三种状态下检查项目首页。创建共享和独立的 2D 与 3D 项目。在项目菜单来回切换引擎，检查已有目录和无效名称不会覆盖文件。
2. 在 1360 × 880 和 940 × 640 下检查搜索、收藏、入口源码、最大化、参数和历史筛选。测试 `Ctrl+K` 在运行台与 Agent 之间的焦点切换。
3. 给示例填入程序参数，切到检查模式确认命令不含参数，再切回运行验证参数仍在。按 `F5`，切换目标后核对输出归属，点击顶部任务名返回，按 `F6` 停止。
4. 从 ECS 页启动 `server`，确认等待端口时不会跳页。检查实体和 `Transform`，再运行帧测试并从历史恢复配置。

### 本地构建与冒烟测试

`npm run pack` 生成 `target/release/bevy-harness.exe` 和同级的 `agent/`，不会向 GitHub 上传任何内容。Windows 正在使用该可执行文件时可能阻止覆盖。复制构建结果时保留整个 `agent/`。`npm run installer` 可在本机生成 NSIS 安装包。

```powershell
npm run pack
node scripts/chatgpt-smoke.mjs target/release/bevy-harness.exe target/release/agent
node scripts/agent-smoke.mjs target/release/bevy-harness.exe target/release/agent
node scripts/agent-smoke.mjs target/release/bevy-harness.exe target/release/agent ../bevy
node scripts/ports.mjs target/release/bevy-harness.exe ../bevy
node scripts/smoke.mjs target/release/bevy-harness.exe ../bevy --control
```

`chatgpt-smoke.mjs` 在临时项目中使用模拟的 Codex App Server 和真实的 MCP、Cargo，验证未登录和隔离失败时拒绝执行、工具权限、生成示例及历史恢复。不访问模型服务。ChatGPT 运行时使用 `@openai/codex` 的 Windows x64 包 `0.180.0-win32-x64`。升级时同步核对 `thread/start` 的 `isolatedDynamicTools`、动态工具调用、账号类型和事件结构。没有隔离确认时不执行任务。

两个 DeepSeek 测试在回环地址模拟模型的 Messages 流式响应，通过真实 SDK、DSH 和 MCP 执行工具，无需 API Key。第一个验证临时项目的读写、编译、续聊与权限切换。第二个启动本地 Bevy 的 `3d_scene` 并通过 BRP 读取实体统计。端口测试并行启动两个示例。图形测试需要 GPU，最后一步还要求 15702 端口空闲，`--control` 会对本次启动的示例执行 Transform 写入、读回、复原和模拟按键。可用 `HARNESS_TOOLCHAIN` 指定最后一步的测试工具链。

移动到其他 Bevy 提交后，如遇协议不兼容，优先对照目标源码的 `crates/bevy_remote/src/lib.rs` 和 `crates/bevy_dev_tools/src/ci_testing`。
