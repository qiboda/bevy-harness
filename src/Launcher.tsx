import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  Layers3,
  Plus,
  X,
  Gamepad2,
  Clock3,
  HardDrive,
} from 'lucide-react'
import { EngineChoice } from './Engine'
import {
  type EngineMode,
  type Chain,
  type Environment,
  type Project,
  invoke,
  read,
  store,
} from './types'
import { Busy } from './ui'
import { Island } from './Island'
import { action, copy, useContextMenu } from './ContextMenu'

type Recent = { path: string; name?: string; toolchain?: Chain; opened?: number }
function recentProjects(): Recent[] {
  const last = read<Recent | null>('last', null)
  return read('recentProjects', last?.path ? [last] : [])
}

export function rememberProject(p: Project, path: string, toolchain?: Chain) {
  const next = { path, toolchain, name: p.name, opened: Date.now() }
  store('recentProjects', [next, ...recentProjects().filter((item) => item.path !== path)].slice(0, 8))
  store('last', { path, toolchain })
}

type Props = {
  env?: Environment
  loading: boolean
  error: string
  clearError: () => void
  open: (path: string, chain?: Chain) => Promise<void>
  browse: () => Promise<void>
  onBack?: () => void
  onDownloaded: () => void
}

function join(parent: string, name: string) {
  return parent ? parent.replace(/[\\/]+$/, '') + (parent.includes('\\') ? '\\' : '/') + name : ''
}

