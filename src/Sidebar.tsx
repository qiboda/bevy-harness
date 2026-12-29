import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CodeXml,
  FolderOpen,
  HardDrive,
  FolderPlus,
  GitBranch,
  RefreshCw,
  Search,
  Star,
  X,
  PanelLeftClose,
  Clock3,
  Pin,
  LayoutGrid,
} from 'lucide-react'
import { read, store, type FolderTool, type Project, type Target } from './types'
import { Glyph, Busy } from './ui'
import { SourceFiles } from './SourceFiles'
import type { SourceBrowser } from './useSourceBrowser'

type ProjectProps = {
  p: Project
  open: () => void
  reload: () => void
  loading: boolean
  busy: boolean
}

type ProjectMenuProps = ProjectProps & {
  home: () => void
  engine: () => void
  openFolder: (tool: FolderTool) => void
}

export function ProjectMenu({
  p,
  open,
  openFolder,
  reload,
  loading,
  busy,
  home,
  engine,
}: ProjectMenuProps) {
  const [menu, setMenu] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const action = (run: () => void) => () => {
    setMenu(false)
    run()
  }
  useEffect(() => {
    if (!menu) return
    const dismiss = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [menu])
  return (
    <>
      <div
        className="projectMenu"
        ref={wrap}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setMenu(false)
        }}
      >
        <button className="project" onClick={() => setMenu(!menu)} title={p.root} aria-expanded={menu}>
          <FolderOpen />
          <b className="ellipsis">{p.name}</b>
          <ChevronDown />
        </button>
        {menu && (
          <div className="popover scroll">
            <div className="projectFolder" role="group" aria-label="打开项目目录">
              <code>{p.root}</code>
              <button disabled={loading} onClick={action(() => openFolder('vscode'))}>
                <CodeXml />在 VS Code 中打开
              </button>
              <button disabled={loading} onClick={action(() => openFolder('explorer'))}>
                <FolderOpen />
                在资源管理器中打开
              </button>
            </div>
            <button disabled={busy} onClick={action(home)}>
              <LayoutGrid />
              项目首页 · 新建或切换
            </button>
            <button disabled={busy} onClick={action(open)}>
              <FolderPlus />
              打开其他项目
            </button>
            {p.name !== 'bevy' && (
              <button disabled={busy} onClick={action(engine)}>
                <HardDrive />
                切换引擎位置
              </button>
            )}
            <button disabled={busy} onClick={action(reload)}>
              <RefreshCw />
              重新扫描
            </button>
            {busy && <small>任务结束后可以切换项目或重新扫描。</small>}
          </div>
        )}
      </div>
      {(p.branch || p.revision) && (
        <span className="branch row" title={[p.branch, p.revision].filter(Boolean).join(' · ')}>
          <GitBranch />
          <span className="ellipsis">{p.branch || p.revision}</span>
        </span>
      )}
    </>
  )
}

