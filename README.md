# Bevy Harness

面向 Windows 的 Bevy 游戏开发工作台。新建 2D 或 3D 游戏、运行 Rust 目标、通过 BRP 检查 ECS 实体，并在同一个窗口查看源码和日志。内置 ChatGPT、DeepSeek 两种 Agent 和独立的 MCP 服务，共用 Cargo 任务与运行历史。

**当前提供源码，尚未发布安装包。** 引擎来自 [qiboda/bevy 的 harness 分支](https://github.com/qiboda/bevy/tree/harness)。

![项目首页提供新建游戏、打开已有项目和下载引擎入口](docs/launcher.png)

## 从源码启动

准备 Windows x64、Git、Rust MSVC、Visual Studio C++ 构建工具、WebView2、Node.js 和 npm。当前联调环境使用 Rust 1.101.0 和 Node.js 26。工作台本身无需链接整套引擎。

```powershell
git clone https://github.com/qiboda/bevy-harness.git
cd bevy-harness
npm ci
npm run desktop
```

`npm run desktop` 会准备独立的 Agent 运行时。首次运行游戏时 Cargo 还需要获取并编译依赖。运行游戏、检查 ECS 和使用外部 MCP 都无需 DeepSeek API 密钥。

## 第一次使用

1. 选择 **新建游戏项目**，填写项目名和存放目录，选择 2D 或 3D 模板。默认 **工作台共享** 一份引擎，需要独立开发引擎时选 **项目独立**。没有引擎时点击 **下载引擎并创建**。也可以选择 **打开已有项目**，或在引擎就绪后选择 **打开示例**。
2. 在运行台确认目标和右侧运行配置，按 **F5** 启动。2D 模板使用方向键移动方块，3D 模板使用左右方向键旋转立方体。
3. 等待右上角显示 **BRP 已连接**，进入 **ECS**，选择 `Player` 并展开 `Transform`。按 **F6** 停止，在 **历史** 中查看退出结果和恢复参数。

工作台只从 `qiboda/bevy` 的 `harness` 分支下载引擎。开发构建有一个联调入口，当两个源码仓库放在同一父目录下时会优先使用 `../bevy`。常规构建把共享引擎放在 `bevy-harness/engines/harness/bevy`。项目独立模式放在游戏的 `.bevy-harness/bevy`。点击顶部项目名 → **切换引擎位置** 可在两者之间切换，原检出会保留。详见[引擎位置](docs/usage.md#引擎位置)。

在 **Agent** 顶部选 **ChatGPT · Codex**，通过 **设置 → ChatGPT** 登录或复用已有的 Codex 登录。也可选择 DeepSeek 模型并在设置中配置密钥。两者都能通过 Bevy 工具读项目、执行 Cargo 和检查场景。

## 文档

- [项目创建、运行、ECS 和排错](docs/usage.md)
- [ChatGPT、DeepSeek 与 MCP 接入](docs/agent.md)
- [开发、引擎分支和验证](docs/development.md)
- [仓库协作约定](AGENTS.md)

请只打开可信项目。Cargo 可以执行构建脚本和项目代码，日志和启动参数会留存在本机。鸟形标记来自 Bevy 的 `assets/branding/bevy_bird_simpleicons.svg`，见 [MIT 许可](public/bevy-LICENSE-MIT.txt)。
