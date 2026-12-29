import { useEffect, useRef, useState } from 'react'
import { Activity, Boxes, Cpu, Pause, Play, RefreshCw, RotateCcw } from 'lucide-react'
import { rpc, type Connection } from './types'
import { Busy } from './ui'
import {
  appendPoint,
  plot,
  pollPerformance,
  series,
  type Mode,
  type Point,
  type Snapshot,
} from './performance'
import './performance.css'

export function PerformancePanel({ connection: { port, runId } }: { connection: Connection }) {
  const [data, setData] = useState<Snapshot>()
  const [history, setHistory] = useState<Point[]>([])
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const pending = useRef<Promise<unknown> | null>(null)

  useEffect(() => {
    if (paused) return
    let stopped = false
    const cancel = pollPerformance(
      async () => {
        // On a quick pause/resume, let the cancelled request finish first.
        await pending.current?.catch(() => {})
        if (stopped) return
        pending.current = rpc({ port, runId }, 'harness.performance')
        return pending.current
      },
      (sample) => {
        const at = performance.now()
        setData(sample)
        setHistory((previous) => appendPoint(previous, sample, at))
      },
      setError,
    )
    return () => {
      stopped = true
      cancel()
    }
  }, [port, runId, paused, revision])

  if (error || !data)
    return (
      <div className="panel viewEmpty">
        {error ? (
          <>
            <Activity />
            <h2>无法读取性能数据</h2>
            <p role="alert">{error}</p>
            <button
              className="secondary"
              onClick={() => {
                setError('')
                setData(undefined)
                setHistory([])
                setRevision((r) => r + 1)
              }}
            >
              <RefreshCw />
              重试
            </button>
          </>
        ) : (
          <>
            <Busy />
            <p>正在读取游戏帧数据…</p>
          </>
        )}
      </div>
    )
  return (
    <div className="perfPanel scroll">
      <div className="row perfTools">
        <span className={paused ? 'warn' : 'accent'}>{paused ? '已暂停刷新' : '实时刷新'}</span>
        <small className="grow ellipsis">
          {data.frame !== null && '第 ' + data.frame.toLocaleString('zh-CN') + ' 帧 · '}
          {data.elapsed_ms === null
            ? '未启用 Time<Real>，仅显示计数和诊断'
            : data.samples
              ? '按最近 ' + data.samples + ' 帧统计'
              : '等待首个帧间隔'}
        </small>
        <button
          className="secondary"
          title="仅控制面板刷新，游戏继续运行"
          onClick={() => setPaused(!paused)}
        >
          {paused ? (
            <>
              <Play />
              恢复刷新
            </>
          ) : (
            <>
              <Pause />
              暂停刷新
            </>
          )}
        </button>
        <button
          className="secondary"
          disabled={!history.length}
          title="只清空图表历史，保留游戏帧统计"
          onClick={() => {
            setHistory([])
            setRevision((r) => r + 1)
          }}
        >
          <RotateCcw />
          清空历史
        </button>
      </div>
      <div className="panel perfMetrics">
        <Metric label="平均帧率" value={data.fps} unit="FPS" hint="统计窗口内的总帧数除以总用时" />
        <Metric
          label="1% Low"
          value={data.low_fps}
          unit="FPS"
          hint="最慢 1% 帧的平均耗时换算成帧率，至少需要 100 帧"
        />
        <Metric
          label="平均帧耗时"
          value={data.mean_ms}
          unit="ms"
          hint="按 Time<Real> 记录的真实帧间隔计算"
        />
        <Metric label="P95 帧耗时" value={data.p95_ms} unit="ms" hint="至少 95% 的帧耗时不超过此值" />
      </div>
      <div className="perfGrid">
        <Trend history={history} data={data} />
        <div className="perfSide">
          <div className="panel perfStats">
            <h2 className="row">
              <Boxes />
              ECS 概览
            </h2>
            <dl>
              <div title="主世界的全部实体，包括资源实体">
                <dt>实体</dt>
                <dd>{data.entities.toLocaleString('zh-CN')}</dd>
              </div>
              <div>
                <dt>原型</dt>
                <dd>{data.archetypes.toLocaleString('zh-CN')}</dd>
              </div>
              <div>
                <dt>注册组件</dt>
                <dd>{data.components.toLocaleString('zh-CN')}</dd>
              </div>
              <div>
                <dt>资源</dt>
                <dd>{data.resources.toLocaleString('zh-CN')}</dd>
              </div>
            </dl>
          </div>
          <Diagnostics data={data} />
        </div>
      </div>
    </div>
  )
}

function format(value: number | null, unit: string) {
  if (value === null) return '—'
  if (!unit) return value.toLocaleString('zh-CN')
  return value.toFixed(unit === 'ms' || unit === 'GiB' ? 2 : 1)
}

function Metric({
  label,
  value,
  unit,
  hint,
}: {
  label: string
  value: number | null
  unit: string
  hint: string
}) {
  return (
    <div title={hint}>
      <span>{label}</span>
      <div>
        <b>{format(value, unit)}</b> <small>{unit}</small>
      </div>
    </div>
  )
}

