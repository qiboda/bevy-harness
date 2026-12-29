# Bevy Harness

面向 Windows 的 Bevy 游戏开发工作台。新建 2D 或 3D 游戏、运行 Rust 目标，在 ECS 检查器中通过 BRP 查看实体层级、实体关系和系统调度图。内置源码预览、日志、ChatGPT 和 DeepSeek 两种 Agent 及独立的 MCP 服务，共用 Cargo 任务与运行历史。

**当前提供源码，尚未发布安装包。** 引擎来自 [qiboda/bevy 的 harness 分支](https://github.com/qiboda/bevy/tree/harness)。

![项目首页提供新建游戏、打开已有项目和下载引擎入口](docs/launcher.png)

## 从源码启动

准备 Windows x64、Git、Rust MSVC、Visual Studio C++ 构建工具、WebView2、Node.js 和 npm。当前联调环境使用 Rust 1.101.0 和 Node.js 26。工作台本身无需链接整套引擎。

下载源码后，双击仓库根目录的 [`start-harness.bat`](start-harness.bat) 即可启动工作台。缺少 Tauri、Vite、Zod 或 CodeMirror 的 Rust 语言包时，脚本会自动运行 `npm ci`。运行期间请保留命令行窗口，退出时关闭工作台即可。

也可以在 PowerShell 中手动启动。

```powershell
git clone https://github.com/qiboda/bevy-harness.git
cd bevy-harness
npm ci
npm run desktop
```

`npm run desktop` 会准备独立的 Agent 运行时。首次运行游戏时 Cargo 还需要获取并编译依赖。运行游戏、检查 ECS 和使用外部 MCP 都无需 DeepSeek API 密钥。

要为游戏保存[本机版本检查点](docs/usage.md#用-lore-管理游戏版本)，在工作台根目录运行 `npm run lore:install` 安装 Windows x64 版 Lore CLI 0.16.0。安装后，新建游戏默认创建首个检查点。未安装时可以直接创建游戏，稍后在 **版本** 页启用。工作台和 Bevy 引擎仍分别用 Git 管理。

## 第一次使用

1. 选择 **新建游戏项目**，填写项目名和存放目录，选择 2D 或 3D 模板。默认 **工作台共享** 一份引擎，需要独立开发引擎时选 **项目独立**。没有引擎时点击 **下载引擎并创建**。也可以选择 **打开已有项目**，或在引擎就绪后选择 **打开示例**。
2. 在运行台确认目标和右侧运行配置，按 **F5** 启动。2D 模板使用方向键移动方块，3D 模板使用左右方向键旋转立方体。
3. 等待右上角显示 **BRP 已连接**，进入 [**ECS → 实体**](docs/usage.md#实体分组)，在 **常规实体** 中选择 `Player` 并展开 `Transform`。资源、观察者和注册系统可按组展开查看。
4. 进入 [**画面**](docs/usage.md#游戏画面与单步调试) 查看游戏截图、暂停并单步执行系统。需要后台测试时，在运行配置中开启 **离屏运行 · Headless**，用 **帧测试 → 保存退出帧截图** 留下可比较的画面。需要带 `bevy_harness_visual` 的引擎和可用的图形设备。
5. 进入 [**ECS → 调度图**](docs/usage.md#系统调度图)，切到 `Update` 搜索游戏系统，或查看 `PostUpdate` 的执行依赖和集合层级。按 **F6** 停止，在 **历史** 中查看截图、退出结果和恢复参数。
6. 再按 **F5** 可以同时运行多个实例。在 [**任务 → 视觉回归**](docs/usage.md#多实例与自动化视觉回归) 批量复测已确认的画面，也可以通过本机命令 `bevy-harness.exe --regress --project <游戏目录> --jobs 2` 取得 JSON 结果和退出码。
7. 在主项目使用 Agent 无需 Lore。要让多个 Agent 同时改代码，先在 **版本** 页启用本机 Lore，保存检查点并确认文件变更已清空。再点 [**Agent → 新建 Lore 工作区**](docs/agent.md#并行开发)，为每个任务从该检查点建立独立分支。将成果保存为检查点后，在 [**版本 → 分支合并**](docs/usage.md#将工作区分支合入主项目) 查看差异、逐个处理冲突，确认后合入主项目。

在运行台左侧切到 [**项目文件**](docs/usage.md#预览项目文件)，按 **Ctrl+P** 打开工作区内的源码、着色器和文本配置。在游戏目录运行 `rustup component add rust-analyzer rust-src` 后，用 **F12** 或 **Ctrl+点击** 跳到 Rust 定义，包括本机 Bevy 依赖和标准库。用 **Shift+F12** 查引用，**Alt+←** 返回。预览其他文件时，**F5** 仍启动所选目标。

在文件预览里选中代码按 **Ctrl+L**，将带路径和行号的选区[引用到主项目 Agent](docs/agent.md#引用项目代码)。没有选区时引用整个文件。也可以右击 Rust 函数或类型内部引用完整定义，或在 Lore 差异中引用改动。发送前可以预览和移除每个引用。

在左侧 [**文档**](docs/usage.md#游戏文档与-foam) 阅读设计稿，沿 Foam 双链和反向链接查看玩法、角色和关卡。点击 **文档 Agent**，或选中一段正文后点 **引用选文**，就能在右侧直接提问和追问。勾选 **生成修改建议** 再发送，就能在文档页对比原文和建议。每篇文档都由你决定是否接受，只有点 **接受修改** 才会写入项目。

要观察掉帧，运行后打开 [**性能**](docs/usage.md#实时性能) 查看帧率、P95 帧耗时和 ECS 计数。在 [**画面 → 拾取**](docs/usage.md#拾取场景实体) 点击对象，可以跳到 ECS 检查组件，或用 **调试相机** 聚焦、环绕和缩放。

要分析系统耗时，在运行台选择 **帧测试**，开启 [**性能采集 · Perfetto**](docs/usage.md#perfetto-性能采集)。结束后从控制台或历史打开时间线，也可将跟踪导出为 JSON。

在左侧 [**插件**](docs/plugins.md) 启用 **运行概览** 查看当前目标的成功率和最近耗时，或启用 **帧测试工具箱** 后右击目标选择预设。通过 **安装插件 → 填入示例** 可以体验自定义面板和编译检查预设。插件按项目启停。

在 **插件** 中可分别启用 **ATOM 数据表**、**ATOM 技能** 和 **ATOM 体素地形**。已有项目可以直接浏览表格、技能和 Buff 节点图。给游戏[接入 ATOM](docs/plugins.md#接入游戏)时，选择游戏主程序，在对应面板点 **接入游戏**，核对依赖和文件后确认。也可以先让 [Agent 预览接入计划](docs/agent.md#预览-atom-插件接入)。

数据表可以单独接入。技能会补齐缺少的数据表依赖，在原版 2D 和 3D 模板中按 **Q** 可施放脉冲。3D 模板接入地形后会自动配置相机，地形和技能可以按任意顺序添加。

工作台只从 `qiboda/bevy` 的 `harness` 分支下载引擎。开发构建有一个联调入口，当两个源码仓库放在同一父目录下时会优先使用 `../bevy`。常规构建把共享引擎放在 `bevy-harness/engines/harness/bevy`。项目独立模式放在游戏的 `.bevy-harness/bevy`。点击顶部项目名 → **切换引擎位置** 可在两者之间切换，原检出会保留。详见[引擎位置](docs/usage.md#引擎位置)。

在 **Agent** 顶部选 **ChatGPT · Codex**，通过 **设置 → ChatGPT** 登录或复用已有的 Codex 登录。也可选择 DeepSeek 模型并在设置中配置密钥。两者都能读项目、执行 Cargo 和[查询运行中的游戏](docs/agent.md#查询和编辑运行中的游戏)。可以直接问“Player 有哪些子实体和碰撞体？哪个系统先更新它？”勾选 **允许控制场景** 后，还能修改组件属性、创建和删除实体。

点击 **附件** 或拖入文件，可随问题发送源码、配置和日志等 UTF-8 文本。使用 ChatGPT 或 DeepSeek Flash 时，还可以在输入框粘贴截图。详见[添加文件和图片](docs/agent.md#添加文件和图片)。

无需启动游戏即可使用左侧的 [**资产**](docs/usage.md#项目资产)。在示例项目中搜索 `Fox.glb`，拖动旋转模型，选择 `Walk` 或 `Run` 播放动画。

在 **资产** 搜索 `FlightHelmet.gltf`，切到 [**原生材质**](docs/usage.md#原生材质预览)，选择 `MetalPartsMat`，调整基础色和粗糙度，就能在原模型上看到金属部件的变化。拖动旋转，滚轮缩放，点 **参数预设** 保存到本机。也可选择材质球，或直接从贴图和片元着色器开始。需要项目自己的 Rust 材质和灯光时，在 **材质场景** 选择对应程序或示例并点 **离屏运行**。

想知道一张贴图用在哪里，可以打开 [**资产 → 依赖关系**](docs/usage.md#资产依赖与检查)，查看材质、模型和 Rust 加载位置。连接支持资产检查的游戏后，点击实体跳到 ECS，在 **关联资产** 中可反查模型和贴图。右击文件或在原生预览中[引用到 Agent](docs/agent.md#引用项目资产)，发送前可以检查草稿。

在 **Agent → 美术工具** 可以授权 ChatGPT 或 DeepSeek 调用本机 Blender 生成 GLB 模型、动画或透明 PNG，调用 FFmpeg 缩放贴图。导入位置为所选目标所在包的 `assets/generated/`。需要看图调整时，可为本轮开启专用 Blender 视口的 Computer Use。详见[创作并导入美术资产](docs/agent.md#创作并导入美术资产)。

## 文档

- [项目创建、运行、ECS、调度图和排错](docs/usage.md)
- [安装和编写工作台插件](docs/plugins.md)
- [ChatGPT、DeepSeek 与 MCP 接入](docs/agent.md)
- [开发、引擎分支和验证](docs/development.md)
- [仓库协作约定](AGENTS.md)

请只打开可信项目。Cargo 可以执行构建脚本和项目代码，日志和启动参数会留存在本机。鸟形标记来自 Bevy 的 `assets/branding/bevy_bird_simpleicons.svg`，见 [MIT 许可](public/bevy-LICENSE-MIT.txt)。