export function Launcher({
  env,
  loading,
  error,
  clearError,
  open,
  browse,
  onBack,
  onDownloaded,
}: Props) {
  const menu = useContextMenu()
  const [recent, setRecent] = useState(recentProjects)
  const [creating, create] = useState(false)
  const [useLore, setLore] = useState(false)
  const [mode, setMode] = useState<EngineMode>('shared')
  const [name, setName] = useState('')
  const [template, choose] = useState<'2d' | '3d'>('2d')
  const [parent, location] = useState(read('gameParent', env?.defaultParent ?? ''))
  const [message, fail] = useState('')
  const [pending, setPending] = useState('')
  const engine = env?.engine
  const dir = engine?.ready ? engine.path : ''
  const busy = !!pending || loading
  const fullPath = join(parent, name.trim())
  const selectedEngine =
    mode === 'shared'
      ? engine
      : {
          path: env
            ? join(
                parent ? join(parent, name.trim() || 'my_game') : 'my_game',
                env.projectEngine.replaceAll('/', parent.includes('\\') ? '\\' : '/'),
              )
            : '',
          ready: false,
          development: false,
        }
  const clear = () => {
    clearError()
    fail('')
  }
  const back = () => {
    clear()
    if (creating) create(false)
    else onBack?.()
  }
  const execute = async (label: string, work: () => Promise<void>) => {
    if (busy || !env) return
    clear()
    setPending(label)
    try {
      await work()
    } catch (e) {
      fail(String(e))
    } finally {
      setPending('')
    }
  }
  const changeDir = () =>
    execute('选择目录…', async () => {
      const chosen = await invoke<string | null>('pick_project', { purpose: 'parent' })
      if (chosen) location(chosen)
    })
  const downloadEngine = async () => {
    setPending('正在从 GitHub 下载并验证 harness 分支…')
    await invoke<string>('download_engine')
    onDownloaded()
  }
  const submit = () =>
    execute('正在创建游戏项目…', async () => {
      if (!selectedEngine?.ready) setPending('正在从 GitHub 下载并验证 harness 分支…')
      const project = await invoke<string>('create_project', {
        name: name.trim(),
        parent,
        template,
        mode,
        useLore,
      })
      if (mode === 'shared') onDownloaded()
      store('gameParent', parent)
      await open(project)
    })
  const validName = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name.trim())
  const newGame = () => {
    clear()
    if (!parent) location(env?.defaultParent || '')
    setMode('shared')
    setLore(!!env?.loreAvailable)
    create(true)
  }
  const browseProject = () => execute('正在打开项目…', browse)
  const openRecent = (item: Recent) => execute('正在读取工作区…', () => open(item.path, item.toolchain))
  const forget = (item: Recent) => {
    const next = recent.filter((p) => p.path !== item.path)
    store('recentProjects', next)
    setRecent(next)
  }
  return (
    <div
      className="launcher"
      onContextMenu={(e) =>
        menu(e, '游戏项目', [
          !busy &&
            (creating || !!onBack) &&
            action(ArrowLeft, creating ? '返回项目首页' : '返回工作台', back),
          !busy && !creating && action(Plus, '新建游戏项目', newGame),
          !busy && !creating && !!env && action(FolderOpen, '打开已有项目', browseProject),
          creating && copy('复制项目路径', fullPath),
        ])
      }
    >
      <section className="splash">
        <div className="brand">
          <img src="/bevy.svg" alt="" />
          Bevy Harness
        </div>
        <Island />
      </section>
      <div className="launchScroll scroll">
        <div className="startContent">
          {(creating || onBack) && (
            <button className="backLink" onClick={back} disabled={busy}>
              <ArrowLeft />
              返回{creating ? '项目首页' : '工作台'}
            </button>
          )}
          <h1>{creating ? '新建游戏项目' : '游戏项目'}</h1>
          {!creating ? (
            <>
              <div className="startActions">
                <button className="primary" disabled={busy} onClick={newGame}>
                  <Plus />
                  新建游戏项目
                </button>
                <button
                  className="secondary"
                  disabled={busy || !env}
                  title="选择含 Cargo.toml 的项目文件夹"
                  onClick={browseProject}
                >
                  <FolderOpen />
                  打开已有项目
                </button>
              </div>
              <div className="row startLabel">
                <Clock3 />
                最近打开
              </div>
              <div className="recents scroll">
                {recent.length ? (
                  recent.map((item) => (
                    <div
                      className="row recent"
                      key={item.path}
                      onContextMenu={(e) =>
                        menu(
                          e,
                          item.name || item.path,
                          [
                            !busy && !!env && action(FolderOpen, '打开项目', () => openRecent(item)),
                            copy('复制项目路径', item.path),
                          ],
                          [!busy && action(X, '从最近打开移除', () => forget(item))],
                        )
                      }
                    >
                      <button
                        className="grow"
                        title={item.path}
                        disabled={busy || !env}
                        onClick={() => openRecent(item)}
                      >
                        <span className="tileIcon">{item.path === dir ? <Box /> : <Gamepad2 />}</span>
                        <span className="grow">
                          <b className="ellipsis">{item.name || item.path.split(/[\\/]/).pop()}</b>
                          <code className="ellipsis">{item.path}</code>
                        </span>
                        {item.opened && (
                          <small>{new Date(item.opened).toLocaleDateString('zh-CN')}</small>
                        )}
                      </button>
                      <button
                        className="icon"
                        title="从最近打开移除，保留项目文件"
                        disabled={busy}
                        onClick={() => forget(item)}
                      >
                        <X />
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="noRecent">
                    <Folder />
                    <span>还没有打开过项目</span>
                    <small>选择包含 Cargo.toml 的目录，或从游戏模板开始。</small>
                  </div>
                )}
              </div>
              <div className="row startLabel">
                <HardDrive />
                共享引擎
              </div>
              <div className="engineTile row">
                <span className="tileIcon">
                  <img src="/bevy.svg" alt="" />
                </span>
                <div className="grow">
                  <b>{engine?.development ? '开发引擎 · 本地源码' : 'qiboda/bevy · harness'}</b>
                  {dir ? (
                    <code className="ellipsis" title={dir}>
                      {dir}
                    </code>
                  ) : (
                    <small title={engine?.path}>下载一次，供多个游戏和示例使用</small>
                  )}
                </div>
                {dir ? (
                  <button
                    className="openEngine"
                    disabled={busy || !env}
                    onClick={() => execute('读取引擎示例…', () => open(dir))}
                  >
                    打开示例
                    <ChevronRight />
                  </button>
                ) : (
                  <button
                    className="openEngine"
                    disabled={busy || !env}
                    onClick={() => execute('准备下载…', downloadEngine)}
                  >
                    <Download />
                    下载引擎
                  </button>
                )}
              </div>
            </>
          ) : (
            <form
              className="newGame"
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
            >
              <fieldset disabled={busy}>
                <label>
                  项目名称
                  <input
                    autoFocus
                    value={name}
                    placeholder="my_game"
                    spellCheck={false}
                    required
                    maxLength={64}
                    onChange={(e) => {
                      setName(e.target.value)
                      clear()
                    }}
                  />
                  {name && !validName && (
                    <small className="warn">
                      请以英文字母开头，仅使用英文字母、数字、连字符或下划线。
                    </small>
                  )}
                </label>
                <label>
                  存放目录
                  <div className="row">
                    <input
                      className="grow"
                      required
                      placeholder="选择父目录"
                      value={parent}
                      onChange={(e) => {
                        location(e.target.value)
                        clear()
                      }}
                    />
                    <button type="button" className="secondary" onClick={changeDir}>
                      <FolderOpen />
                      浏览
                    </button>
                  </div>
                  <small className="ellipsis" title={fullPath}>
                    {fullPath && name ? '将创建 ' + fullPath : '将在此目录下创建新文件夹'}
                  </small>
                </label>
                <div>
                  <div className="formLabel">起始模板</div>
                  <div className="templateGrid">
                    {(['2d', '3d'] as const).map((id) => (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={template === id}
                        onClick={() => choose(id)}
                      >
                        <span className="row">
                          {id === '2d' ? <Layers3 /> : <Box />}
                          {id.toUpperCase()} 游戏
                          <span className="grow" />
                          {id === template && <Check />}
                        </span>
                        <small>{id === '2d' ? '用方向键移动方块' : '用左右键旋转立方体'}</small>
                      </button>
                    ))}
                  </div>
                </div>
                {selectedEngine && (
                  <EngineChoice
                    mode={mode}
                    engine={selectedEngine}
                    choose={(id) => {
                      setMode(id)
                      clear()
                    }}
                  />
                )}
                <label className="loreChoice">
                  <input
                    type="checkbox"
                    checked={useLore}
                    disabled={!env?.loreAvailable}
                    onChange={(e) => setLore(e.target.checked)}
                  />
                  {env?.loreAvailable
                    ? '使用 Lore 管理版本，创建首个本地检查点'
                    : 'Lore 未安装，可稍后在版本页启用'}
                </label>
                <button className="primary submit" disabled={!env || !parent || !validName}>
                  {selectedEngine?.ready ? '创建并打开' : '下载引擎并创建'}
                  <ArrowRight />
                </button>
              </fieldset>
            </form>
          )}
          {busy && (
            <div role="status" className="row startMessage">
              <Busy />
              {pending || '读取 Cargo 工作区…'}
            </div>
          )}
          {(message || error) && (
            <pre className="red startError scroll" role="alert">
              {message || error}
            </pre>
          )}
        </div>
      </div>
    </div>
  )
}
