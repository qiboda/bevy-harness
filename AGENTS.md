# Bevy Harness 协作约定

适用于本仓库。工作台和引擎是两个独立的 Git 仓库。先读 [README](README.md) 与 [开发指南](docs/development.md)，按任务选择相关模块。

## 仓库和分支

- 工作台位于 `qiboda/bevy-harness`。同级的 `../bevy` 是开发用引擎检出，独立查看其状态、差异和提交记录。
- `qiboda/bevy:main` 用于跟随 `bevyengine/bevy:main`。`qiboda/bevy:harness` 保留自定义 BRP 接入。同步前检查远端与分叉点，保留本地修改和分支上的独立提交。不要把工作台改动直接推到官方仓库。
- 当前只维护公开源码。除非收到明确的发布请求，不创建 Release、发布标签或上传安装包。

## 约束

- 下载引擎的唯一来源是 `https://github.com/qiboda/bevy.git` 的 `harness` 分支。仅调试构建可直接联调同级源码。新建游戏使用对应检出的路径依赖。不要添加其他来源、版本回退或 WebView 传入的仓库地址。
- 打开已有项目保留其清单和源码。新建、下载先在目标同级临时目录校验，再移入未占用的目录。不要清理用户已有目录。
- 桌面和 MCP 复用 `crates/harness`。保持 `Spec`、`Summary`、IPC 字段与 `src/types.ts` 一致。Cargo 参数逐项传递，不拼接 shell 命令。
- 托管运行上报独立 BRP 端口前，禁止回退到手动端口。日志、停止、组件写入均须对应实际任务或连接。MCP 场景控制与 Agent 文件修改默认关闭。
- 任务和日志可能含源码。密钥仅通过现有凭据、临时密钥或环境变量通道传递。不要写进日志、截图、项目、浏览器持久存储或测试样例。Agent 使用 `agent/` 锁定的独立运行时。
- 主要界面和文档使用中文。保留 Cargo 名称、Rust 类型、BRP 方法及键名的原始拼写。默认窗口 1360 × 880，最小窗口 940 × 640。

## 修改与验证

- Rust 改动执行 `cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`。模板还需检查 `crates/harness/templates/` 中的独立文件。涉及引擎下载时运行开发指南中的联网测试。
- 界面改动执行 `npm run build`。用 `npm run desktop` 验证实际 IPC，覆盖启动、新建或打开、切换目标、运行停止、历史恢复和窄窗口。单独的 Vite 服务无法操作本机工作区。
- 变更 Agent、MCP 或 BRP 时按[开发指南](docs/development.md)选择对应冒烟测试。模型请求使用本机模拟端点。记录未验证的依赖或平台。
- 提交前检查两个仓库的 `git status` 及暂存差异，保留相关锁文件。排除 `target/`、`dist/`、`.test/`、依赖目录、个人路径、会话和凭据。更新受影响的操作文档。
