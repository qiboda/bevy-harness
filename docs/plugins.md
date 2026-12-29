# 工作台插件

[工作台](../README.md) · [运行指南](usage.md) · [开发与验证](development.md)

用一份 JSON 清单就能在工作台中添加面板和运行预设，无需重新编译。JSON 清单没有写入项目或执行代码的权限。内置的 ATOM 面板还提供单独确认的游戏接入操作。

## ATOM 技能与数据表

在 **运行台** 选择要查看的包或游戏，进入 **插件**，分别启用 **ATOM 技能**、**ATOM 数据表**。两者都可以独立使用。启用、刷新和停用面板均保留项目原样。

| 面板 | 可查看的内容 |
| --- | --- |
| ATOM 技能 | `assets/` 下的 `.ability` 和 `.buff` 可在节点图与文本之间切换。`ability_catalog.json` 版本 1 可查看节点、执行出口、参数、槽和组件类型路径 |
| ATOM 数据表 | `assets/datatables/` 及子目录中的 JSON、RON、TOML 文件。支持行对象数组和包含 `rows` 数组的对象。可以按字段筛选、分页和查看原文 |

面板同时列出当前包和工作区根目录中的资产，按完整路径区分同名文件。文件须为 UTF-8，最大 1 MiB。超过 128 个字段的表格可切换到原文查看。表格只展示字段值，行类型、索引和跨表引用由游戏验证。脚本节点的执行语义也由游戏注册。修改文件后点击 **刷新资产**。

打开 ATOM 源码工作区时，选择 `atom_game_dimwatch` 的主程序可以查看游戏技能与表格。点击面板下方的库或示例目标可切换到对应的运行台。查看资产无需启动游戏或另行复制 crate。

### 在节点图和文本之间切换

在 **ATOM 技能** 里选择技能或 Buff 文件，默认打开 **节点图**。右上角可切换 **文本** 或进入全屏。全屏中同样可以切换，按 Esc 返回面板。

- 沿绿色实线查看执行顺序，沿蓝色虚线查看数据从哪个输出槽传入哪个参数。例子 `ignite.buff` 里，`start` 和 `looper` 都连接灼烧伤害，`end` 连接灼烧结束。
- 点节点查看参数、引用的逐级数值和关联节点。点详情里的行号可在文本中高亮节点声明。切回图时保留选中节点、缩放和拖动位置。点左下角的 **技能属性** 或 **Buff 属性** 查看脚本头部和数值表。
- 拖动空白处平移，滚轮以指针为中心缩放。拖动卡片可调整布局，点 **还原节点布局** 复原。画布获得焦点后也可用方向键平移、加减键缩放、0 适应画布、Home 定位选中节点。

两个视图都只读，拖动不会写入游戏文件。解析失败时可切换到文本核对原文。节点图最多显示 128 个节点、256 条连线，脚本嵌套最多 48 层。

### 接入游戏

1. 准备可信的 ATOM 源码。调试构建默认查找工作台同级的 `../atom`。其他位置或常规构建可在启动工作台前把环境变量 `BEVY_HARNESS_ATOM_ROOT` 设置为 ATOM 根目录的绝对路径。工作台不会下载 ATOM。
2. 选择游戏工作区根包的 `src/main.rs` 程序目标。游戏需要在 `[dependencies]` 中用 `bevy.path` 指向带 `bevy_harness` 的本地引擎。停止运行和 Agent 任务，进入任一已启用的 ATOM 面板，点 **接入游戏**，核对两个目录和文件列表后点 **确认接入**。
3. 原版 2D 和 3D 模板会自动注册插件。回到游戏主程序，按 **F5**，等待脚本就绪后按 **Q**。角色会放大 0.8 秒再恢复。也可选 **测试** 模式运行无窗口施法测试。

自定义入口保留原文。在 `src/main.rs` 声明 `mod atom_plugin;`，并在 `DefaultPlugins` 后调用 `.add_plugins(atom_plugin::AtomPlugin)`。若要启用 Q 键演示，再加 `.add_plugins(atom_plugin::pulse_demo::<Player>)`，把 `Player` 换成有 `Transform` 的角色标记组件。

接入会更新根 `Cargo.toml`，把原 Bevy 路径移到 `[workspace.dependencies]`，供游戏和插件共用。添加 `atom_ability`、`atom_data` 路径依赖和示例所用的 `serde_json`。工作台把这两个库、`atom_ability_core`、`atom_ability_macros`、`atom_data_macros`、`atom_layertag` 的 Rust 源码和库内示例复制到 `plugins/atom/`，使用适配当前引擎的清单。复制后不再依赖原 ATOM 目录，后续源码改动不会自动同步。

游戏侧入口是 `src/atom_plugin.rs`。`AtomPlugin` 将编译时嵌入的 `assets/datatables/LayerTagConfig.json` 存入 `DataRegistry`，`AbilitySubsystemPlugin` 从中读取状态标签。技能和 Buff 脚本分别在 `assets/data/ability_graphs/pulse.ability` 和 `assets/data/buffs/pulse.buff`。增加脚本时在插件中登记脚本 ID 和所需的节点。已有同名文件、目录或冲突的依赖时不会覆盖。停用面板会保留游戏中的代码、依赖及资产。

## 先试一个插件

1. 打开项目，进入左侧 **插件**。选中 **运行概览** 并点击 **启用插件**，查看当前目标最近的运行记录。点击面板里的目标可回到运行台。
2. 选择 **安装插件 → 填入示例**，核对[编译检查清单](../examples/plugins/quick-check.json)，点击 **安装插件**，再点 **启用插件**。
3. 回到运行台，右击一个目标，选择 **插件预设 → 发布检查 → 应用到运行台**。核对命令含有该目标和 `--release`。按 **F5** 运行。也可以直接在插件详情或运行配置标题栏的拼图按钮中应用预设。

