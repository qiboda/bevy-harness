import { useState, useEffect } from 'react'
import {
  Bot,
  Camera,
  RefreshCw,
  History,
  Search,
  RotateCcw,
  X,
  TerminalSquare,
  ListFilter,
} from 'lucide-react'
import {
  type Environment,
  type Project,
  type Summary,
  type Target,
  type Spec,
  type Report,
  invoke,
  states,
  elapsed,
  modes,
} from './types'
import { CopyButton, Busy } from './ui'
import { TraceButton } from './Perfetto'
import { action, copy, useContextMenu } from './ContextMenu'

const descriptions = [
  '搜索项目、Git 版本与 Cargo 目标',
  '读取目标 Rust 入口文件',
  '启动运行、检查、测试或帧测试',
  '读取任务状态和增量日志',
  '停止本次代理会话启动的进程',
  '读取桌面和代理的历史结果',
  '查询 BRP、ECS 组件和诊断信息',
  '获取游戏画面、读取历史截图或比较基准图',
  '列出已批准的视觉基准或按原配置执行回归测试',
  '查询实体层级、组件、Resource、调度依赖、碰撞体、摄像机、光源和游戏状态',
]
export function Tools({
  env,
  p,
  port,
  back,
}: {
  env: Environment
  p: Project
  port: number
  back: () => void
}) {
  const [control, set] = useState(false)
  const [toml, format] = useState(false)
  const args = [
    '--mcp',
    '--project',
    p.root,
    '--toolchain',
    p.toolchain,
    ...(port ? ['--port', String(port)] : ['--isolated']),
    ...(control ? ['--control'] : []),
  ]
  const config = toml
    ? '[mcp_servers.bevy]\ncommand = ' + JSON.stringify(env.exe) + '\nargs = ' + JSON.stringify(args)
    : JSON.stringify({ mcpServers: { bevy: { command: env.exe, args } } }, null, 2)
  return (
    <div className="page scroll">
      <div className="heading">
        <button className="secondary" onClick={back}>
          ← Agent
        </button>
        <h1>MCP 配置</h1>
        <span className="chip">MCP · stdio</span>
      </div>
      <div className="block panel">
        <div className="row">
          <Bot className="accent" />
          <h2>接入编程代理</h2>
          <span className="grow" />
          <div className="segment">
            <button className={!toml ? 'on' : ''} onClick={() => format(false)}>
              JSON
            </button>
            <button className={toml ? 'on' : ''} onClick={() => format(true)}>
              Codex TOML
            </button>
          </div>
          <CopyButton text={config} label="复制配置" />
        </div>
        <p>
          将配置合并到 MCP
          客户端并重新加载。客户端会启动独立进程，可以构建和执行当前项目，结果会同步到运行历史。请只连接信任的项目。
        </p>
        <pre>{config}</pre>
        <label className="row">
          <input type="checkbox" checked={control} onChange={(e) => set(e.target.checked)} />
          允许代理修改组件、创建和删除实体、暂停、单步和模拟输入
        </label>
        <small>
          {control ? env.controls.join(' · ') : '默认只读访问 BRP，可在桌面端手动编辑组件。'}
        </small>
      </div>
      <div className="block panel">
        <h2>可用工具 · {env.tools.length}</h2>
        {env.tools.map((t, i) => (
          <details key={t.name}>
            <summary>
              <code>{t.name}</code>
              {descriptions[i]}
            </summary>
            <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
          </details>
        ))}
      </div>
    </div>
  )
}

type RecordsProps = {
  items: Summary[]
  error: string
  busy: boolean
  load: () => void
  selected: Target
  current: boolean
  restore: (spec: Spec) => void
  view: (id: string) => void
  approve: (summary: Summary) => void
}

