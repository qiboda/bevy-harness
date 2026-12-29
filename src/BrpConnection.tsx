import { Boxes, Play, Plug, Radio, Settings2, TerminalSquare } from 'lucide-react'
import type { Target } from './types'
import { Busy, CopyButton } from './ui'

const integration =
  'use bevy::remote::{http::RemoteHttpPlugin, RemotePlugin};\n\n// 在 DefaultPlugins 之后添加\napp.add_plugins((RemotePlugin::default(), RemoteHttpPlugin::default()));'

export type ConnectionProps = {
  port: number
  connect: () => void
  connecting: boolean
  error: string
  editPort: () => void
  target?: Target
  running?: string
  start?: () => void
  managed: boolean
  openLogs: () => void
}
export function BrpConnection({
  port,
  connect,
  connecting,
  error,
  editPort,
  target,
  running,
  start,
  managed,
  openLogs,
}: ConnectionProps) {
  return (
    <>
      <div className="row">
        {running && (
          <button className="secondary" onClick={openLogs}>
            <TerminalSquare />
            查看运行日志
          </button>
        )}
      </div>
      <div className="scroll ecsContent">
        <div className="connectionOptions">
          <div className="panel block">
            <div className="row">
              {running ? <Busy /> : <Boxes className="accent" />}
              <h2 className="ellipsis">{running ? running + ' 正在运行' : '从工作区启动'}</h2>
            </div>
            {running ? (
              <>
                <p>
                  {!port
                    ? '编译完成并加载 DefaultPlugins 后，应用会报告独立端口。连接后将自动加载数据。'
                    : '正在等待 BRP 响应。连接成功后将自动加载数据。'}
                </p>
                <small className="row">
                  <Radio />
                  {port ? '正在探测 127.0.0.1:' + port : '等待动态端口'}
                </small>
              </>
            ) : target ? (
              <>
                <p>
                  {target.harness
                    ? '启动当前目标并等待 BRP 连接。启用自动连接时，DefaultPlugins 会分配独立端口。'
                    : '如果目标已注册 RemotePlugin 和 RemoteHttpPlugin，启动后将尝试连接配置的本机端口。'}
                </p>
                <button className="primary" onClick={start} title={target.key} disabled={!start}>
                  <Play fill="currentColor" />
                  启动<span className="ellipsis">{target.name}</span>
                </button>
              </>
            ) : (
              <p>当前项目没有程序或示例。请在外部启动支持 BRP 的应用。</p>
            )}
          </div>
          <div className="panel block">
            <div className="row">
              <Plug className="accent" />
              <h2>连接本机应用</h2>
            </div>
            <p>
              {!port
                ? '等待本次任务报告端口，期间不会连接其他应用。'
                : '已在外部启动应用时，请先确认本机地址与应用的 BRP 端口一致。'}
            </p>
            <div className="row">
              <button className="secondary" onClick={editPort} disabled={!port || managed}>
                <Settings2 />
                {port ? '127.0.0.1:' + port : '动态端口'}
              </button>
              <button className="secondary" onClick={connect} disabled={connecting || !port}>
                {connecting ? <Busy /> : <Plug />}连接 BRP
              </button>
            </div>
            {error && !!port && (
              <p role="alert" className="red">
                {error}
              </p>
            )}
          </div>
        </div>
        <div className="panel block">
          <div className="row">
            <h2>接入自己的项目</h2>
            <span className="grow" />
            <CopyButton text={integration} title="复制插件代码" />
          </div>
          <p>
            为 Bevy 启用 <code>bevy_remote</code> 特性并注册以下插件。默认监听本机 15702
            端口，建议仅在开发环境启用。
          </p>
          <pre>{integration}</pre>
        </div>
      </div>
    </>
  )
}
