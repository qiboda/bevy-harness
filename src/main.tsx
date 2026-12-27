import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Bot,
  Boxes,
  History,
  PanelLeftOpen,
  Settings as SettingsIcon,
  Square,
  PanelsTopLeft,
  Keyboard,
  GitCommitHorizontal,
  Package,
  Folder,
  X,
  ChevronRight,
  CheckCircle2,
} from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import {
  invoke,
  type Chain,
  type Environment,
  type Project,
  type Target,
  type Spec,
  type Info,
  type Report,
  type Summary,
  initial,
  read,
  store,
  rpc,
  elapsed,
  runnable,
  modes,
  states,
  taskSpec,
} from './types'
import { Busy, Modal } from './ui'
import { EngineDialog, type EngineOptions } from './Engine'
import { Settings } from './Settings'
import { ProjectMenu, Sidebar } from './Sidebar'
import { Run } from './Run'
import { Inspector } from './Inspector'
import { Tools, Records } from './Tools'
import { Agent } from './Agent'
import { Launcher, rememberProject } from './Launcher'
import './style.css'
import './workspace.css'
import './pages.css'
import './launcher.css'

const tabs = [
  ['run', '运行台', PanelsTopLeft],
  ['ecs', 'ECS', Boxes],
  ['agent', 'Agent', Bot],
  ['history', '历史', History],
] as const
type Page = (typeof tabs)[number][0] | 'mcp'
const serverKey = 'bevy/example/server'
function App() {
  const [home, setHome] = useState(true)
  const [env, setEnv] = useState<Environment>()
  const [project, setProject] = useState<Project>()
  const [selection, setSelection] = useState<Spec>()
  const [stars, setStars] = useState<string[]>([])
  const [page, go] = useState<Page>('run')
  const [shortcuts, showShortcuts] = useState(false)
  const [error, fail] = useState('')
  const [loading, load] = useState(true)
  const [history, setHistory] = useState<Summary[]>([])
  const [currentOnly, setCurrentOnly] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [report, setReport] = useState<Report | null>(null)
  const [starting, setStarting] = useState(false)
  const [manualPort, setPort] = useState<number>(() => read('port', 15702))
  const [connected, setInfo] = useState<(Info & { port: number }) | null>(null)
  const [brpError, connectionError] = useState('')
  const [connecting, wait] = useState(false)
  const [repair, setRepair] = useState<{ options: EngineOptions; path: string; toolchain?: Chain }>()
  const [engineDialog, showEngine] = useState(false)
  const [settings, show] = useState<'project' | 'api' | 'chatgpt' | null>(null)
  const [temporaryKey, setTemporaryKey] = useState('')
  const [agentBusy, setAgentBusy] = useState(false)
  const [hidden, hide] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const conversationRef = useRef<HTMLInputElement>(null)
  const p = project
  const spec = selection
  const target = p?.targets.find((t) => t.key === spec?.target)
  const busy = report?.summary.state === 'running'
  const managed = busy && report.summary.managedBrp
  const port = managed ? (report.summary.brpPort ?? 0) : manualPort
  const info = connected?.port === port ? connected : null
  const server = p?.targets.find((t) => t.key === serverKey)
  const running = busy ? report.summary : null
  const lock = busy || starting || loading
  const activeTarget = p?.targets.find((t) => t.key === running?.spec.target)
  const select = (t: Target) => saveSpec(read('spec' + p!.root + t.key, initial(t)))
  const saveSpec = (s: Spec) => {
    setSelection(s)
    if (p) {
      store('spec' + p.root + s.target, s)
      store('target' + p.root, s.target)
    }
  }
  const pick = (t: Target) => {
    select(t)
    go('run')
  }
  const activateProject = (next: Project, path: string, toolchain?: Chain) => {
    if (p?.root !== next.root) {
      setTemporaryKey('')
      setInfo(null)
      connectionError('')
    }
    const key = read('target' + next.root, '')
    const t =
      next.targets.find((t) => t.key === key) ??
      next.targets.find((t) => t.key === serverKey) ??
      next.targets.find((t) => t.kind === 'bin' && t.package === next.name) ??
      next.targets.find((t) => t.kind === 'example') ??
      next.targets[0]
    setSelection(read('spec' + next.root + t.key, initial(t)))
    setStars(read('stars' + next.root, []))
    rememberProject(next, path, toolchain)
    setHome(false)
    setProject(next)
    setHistory([])
    go('run')
    setReport(null)
  }
  const open = async (path: string, toolchain?: Chain) => {
    fail('')
    load(true)
    try {
      const next = await invoke<Project | { missingEngine: EngineOptions }>('open_project', {
        path,
        toolchain,
      })
      if ('missingEngine' in next) {
        setRepair({ options: next.missingEngine, path, toolchain })
        return
      }
      activateProject(next, path, toolchain)
    } catch (e) {
      fail(String(e))
    } finally {
      load(false)
    }
  }
  const browse = async () => {
    try {
      const dir = await invoke<string | null>('pick_project')
      if (dir) await open(dir)
    } catch (e) {
      fail(String(e))
    }
  }
  const reload = () => open(read('last', { path: p!.root }).path, p!.toolchain)
  useEffect(() => {
    if (!isTauri()) {
      fail('新建或打开项目需要桌面端，请运行 npm run desktop。')
      load(false)
      return
    }
    invoke<Environment>('environment')
      .then(setEnv)
      .catch((e) => fail(String(e)))
      .finally(() => load(false))
  }, [])
  useEffect(() => {
    if (!p) return
    let ignore = false
    setHistoryLoading(true)
    setHistoryError('')
    invoke<Summary[]>('history')
      .then((rows) => {
        if (!ignore) setHistory(rows)
      })
      .catch((e) => {
        if (!ignore) setHistoryError(String(e))
      })
      .finally(() => {
        if (!ignore) setHistoryLoading(false)
      })
    return () => {
      ignore = true
    }
  }, [p, report?.summary.state, agentBusy, refresh, page === 'history'])
  const launch = async (s: Spec, destination: Page = 'run') => {
    if (lock) return
    setStarting(true)
    fail('')
    connectionError('')
    try {
      const summary = await invoke<Summary>('start', { spec: taskSpec(s) })
      setReport({ summary, lines: [] })
      go(destination)
    } catch (e) {
      fail(String(e))
    } finally {
      setStarting(false)
    }
  }
  const stop = () => invoke('stop').catch((e) => fail(String(e)))
  useEffect(() => {
    if (!busy) return
    let after = 0,
      gone = false,
      timer: number
    const poll = async () => {
      try {
        const r = await invoke<Report>('poll', { after })
        if (gone || !r) return
        after = r.lines.at(-1)?.n ?? after
        setReport((prev) => ({
          summary: r.summary,
          lines:
            !r.lines.length && prev ? prev.lines : [...(prev?.lines ?? []), ...r.lines].slice(-1500),
        }))
        if (r.summary.state !== 'running') return
      } catch (e) {
        if (!gone) fail(String(e))
      }
      if (!gone) timer = window.setTimeout(poll, 230)
    }
    poll()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [busy, report?.summary.id])
  const connect = async () => {
    if (!port) return
    wait(true)
    connectionError('')
    try {
      setInfo({ ...(await rpc<Info>(port, 'app.info')), port })
    } catch (e) {
      setInfo(null)
      connectionError(String(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (!port || (!info && !busy)) return
    let cancelled = false
    let timer: number
    const probe = () => {
      rpc<Info>(port, 'app.info')
        .then((data) => {
          if (!cancelled) setInfo({ ...data, port })
        })
        .catch(() => {
          if (!cancelled) setInfo(null)
        })
        .finally(() => {
          if (!cancelled) timer = window.setTimeout(probe, 2000)
        })
    }
    probe()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [port, busy, !!info])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'F5' || e.key === 'F6') e.preventDefault()
      if (home || document.querySelector('dialog[open]') || !spec || e.isComposing) return
      if (e.key === 'F5' || e.key === 'F6') {
        if (e.repeat) return
        if (e.key === 'F5') launch(spec)
        else if (busy) stop()
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (page !== 'agent') go('run')
        hide(false)
        const input = page === 'agent' ? conversationRef : searchRef
        requestAnimationFrame(() => input.current?.select())
      }
      if (e.ctrlKey && e.key === '/') {
        e.preventDefault()
        showShortcuts(true)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const toggle = (k: string) => {
    const next = stars.includes(k) ? stars.filter((x) => x !== k) : [...stars, k]
    setStars(next)
    store('stars' + p!.root, next)
  }
  const launcher = (
    <Launcher
      env={env}
      error={error}
      loading={loading}
      open={open}
      browse={browse}
      onDownloaded={() => {
        if (env) setEnv({ ...env, engine: { ...env.engine, ready: true } })
      }}
      clearError={() => fail('')}
      onBack={
        p
          ? () => {
              fail('')
              setHome(false)
            }
          : undefined
      }
    />
  )
  const repairDialog = repair && env && (
    <EngineDialog
      initial={repair.options}
      close={() => setRepair(undefined)}
      update={(next, shared) => {
        setEnv({ ...env, engine: shared })
        activateProject(next, repair.path, repair.toolchain)
        setRepair(undefined)
      }}
    />
  )
  if (!p || !target || !spec || !env)
    return (
      <>
        {launcher}
        {repairDialog}
      </>
    )
  const restore = (s: Spec) => {
    const existing = p.targets.find((t) => t.key === s.target)
    if (!existing) {
      fail('该目标已不在工作区中')
      return
    }
    saveSpec({ ...initial(existing), ...s, frames: s.frames ?? 120, log: s.log ?? '' })
    go('run')
  }
  const currentReport = report?.summary.spec.target === target.key ? report : null
  const sceneTarget = runnable(target) ? target : server
  const openLogs = () => {
    const t = p.targets.find((t) => t.key === report?.summary.spec.target)
    if (t && t.key !== target.key) select(t)
    go('run')
  }
  const status = loading
    ? '正在扫描'
    : starting
      ? '正在启动'
      : running
        ? modes[running.spec.mode] + '中'
        : currentReport
          ? states[currentReport.summary.state]
          : '就绪'
  return (
    <>
      {repairDialog}
      {home && launcher}
      <div className="shell" hidden={home}>
        <header>
          <div className="brand">
            <img alt="" src="/bevy.svg" />
            Bevy Harness
          </div>
          <ProjectMenu
            home={() => {
              fail('')
              setHome(true)
            }}
            {...{ p, reload }}
            engine={() => showEngine(true)}
            busy={lock || agentBusy}
            open={browse}
          />
          <span className="grow" />
          {running && (
            <div className="row taskStatus">
              <button onClick={openLogs} title={running.spec.target + ' · 查看日志'}>
                <Busy />
                <span className="ellipsis">{activeTarget?.name}</span>
                <code>{elapsed(running.duration)}</code>
              </button>
              <button className="icon red" title="停止桌面任务 (F6)" onClick={stop}>
                <Square fill="currentColor" />
              </button>
            </div>
          )}
          <button
            className={'connection ' + (info ? 'accent' : !port || connecting ? 'warn' : '')}
            onClick={() => {
              go('ecs')
              if (!info && port && !connecting) connect()
            }}
            title={port ? '127.0.0.1:' + port + ' · 打开 ECS 检查器' : '等待应用报告动态端口'}
          >
            <i className="dot" />
            {info ? 'BRP 已连接' : !port ? 'BRP 启动中' : connecting ? 'BRP 连接中' : 'BRP 未连接'}
          </button>
          <span className="separator" />
          <button className="icon" title="快捷键 (Ctrl+/)" onClick={() => showShortcuts(true)}>
            <Keyboard />
          </button>
          <button
            className="icon"
            title="设置 · 项目与 Agent 账号"
            onClick={() =>
              show(
                page === 'agent'
                  ? read<string>('agent:model:' + p.root, '') === 'chatgpt'
                    ? 'chatgpt'
                    : 'api'
                  : 'project',
              )
            }
          >
            <SettingsIcon />
          </button>
        </header>
        <div className="body">
          <nav aria-label="工作区">
            {tabs.map(([id, name, Icon]) => {
              const active = page === id || (id === 'agent' && page === 'mcp')
              return (
                <button
                  key={id}
                  aria-current={active ? 'page' : undefined}
                  title={id === 'ecs' ? 'ECS 检查器' : id === 'history' ? '运行历史' : name}
                  onClick={() => {
                    setCurrentOnly(false)
                    go(id)
                  }}
                >
                  <Icon />
                  {name}
                  {id === 'agent' && agentBusy && <i className="dot running" />}
                </button>
              )
            })}
          </nav>
          {page === 'run' &&
            (hidden ? (
              <button className="showAside" title="显示运行目标 (Ctrl+K)" onClick={() => hide(false)}>
                <PanelLeftOpen />
                <span>运行目标</span>
              </button>
            ) : (
              <Sidebar
                key={p.root}
                {...{ p, pick, stars, toggle, loading, reload, searchRef }}
                busy={lock || agentBusy}
                running={running?.spec.target}
                recent={history.map((h) => h.spec.target)}
                selected={target.key}
                hide={() => hide(true)}
              />
            ))}
          <main>
            {error && (
              <div className="errorBar row" role="alert">
                <span className="grow">{error}</span>
                <button className="icon" title="关闭提示" onClick={() => fail('')}>
                  <X />
                </button>
              </div>
            )}
            {page === 'run' && (
              <Run
                key={p.root}
                {...{ p, spec, stop, busy, openLogs }}
                report={currentReport}
                last={history.find((s) => s.spec.target === target.key)}
                starting={starting || loading}
                t={target}
                setSpec={saveSpec}
                run={() => launch(spec)}
                starred={stars.includes(target.key)}
                toggle={() => toggle(target.key)}
                inspect={info ? () => go('ecs') : undefined}
                history={() => {
                  setCurrentOnly(true)
                  go('history')
                }}
              />
            )}
            {page === 'ecs' && (
              <Inspector
                key={port}
                {...{ port, info, connect, connecting, openLogs, managed }}
                error={brpError}
                editPort={() => show('project')}
                running={activeTarget?.name}
                target={sceneTarget}
                start={
                  sceneTarget && !lock
                    ? () => {
                        const s = read('spec' + p.root + sceneTarget.key, initial(sceneTarget))
                        const launchSpec: Spec = { ...s, mode: 'run' }
                        saveSpec(launchSpec)
                        launch(launchSpec, 'ecs')
                      }
                    : undefined
                }
              />
            )}
            <Agent
              key={'agent:' + p.root}
              visible={page === 'agent'}
              {...{ p, target, port }}
              searchRef={conversationRef}
              apiKey={temporaryKey}
              onBusy={setAgentBusy}
              onTarget={select}
              connected={!!info}
              tools={() => go('mcp')}
              configure={(chatgpt) => show(chatgpt ? 'chatgpt' : 'api')}
              refreshProject={async () => {
                if (lock) return
                try {
                  const next = await invoke<Project | { missingEngine: EngineOptions }>('open_project', {
                    path: read('last', { path: p.root }).path,
                    toolchain: p.toolchain,
                  })
                  if ('missingEngine' in next) {
                    setRepair({ options: next.missingEngine, path: p.root, toolchain: p.toolchain })
                    return
                  }
                  setProject(next)
                  if (!next.targets.some((t) => t.key === spec.target)) select(next.targets[0])
                } catch (e) {
                  fail('无法重新扫描项目 · ' + String(e))
                }
              }}
            />
            {page === 'mcp' && (
              <Tools env={env} p={p} port={port || manualPort} back={() => go('agent')} />
            )}
            {page === 'history' && (
              <Records
                items={history}
                busy={historyLoading}
                current={currentOnly}
                error={historyError}
                load={() => setRefresh((x) => x + 1)}
                selected={target}
                restore={restore}
              />
            )}
          </main>
        </div>
        <footer>
          <span className={'row ' + (running ? 'running' : (currentReport?.summary.state ?? ''))}>
            {lock ? <Busy /> : currentReport ? <i className="dot" /> : <CheckCircle2 />}
            {status}
          </span>
          <span className="separator" />
          <span className="row folderPath" title={p.root}>
            <Folder />
            <span className="ellipsis">{p.root}</span>
          </span>
          <span className="grow" />
          {p.revision && (
            <span className="row">
              <GitCommitHorizontal />
              {p.revision}
            </span>
          )}
          <span className="row">
            <Package />
            {p.name === 'bevy' ? 'Bevy' : p.name} {p.version}
          </span>
          <button onClick={() => show('project')}>
            Rust {p.rust || '未找到'}
            <ChevronRight />
          </button>
          <button onClick={() => show('project')} title="设置手动连接端口">
            {port ? '127.0.0.1:' + port : '等待动态端口'}
          </button>
        </footer>
        {engineDialog && (
          <EngineDialog
            close={() => showEngine(false)}
            update={(next, shared) => {
              setProject(next)
              setEnv({ ...env, engine: shared })
              if (!next.targets.some((t) => t.key === spec.target)) select(next.targets[0])
              showEngine(false)
            }}
          />
        )}
        {shortcuts && (
          <Modal title="快捷键" close={() => showShortcuts(false)}>
            <dl className="keyHelp">
              <div>
                <dt>启动所选任务</dt>
                <dd>
                  <kbd>F5</kbd>
                </dd>
              </div>
              <div>
                <dt>停止桌面任务</dt>
                <dd>
                  <kbd>F6</kbd>
                </dd>
              </div>
              <div>
                <dt>搜索目标，在 Agent 中搜索对话</dt>
                <dd>
                  <kbd>Ctrl K</kbd>
                </dd>
              </div>
              <div>
                <dt>选择搜索结果</dt>
                <dd>
                  <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd>
                </dd>
              </div>
              <div>
                <dt>发送 Agent 消息</dt>
                <dd>
                  <kbd>Ctrl Enter</kbd>
                </dd>
              </div>
              <div>
                <dt>查看快捷键</dt>
                <dd>
                  <kbd>Ctrl /</kbd>
                </dd>
              </div>
            </dl>
          </Modal>
        )}
        {settings && (
          <Settings
            initial={settings}
            temporary={!!temporaryKey}
            setTemporary={setTemporaryKey}
            close={() => show(null)}
          >
            <p>{p.root}</p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const form = new FormData(e.currentTarget)
                const n = Number(form.get('port')),
                  tc = (form.get('chain') ?? p.toolchain) as Chain
                if (n !== manualPort) {
                  store('port', n)
                  setPort(n)
                  setInfo(null)
                  connectionError('')
                }
                if (tc !== p.toolchain) open(read('last', { path: p.root }).path, tc)
                show(null)
              }}
            >
              <label>
                Rust 工具链
                <select defaultValue={p.toolchain} disabled={lock || agentBusy} name="chain">
                  <option value="default">项目默认</option>
                  <option value="stable">stable</option>
                  <option value="nightly">nightly</option>
                </select>
              </label>
              <small>
                已检测到 Rust {p.rust || '不可用'}
                {p.minRust && ' · 项目要求 ' + p.minRust}
              </small>
              <label>
                手动连接端口 · 托管任务优先使用动态端口
                <input
                  type="number"
                  name="port"
                  required
                  defaultValue={manualPort}
                  min="1"
                  max="65535"
                />
              </label>
              <div className="row end">
                <button type="button" className="secondary" onClick={() => show(null)}>
                  取消
                </button>
                <button className="primary">保存设置</button>
              </div>
            </form>
          </Settings>
        )}
      </div>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
