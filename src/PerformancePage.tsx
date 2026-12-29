import { lazy, Suspense } from 'react'
import { Activity, Layers3, MonitorPlay, Play, Plug, SlidersHorizontal, Terminal } from 'lucide-react'
import type { Connection, Info, Target } from './types'
import { Busy } from './ui'
import './game-view.css'

const PerformancePanel = lazy(() =>
  import('./PerformancePanel').then((m) => ({ default: m.PerformancePanel })),
)

type Props = {
  connection: Connection
  info: Info | null
  running?: string
  managed: boolean
  connecting: boolean
  error: string
  target?: Target
  start?: () => void
  connect: () => void
  setup: () => void
  view: () => void
  openLogs: () => void
  selectInstance: () => void
}

export function PerformancePage({
  connection,
  info,
  running,
  managed,
  connecting,
  error,
  target,
  start,
  connect,
  setup,
  view,
  openLogs,
  selectInstance,
}: Props) {
  const { port, runId } = connection
  const choose = !port && !managed
  return (
    <section className="page gameView">
      <div className="heading">
        <h1>实时性能</h1>
        <small className="grow ellipsis">
          {info
            ? (runId ? running || info.app_name : info.app_name + ' · 手动连接') + ' · 127.0.0.1:' + port
            : running || target?.name}
        </small>
        {info && (
          <button className="secondary" onClick={view}>
            <MonitorPlay />
            游戏画面
          </button>
        )}
        {running ? (
          <button className="secondary" onClick={openLogs}>
            <Terminal />
            运行日志
          </button>
        ) : (
          <button className="secondary" onClick={setup}>
            <SlidersHorizontal />
            运行配置
          </button>
        )}
      </div>
      {info ? (
        <Suspense fallback={<Busy />}>
          <PerformancePanel key={JSON.stringify([runId, port])} connection={connection} />
        </Suspense>
      ) : (
        <div className="panel viewEmpty">
          {managed || connecting ? <Busy /> : <Activity />}
          <h2>
            {choose ? '请选择运行实例' : managed || connecting ? '等待游戏连接' : '连接游戏查看实时性能'}
          </h2>
          <p>
            {managed && !port
              ? '编译完成后，工作台会等待本次运行报告独立端口。'
              : '使用支持性能采样的 harness 引擎，开启自动连接后运行。无需开启 Perfetto 采集。'}
          </p>
          <div className="row">
            {choose ? (
              <button className="primary" onClick={selectInstance}>
                <Layers3 />
                选择实例
              </button>
            ) : (
              <>
                {!running && target && (
                  <button className="primary" onClick={start} disabled={!start}>
                    <Play />
                    启动 {target.name}
                  </button>
                )}
                {!managed && (
                  <button className="secondary" onClick={connect} disabled={connecting}>
                    <Plug />
                    连接 BRP · {port}
                  </button>
                )}
              </>
            )}
          </div>
          {error && !!port && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
