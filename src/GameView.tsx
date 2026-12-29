import { useCallback, useEffect, useRef, useState, useMemo, type ReactNode } from 'react'
import {
  Activity,
  Camera,
  Check,
  Copy,
  Columns2,
  History,
  MonitorPlay,
  Play,
  SlidersHorizontal,
  Terminal,
} from 'lucide-react'
import { invoke, type Info, type Baseline, type Picture, type Summary, type Target } from './types'
import { Busy } from './ui'
import { StepBar } from './StepBar'
import { SceneViewport } from './SceneViewport'
import { action, useContextMenu } from './ContextMenu'
import './game-view.css'

type Props = {
  port: number
  info: Info | null
  target?: Target
  summary?: Summary
  history: Summary[]
  baselines: Baseline[]
  archiveId: string
  showArchive: (id: string) => void
  lock: boolean
  start: () => void
  setup: () => void
  openLogs: () => void
  inspect: (id: string) => void
  performance: () => void
}

function title(run: Summary) {
  const time = new Date(run.started).toLocaleString('zh-CN', { hour12: false })
  return run.spec.target.split('/').pop() + ' · ' + time + ' · 第 ' + run.screenshot?.frame + ' 帧'
}

export function GameView({
  port,
  info,
  target,
  summary,
  history,
  baselines,
  archiveId,
  showArchive,
  lock,
  start,
  setup,
  openLogs,
  inspect,
  performance,
}: Props) {
  const running = summary?.state === 'running' ? summary : undefined
  const saved = history.filter((run) => run.screenshot)
  // A parallel test may have finished more recently than this desktop run.
  const latest =
    !running && summary?.screenshot && summary.spec.target === target?.key ? summary : undefined
  if (latest && !saved.some((s) => s.id === latest.id)) saved.unshift(latest)
  const ready = !!info && !running?.spec.capture
  const id =
    archiveId ||
    (!running && !ready
      ? (latest?.id ?? saved.find((s) => s.spec.target === target?.key)?.id ?? '')
      : '')
  const item = saved.find((run) => run.id === id)
  const reference = baselines.find((b) => b.id === id)
  const name =
    reference?.spec.target ??
    item?.spec.target ??
    (running?.managedBrp ? running.spec.target : undefined)
  const live = !id && ready
  const source = live ? (running?.managedBrp ? running.id : 'manual') + '-' + port : id
  const candidates = saved.filter((run) => run.id !== id && (!name || run.spec.target === name))
  return (
    <section className="page gameView">
      <div className="heading">
        <h1>游戏画面</h1>
        <small className="grow ellipsis" title={name}>
          {live
            ? (name?.split('/').pop() || info?.app_name) + ' · 127.0.0.1:' + port
            : id
              ? '历史截图'
              : target?.name}
        </small>
        {(saved.length > 0 || baselines.length > 0) && (
          <select aria-label="画面来源" value={id} onChange={(e) => showArchive(e.target.value)}>
            <option value="">{running || ready ? '当前游戏' : '选择历史截图'}</option>
            {baselines.map((b) => (
              <option value={b.id} key={b.id}>
                基准 · {b.name}
              </option>
            ))}
            {saved.map((run) => (
              <option key={run.id} value={run.id}>
                {title(run)}
              </option>
            ))}
          </select>
        )}
        {live && (
          <button className="secondary" onClick={performance}>
            <Activity />
            性能
          </button>
        )}
        {running ? (
          <button className="secondary" onClick={openLogs}>
            <Terminal />
            运行日志
          </button>
        ) : (
          <>
            <button className="secondary" onClick={setup}>
              <SlidersHorizontal />
              运行配置
            </button>
            {!live && (
              <button className="primary" disabled={lock || !target} title={target?.key} onClick={start}>
                <Play />
                启动 {target?.name}
              </button>
            )}
          </>
        )}
      </div>
      {source ? (
        <FramePanel
          key={source}
          inspect={inspect}
          id={id}
          port={port}
          candidates={candidates}
          references={baselines.filter((b) => b.id !== id && (!name || b.spec.target === name))}
          initial={
            item?.regression?.comparison && baselines.some((b) => b.id === item.spec.baselineId)
              ? (item.spec.baselineId ?? '')
              : ''
          }
          threshold={item?.regression?.maxChangedPercent}
          runId={live && running?.managedBrp ? running.id : undefined}
        />
      ) : (
        <div className="panel viewEmpty">
          {running ? <Busy /> : <MonitorPlay />}
          <h2>
            {running
              ? running.spec.capture
                ? '等待第 ' + running.spec.frames + ' 帧截图'
                : '正在等待游戏连接'
              : '查看游戏渲染结果'}
          </h2>
          <p>
            {running
              ? '可到运行日志查看编译与启动进度。'
              : '启动游戏后可暂停、单步和截图。要在后台渲染，请在运行配置中开启离屏运行。'}
          </p>
        </div>
      )}
    </section>
  )
}

