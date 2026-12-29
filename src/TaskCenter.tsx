import { useEffect, useState } from 'react'
import {
  Camera,
  Check,
  ClipboardList,
  Layers3,
  ListChecks,
  Play,
  Plus,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { invoke, type Summary, type Picture, type Baseline, modes, states, elapsed } from './types'
import { Modal, Busy, CopyButton } from './ui'
import { action, copy, useContextMenu } from './ContextMenu'

type Props = {
  tasks: Summary[]
  history: Summary[]
  baselines: Baseline[]
  active?: string
  approving?: Summary
  approve: (summary?: Summary) => void
  inspectJob: (item: Summary, page?: 'run' | 'view') => void
  showPicture: (id: string) => void
  stopInstance: (id: string) => void
  queue: Baseline[]
  launchErrors: Record<string, { at: number; reason: string }>
  queueCases: (items: Baseline[]) => void
  refresh: () => void
  run: () => void
}
const brief = (t: string) => t.split('/').pop()
function outcome(s: Summary) {
  const v = s.regression
  return (
    v?.reason ??
    (v?.comparison ? '差异 ' + v.comparison.changedPercent.toFixed(4) + '%' : states[s.state])
  )
}
export function TaskCenter({
  tasks,
  history,
  baselines,
  active,
  approving,
  approve,
  inspectJob,
  showPicture,
  stopInstance,
  queue,
  launchErrors,
  queueCases,
  refresh,
  run,
}: Props) {
  const menu = useContextMenu()
  const live = tasks.filter((s) => s.state === 'running')
  const recent = tasks.filter((s) => s.state !== 'running')
  const available = history.filter(
    (h) =>
      h.spec.capture &&
      h.state === 'success' &&
      h.screenshot &&
      !h.screenshot.solid &&
      !baselines.some((b) => b.id === 'ref-' + h.id),
  )
  const [remove, setRemove] = useState<Baseline>()
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const pendingCase = (b: Baseline) =>
    queue.some((q) => q.id === b.id) || live.some((r) => r.spec.baselineId === b.id)
  const runnable = baselines.filter((b) => !pendingCase(b))
  const del = async () => {
    if (!remove || pending) return
    wait(true)
    try {
      await invoke('remove_baseline', { id: remove.id })
      refresh()
      setRemove(undefined)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <section className="page taskCenter scroll">
      <div className="heading">
        <h1>任务与回归</h1>
        <small className="grow">当前项目 · {live.length} 个实例运行中</small>
        <button className="primary" onClick={run}>
          <Plus />
          启动实例
        </button>
      </div>
      <ActiveAgents />
      <div className="taskGrid">
        <div>
          <div className="row listHeading">
            <Layers3 />
            <h2>运行实例</h2>
            <small>仅显示本工作台启动的任务</small>
          </div>
          <div className="panel taskRows">
            {!live.length && (
              <div className="taskPlaceholder">
                <Layers3 />
                <b>当前没有运行中的实例</b>
                <span>在运行台按 F5 可再启动一个实例</span>
              </div>
            )}
            {live.concat(recent).map((item) => (
              <div
                key={item.id}
                className={'taskRow ' + (active === item.id ? 'selectedTask' : '')}
                onContextMenu={(e) =>
                  menu(
                    e,
                    'PID ' + item.pid + ' · ' + brief(item.spec.target),
                    [
                      action(Terminal, '查看实例日志', () => inspectJob(item)),
                      item.state === 'running' &&
                        item.managedBrp &&
                        action(Camera, '调试此实例', () => inspectJob(item, 'view')),
                      item.state !== 'running' &&
                        item.screenshot &&
                        action(Camera, '查看截图', () => showPicture(item.id)),
                      copy('复制 Cargo 命令', item.command),
                    ],
                    [
                      item.state === 'running' && {
                        ...action(Square, '停止此实例', () => stopInstance(item.id)),
                        danger: true,
                      },
                    ],
                  )
                }
              >
                <div className="row">
                  <i className={'dot ' + item.state} />
                  <b className="grow ellipsis" title={item.spec.target}>
                    {brief(item.spec.target)}
                  </b>
                  <small className={item.state} title={outcome(item)}>
                    {states[item.state]}
                  </small>
                  <code>{elapsed(item.duration)}</code>
                  <button
                    className="icon"
                    title="切换到此实例并查看日志"
                    onClick={() => inspectJob(item)}
                  >
                    <Terminal />
                  </button>
                  {item.state === 'running' ? (
                    <>
                      {item.managedBrp && (
                        <button
                          className="icon"
                          title="调试此实例"
                          onClick={() => inspectJob(item, 'view')}
                        >
                          <Camera />
                        </button>
                      )}
                      <button
                        className="icon red"
                        title={'停止 PID ' + item.pid}
                        onClick={() => stopInstance(item.id)}
                      >
                        <Square fill="currentColor" />
                      </button>
                    </>
                  ) : (
                    item.screenshot && (
                      <button
                        className="icon"
                        title="查看该实例截图"
                        onClick={() => showPicture(item.id)}
                      >
                        <Camera />
                      </button>
                    )
                  )}
                </div>
                <div className="row muted">
                  <code>PID {item.pid}</code>
                  <span>
                    {modes[item.spec.mode]}
                    {item.spec.headless ? ' · 离屏' : ''}
                  </span>
                  {item.spec.capture && <span>第 {item.spec.frames ?? 120} 帧</span>}
                  {item.managedBrp && (
                    <code>
                      {item.brpPort
                        ? 'BRP ' + item.brpPort
                        : item.state === 'running'
                          ? '等待端口'
                          : '无端口'}
                    </code>
                  )}
                  <span className="grow" />
                  <CopyButton text={item.id} title="复制运行 ID" />
                </div>
                {item.regression && (
                  <small className={item.state}>
                    {item.regression.name} · {outcome(item)}
                  </small>
                )}
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="row listHeading">
            <ListChecks />
            <h2 className="grow">视觉回归</h2>
            <button
              className="secondary"
              disabled={!available.length}
              title="从成功的定帧截图建立基准"
              onClick={() => approve(available[0])}
            >
              <Plus />
              基准
            </button>
            <button
              className="primary"
              disabled={!runnable.length || !!queue.length}
              onClick={() => queueCases(runnable)}
            >
              <Play />
              全部重跑
            </button>
          </div>
          {queue.length > 0 && (
            <div className="row queueHint">
              <Busy />
              <span className="grow">等待启动 {queue.length} 项 · 同时运行 2 项</span>
              <button className="link" onClick={() => queueCases([])}>
                取消排队
              </button>
            </div>
          )}
          <div className="panel taskRows">
            {!baselines.length && (
              <div className="taskPlaceholder">
                <ClipboardList />
                <b>还没有视觉基准</b>
                <span>运行帧测试并勾选「保存退出帧截图」，检查截图后将其设为基准。</span>
              </div>
            )}
            {baselines.map((b) => {
              const archived = history.find((s) => s.spec.baselineId === b.id)
              const local = tasks.find((s) => s.spec.baselineId === b.id)
              const last = local && (!archived || local.started >= archived.started) ? local : archived
              const queued = queue.some((c) => c.id === b.id)
              const launchError =
                !queued && launchErrors[b.id]?.at > (last?.started ?? 0) ? launchErrors[b.id].reason : ''
              return (
                <div className="taskRow" key={b.id}>
                  <div className="row">
                    <button
                      className="nameLink ellipsis"
                      title="查看基准图"
                      onClick={() => showPicture(b.id)}
                    >
                      {b.name}
                    </button>
                    <span className="grow" />
                    <button
                      className="icon"
                      title="重跑此基准"
                      disabled={pendingCase(b)}
                      onClick={() => queueCases([...queue, b])}
                    >
                      <Play />
                    </button>
                    <button
                      className="icon"
                      title="移除基准"
                      disabled={pendingCase(b)}
                      onClick={() => {
                        setRemove(b)
                        fail('')
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <small>
                    {brief(b.spec.target)} · 第 {b.frame.frame} 帧 · {b.frame.width} × {b.frame.height} ·{' '}
                    {b.frame.headless ? '离屏' : '窗口'} · 允许 {b.maxChangedPercent}%
                  </small>
                  <div className="row">
                    <span
                      className={
                        'grow ellipsis ' +
                        (queued ? 'muted' : launchError ? 'failed' : (last?.state ?? 'muted'))
                      }
                      title={queued ? undefined : launchError || (last && outcome(last))}
                    >
                      {queued
                        ? '排队中'
                        : launchError
                          ? '启动失败 · ' + launchError
                          : last
                            ? states[last.state] + (last.regression ? ' · ' + outcome(last) : '')
                            : '尚未回归'}
                    </span>
                    {!queued && !launchError && last?.screenshot && last.state !== 'running' && (
                      <button className="link" onClick={() => showPicture(last.id)}>
                        查看对比
                      </button>
                    )}
                    <CopyButton text={b.id} title="复制基准 ID" />
                  </div>
                </div>
              )
            })}
          </div>
          <p className="muted">基准保留原运行参数，独立于历史记录保存。重跑只会增加测试结果。</p>
        </div>
      </div>
      {approving && (
        <Approval
          key={approving.id}
          current={approving}
          items={available}
          select={approve}
          saved={() => {
            approve()
            refresh()
          }}
        />
      )}
      {remove && (
        <Modal title="移除视觉基准" close={() => setRemove(undefined)} locked={pending}>
          <p>移除「{remove.name}」的基准图与配置后，历史任务会保留，已创建的独立工作区不受影响。</p>
          {error && <p className="red">{error}</p>}
          <button className="danger" onClick={del} disabled={pending}>
            移除基准
          </button>
        </Modal>
      )}
    </section>
  )
}
function Approval({
  current,
  items,
  select,
  saved,
}: {
  current: Summary
  items: Summary[]
  select: (s?: Summary) => void
  saved: () => void
}) {
  const [name, rename] = useState(
    brief(current.spec.target) + ' · 第 ' + current.screenshot?.frame + ' 帧',
  )
  const [limit, setLimit] = useState('0.5')
  const [photo, setPhoto] = useState<Picture>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    let gone = false
    invoke<Picture>('screenshot', { port: 0, id: current.id })
      .then((p) => {
        if (!gone) setPhoto(p)
      })
      .catch((e) => {
        if (!gone) fail(String(e))
      })
    return () => {
      gone = true
    }
  }, [current.id])
  const save = async () => {
    if (!photo || busy) return
    wait(true)
    try {
      await invoke('approve_baseline', { id: current.id, name, limit: Number(limit) })
      saved()
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="确认视觉基准" locked={busy} close={() => select()}>
      <form
        className="baselineForm"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <select
          aria-label="定帧截图"
          value={current.id}
          onChange={(e) => select(items.find((s) => s.id === e.target.value))}
        >
          {(!items.some((s) => s.id === current.id) ? [current, ...items] : items).map((s) => (
            <option key={s.id} value={s.id}>
              {brief(s.spec.target)} · {s.screenshot?.frame} 帧 ·{' '}
              {new Date(s.started).toLocaleString('zh-CN')}
            </option>
          ))}
        </select>
        {photo ? (
          <img src={'data:image/png;base64,' + photo.data} alt="即将保存的基准图" />
        ) : (
          !error && <Busy />
        )}
        <label>
          名称
          <input value={name} required maxLength={80} onChange={(e) => rename(e.target.value)} />
        </label>
        <label>
          允许差异 (%)
          <input
            type="number"
            min={0}
            max={100}
            step="any"
            required
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <small>任一 RGB 通道变化超过 8 就计入差异。纯色图和不同尺寸的画面不能通过回归。</small>
        {error && <span className="red">{error}</span>}
        <button className="primary" disabled={!photo || busy}>
          <Check />
          保存基准
        </button>
      </form>
    </Modal>
  )
}

type Activity = { lane: string; id: string; target: string }
function ActiveAgents() {
  const [rows, list] = useState<Activity[]>([])
  const [error, fail] = useState('')
  const [pending, wait] = useState<string[]>([])
  useEffect(() => {
    let gone = false
    let timer: number
    const sync = async () => {
      try {
        const items = await invoke<Activity[]>('active_agents')
        if (gone) return
        list(items.sort((a, b) => a.lane.localeCompare(b.lane)))
        if (items.length) timer = window.setTimeout(sync, 900)
      } catch (e) {
        if (!gone) fail(String(e))
      }
    }
    sync()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [])
  async function stop(a: Activity) {
    fail('')
    wait((prev) => [...prev, a.id])
    try {
      await invoke('agent_stop', { lane: a.lane || null, taskId: a.id })
    } catch (e) {
      fail(String(e))
      wait((prev) => prev.filter((id) => id !== a.id))
    }
  }
  if (!rows.length && !error) return null
  return (
    <div className="panel runningAgents">
      {error && (
        <div className="errorBar row" role="alert">
          {error}
          <button onClick={() => fail('')}>关闭</button>
        </div>
      )}
      {rows.map((a) => (
        <div className="taskRow" key={a.id}>
          <div className="row">
            <Busy />
            <b>Agent · {a.lane || '主项目'}</b>
            <span className="ellipsis grow" title={a.target}>
              {a.target}
            </span>
            <button className="secondary" disabled={pending.includes(a.id)} onClick={() => stop(a)}>
              <Square />
              停止 Agent
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