## 安装与共享

| 来源 | 添加和更新 | 移除 |
| --- | --- | --- |
| 内置 | 随工作台提供，可查看和复制清单 | 在插件详情中停用 |
| 本机 | **安装插件** 中选择文件或粘贴 JSON。再次导入相同 ID 时，确认替换本机副本 | 点击垃圾桶图标并确认卸载。原文件保留 |
| 项目 | 放入 Cargo 工作区根目录的 `harness-plugins/*.json`，打开项目或点击 **重新扫描** | 可在本机停用。要从项目中撤下，移出清单后重新扫描 |

安装副本和启用状态按工作区根目录保存在本机 WebView 存储中。新插件默认停用。已启用的插件按来源、项目清单文件名和校验后的清单内容识别。同一版本改了预设也需重新启用。停用和卸载不会停止已运行的任务或改回已应用的参数。

每份清单为 UTF-8 JSON，最大 32 KiB。每个项目最多安装 32 份本机清单。项目扫描只看目录下前 256 个条目，在其中按文件名排序读取前 32 份 JSON，跳过子目录，拒绝符号链接、重解析点和点号开头的文件。内置、本机、项目依次注册，ID 冲突保留先注册的有效清单。展开加载提示可检查出错的文件。

## 编写清单

把下列内容保存为 `harness-plugins/team-check.json`，回到插件页重新扫描并启用。

```json
{
  "apiVersion": 1,
  "id": "team.check",
  "name": "日常检查",
  "version": "1.0.0",
  "description": "查看最近的检查结果，切换到开发模式。",
  "panel": [
    { "type": "text", "text": "{{project.name}} · {{target.key}}" },
    { "type": "metrics", "items": [{ "label": "上次耗时", "value": "{{history.lastDuration}}" }] },
    { "type": "history", "limit": 3 }
  ],
  "presets": [
    { "name": "开发检查", "mode": "check", "release": false, "timeout": 300 }
  ]
}
```

必填 `apiVersion`、`id`、`name`、`version`。当前 API 版本为数字 `1`。ID 最多 64 个字符，以小写英文字母开头，可用小写字母、数字、连字符和下划线，点号分段且每段非空。版本用三段数字，最多 32 个字符。名称最多 48 个字符，可选描述 `description` 最多 300 个字符。`panel` 与 `presets` 至少提供一项非空内容。未声明的字段会报错。

### 面板

`panel` 按顺序显示最多 10 个内容块。可参考[运行概览](../src/plugins/overview.json)。

| `type` | 字段及效果 |
| --- | --- |
| `text` | `text` 显示纯文本，支持变量 |
| `metrics` | `items` 包含 1 到 6 个 `{ "label": "标题", "value": "值" }`，值支持变量 |
| `history` | `scope` 默认 `target`，选 `project` 显示整个项目最近的任务 |
| `targets` | 可用 `kind` 筛选 `bin`、`example`、`test` 或 `lib`。可用 `filter` 按目标键、标题或分类筛选，忽略大小写，最多 128 个字符 |

两种列表的 `limit` 默认 5，可选 1 到 20。指标标题最多 48 个字符，文本和指标值最多 500 个字符。双花括号中可填写下列字段。

| 范围 | 可用变量 |
| --- | --- |
| 工作区 | `project.name`、`project.version`、`project.branch`、`project.revision`、`project.rust`、`project.targets`（目标总数） |
| 当前目标 | `target.name`、`target.key`、`target.kind`、`target.package`、`target.required` |
| 当前项目桌面任务 | `tasks.running`（运行中实例数） |
| 当前目标历史 | `history.count`、`history.successRate`、`history.lastState`、`history.lastDuration` |

历史统计仅使用工作区最近 40 条归档中属于当前目标的记录。成功率为成功数除以这些记录的总数，包含已停止和超时记录。空值显示为 `—`。

### 运行预设

`presets` 最多 12 项。每项需要不重复的 `name` 和任务类型 `mode`，支持 `check`、`test`、`run` 和 `frame`。应用时以所点目标保存的配置为基础，保留程序参数、日志和调试符号设置。工作台会禁用当前目标不支持的预设并显示原因。可参考[帧测试工具箱](../src/plugins/frames.json)。

| 可选字段 | 效果 |
| --- | --- |
| `release`、`timeout` | 布尔值选择 Release 或 Debug。超时为 1 到 86400 秒的整数。省略时保留现值 |
| `features` | 替换附加 Features，最多 32 个，每个最多 128 个字符。`[]` 清空，省略保留。目标要求的特性仍会自动添加 |
| `frames` | 仅 `frame` 可用，1 到 1000000 的整数。省略保留现值 |
| `headless`、`capture`、`perfetto` | 布尔值，省略时关闭。`capture` 仅用于帧测试，其余两项用于运行和帧测试。开启离屏或截图同时开启自动 BRP，应用预设会清除旧回归基准关联 |

JSON 插件只能声明文本、指标、列表和预设。不能执行脚本、HTML 或 shell 命令，不能调用 IPC、读写任意文件、获取 Agent 会话或操作场景。复制内置 ATOM 清单也不会获得其原生面板和接入功能。请勿把密钥放入清单。预设只配置任务，运行项目时 Cargo 仍可执行构建脚本和游戏代码，请只运行可信项目。
