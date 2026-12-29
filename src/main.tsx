import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Bot,
  BookOpen,
  Boxes,
  Images,
  History,
  Layers3,
  PanelLeftOpen,
  Puzzle,
  Settings as SettingsIcon,
  Square,
  PanelsTopLeft,
  MonitorPlay,
  Keyboard,
  GitCommitHorizontal,
  GitBranch,
  Package,
  Folder,
  CodeXml,
  FileCode2,
  Play,
  RefreshCw,
  Star,
  StarOff,
  X,
  ChevronRight,
  CheckCircle2,
} from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import {
  invoke,
  type Chain,
  type Baseline,
  type Environment,
  type FolderTool,
  type Project,
  type Target,
  type Spec,
  type Info,
  type Report,
  type AssetLocation,
  type Connection,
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
import { ContextMenus, action, copy, useContextMenu } from './ContextMenu'
import { EngineDialog, type EngineOptions } from './Engine'
import { Settings } from './Settings'
import { ProjectMenu, Sidebar } from './Sidebar'
import { useSourceBrowser } from './useSourceBrowser'
import type { SourceQuote } from './attachments'
import { Run } from './Run'
import { AssetPage } from './AssetPage'
import { FoamPage } from './FoamPage'
import type { DocumentPanel } from './foam'
import { EcsPage } from './EcsPage'
import { GameView } from './GameView'
import { PerformancePage } from './PerformancePage'
import { Tools, Records } from './Tools'
import { AgentWorkspaces } from './AgentWorkspaces'
import { TaskCenter } from './TaskCenter'
import { LorePage } from './LorePage'
import { PluginPage, PluginPresets } from './PluginPage'
import { applyPreset, type Preset } from './plugins'
import { usePlugins } from './usePlugins'
import './tasks.css'
import { Launcher, rememberProject } from './Launcher'
import { rememberPosition, resumeWorkspace, type EcsView } from './navigation'
import './style.css'
import './workspace.css'
import './pages.css'
import './foam.css'
import './launcher.css'

const tabs = [
  ['run', '运行台', PanelsTopLeft],
  ['tasks', '任务', Layers3],
  ['view', '画面', MonitorPlay],
  ['performance', '性能', Activity],
  ['assets', '资产', Images],
  ['foam', '文档', BookOpen],
  ['ecs', 'ECS', Boxes],
  ['agent', 'Agent', Bot],
  ['lore', '版本', GitBranch],
  ['history', '历史', History],
  ['plugins', '插件', Puzzle],
] as const
type Page = (typeof tabs)[number][0] | 'mcp'
const serverKey = 'bevy/example/server'
function savedSpec(root: string, t: Target) {
  const spec = read('spec' + root + t.key, initial(t))
  return spec.target === t.key ? spec : initial(t)
}

function App() {
  const menu = useContextMenu()
  const [home, setHome] = useState(true)
  const [env, setEnv] = useState<Environment>()
  const [project, setProject] = useState<Project>()
  const updateVersion = useCallback((root: string, branch: string, revision: string) => {
    setProject((current) =>
      current?.root === root && (current.branch !== branch || current.revision !== revision)
        ? { ...current, branch, revision }
        : current,
    )
  }, [])
  const [toolProject, setToolProject] = useState<Project>()
  const [selection, setSelection] = useState<Spec>()
  const [stars, setStars] = useState<string[]>([])
  const [page, go] = useState<Page>('run')
  const [ecsView, setEcsView] = useState<EcsView>('entities')
  const [entityJump, setEntityJump] = useState<{ id: string; connection: Connection }>()
  const [assetJump, setAssetJump] = useState<AssetLocation>()
  useEffect(() => {
    if (page !== 'ecs' || ecsView !== 'entities') setEntityJump(undefined)
    if (page !== 'assets') setAssetJump(undefined)
  }, [page, ecsView])
  const [archiveId, showArchive] = useState('')
  const [shortcuts, showShortcuts] = useState(false)
  const [error, fail] = useState('')
  const [loading, load] = useState(true)
  const [history, setHistory] = useState<Summary[]>([])
  const [currentOnly, setCurrentOnly] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [report, setReport] = useState<Report | null>(null)
  const [tasks, setTasks] = useState<Summary[]>([])
  const [baselines, setBaselines] = useState<Baseline[]>([])
  const [queue, setQueue] = useState<Baseline[]>([])
  const [launchErrors, setLaunchErrors] = useState<Record<string, { at: number; reason: string }>>({})
  const [approving, approve] = useState<Summary>()
  const [starting, setStarting] = useState(false)
  const [manualPort, setPort] = useState<number>(() => read('port', 15702))
  const [connected, setInfo] = useState<(Info & { port: number; runId?: string }) | null>(null)
  const [brpError, connectionError] = useState('')
  const [connecting, wait] = useState(false)
  const [repair, setRepair] = useState<{ options: EngineOptions; path: string; toolchain?: Chain }>()
  const [engineDialog, showEngine] = useState(false)
  const [settings, show] = useState<'project' | 'api' | 'chatgpt' | null>(null)
  const [temporaryKey, setTemporaryKey] = useState('')
  const [agentBusy, setAgentBusy] = useState(false)
  const [merging, setMerging] = useState(false)
  const [documentPanel, setDocumentPanel] = useState<DocumentPanel>()
  const [pendingQuotes, setPendingQuotes] = useState<SourceQuote[]>([])
  const [reviewCount, setReviewCount] = useState(0)
  const [documentRevision, setDocumentRevision] = useState(0)
  const refreshDocuments = useCallback(() => setDocumentRevision((n) => n + 1), [])
  const [hidden, hide] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const assetSearchRef = useRef<HTMLInputElement>(null)
  const noteSearchRef = useRef<HTMLInputElement>(null)
  const pluginSearchRef = useRef<HTMLInputElement>(null)
  const conversationRef = useRef<HTMLInputElement>(null)
  const plugins = usePlugins(project)
  const presetPlugins = plugins.active.filter((p) => p.manifest.presets?.length)
  const [presetTarget, showPresets] = useState<Target>()
  const p = project
  const spec = selection
  const target = p?.targets.find((t) => t.key === spec?.target)
  const quoteInAgent = useCallback((quotes: SourceQuote[]) => {
    setPendingQuotes((prev) => [...prev, ...quotes])
    go('agent')
  }, [])
  const sourceBrowser = useSourceBrowser(target, quoteInAgent)
  const { navigate, showFiles } = sourceBrowser
  const openAssetSource = useCallback(
    (path: string, line: number) => {
      navigate({ path, line, column: 1 })
      showFiles(true)
      hide(false)
      go('run')
    },
    [navigate, showFiles],
  )
  useEffect(() => {
    if (!sourceBrowser.macros || !p) return
    const root = p.root
    // A server authorized to execute macros must not outlive this opt-in.
    return () => {
      void invoke('source_stop', { root }).catch(() => {})
    }
  }, [sourceBrowser.macros, target, p?.root])
  const searchFiles = (files: boolean) => {
    hide(false)
    sourceBrowser.showFiles(files)
    requestAnimationFrame(() => searchRef.current?.select())
  }
  const busy = report?.summary.state === 'running'
  const managed = busy && report.summary.managedBrp
  const activeCount = tasks.filter((t) => t.state === 'running').length
  const runId = managed ? report.summary.id : undefined
  const port = managed
    ? (report.summary.brpPort ?? 0)
    : tasks.some((t) => t.state === 'running' && t.managedBrp)
      ? 0
      : manualPort
  const connection = useMemo(() => ({ port, runId }), [port, runId])
  const inspectEntity = useCallback(
    (id: string) => {
      setEntityJump({ id, connection })
      setEcsView('entities')
      go('ecs')
    },
    [connection],
  )
  const info = connected?.port === port && connected?.runId === runId ? connected : null
  const server = p?.targets.find((t) => t.key === serverKey)
  const running = busy ? report.summary : null
  const launchLocked = !!queue.length || starting || loading || merging
  const lock = busy || !!activeCount || launchLocked
  const activeTarget = p?.targets.find((t) => t.key === running?.spec.target)
  const select = (t: Target) => saveSpec(savedSpec(p!.root, t))
  const saveSpec = (s: Spec) => {
    setSelection(s)
    if (p) {
      store('spec' + p.root + s.target, s)
      store('target' + p.root, s.target)
    }
  }
  const pick = (t: Target) => {
    if (t === target) sourceBrowser.navigate({ path: sourceBrowser.entry })
    select(t)
    go('run')
  }
  const activateProject = (
    next: Project,
    options: { path?: string; toolchain?: Chain; target?: string; ecsView?: EcsView },
  ) => {
    if (p?.root !== next.root) {
      setTemporaryKey('')
      setInfo(null)
      connectionError('')
    }
    const key = options.target ?? read('target' + next.root, '')
    const t =
      next.targets.find((t) => t.key === key) ??
      next.targets.find((t) => t.key === serverKey) ??
      next.targets.find((t) => t.kind === 'bin' && t.package === next.name) ??
      next.targets.find((t) => t.kind === 'example') ??
      next.targets[0]
    setSelection(savedSpec(next.root, t))
    showPresets(undefined)
    setStars(read('stars' + next.root, []))
    if (options.path) rememberProject(next, options.path, options.toolchain)
    setHome(false)
    sourceBrowser.showFiles(false)
    setProject(next)
    setEcsView(options.ecsView ?? 'entities')
    setHistory([])
    setDocumentPanel(undefined)
    setPendingQuotes([])
    setAssetJump(undefined)
    setEntityJump(undefined)
    setReviewCount(0)
    setBaselines([])
    setTasks([])
    setQueue([])
    setLaunchErrors({})
    approve(undefined)
    showArchive('')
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
      activateProject(next, { path, toolchain })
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
  const reload = async () => {
    fail('')
    load(true)
    try {
      const next = await invoke<Project>('refresh_metadata')
      setProject(next)
      setSelection((current) =>
        next.targets.some((t) => t.key === current?.target)
          ? current
          : savedSpec(next.root, next.targets[0]),
      )
    } catch (e) {
      fail('无法重新扫描项目 · ' + String(e))
    } finally {
      load(false)
    }
  }
  const showJob = (item: Summary) => {
    setReport((prev) => (prev?.summary.id === item.id ? prev : { summary: item, lines: [] }))
    if (item.state !== 'running')
      invoke<Report>('poll', { id: item.id, after: 0 })
        .then((r) => setReport((prev) => (prev?.summary.id === item.id ? r : prev)))
        .catch((e) => fail(String(e)))
  }
  const openFolder = (tool: FolderTool) => {
    fail('')
    invoke<void>('open_project_folder', { tool }).catch((e) => fail(String(e)))
  }
  useEffect(() => {
    if (!isTauri()) {
      fail('新建或打开项目需要桌面端，请运行 npm run desktop。')
      load(false)
      return
    }
    invoke<Environment>('environment')
      .then(({ active, ...env }) => {
        setEnv(env)
        if (active) {
          const position = resumeWorkspace(active)
          activateProject(active.project, { target: position.target, ecsView: position.ecsView })
          setTasks(active.tasks)
          if (position.summary) showJob(position.summary)
          setHome(position.home)
          showArchive(position.archiveId)
          setCurrentOnly(position.currentOnly)
          go(tabs.find(([id]) => id === position.page)?.[0] ?? 'run')
        }
      })
      .catch((e) => fail(String(e)))
      .finally(() => load(false))
  }, [])
  useEffect(() => {
    if (!p || !spec) return
    rememberPosition('workspace', p.root, {
      page: page === 'mcp' ? 'agent' : page,
      ecsView,
      home,
      target: spec.target,
      taskId: report?.summary.id,
      archiveId,
      currentOnly,
    })
  }, [p, page, ecsView, home, spec?.target, report?.summary.id, archiveId, currentOnly])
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
  }, [
    p,
    report?.summary.state,
    activeCount,
    agentBusy,
    refresh,
    page === 'history',
    page === 'view',
    page === 'tasks',
    page === 'plugins',
  ])
  useEffect(() => {
    if (!p) return
    let ignore = false
    invoke<Baseline[]>('baselines')
      .then((rows) => {
        if (!ignore) setBaselines(rows)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [p, refresh, page === 'tasks'])
  useEffect(() => {
    if (!p) return
    let ignore = false,
      timer: number
    async function update() {
      try {
        const rows = await invoke<Summary[]>('tasks')
        if (ignore) return
        setTasks(rows)
        if (!rows.some((row) => row.state === 'running')) return
      } catch (e) {
        if (!ignore) fail(String(e))
      }
      if (!ignore) timer = window.setTimeout(update, 550)
    }
    update()
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [p, report?.summary.id, refresh, starting, page === 'tasks'])
  // Keep the queue in the workbench so the user can stop queued cases independently.
  const submitting = useRef(false)
  useEffect(() => {
    if (
      !p ||
      starting ||
      submitting.current ||
      !queue.length ||
      tasks.filter((t) => t.state === 'running' && t.spec.baselineId).length >= 2
    )
      return
    const item = queue[0]
    submitting.current = true
    setStarting(true)
    invoke<Summary>('start', { spec: { ...item.spec, baselineId: item.id } })
      .then((summary) => {
        setTasks((rows) => [summary, ...rows.filter((r) => r.id !== summary.id)])
      })
      .catch((e) => {
        const error = { at: Date.now(), reason: String(e) }
        setLaunchErrors((prev) => ({ ...prev, [item.id]: error }))
        fail(item.name + ' · ' + error.reason)
      })
      .finally(() => {
        setQueue((q) => (q[0] === item ? q.slice(1) : q))
        submitting.current = false
        setStarting(false)
      })
  }, [p, queue, starting, tasks])

  const launch = async (s: Spec, destination: Page = 'run') => {
    if (starting || loading) return
    setStarting(true)
    fail('')
    connectionError('')
    try {
      const summary = await invoke<Summary>('start', { spec: taskSpec(s) })
      setReport({ summary, lines: [] })
      setTasks((rows) => [summary, ...rows.filter((r) => r.id !== summary.id)])
      setInfo(null)
      showArchive('')
      go(destination)
    } catch (e) {
      fail(String(e))
    } finally {
      setStarting(false)
    }
  }
  const stopInstance = (id: string) => invoke('stop', { id }).catch((e) => fail(String(e)))
  const stop = () => {
    if (running) stopInstance(running.id)
  }
  useEffect(() => {
    if (!busy) return
    const id = report.summary.id
    let after = 0,
      gone = false,
      timer: number
    const poll = async () => {
      try {
        const r = await invoke<Report>('poll', { id, after })
        if (gone || !r) return
        after = r.lines.at(-1)?.n ?? after
        setReport((prev) =>
          prev?.summary.id !== id
            ? prev
            : {
                summary: r.summary,
                lines:
                  !r.lines.length && prev
                    ? prev.lines
                    : [...(prev?.lines ?? []), ...r.lines].slice(-1500),
              },
        )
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
      setInfo({ ...(await rpc<Info>(connection, 'app.info')), ...connection })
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
      rpc<Info>(connection, 'app.info')
        .then((data) => {
          if (!cancelled) setInfo({ ...data, ...connection })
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
  }, [connection, busy, !!info])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'F5' || e.key === 'F6') e.preventDefault()
      if (home || merging || document.querySelector('dialog[open]') || !spec || e.isComposing) return
      if (e.key === 'F5' || e.key === 'F6') {
        if (e.repeat) return
        if (e.key === 'F5')
          launch(spec, page === 'ecs' || page === 'view' || page === 'performance' ? page : 'run')
        else if (busy) stop()
      }
      if (page === 'run' && e.ctrlKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        searchFiles(true)
      }
      if (
        page === 'run' &&
        !e.defaultPrevented &&
        !(e.target as Element)?.closest?.('input,textarea,select') &&
        document.querySelector<HTMLElement>('.sourcePane')?.offsetHeight
      ) {
        if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault()
          sourceBrowser.navigate(e.key === 'ArrowLeft' ? 'back' : 'forward')
        }
        if (e.ctrlKey && ['f', 'g'].includes(e.key.toLowerCase())) {
          e.preventDefault()
          if (e.key.toLowerCase() === 'f') sourceBrowser.api.current?.find()
          else sourceBrowser.api.current?.goToLine()
        }
        if (e.ctrlKey && e.key.toLowerCase() === 'l' && !e.altKey && !e.shiftKey) {
          e.preventDefault()
          if (!e.repeat) sourceBrowser.api.current?.quote()
        }
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const input =
          page === 'agent'
            ? conversationRef
            : page === 'assets'
              ? assetSearchRef
              : page === 'foam'
                ? noteSearchRef
                : page === 'plugins'
                  ? pluginSearchRef
                  : searchRef
        if (input === searchRef) {
          go('run')
          searchFiles(false)
          return
        }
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
        activateProject(next, repair)
        setRepair(undefined)
      }}
    />
  )
  if (!env && loading) return null
  if (!p || !target || !spec || !env)
    return (
      <>
        {launcher}
        {repairDialog}
      </>
    )
  const showPicture = (id: string) => {
    showArchive(id)
    go('view')
  }
  const inspectJob = (item: Summary, page: Page = 'run') => {
    const t = p.targets.find((t) => t.key === item.spec.target)
    if (t) select(t)
    setInfo(null)
    connectionError('')
    showArchive('')
    showJob(item)
    go(page)
  }
  const restore = (s: Spec) => {
    const existing = p.targets.find((t) => t.key === s.target)
    if (!existing) {
      fail('该目标已不在工作区中')
      return
    }
    saveSpec({ ...initial(existing), ...s, baselineId: null, frames: s.frames ?? 120, log: s.log ?? '' })
    go('run')
  }
  const currentReport = report?.summary.spec.target === target.key ? report : null
  const applyPluginPreset = (t: Target, preset: Preset) => {
    const config = t.key === target.key ? spec : savedSpec(p.root, t)
    saveSpec(applyPreset(config, preset))
    showPresets(undefined)
    go('run')
  }
  const targetMenu = (e: MouseEvent, t: Target) => {
    const selected = t.key === target.key
    const config = selected ? spec : savedSpec(p.root, t)
    const saved = stars.includes(t.key)
    menu(
      e,
      t.name,
      [
        (!selected || sourceBrowser.history.current.path !== sourceBrowser.entry) &&
          action(FileCode2, '查看入口源码', () => pick(t)),
        !starting &&
          !loading &&
          action(
            Play,
            running?.spec.target === t.key ? '再启动一个实例' : '开始' + modes[config.mode],
            () => {
              if (!selected) select(t)
              launch(config)
            },
            selected ? 'F5' : undefined,
          ),
        action(History, '查看运行历史', () => {
          if (!selected) select(t)
          setCurrentOnly(true)
          go('history')
        }),
        action(saved ? StarOff : Star, saved ? '取消收藏' : '收藏目标', () => toggle(t.key)),
        !!presetPlugins.length &&
          !loading &&
          !starting &&
          action(Puzzle, '插件预设…', () => showPresets(t)),
      ],
      [copy('复制入口路径', t.path.replaceAll('\\', '/')), copy('复制目标标识', t.key)],
    )
  }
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
      <div
        className="shell"
        hidden={home}
        onContextMenu={(e) =>
          menu(
            e,
            p.name,
            [
              action(CodeXml, '在 VS Code 中打开项目', () => openFolder('vscode')),
              action(Folder, '打开项目文件夹', () => openFolder('explorer')),
              copy('复制项目路径', p.root),
            ],
            [
              !lock && !agentBusy && action(RefreshCw, '重新扫描项目', reload),
              action(Keyboard, '查看快捷键', () => showShortcuts(true), 'Ctrl+/'),
            ],
          )
        }
      >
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
            {...{ p, reload, loading, openFolder }}
            engine={() => showEngine(true)}
            busy={lock || agentBusy}
            open={browse}
          />
          <span className="grow" />
          {(activeCount > 0 || queue.length > 0) && (
            <button className="taskCount" title="管理运行实例" onClick={() => go('tasks')}>
              <Layers3 />
              {activeCount}
              {queue.length > 0 ? ' + ' + queue.length : ''}
            </button>
          )}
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
              if (!port && !managed) {
                go('tasks')
                return
              }
              go('ecs')
              if (!info && port && !connecting) connect()
            }}
            title={
              port
                ? '127.0.0.1:' + port + ' · 打开 ECS 检查器'
                : managed
                  ? '等待应用报告动态端口'
                  : '请在任务页选择一个运行实例'
            }
          >
            <i className="dot" />
            {info
              ? 'BRP 已连接'
              : !port
                ? managed
                  ? 'BRP 启动中'
                  : '选择实例'
                : connecting
                  ? 'BRP 连接中'
                  : 'BRP 未连接'}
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
                  title={
                    id === 'ecs'
                      ? 'ECS 检查器'
                      : id === 'history'
                        ? '运行历史'
                        : id === 'foam' && reviewCount
                          ? '文档 · ' + reviewCount + ' 篇待审阅'
                          : name
                  }
                  onClick={() => {
                    setCurrentOnly(false)
                    if (id === 'view') showArchive('')
                    go(id)
                  }}
                >
                  <Icon />
                  {name}
                  {id === 'agent' && agentBusy && <i className="dot running" />}
                  {id === 'foam' && reviewCount > 0 && <i className="dot warn" />}
                </button>
              )
            })}
          </nav>
          {page === 'run' &&
            (hidden ? (
              <button
                className="showAside"
                title={sourceBrowser.files ? '显示项目文件 (Ctrl+P)' : '显示运行目标 (Ctrl+K)'}
                onClick={() => hide(false)}
              >
                <PanelLeftOpen />
                <span>{sourceBrowser.files ? '项目文件' : '运行目标'}</span>
              </button>
            ) : (
              <Sidebar
                key={p.root}
                {...{ p, pick, stars, toggle, loading, reload, searchRef, targetMenu, sourceBrowser }}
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
                {...{ p, spec, stop, busy, sourceBrowser }}
                searchFiles={() => searchFiles(true)}
                report={currentReport}
                last={history.find((s) => s.spec.target === target.key)}
                starting={starting || loading}
                t={target}
                setSpec={saveSpec}
                presets={presetPlugins.length ? () => showPresets(target) : undefined}
                run={() => launch(spec)}
                starred={stars.includes(target.key)}
                toggle={() => toggle(target.key)}
                inspect={
                  info
                    ? () => {
                        setEcsView('entities')
                        go('ecs')
                      }
                    : undefined
                }
                history={() => {
                  setCurrentOnly(true)
                  go('history')
                }}
              />
            )}
            {page === 'lore' && (
              <LorePage
                key={p.root}
                project={p}
                updateVersion={updateVersion}
                quote={quoteInAgent}
                mergeBusy={lock || agentBusy}
                setMerging={setMerging}
                reloadProject={reload}
              />
            )}
            {page === 'tasks' && (
              <TaskCenter
                {...{
                  tasks,
                  history,
                  baselines,
                  approving,
                  approve,
                  inspectJob,
                  showPicture,
                  stopInstance,
                  queue,
                  launchErrors,
                }}
                active={report?.summary.id}
                run={() => go('run')}
                queueCases={setQueue}
                refresh={() => setRefresh((n) => n + 1)}
              />
            )}
            {page === 'plugins' && (
              <PluginPage
                key={p.root}
                project={p}
                manager={plugins}
                updated={setProject}
                locked={lock || agentBusy}
                {...{ target, tasks, history, pick }}
                searchRef={pluginSearchRef}
                apply={loading || starting ? undefined : (preset) => applyPluginPreset(target, preset)}
              />
            )}
            <AssetPage
              key={p.root + ':' + target.package}
              projectRoot={p.root}
              visible={page === 'assets' && !home}
              target={target.key}
              searchRef={assetSearchRef}
              quote={quoteInAgent}
              focus={assetJump}
              connection={
                info && (!managed || activeTarget?.package === target.package) ? connection : undefined
              }
              differentPackage={!!info && !!managed && activeTarget?.package !== target.package}
              inspect={inspectEntity}
              source={openAssetSource}
              scene={{
                targets: p.targets,
                summary: report?.summary,
                locked: launchLocked,
                start: (key, frames) => {
                  const t = p.targets.find((t) => t.key === key)
                  if (!t || launchLocked) return
                  launch(
                    {
                      ...initial(t),
                      mode: 'frame',
                      autoBrp: true,
                      headless: true,
                      capture: true,
                      frames,
                    },
                    'assets',
                  )
                },
                stop: stopInstance,
              }}
            />
            {page === 'ecs' && (
              <EcsPage
                reveal={entityJump?.connection === connection ? entityJump.id : undefined}
                openAsset={(asset) => {
                  if (managed && activeTarget && activeTarget.package !== target.package)
                    select(activeTarget)
                  setAssetJump(asset)
                  go('assets')
                }}
                view={ecsView}
                onView={setEcsView}
                {...{ connection, info, connect, connecting, openLogs, managed }}
                error={brpError}
                editPort={() => show('project')}
                running={activeTarget?.name}
                target={sceneTarget}
                start={
                  sceneTarget && !lock
                    ? () => {
                        const s = savedSpec(p.root, sceneTarget)
                        const launchSpec: Spec = { ...s, mode: 'run' }
                        saveSpec(launchSpec)
                        launch(launchSpec, 'ecs')
                      }
                    : undefined
                }
              />
            )}
            {page === 'performance' && !home && (
              <PerformancePage
                key={p.root}
                {...{ connection, info, openLogs, managed, connecting, connect }}
                running={activeTarget?.name}
                error={brpError}
                target={sceneTarget}
                start={
                  sceneTarget && !launchLocked && port
                    ? () => launch({ ...savedSpec(p.root, sceneTarget), mode: 'run' }, 'performance')
                    : undefined
                }
                selectInstance={() => go('tasks')}
                setup={() => go('run')}
                view={() => showPicture('')}
              />
            )}
            {page === 'view' && !home && (
              <GameView
                key={p.root}
                inspect={inspectEntity}
                performance={() => go('performance')}
                {...{ port, info, archiveId, showArchive, history, baselines, openLogs }}
                lock={starting || loading}
                summary={report?.summary}
                target={sceneTarget}
                start={() => {
                  if (!sceneTarget) return
                  const s = read('spec' + p.root + sceneTarget.key, initial(sceneTarget))
                  launch({ ...s, mode: 'run' }, 'view')
                }}
                setup={() => go('run')}
              />
            )}
            <div className="documentWorkspace" hidden={page !== 'foam' && page !== 'agent'}>
              <FoamPage
                key={'foam:' + p.root}
                root={p.root}
                visible={page === 'foam' && !home}
                searchRef={noteSearchRef}
                documentRevision={documentRevision}
                agentBusy={agentBusy}
                onReviewCount={setReviewCount}
                agentOpen={!!documentPanel}
                setPanel={setDocumentPanel}
              />
              <AgentWorkspaces
                runId={runId}
                key={'agent:' + p.root}
                visible={page === 'agent'}
                incoming={
                  pendingQuotes.length
                    ? { quotes: pendingQuotes, consumed: () => setPendingQuotes([]) }
                    : undefined
                }
                sidebar={
                  page === 'foam' && !home && documentPanel
                    ? {
                        ...documentPanel,
                        consumed: () => setDocumentPanel({}),
                        close: () => setDocumentPanel(undefined),
                        expand: () => go('agent'),
                      }
                    : undefined
                }
                {...{ p, target, port }}
                searchRef={conversationRef}
                apiKey={temporaryKey}
                onBusy={setAgentBusy}
                onMainIdle={refreshDocuments}
                openVersions={() => go('lore')}
                onTarget={select}
                connected={!!info}
                tools={(owner) => {
                  setToolProject(owner)
                  go('mcp')
                }}
                configure={(chatgpt) => show(chatgpt ? 'chatgpt' : 'api')}
                refreshProject={reload}
              />
            </div>
            {page === 'mcp' && (
              <Tools
                env={env}
                p={toolProject ?? p}
                port={toolProject?.root === p.root ? port : 0}
                back={() => go('agent')}
              />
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
                view={showPicture}
                approve={(item) => {
                  approve(item)
                  go('tasks')
                }}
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
            {port ? '127.0.0.1:' + port : managed ? '等待动态端口' : '未选择实例'}
          </button>
        </footer>
        {presetTarget && (
          <Modal title="插件预设" close={() => showPresets(undefined)}>
            <p>
              目标 <code>{presetTarget.key}</code> · 应用后请在运行台核对配置，按 F5 启动。
            </p>
            {presetPlugins.map((plugin) => (
              <PluginPresets
                showSource
                key={plugin.manifest.id}
                plugin={plugin}
                target={presetTarget}
                apply={
                  loading || starting ? undefined : (preset) => applyPluginPreset(presetTarget, preset)
                }
              />
            ))}
          </Modal>
        )}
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
                <dt>搜索目标、资产、文档、插件或 Agent 对话</dt>
                <dd>
                  <kbd>Ctrl K</kbd>
                </dd>
              </div>
              <div>
                <dt>运行台 · 搜索项目文件</dt>
                <dd>
                  <kbd>Ctrl P</kbd>
                </dd>
              </div>
              <div>
                <dt>源码 · 查找 / 跳转到行</dt>
                <dd>
                  <kbd>Ctrl F</kbd> <kbd>Ctrl G</kbd>
                </dd>
              </div>
              <div>
                <dt>源码 · 转到 Rust 定义</dt>
                <dd>
                  <kbd>F12</kbd> <kbd>Ctrl + 点击</kbd>
                </dd>
              </div>
              <div>
                <dt>源码 · 类型定义 / 实现</dt>
                <dd>
                  <kbd>Alt F12</kbd> <kbd>Ctrl F12</kbd>
                </dd>
              </div>
              <div>
                <dt>源码 · 查找引用</dt>
                <dd>
                  <kbd>Shift F12</kbd>
                </dd>
              </div>
              <div>
                <dt>引用选区或文件到 Agent</dt>
                <dd>
                  <kbd>Ctrl L</kbd>
                </dd>
              </div>
              <div>
                <dt>源码 · 后退 / 前进</dt>
                <dd>
                  <kbd>Alt ←</kbd> <kbd>Alt →</kbd>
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
// WebView2 handles HTML drops so the Agent can use File objects. Never navigate
// away from the desktop when a file is dropped outside the composer.
for (const name of ['dragover', 'drop'] as const) {
  window.addEventListener(name, (event) => {
    if (event.dataTransfer?.types.some((type) => type === 'Files' || type === 'text/uri-list'))
      event.preventDefault()
  })
}
createRoot(document.getElementById('root')!).render(
  <ContextMenus>
    <App />
  </ContextMenus>,
)
