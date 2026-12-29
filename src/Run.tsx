import { lazy, Suspense, useState, useEffect } from 'react'
import {
  Play,
  Puzzle,
  Square,
  ChevronRight,
  SlidersHorizontal,
  RotateCcw,
  CheckCheck,
  FlaskConical,
  ScanLine,
  ChevronDown,
  Settings2,
  Terminal,
} from 'lucide-react'
import {
  type Project,
  type Target,
  type Spec,
  type Report,
  type Mode,
  type Summary,
  modes,
  invoke,
  runnable,
  initial,
  taskSpec,
} from './types'
import { CopyButton, Busy, Modal } from './ui'
import type { SourceBrowser } from './useSourceBrowser'
import { Console } from './Console'
import { action, copy, useContextMenu } from './ContextMenu'

const Source = lazy(() => import('./Source').then((module) => ({ default: module.Source })))

type Props = {
  p: Project
  sourceBrowser: SourceBrowser
  searchFiles: () => void
  t: Target
  spec: Spec
  setSpec: (s: Spec) => void
  presets?: () => void
  run: () => void
  stop: () => void
  busy: boolean
  report: Report | null
  last?: Summary
  starred: boolean
  toggle: () => void
  starting: boolean
  inspect?: () => void
  history: () => void
}

const actions = [
  ['run', Play, '启动所选程序或示例'],
  ['check', CheckCheck, '使用 cargo check 检查编译错误'],
  ['test', FlaskConical, '运行该目标的 Rust 测试'],
  ['frame', ScanLine, '按固定时间步运行，在指定帧退出'],
] as const

function unavailable(mode: Mode, t: Target) {
  if (mode !== 'run' && mode !== 'frame') return ''
  if (!runnable(t)) return '仅程序和示例可以启动'
  return mode === 'frame' && !t.ci ? '缺少 Bevy CI 测试特性' : ''
}