export function Records({
  items,
  error,
  busy,
  load,
  selected,
  current,
  restore,
  view,
  approve,
}: RecordsProps) {
  const menu = useContextMenu()
  const [term, search] = useState('')
  const [onlyTarget, filter] = useState(current)
  const [state, setState] = useState('')
  const [id, select] = useState('')
  const [log, show] = useState<Report>()
  const [problem, fail] = useState('')
  const visible = items.filter(
    (s) =>
      (!onlyTarget || s.spec.target === selected.key) &&
      (!state || s.state === state) &&
      [s.spec.target, s.origin, modes[s.spec.mode], s.spec.perfetto ? 'Perfetto' : ''].some((x) =>
        x.toLowerCase().includes(term.trim().toLowerCase()),
      ),
  )
  const result = visible.find((s) => s.id === id) ?? visible[0]
  useEffect(() => {
    show(undefined)
    fail('')
    if (!result) return
    let ignore = false
    invoke<Report>('report', { id: result.id })
      .then((r) => {
        if (!ignore) show(r)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [result])
  const text =
    log && log.summary.id === result?.id
      ? [log.summary.command, ...log.lines.map((l) => l.text)].join('\n')
      : ''
  const recordMenu = (e: React.MouseEvent, item: Summary) =>
    menu(
      e,
      item.spec.target,
      [
        item !== result && action(TerminalSquare, '查看运行日志', () => select(item.id)),
        item.screenshot && action(Camera, '查看截图', () => view(item.id)),
        action(RotateCcw, '恢复运行参数', () => restore(item.spec)),
      ],
      [copy('复制 Cargo 命令', item.command), item === result && copy('复制运行日志', text)],
    )
  return (
    <section
      className="page history"
      onContextMenu={(e) =>
        menu(e, '运行历史', [
          !busy && action(RefreshCw, '刷新历史', load),
          action(ListFilter, onlyTarget ? '显示所有目标' : '仅看当前目标', () => filter(!onlyTarget)),
        ])
      }
    >
      <div className="heading">
        <h1>运行历史</h1>
        <small>当前工作区最近 40 次已结束的任务</small>
        <span className="grow" />
        <button className="secondary" disabled={busy} onClick={load}>
          {busy ? <Busy /> : <RefreshCw />}刷新
        </button>
      </div>
      <div className="row historyFilter">
        <div className="search">
          <Search />
          <input
            placeholder="搜索目标、任务或来源"
            value={term}
            onChange={(e) => search(e.target.value)}
          />
          {term && (
            <button className="icon" title="清除搜索" onClick={() => search('')}>
              <X />
            </button>
          )}
        </div>
        <select value={state} aria-label="筛选运行结果" onChange={(e) => setState(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(states)
            .filter(([k]) => k !== 'running')
            .map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
        </select>
        <button
          className="secondary"
          aria-pressed={onlyTarget}
          title={selected.key}
          onClick={() => filter(!onlyTarget)}
        >
          <ListFilter />
          仅当前目标<span className="ellipsis">{selected.name}</span>
        </button>
        <span className="grow" />
        <small>{visible.length} 条记录</small>
      </div>
      {error && (
        <p role="alert" className="red">
          {error}
        </p>
      )}
      {!result ? (
        <div className="panel empty grow">
          {busy ? (
            <Busy />
          ) : (
            <>
              <History />
              <h2>{items.length ? '没有匹配的记录' : '还没有已结束的任务'}</h2>
              {items.length > 0 ? (
                <button
                  className="secondary"
                  onClick={() => {
                    search('')
                    filter(false)
                    setState('')
                  }}
                >
                  清除筛选
                </button>
              ) : (
                <p>在运行台执行任务后，可以在这里查看日志和恢复参数。</p>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="panel historyBody">
          <div className="recordList scroll">
            {visible.map((s) => (
              <button
                key={s.id}
                aria-current={s.id === result.id}
                className="record"
                onContextMenu={(e) => recordMenu(e, s)}
                onClick={() => select(s.id)}
              >
                <span className="row">
                  <i className={'dot ' + s.state} />
                  <b className="grow ellipsis" title={s.spec.target}>
                    {s.spec.target.split('/').pop()}
                  </b>
                  {s.trace && <small className="accent">Perfetto</small>}
                  <small className={s.state}>{states[s.state]}</small>
                </span>
                <small className="row">
                  {modes[s.spec.mode]} · {s.origin}
                  <span className="grow" />
                  <time>
                    {new Date(s.started).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false,
                    })}
                  </time>
                </small>
              </button>
            ))}
          </div>
          <div className="recordDetail" onContextMenu={(e) => recordMenu(e, result)}>
            <div className="recordInfo">
              <div className="row">
                <h2 title={result.spec.target} className="grow ellipsis">
                  {result.spec.target}
                </h2>
                {result.screenshot && (
                  <button className="secondary" onClick={() => view(result.id)}>
                    查看截图
                  </button>
                )}
                {result.state === 'success' &&
                  result.spec.capture &&
                  result.screenshot &&
                  !result.screenshot.solid && (
                    <button className="secondary" onClick={() => approve(result)}>
                      设为基准
                    </button>
                  )}
                <button className="primary" onClick={() => restore(result.spec)}>
                  <RotateCcw />
                  恢复运行参数
                </button>
              </div>
              <div className="row">
                <b className={result.state}>{states[result.state]}</b>
                <span>
                  {modes[result.spec.mode]}
                  {result.spec.mode === 'frame' && ' · ' + (result.spec.frames ?? 120) + ' 帧'}
                  {result.spec.headless && ' · 离屏'}
                </span>
                <span>{result.spec.release ? 'Release' : 'Debug'}</span>
                <code>{elapsed(result.duration)}</code>
                <code>exit {result.code ?? '—'}</code>
                <small>{new Date(result.started).toLocaleString('zh-CN', { hour12: false })}</small>
              </div>
              {result.spec.perfetto && <TraceButton key={result.id} run={result} details />}
              {result.regression && (
                <small className={result.state}>
                  {result.regression.name} ·{' '}
                  {result.regression.reason ??
                    '差异 ' + result.regression.comparison?.changedPercent.toFixed(4) + '%'}{' '}
                  · 允许 {result.regression.maxChangedPercent}%
                </small>
              )}
            </div>
            <div className="toolbar row">
              <TerminalSquare />
              <h2 className="grow">运行日志</h2>
              <CopyButton text={text} title="复制日志" />
            </div>
            {problem ? (
              <p className="red sourceMessage">{problem}</p>
            ) : text ? (
              <pre key={result.id} className="scroll grow archived">
                {text}
              </pre>
            ) : (
              <div className="sourceMessage">
                <Busy />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
