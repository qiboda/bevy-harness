import { useState, useRef, useEffect } from 'react'
import { Code2, FolderOpen, Plus, Layers3, History } from 'lucide-react'
import { Agent, type AgentProps } from './Agent'
import {
  invoke,
  type Project,
  type FolderTool,
  type Summary,
  type Report,
  type Picture,
  states,
  modes,
} from './types'
import { Busy, Modal, CopyButton } from './ui'

type CopyInfo = { key: string; root: string }
type Activity = { lane: string; id: string; target: string }
type Workspace = { p: Project; target: string }

type Props = AgentProps & { onMainIdle: () => void }

export function AgentWorkspaces({ sidebar, incoming, onMainIdle, ...props }: Props) {
  const { p, visible, onBusy } = props
  const [copies, list] = useState<CopyInfo[]>([])
  const [loaded, keep] = useState<Record<string, Workspace>>({})
  const [current, show] = useState('')
  useEffect(() => {
    if (incoming) show('')
  }, [incoming])
  const [modal, create] = useState(false)
  const [results, showResults] = useState(false)
  const [name, rename] = useState('')
  const [waiting, wait] = useState(false)
  const [error, fail] = useState('')
  const [running, setRunning] = useState<string[]>([])
  const [recovered, recover] = useState<Activity[]>([])
  const hiddenRef = useRef<HTMLInputElement>(null)
  const active = (key: string) => running.includes(key) || recovered.some((a) => a.lane === key)
  const mainActive = active('')
  const wasActive = useRef(false)
  useEffect(() => {
    // A copy can still be running when the main workspace finishes writing.
    if (wasActive.current && !mainActive) onMainIdle()
    wasActive.current = mainActive
  }, [mainActive, onMainIdle])
  useEffect(() => {
    onBusy(!!running.length || !!recovered.length || waiting)
  }, [running, recovered, waiting, onBusy])
  useEffect(() => {
    let ignore = false
    let timer: number
    const sync = async () => {
      try {
        const jobs = await invoke<Activity[]>('active_agents')
        if (ignore) return
        recover(jobs)
        if (jobs.length) timer = window.setTimeout(sync, 900)
      } catch (e) {
        if (!ignore) fail(String(e))
      }
    }
    sync()
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [p.root])
  useEffect(() => {
    if (!visible) return
    let ignore = false
    invoke<CopyInfo[]>('agent_copies')
      .then((rows) => {
        if (!ignore) list(rows)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [p.root, visible])
  const load = async (key: string, make = false) => {
    const project = await invoke<Project>('agent_project', { key, create: make })
    keep((prev) => ({ ...prev, [key]: { p: project, target: prev[key]?.target ?? props.target.key } }))
    if (make) list((prev) => [...prev, { key, root: project.root }])
  }
  const open = async (key: string, make = false) => {
    if (waiting) return
    fail('')
    if (!make && (!key || Object.hasOwn(loaded, key))) {
      show(key)
      return
    }
    wait(true)
    try {
      await load(key, make)
      show(key)
      create(false)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  const folder = (tool: FolderTool) =>
    invoke('open_project_folder', { lane: current || null, tool }).catch((e) => fail(String(e)))
  const lane = loaded[current]
  const common = (key: string) => ({
    visible: sidebar ? key === '' : visible && current === key,
    searchRef: current === key ? props.searchRef : hiddenRef,
    pendingId: recovered.find((a) => a.lane === key)?.id,
    onBusy: (busy: boolean) =>
      setRunning((prev) => (busy ? [...prev, key] : prev.filter((k) => k !== key))),
  })
  return (
    <div
      className={'agentWorkspaces' + (sidebar ? ' documentAgent' : '')}
      hidden={!visible && !sidebar}
      role={sidebar ? 'complementary' : undefined}
      aria-label={sidebar ? '文档 Agent' : undefined}
    >
      <div className="row agentBar" hidden={!!sidebar}>
        <Layers3 />
        <div className="row agentTabs scroll">
          {[{ key: '', root: p.root }, ...copies].map((c) => (
            <button
              key={c.key}
              title={c.root}
              aria-pressed={current === c.key}
              onClick={() => open(c.key)}
              disabled={waiting}
            >
              {active(c.key) && <Busy />}
              {c.key || '主项目'}
            </button>
          ))}
        </div>
        <button
          className="secondary"
          onClick={() => {
            fail('')
            rename('')
            create(true)
          }}
          disabled={waiting || active('')}
          title="复制主项目，独立编辑和测试"
        >
          <Plus />
          独立副本
        </button>
        {lane && (
          <button className="secondary" onClick={() => showResults(true)}>
            <History />
            运行结果
          </button>
        )}
        <span className="grow" />
        {waiting ? (
          <Busy />
        ) : (
          <small className="ellipsis" title={lane?.p.root ?? p.root}>
            {lane ? '独立源码 · 独立构建' : '主项目'}
            {running.length > 0 ? ' · ' + running.length + ' 个 Agent 工作中' : ''}
          </small>
        )}
        <CopyButton text={lane?.p.root ?? p.root} title="复制当前工作区路径" />
        <button className="icon" title="在 VS Code 中打开当前工作区" onClick={() => folder('vscode')}>
          <Code2 />
        </button>
        <button
          className="icon"
          title="在文件资源管理器中打开当前工作区"
          onClick={() => folder('explorer')}
        >
          <FolderOpen />
        </button>
      </div>
      {error && !modal && (
        <div className="errorBar row" role="alert">
          {error}
          <button onClick={() => fail('')}>关闭</button>
        </div>
      )}
      <Agent
        {...props}
        {...common('')}
        incoming={incoming}
        sidebar={
          sidebar && {
            ...sidebar,
            expand: () => {
              show('')
              sidebar.expand()
            },
          }
        }
      />
      {Object.entries(loaded).map(([key, item]) => (
        <Agent
          key={key}
          {...props}
          {...common(key)}
          p={item.p}
          lane={key}
          port={0}
          runId={undefined}
          connected={false}
          target={item.p.targets.find((t) => t.key === item.target) ?? item.p.targets[0]}
          onTarget={(t) => keep((prev) => ({ ...prev, [key]: { ...prev[key], target: t.key } }))}
          refreshProject={() => load(key)}
        />
      ))}
      {results && lane && <CopyHistory key={current} lane={current} close={() => showResults(false)} />}
      {modal && (
        <Modal title="创建独立开发副本" locked={waiting} close={() => create(false)}>
          <form
            className="baselineForm"
            onSubmit={(e) => {
              e.preventDefault()
              open(name, true)
            }}
          >
            <p>
              副本保存在同级新目录。启用 Lore 后，从主项目已提交的检查点创建独立分支，请先保存变更。
              其他项目沿用当前磁盘文件。每个副本保留独立的对话、构建目录和游戏实例。
            </p>
            <label>
              副本名称
              <input
                autoFocus
                placeholder="如 combat"
                value={name}
                onChange={(e) => rename(e.target.value.toLowerCase())}
                required
                maxLength={36}
                pattern={'[a-z0-9_\\-]+'}
              />
            </label>
            <code>
              {p.root}-agent-{name || '…'}
            </code>
            <small>
              不复制 Git
              历史、凭据目录和构建缓存。磁盘中保留每个副本，修改不会自动合并。首次编译可能需要较长时间。
            </small>
            {error && (
              <span role="alert" className="red">
                {error}
              </span>
            )}
            <button className="primary" disabled={waiting || !name}>
              {waiting ? <Busy /> : <Plus />}创建并打开
            </button>
          </form>
        </Modal>
      )}
    </div>
  )
}

function CopyHistory({ lane, close }: { lane: string; close: () => void }) {
  const [rows, list] = useState<Summary[]>()
  const [id, choose] = useState('')
  const [error, fail] = useState('')
  const [report, setReport] = useState<Report>()
  const [photo, setPhoto] = useState<Picture>()
  useEffect(() => {
    let gone = false
    invoke<Summary[]>('history', { lane })
      .then((items) => {
        if (!gone) list(items)
      })
      .catch((e) => {
        if (!gone) fail(String(e))
      })
    return () => {
      gone = true
    }
  }, [lane])
  const item = rows?.find((s) => s.id === id) ?? rows?.[0]
  useEffect(() => {
    if (!item) return
    let gone = false
    setPhoto(undefined)
    setReport(undefined)
    fail('')
    const args = { lane, id: item.id }
    const warn = (e: unknown) => {
      if (!gone) fail(String(e))
    }
    invoke<Report>('report', args)
      .then((r) => {
        if (!gone) setReport(r)
      })
      .catch(warn)
    if (item.screenshot)
      invoke<Picture>('screenshot', { ...args, port: 0 })
        .then((p) => {
          if (!gone) setPhoto(p)
        })
        .catch(warn)
    return () => {
      gone = true
    }
  }, [lane, item])
  const verdict = item?.regression
  return (
    <Modal title={lane + ' · 运行结果'} close={close}>
      <div className="baselineForm copyResults">
        {error && (
          <div className="red" role="alert">
            {error}
          </div>
        )}
        {!rows && !error && <Busy />}
        {rows?.length === 0 && <p>此副本还没有已完成的运行记录。</p>}
        {item && (
          <>
            <select aria-label="副本运行记录" value={item.id} onChange={(e) => choose(e.target.value)}>
              {rows?.map((s) => (
                <option key={s.id} value={s.id}>
                  {new Date(s.started).toLocaleString('zh-CN', { hour12: false })} · {s.spec.target} ·{' '}
                  {modes[s.spec.mode]} · {states[s.state]}
                </option>
              ))}
            </select>
            <div className="row">
              <b className={item.state}>{states[item.state]}</b>
              <span className="grow" />
              <code>{item.id}</code>
            </div>
            {verdict && (
              <p>
                {verdict.name} ·{' '}
                {verdict.reason ??
                  (verdict.comparison
                    ? '差异 ' +
                      verdict.comparison.changedPercent.toFixed(4) +
                      '% · 上限 ' +
                      verdict.maxChangedPercent +
                      '%'
                    : '')}
              </p>
            )}
            {report?.summary.id === item.id && (
              <>
                {photo && (
                  <img
                    src={'data:image/png;base64,' + photo.data}
                    alt={item.spec.target + ' 的实际截图'}
                  />
                )}
                <code>{item.command}</code>
                <details open={!item.screenshot}>
                  <summary>运行日志 · 最近 150 行</summary>
                  <pre>
                    {report.lines
                      .slice(-150)
                      .map((l) => l.text)
                      .join('\n') || '无日志'}
                  </pre>
                </details>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