type Props = Omit<ProjectProps, 'open'> & {
  sourceBrowser: SourceBrowser
  selected: string
  running?: string
  pick: (t: Target) => void
  targetMenu: (e: MouseEvent, target: Target) => void
  stars: string[]
  recent: string[]
  toggle: (key: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  hide: () => void
}

export function Sidebar({
  p,
  sourceBrowser,
  selected,
  running,
  pick,
  targetMenu,
  reload,
  busy,
  loading,
  stars,
  recent,
  toggle,
  searchRef,
  hide,
}: Props) {
  const { files, showFiles, refresh } = sourceBrowser
  const [query, setQuery] = useState('')
  const [starOnly, setStarOnly] = useState(false)
  const [expanded, setExpanded] = useState<string[]>(() => read('expanded' + p.root, []))
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const term = query.trim().toLowerCase().replaceAll('\\', '/')
  const filtering = !!term || starOnly
  const visible = p.targets.filter(
    (t) =>
      (!starOnly || stars.includes(t.key)) &&
      (!term ||
        [t.name, t.title, t.package, t.category, t.path.replaceAll('\\', '/'), t.key].some((s) =>
          s.toLowerCase().includes(term),
        )),
  )
  if (term) {
    const rank = (t: Target) =>
      t.name.toLowerCase() === term ? 0 : t.name.toLowerCase().startsWith(term) ? 1 : 2
    visible.sort((a, b) => rank(a) - rank(b))
  }
  const favorites = p.targets.filter((t) => stars.includes(t.key))
  const shortcuts = ['server', '3d_scene', 'bloom_2d', 'app_under_test'].map((n) => 'bevy/example/' + n)
  if (p.name !== 'bevy')
    shortcuts.unshift(...p.targets.filter((t) => t.package === p.name).map((t) => t.key))
  const quick = [...new Set([...(running ? [running] : []), ...recent, ...shortcuts])]
    .map((key) => p.targets.find((t) => t.key === key))
    .filter((t): t is Target => !!t && !stars.includes(t.key))
    .slice(0, 4)
  const groups = new Map<string, Target[]>()
  for (const t of visible) {
    if (!groups.has(t.category)) groups.set(t.category, [])
    groups.get(t.category)!.push(t)
  }
  const search = (s: string) => {
    setQuery(s)
    setCursor(0)
    list.current?.scrollTo(0, 0)
  }
  useEffect(() => {
    if (filtering) list.current?.querySelector('.cursorRow')?.scrollIntoView({ block: 'nearest' })
  }, [cursor, filtering, term])
  const row = (t: Target, pointed = false) => {
    const saved = stars.includes(t.key)
    return (
      <div
        key={t.key}
        onContextMenu={(e) => targetMenu(e, t)}
        className={'target' + (selected === t.key ? ' selected' : '') + (pointed ? ' cursorRow' : '')}
      >
        <button className="grow" aria-current={selected === t.key} title={t.key} onClick={() => pick(t)}>
          <Glyph category={t.category} />
          <span className="ellipsis">{t.name}</span>
          {t.package !== p.name && <small className="ellipsis">{t.package}</small>}
          {running === t.key && <i className="dot running" title="运行中" />}
        </button>
        <button
          className={'icon star ' + (saved ? 'saved' : '')}
          onClick={() => toggle(t.key)}
          title={saved ? '取消收藏' : '收藏'}
        >
          <Star />
        </button>
      </div>
    )
  }
  return (
    <aside className="targetBrowser">
      <div className="row paneHeading">
        <div className="segment grow sourceTabs" aria-label="运行台侧栏" role="group">
          <button
            className={!files ? 'on' : ''}
            aria-pressed={!files}
            onClick={() => showFiles(false)}
            title="运行目标 (Ctrl+K)"
          >
            运行目标
          </button>
          <button
            className={files ? 'on' : ''}
            aria-pressed={files}
            onClick={() => showFiles(true)}
            title="项目文件 (Ctrl+P)"
          >
            项目文件
          </button>
        </div>
        <button
          disabled={!files && busy}
          className="icon"
          onClick={files ? refresh : reload}
          title={files ? '刷新项目文件和源码' : '重新扫描'}
        >
          {!files && loading ? <Busy /> : <RefreshCw />}
        </button>
        <button className="icon" title="收起边栏" onClick={hide}>
          <PanelLeftClose />
        </button>
      </div>
      {files && <SourceFiles root={p.root} browser={sourceBrowser} searchRef={searchRef} />}
      <div className="row searchTools" hidden={files}>
        <div className="search grow">
          <Search />
          <input
            aria-label="搜索运行目标"
            placeholder={starOnly ? '搜索收藏' : '搜索目标'}
            ref={files ? null : searchRef}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                search('')
                setStarOnly(false)
              }
              if (e.key === 'Enter') {
                const t = filtering ? visible[cursor] : (quick[0] ?? visible[0])
                if (t) pick(t)
              }
              if (filtering && visible.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                setCursor((cursor + (e.key === 'ArrowUp' ? -1 : 1) + visible.length) % visible.length)
              }
            }}
          />
          {query ? (
            <button
              className="icon"
              title="清除搜索"
              onClick={() => {
                search('')
                searchRef.current?.focus()
              }}
            >
              <X />
            </button>
          ) : (
            <kbd>Ctrl K</kbd>
          )}
        </div>
        <button
          className={'icon starFilter ' + (starOnly ? 'saved' : '')}
          aria-pressed={starOnly}
          onClick={() => {
            setStarOnly(!starOnly)
            search(query)
          }}
          title={starOnly ? '显示全部目标' : '仅显示收藏'}
        >
          <Star />
        </button>
      </div>
      <div className="scroll targets" ref={list} hidden={files}>
        {filtering ? (
          <>
            <div className="caption">
              {starOnly ? '我的收藏' : '搜索结果'} · {visible.length}
            </div>
            {visible.map((t, i) => row(t, i === cursor))}
            {!visible.length && (
              <div className="targetEmpty center">
                <p>{starOnly && !favorites.length ? '点击目标旁的星标即可收藏' : '没有匹配的目标'}</p>
                <button
                  onClick={() => {
                    search('')
                    setStarOnly(false)
                  }}
                >
                  显示全部目标
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {favorites.length > 0 && (
              <>
                <div className="caption">
                  <Star />
                  我的收藏
                </div>
                {favorites.map((t) => row(t))}
              </>
            )}
            {quick.length > 0 && (
              <>
                <div className="caption">{recent.length ? <Clock3 /> : <Pin />}快速访问</div>
                {quick.map((t) => row(t))}
              </>
            )}
            <div className="caption groupsHeading">
              全部分类
              <small>{p.targets.length}</small>
              <span className="grow" />
              {expanded.length > 0 && (
                <button
                  onClick={() => {
                    setExpanded([])
                    store('expanded' + p.root, [])
                  }}
                >
                  全部收起
                </button>
              )}
            </div>
            {[...groups]
              .sort(([a], [b]) => a.localeCompare(b, 'en'))
              .map(([name, items]) => {
                const show = expanded.includes(name)
                return (
                  <div key={name}>
                    <button
                      className="group"
                      title={name}
                      aria-expanded={show}
                      onClick={() => {
                        const n = show ? expanded.filter((k) => k !== name) : [...expanded, name]
                        setExpanded(n)
                        store('expanded' + p.root, n)
                      }}
                    >
                      {show ? <ChevronDown /> : <ChevronRight />}
                      <Glyph category={name} />
                      <span className="grow ellipsis">{name}</span>
                      <small>{items.length}</small>
                    </button>
                    {show && <div className="sub">{items.map((t) => row(t))}</div>}
                  </div>
                )
              })}
          </>
        )}
      </div>
    </aside>
  )
}