const systemLabels: Record<string, string> = {
  'process/cpu_usage': '进程 CPU',
  'process/mem_usage': '进程内存',
  'system/cpu_usage': '系统 CPU',
  'system/mem_usage': '系统内存',
}
function Diagnostics({ data: { diagnostics } }: { data: Snapshot }) {
  return (
    <div className="panel perfDiagnostics">
      <h2 className="row">
        <Cpu />
        引擎诊断
      </h2>
      {diagnostics.length ? (
        <div className="scroll">
          {diagnostics.map(({ path, value, unit }) => {
            const render = path.startsWith('render/')
            return (
              <div key={path} className="row" title={path}>
                {render && <small>{path.endsWith('/elapsed_gpu') ? 'GPU' : 'CPU'}</small>}
                <span className="ellipsis grow">
                  {render
                    ? path.split('/').slice(1, -1).join('/')
                    : Object.hasOwn(systemLabels, path)
                      ? systemLabels[path]
                      : path}
                </span>
                <b>
                  {format(value, unit)} {unit}
                </b>
              </div>
            )
          })}
          {diagnostics.some((d) => d.path.startsWith('render/')) && (
            <small>CPU 和 GPU 各显示至多 6 个耗时最长的渲染阶段，阶段间可能重叠。</small>
          )}
        </div>
      ) : (
        <small className="scroll">
          暂无近期的 CPU、内存或渲染数据。可在游戏中启用 SystemInformationDiagnosticsPlugin 或
          RenderDiagnosticsPlugin。
        </small>
      )}
    </div>
  )
}

function Trend({ history, data }: { history: Point[]; data: Snapshot }) {
  const [mode, setMode] = useState<Mode>(data.elapsed_ms === null ? '实体' : '帧耗时')
  const [seconds, setSeconds] = useState(10)
  const [cursor, setCursor] = useState<number>()
  const { keys, labels, unit } = series[mode]
  const { points, lines, x, y, end, limit } = plot(history, mode, seconds)
  const selected =
    cursor === undefined
      ? undefined
      : points.reduce<Point | undefined>(
          (nearest, p) =>
            !nearest || Math.abs(x(p) - cursor) < Math.abs(x(nearest) - cursor) ? p : nearest,
          undefined,
        )
  const point = selected ?? points.at(-1)
  return (
    <div className="panel perfTrend">
      <div className="row">
        <div className="segment" role="group" aria-label="曲线指标">
          {(Object.keys(series) as Mode[]).map((name) => (
            <button
              key={name}
              className={mode === name ? 'on' : ''}
              aria-pressed={mode === name}
              onClick={() => setMode(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="grow" />
        <div className="segment" role="group" aria-label="历史范围">
          {[10, 30, 60].map((n) => (
            <button
              key={n}
              className={n === seconds ? 'on' : ''}
              aria-pressed={n === seconds}
              onClick={() => setSeconds(n)}
            >
              {n} 秒
            </button>
          ))}
        </div>
      </div>
      <div className="row perfLegend">
        {keys.map((key, i) => (
          <span key={key}>
            {labels[i]} <b>{format(point?.[key] ?? null, unit)}</b> {unit}
          </span>
        ))}
        <div className="grow" />
        <small>{selected ? ((end - selected.at) / 1000).toFixed(1) + ' 秒前' : '悬停查看数据'}</small>
      </div>
      <div
        className="perfPlot"
        role="img"
        aria-label={'最近 ' + seconds + ' 秒的' + mode + '趋势'}
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          setCursor((100 * (event.clientX - rect.left)) / rect.width)
        }}
        onMouseLeave={() => setCursor(undefined)}
      >
        {[0, 1, 2, 3, 4].map((n) => (
          <div className="perfTick" key={n} style={{ top: n * 25 + '%' }}>
            <small>{Number(((limit * (4 - n)) / 4).toFixed(2))}</small>
          </div>
        ))}
        {[0, 1, 2].map((n) => (
          <small className="perfTime" key={n} style={{ left: n * 50 + '%' }}>
            {n === 2 ? '最新' : '−' + (seconds * (2 - n)) / 2 + ' s'}
          </small>
        ))}
        {lines.some(Boolean) ? (
          <>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              {lines.map((line, i) => (
                <path key={i} vectorEffect="non-scaling-stroke" d={line} />
              ))}
            </svg>
            {selected && <div className="perfCursor" style={{ left: x(selected) + '%' }} />}
            {point &&
              keys.map((key, i) => {
                const value = point[key]
                return (
                  value !== null && (
                    <i
                      key={key}
                      className={i ? 'perfAlt' : ''}
                      style={{ left: x(point) + '%', top: y(value) + '%' }}
                    />
                  )
                )
              })}
          </>
        ) : (
          <small className="perfEmpty">{history.length ? '等待游戏帧数据' : '暂无历史数据'}</small>
        )}
      </div>
      <small className="perfFoot">
        最近一帧 <b>{format((point ?? data).frame_ms, 'ms')} ms</b>
        窗口最长 <b>{format((point ?? data).max_ms, 'ms')} ms</b>
      </small>
    </div>
  )
}