function FramePanel({
  id,
  inspect,
  port,
  candidates,
  references,
  initial,
  threshold,
  runId,
}: {
  id: string
  inspect: (id: string) => void
  port: number
  candidates: Summary[]
  references: Baseline[]
  initial: string
  threshold?: number
  runId?: string
}) {
  const menu = useContextMenu()
  const [shot, setShot] = useState<Picture>()
  const [base, setBase] = useState<Picture>()
  const [baseline, choose] = useState(initial)
  const connection = useMemo(() => ({ port, runId }), [port, runId])
  const [tick, refresh] = useState(0)
  const queued = useRef(false)
  const frozen = useRef(0)
  const [auto, watch] = useState(false)
  const [busy, wait] = useState(false)
  const readback = useRef<Promise<Picture> | undefined>(undefined)
  const [error, fail] = useState('')
  const [mode, switchTo] = useState<'split' | 'diff' | 'current'>('split')
  const [limit, setLimit] = useState(threshold ?? 0.5)
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    if (!shot) return
    try {
      const bytes = Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
      ])
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    } catch (e) {
      fail('无法复制截图 · ' + String(e))
    }
  }
  const live = !id
  const request = useCallback(() => refresh((i) => i + 1), [])
  // Keep a single trailing render for camera gestures. Cancelling every
  // intermediate readback would starve the image until the drag ends.
  const redraw = useCallback(() => {
    if (readback.current || queued.current) {
      queued.current = true
      return
    }
    queued.current = true
    request()
  }, [request])
  useEffect(() => {
    if (!auto || !live || busy) return
    const timer = window.setTimeout(() => refresh((i) => i + 1), 1100)
    return () => clearTimeout(timer)
  }, [auto, live, busy])
  useEffect(() => {
    let gone = false
    const version = frozen.current
    async function load() {
      wait(true)
      try {
        // A step can be requested while the previous GPU readback is pending.
        // Discard its image and take a fresh one after it finishes.
        await readback.current?.catch(() => undefined)
        if (gone || version !== frozen.current) return
        queued.current = false
        readback.current = invoke<Picture>('screenshot', {
          port,
          runId,
          id: id || null,
          baselineId: baseline || null,
        })
        const picture = await readback.current
        if (gone || version !== frozen.current) return
        setShot(picture)
        fail('')
      } catch (e) {
        if (!gone && version === frozen.current) {
          fail(String(e))
          watch(false)
        }
      } finally {
        if (!gone) {
          readback.current = undefined
          wait(false)
          if (queued.current) request()
        }
      }
    }
    // Let a mount/unmount or an immediate source change cancel the request.
    const timer = window.setTimeout(load, 80)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [id, port, runId, tick, baseline, request])
  useEffect(() => {
    let gone = false
    setBase(undefined)
    if (baseline)
      invoke<Picture>('screenshot', { id: baseline, port: 0 })
        .then((pic) => {
          if (!gone) setBase(pic)
        })
        .catch((e) => {
          if (!gone) fail(String(e))
        })
    return () => {
      gone = true
    }
  }, [baseline])
  const comparison = base && !error ? shot?.comparison : null
  const pass = comparison && comparison.changedPercent <= limit
  const showBoth = base && comparison && mode !== 'current'
  const toolbar = (tools?: ReactNode, cameraActive = false) => (
    <>
      <div className="row frameBar">
        {live ? (
          <>
            <button className="primary" disabled={busy} onClick={request}>
              {busy ? <Busy /> : <Camera />}截图
            </button>
            <label className="row">
              <input type="checkbox" checked={auto} onChange={(e) => watch(e.target.checked)} />
              自动刷新
            </label>
          </>
        ) : (
          <span className="row">
            <History />
            已保存
          </span>
        )}
        {tools}
        <span className="grow" />
        {shot && (
          <button className="icon" title="复制当前截图为 PNG" onClick={copy}>
            {copied ? <Check className="accent" /> : <Copy />}
          </button>
        )}
        <Columns2 />
        <select
          aria-label="对比基准"
          value={baseline}
          disabled={cameraActive || (!baseline && !candidates.length && !references.length) || busy}
          title={cameraActive ? '请先退出调试相机再对比基准图' : undefined}
          onChange={(e) => {
            choose(e.target.value)
            setLimit(references.find((b) => b.id === e.target.value)?.maxChangedPercent ?? 0.5)
            switchTo('split')
            setShot(undefined)
          }}
        >
          <option value="">
            {references.length || candidates.length || baseline ? '选择历史基准图' : '暂无同目标基准图'}
          </option>
          {references.map((b) => (
            <option key={b.id} value={b.id}>
              基准 · {b.name}
            </option>
          ))}
          {candidates.map((run) => (
            <option key={run.id} value={run.id}>
              {title(run)}
            </option>
          ))}
        </select>
        {comparison && (
          <div className="segment">
            {(['split', 'diff', 'current'] as const).map((value, i) => (
              <button
                key={value}
                aria-pressed={mode === value}
                className={mode === value ? 'on' : ''}
                onClick={() => switchTo(value)}
              >
                {['并排', '差异', '当前'][i]}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && (
        <p className="red frameError" role="alert">
          {error}
          {shot && ' · 下方为上一次截图'}
        </p>
      )}
    </>
  )
  return (
    <>
      {live && <StepBar port={connection} onStep={request} />}
      <div
        className="panel framePanel"
        onContextMenu={(e) =>
          menu(e, live ? '游戏画面' : '历史截图', [
            shot && action(Copy, '复制当前截图为 PNG', copy),
            live && !busy && action(Camera, '重新截图', request),
            live && action(MonitorPlay, auto ? '暂停自动刷新' : '开启自动刷新', () => watch(!auto)),
          ])
        }
      >
        {live && !baseline ? (
          <SceneViewport
            {...{ connection, shot, inspect, toolbar, redraw, busy }}
            stale={!!error}
            freezeImage={() => {
              // Keep an automatic readback already in flight from replacing the clicked image.
              if (auto) frozen.current++
              watch(false)
            }}
          />
        ) : (
          <>
            {toolbar()}
            <div className={'frameStage ' + (showBoth ? mode : '')}>
              {showBoth && (
                <figure>
                  <img src={'data:image/png;base64,' + base.data} alt="基准图" />
                  <figcaption>基准 · 第 {base.frame} 帧</figcaption>
                </figure>
              )}
              {shot ? (
                <figure>
                  <img src={'data:image/png;base64,' + shot.data} alt="游戏截图" />
                  {showBoth && (
                    <figcaption>
                      {mode === 'split' ? '当前 · 第 ' + shot.frame + ' 帧' : '像素差异'}
                    </figcaption>
                  )}
                </figure>
              ) : busy ? (
                <Busy />
              ) : (
                <MonitorPlay />
              )}
            </div>
          </>
        )}
        <div className="row frameBar frameMeta">
          {shot && (
            <>
              <code>
                {shot.width} × {shot.height}
              </code>
              <span>第 {shot.frame} 帧</span>
              <span>{shot.headless ? '离屏' : '窗口'}</span>
              {shot.solid && <span className="warn">画面为纯色，请检查相机或加载进度</span>}
            </>
          )}
          <span className="grow" />
          {comparison ? (
            <>
              <b
                className={shot?.solid || base?.solid ? 'warn' : pass ? 'accent' : 'red'}
                title={comparison.changedPixels + ' 个像素的 RGB 任一通道变化超过 8'}
              >
                {shot?.solid || base?.solid ? '纯色待复核' : pass ? '通过' : '超出阈值'} · 差异{' '}
                {comparison.changedPercent.toFixed(3)}%
              </b>
              <label>
                允许差异{' '}
                <input
                  type="number"
                  value={limit}
                  min="0"
                  max="100"
                  step="0.1"
                  onChange={(e) => setLimit(Math.min(100, Math.max(0, Number(e.target.value))))}
                />{' '}
                %
              </label>
            </>
          ) : (
            <small>
              {runId ? '本次运行的最后一张截图会随历史保留' : live ? '手动连接 · 仅预览' : 'PNG'}
            </small>
          )}
        </div>
      </div>
    </>
  )
}