export function Run({
  p,
  sourceBrowser,
  searchFiles,
  t,
  spec,
  setSpec,
  presets,
  run,
  stop,
  busy,
  report,
  starred,
  toggle,
  starting,
  inspect,
  history,
  last,
}: Props) {
  const menu = useContextMenu()
  const [cmd, setCmd] = useState('')
  const [err, setErr] = useState('')
  const [config, setConfig] = useState(false)
  const [max, setMax] = useState<'source' | 'logs' | null>(null)
  const running = busy && !!report
  const scene = spec.mode === 'run' || spec.mode === 'frame'
  useEffect(() => {
    let ignore = false
    setCmd('')
    setErr('')
    invoke<string>('preview', { spec: taskSpec(spec) })
      .then((c) => {
        if (!ignore) setCmd(c)
      })
      .catch((e) => {
        if (!ignore) setErr(String(e))
      })
    return () => {
      ignore = true
    }
  }, [spec, p])
  useEffect(() => {
    setMax(null)
  }, [t.key, report?.summary.id])
  useEffect(() => {
    setMax((current) => (current === 'logs' ? null : current))
  }, [sourceBrowser.history.current])
  const count = [
    spec.features.length,
    spec.mode !== 'check' && spec.args.length,
    spec.timeout,
    spec.log !== 'info',
    spec.symbols && !spec.release,
  ].filter(Boolean).length
  const configMenu = (e: React.MouseEvent) =>
    menu(e, '运行配置 · ' + t.name, [
      copy('复制 Cargo 命令', cmd, Terminal),
      !starting && action(Settings2, '更多参数', () => setConfig(true)),
      cmd &&
        !starting &&
        action(Play, running ? '再启动一个实例' : '开始' + modes[spec.mode], run, 'F5'),
    ])
  return (
    <div
      className={'workspace' + (report ? ' hasReport' : '') + (max ? ' zoom-' + max : '')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !config) setMax(null)
      }}
    >
      <div className="upper">
        <Suspense
          fallback={
            <section className="panel sourcePane">
              <div className="sourceMessage">
                <Busy />
              </div>
            </section>
          }
        >
          <Source
            key={JSON.stringify([t.key, sourceBrowser.history.current.path])}
            {...{ t, spec, starred, toggle, sourceBrowser, searchFiles }}
            root={p.root}
            max={max === 'source'}
            zoom={() => setMax(max ? null : 'source')}
          />
        </Suspense>
        <section className="panel launchPanel" onContextMenu={configMenu}>
          <div className="toolbar row">
            <SlidersHorizontal />
            <h2 className="grow">运行配置</h2>
            {presets && (
              <button className="icon" title="插件预设" disabled={starting} onClick={presets}>
                <Puzzle />
              </button>
            )}
            <button
              className="icon"
              title="恢复目标默认参数"
              disabled={starting}
              onClick={() => setSpec(initial(t))}
            >
              <RotateCcw />
            </button>
          </div>
          <fieldset className="scroll options" disabled={starting}>
            <div className="optionLabel">任务类型</div>
            <div className="actionGrid" role="group" aria-label="任务类型">
              {actions.map(([m, Icon, hint]) => (
                <button
                  key={m}
                  aria-pressed={m === spec.mode}
                  title={unavailable(m, t) || hint}
                  disabled={!!unavailable(m, t)}
                  onClick={() => setSpec({ ...spec, mode: m })}
                >
                  <Icon />
                  {modes[m]}
                </button>
              ))}
            </div>
            <label className="row option">
              <span className="grow">构建模式</span>
              <span className="select">
                <select
                  aria-label="构建模式"
                  value={spec.release ? 'release' : 'dev'}
                  onChange={(e) => setSpec({ ...spec, release: e.target.value === 'release' })}
                >
                  <option value="dev">Debug</option>
                  <option value="release">Release</option>
                </select>
                <ChevronDown />
              </span>
            </label>
            {spec.mode === 'frame' && (
              <label className="row option frameInput" title="固定时间步 1/60 秒">
                <span className="grow">退出帧</span>
                <input
                  type="number"
                  min="1"
                  max="1000000"
                  required
                  value={spec.frames || ''}
                  onChange={(e) => setSpec({ ...spec, frames: Number(e.target.value) })}
                  onBlur={(e) => {
                    if (!e.target.validity.valid) setSpec({ ...spec, frames: 120 })
                  }}
                />
              </label>
            )}
            {scene && (
              <label
                className="row option"
                title={
                  t.harness ? '通过 DefaultPlugins 分配独立的本机端口' : '需要在程序中手动注册 BRP 插件'
                }
              >
                <span className="grow">自动连接 BRP</span>
                {t.harness ? (
                  <input
                    className="switch"
                    type="checkbox"
                    role="switch"
                    checked={spec.autoBrp !== false}
                    onChange={(e) =>
                      setSpec({
                        ...spec,
                        autoBrp: e.target.checked,
                        ...(!e.target.checked && { headless: false, capture: false }),
                      })
                    }
                  />
                ) : (
                  <small>手动接入</small>
                )}
              </label>
            )}
            {scene && t.harness && spec.autoBrp !== false && (
              <>
                <label
                  className="row option"
                  title="不创建系统窗口，仍需 GPU。仅支持带 bevy_harness_visual 的引擎。"
                >
                  <span className="grow">离屏运行 · Headless</span>
                  {t.visual ? (
                    <input
                      type="checkbox"
                      className="switch"
                      role="switch"
                      checked={!!spec.headless}
                      onChange={(e) => setSpec({ ...spec, headless: e.target.checked })}
                    />
                  ) : (
                    <small>引擎不支持</small>
                  )}
                </label>
                {spec.mode === 'frame' && t.visual && (
                  <label className="row option" title="在退出帧请求截图，等 PNG 写入完成再退出">
                    <span className="grow">保存退出帧截图</span>
                    <input
                      type="checkbox"
                      className="switch"
                      role="switch"
                      checked={!!spec.capture}
                      onChange={(e) => setSpec({ ...spec, capture: e.target.checked })}
                    />
                  </label>
                )}
              </>
            )}
            {scene && (t.trace || spec.perfetto) && (
              <label
                className="row option"
                title="通过 trace_chrome 采集，结束后从控制台或历史查看。建议用帧测试限制采集量。"
              >
                <span className="grow">性能采集 · Perfetto</span>
                <input
                  type="checkbox"
                  className="switch"
                  role="switch"
                  checked={!!spec.perfetto}
                  onChange={(e) => setSpec({ ...spec, perfetto: e.target.checked })}
                />
              </label>
            )}
            {scene && spec.perfetto && <small>建议用帧测试限制写盘量，最多归档前 256 MiB。</small>}
            <button className="row moreOptions" onClick={() => setConfig(true)}>
              <Settings2 />
              <span className="grow">更多参数</span>
              {count > 0 && <small className="count">{count}</small>}
              <ChevronRight />
            </button>
            {spec.mode === 'check' && !!spec.args.length && <small>检查时将忽略程序参数</small>}
          </fieldset>
          <div className="launchAction">
            <div className="row multiLaunch">
              <button className="primary" disabled={!cmd || starting} onClick={run}>
                {starting ? <Busy /> : <Play fill="currentColor" />}
                {running ? '再启动' : modes[spec.mode]}
                <kbd>F5</kbd>
              </button>
              {running && (
                <button className="danger" onClick={stop} title="仅停止当前实例 (F6)">
                  <Square fill="currentColor" />
                  停止
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
      <Console
        key={t.key}
        openSource={sourceBrowser.navigate}
        {...{ p, t, report, inspect, history, last }}
        max={max === 'logs'}
        zoom={() => setMax(max ? null : 'logs')}
      >
        <div className="command row" onContextMenu={configMenu}>
          <Terminal />
          {err ? (
            <span role="alert" className="red grow">
              {err}
            </span>
          ) : (
            <code className="grow" title={cmd}>
              {cmd.split(' ').map((s, i) => (
                <span key={i} className={i === 0 ? 'accent' : s.startsWith('-') ? 'flag' : ''}>
                  {s + ' '}
                </span>
              ))}
            </code>
          )}
          {spec.mode === 'frame' && <small>{spec.frames} 帧</small>}
          <CopyButton text={cmd} title="复制 Cargo 命令" />
        </div>
      </Console>
      {config && <Config p={p} t={t} spec={spec} save={setSpec} close={() => setConfig(false)} />}
    </div>
  )
}

