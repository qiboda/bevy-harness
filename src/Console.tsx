import { useState, useMemo, useRef, useEffect, type ReactNode } from 'react'
import {
  TerminalSquare,
  History,
  Search,
  X,
  Eraser,
  Maximize2,
  Minimize2,
  ChevronsDown,
  Boxes,
  CircleAlert,
  TriangleAlert,
  ArrowUpRight,
} from 'lucide-react'
import {
  type Project,
  type Target,
  type Summary,
  type Report,
  type Line,
  elapsed,
  states,
  modes,
} from './types'
import { CopyButton } from './ui'
import { action, copy, useContextMenu } from './ContextMenu'
import { TraceButton } from './Perfetto'
import { diagnosticLink, type Location } from './sourceNavigation'

const stamp = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false })
const labels: Record<string, string> = {
  cmd: '$',
  ready: 'READY',
  stdout: 'OUT',
  stderr: 'LOG',
  success: 'EXIT',
  stopped: 'STOP',
  timeout: 'TIME',
  failed: 'FAIL',
  regression: 'FAIL',
  unverified: 'WARN',
}

function parse(l: Line) {
  const raw = l.text.replace(/\x1b\[[0-9;]*m/g, '')
  const prefix = raw.match(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+(INFO|WARN|ERROR|DEBUG|TRACE)\s+/)
  const text = prefix ? raw.slice(prefix[0].length) : raw
  const level =
    prefix?.[1].toLowerCase() ??
    (l.stream !== 'stdout' && l.stream !== 'stderr'
      ? l.stream
      : /\b(error|panic|panicked)\b/i.test(text)
        ? 'error'
        : /\bwarn(ing)?\b/i.test(text)
          ? 'warn'
          : l.stream)
  return { n: l.n, ms: l.ms, text, level }
}

type Props = {
  openSource: (location: Location) => void
  p: Project
  t: Target
  report: Report | null
  last?: Summary
  max: boolean
  zoom: () => void
  inspect?: () => void
  history: () => void
  children: ReactNode
}

export function Console({
  p,
  t,
  report,
  last,
  max,
  zoom,
  inspect,
  history,
  openSource,
  children,
}: Props) {
  const menu = useContextMenu()
  const [opened] = useState(Date.now)
  const [filter, setFilter] = useState('')
  const [find, setFind] = useState(false)
  const [level, setLevel] = useState('')
  const [clear, setClear] = useState(-1)
  const [follow, setFollow] = useState(true)
  const log = useRef<HTMLDivElement>(null)
  const s = report?.summary
  const end = report?.lines.at(-1)?.n || 0
  const finished = s && s.state !== 'running' ? s.duration : 0
  const entries = useMemo(() => {
    if (!report || !s) {
      const info = [
        '已加载工作区  ' + p.root,
        '已发现 ' +
          p.targets.length +
          ' 个目标，' +
          p.targets.filter((x) => x.kind === 'example').length +
          ' 个示例',
        '已选择 ' + t.key + (t.required.length ? '  ·  必需特性 ' + t.required.join(', ') : ''),
        '按 F5 启动所选任务',
      ]
      return info.map((text, n) => ({ text, n, ms: 0, level: n === info.length - 1 ? 'ready' : 'info' }))
    }
    const logs = report.lines.map(parse)
    logs.unshift({ n: 0, ms: 0, level: 'cmd', text: s.command })
    if (s.state !== 'running')
      logs.push({
        n: end + 1,
        ms: s.duration,
        level: s.state,
        text:
          (s.state === 'unverified'
            ? '未收到 Bevy 的指定帧退出日志，请检查 CI 插件与日志设置'
            : '任务' + states[s.state]) +
          '  ·  ' +
          elapsed(s.duration) +
          (s.code == null ? '' : '  ·  exit ' + s.code),
      })
    return logs
  }, [p, t, report?.lines, s?.id, s?.state, finished])
  const { lines, errors, warnings, plain } = useMemo(() => {
    const shown = entries.filter((l) => l.n > clear)
    const keyword = filter.toLowerCase()
    const lines = shown.filter(
      (l) => (!level || l.level === level) && l.text.toLowerCase().includes(keyword),
    )
    return {
      lines,
      errors: shown.filter((l) => l.level === 'error').length,
      warnings: shown.filter((l) => l.level === 'warn').length,
      plain: lines.map((l) => l.text).join('\n'),
    }
  }, [entries, filter, level, clear])
  useEffect(() => {
    setClear(-1)
    setFollow(true)
    setFilter('')
    setLevel('')
    setFind(false)
  }, [s?.id])
  useEffect(() => {
    if (follow && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [lines, follow, max, find])
  const toggleLevel = (value: string) => setLevel(value === level ? '' : value)
  const closeFilter = () => {
    setFind(false)
    setFilter('')
  }
  const clearDisplay = () => {
    setClear(entries.at(-1)?.n ?? 0)
    setLevel('')
  }
  const toggleFind = () => (find ? closeFilter() : setFind(true))
  return (
    <section
      className="panel console"
      onContextMenu={(e) => {
        const row = (e.target as Element).closest<HTMLElement>('[data-log-index]')
        menu(
          e,
          '控制台 · ' + t.name,
          [
            row && copy('复制这条日志', lines[Number(row.dataset.logIndex)]?.text),
            copy('复制当前显示的日志', plain),
            s && copy('复制本次 Cargo 命令', s.command, TerminalSquare),
          ],
          [
            action(Search, find ? '关闭日志搜索' : '搜索日志', toggleFind),
            (errors > 0 || level === 'error') &&
              action(CircleAlert, level === 'error' ? '取消错误筛选' : '仅显示错误', () =>
                toggleLevel('error'),
              ),
            (warnings > 0 || level === 'warn') &&
              action(TriangleAlert, level === 'warn' ? '取消警告筛选' : '仅显示警告', () =>
                toggleLevel('warn'),
              ),
            action(History, '查看运行历史', history),
            action(max ? Minimize2 : Maximize2, max ? '还原布局' : '展开控制台', zoom),
          ],
          [plain && action(Eraser, '清空显示', clearDisplay)],
        )
      }}
    >
      <div className="row toolbar consoleTop">
        <TerminalSquare />
        <h2>控制台</h2>
        {s && (
          <small className={'row result ' + s.state} title={s.spec.target}>
            <i className="dot" />
            {modes[s.spec.mode]} · {states[s.state]}
            <code>{elapsed(s.duration)}</code>
          </small>
        )}
        <span className="grow" />
        {s?.trace && <TraceButton key={s.id} run={s} />}
        {inspect && (
          <button className="shortcutLink" onClick={inspect}>
            <Boxes />
            检查场景
          </button>
        )}
        {!s && last && (
          <button className="lastRun" onClick={history} title={last.command}>
            <History />
            上次{modes[last.spec.mode]}
            <span className={last.state}>{states[last.state]}</span>
            <code>{elapsed(last.duration)}</code>
            <ArrowUpRight />
          </button>
        )}
        {(errors > 0 || level === 'error') && (
          <button
            className="level error"
            title="仅显示错误"
            aria-pressed={level === 'error'}
            onClick={() => toggleLevel('error')}
          >
            <CircleAlert />
            {errors}
          </button>
        )}
        {(warnings > 0 || level === 'warn') && (
          <button
            className="level warn"
            title="仅显示警告"
            aria-pressed={level === 'warn'}
            onClick={() => toggleLevel('warn')}
          >
            <TriangleAlert />
            {warnings}
          </button>
        )}
        <button className="icon" title="过滤日志" aria-pressed={find} onClick={toggleFind}>
          <Search />
        </button>
        <button className="icon" title="清空显示" onClick={clearDisplay}>
          <Eraser />
        </button>
        <CopyButton text={plain} title="复制日志" />
        <button className="icon" title={max ? '还原' : '展开控制台'} onClick={zoom}>
          {max ? <Minimize2 /> : <Maximize2 />}
        </button>
      </div>
      {find && (
        <div className="row filter">
          <Search />
          <input
            autoFocus
            className="grow"
            value={filter}
            placeholder="过滤日志…"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                closeFilter()
              }
            }}
            onChange={(e) => setFilter(e.target.value)}
          />
          <small>{lines.length} 行</small>
          <button className="icon" title="关闭过滤" onClick={closeFilter}>
            <X />
          </button>
        </div>
      )}
      <div
        className="output scroll grow"
        ref={log}
        tabIndex={0}
        aria-label="任务日志"
        onScroll={(e) => {
          const el = e.currentTarget
          setFollow(el.scrollHeight - el.clientHeight - el.scrollTop < 30)
        }}
      >
        {lines.map((l, index) => {
          const link = diagnosticLink(l.text)
          return (
            <div key={l.n} data-log-index={index}>
              <time>{stamp((s?.started ?? opened) + l.ms)}</time>
              <b className={l.level}>{labels[l.level] || l.level.toUpperCase()}</b>
              <span>
                {link ? (
                  <>
                    {link.prefix}
                    <button
                      className="sourceLink"
                      title="跳转到源码"
                      onClick={() => openSource(link.location)}
                    >
                      {l.text.slice(link.prefix.length)}
                    </button>
                  </>
                ) : (
                  l.text || ' '
                )}
              </span>
            </div>
          )
        })}
        {!lines.length && (
          <small>{filter || level ? '没有匹配的日志' : '已清空显示，运行历史仍会保留完整记录。'}</small>
        )}
      </div>
      {!follow && (
        <button className="icon jump" title="滚动到底部" onClick={() => setFollow(true)}>
          <ChevronsDown />
        </button>
      )}
      {children}
    </section>
  )
}