function Config({
  p,
  t,
  spec,
  save,
  close,
}: {
  p: Project
  t: Target
  spec: Spec
  save: (s: Spec) => void
  close: () => void
}) {
  const [s, set] = useState(spec)
  const [features, edit] = useState(s.features.join(', '))
  const [args, input] = useState(s.args.join('\n'))
  return (
    <Modal title="运行参数" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save({
            ...s,
            features: features.split(/[\s,]+/).filter(Boolean),
            args: args.split('\n').filter(Boolean),
          })
          close()
        }}
      >
        <label>
          附加 Features
          <input
            value={features}
            onChange={(e) => edit(e.target.value)}
            placeholder="用空格或逗号分隔"
          />
        </label>
        {t.required.length > 0 && <small>自动启用 {t.required.join(', ')}</small>}
        <label>
          {s.mode === 'check' ? '程序参数 · 检查模式下忽略' : '程序参数 · 每行一个'}
          <textarea
            disabled={s.mode === 'check'}
            rows={3}
            value={args}
            onChange={(e) => input(e.target.value)}
            placeholder="--example-flag"
          />
        </label>
        <div className="row">
          <label className="grow">
            日志过滤 RUST_LOG
            <input value={s.log} onChange={(e) => set({ ...s, log: e.target.value })} />
          </label>
          <label>
            超时秒数
            <input
              type="number"
              min="1"
              max="86400"
              placeholder={s.mode === 'frame' ? '900' : '不限'}
              value={s.timeout ?? ''}
              onChange={(e) => set({ ...s, timeout: Number(e.target.value) || null })}
            />
          </label>
        </div>
        {p.name === 'bevy' && !s.release && (
          <label className="row">
            <input
              type="checkbox"
              checked={s.symbols}
              onChange={(e) => set({ ...s, symbols: e.target.checked })}
            />
            保留 Bevy 调试符号
          </label>
        )}
        <div className="row end">
          <button className="secondary" type="button" onClick={close}>
            取消
          </button>
          <button className="primary">应用参数</button>
        </div>
      </form>
    </Modal>
  )
}
