import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import {
  AudioLines,
  Bot,
  Box,
  ChevronLeft,
  ChevronRight,
  File,
  FileCode2,
  Film,
  Folder,
  FolderOpen,
  Image,
  LayoutGrid,
  List,
  ListChecks,
  MonitorPlay,
  Network,
  RefreshCw,
  Search,
  Type,
  X,
} from 'lucide-react'
import {
  invoke,
  readAsset,
  runnable,
  type AssetCatalog,
  type AssetEntry,
  type AssetLocation,
  type Connection,
  type DependencyGraph,
} from './types'
import { assetQuote, type SourceQuote } from './attachments'
import { matchingCatalogs } from './assetRelations'
import type { Analysis } from './AssetRelationsPanel'
import type { SceneActions } from './MaterialScene'
import { assetKinds, fileName, fileSize, filterAssets, folderOf, kindOf, previewUrl } from './assets'
import { Busy, CopyButton } from './ui'
import { AssetPreview } from './AssetPreview'
import { action, copy, useContextMenu } from './ContextMenu'
import './assets.css'

const icons = {
  image: Image,
  model: Box,
  audio: AudioLines,
  video: Film,
  font: Type,
  text: FileCode2,
  other: File,
}
const pageSize = 72
const MaterialScene = lazy(() => import('./MaterialScene'))
const AssetRelations = lazy(() =>
  import('./AssetRelationsPanel').then((m) => ({ default: m.AssetRelations })),
)
const AssetAudit = lazy(() => import('./AssetRelationsPanel').then((m) => ({ default: m.AssetAudit })))

// Share an in-flight scan when switching panels or directories. A refresh
// creates new catalogs, so stale scans cannot be reused across refreshes.
const scans = new WeakMap<AssetCatalog, Promise<DependencyGraph>>()
function scanDependencies(catalog: AssetCatalog) {
  let pending = scans.get(catalog)
  if (!pending) {
    pending = invoke<DependencyGraph>('asset_dependencies', { target: catalog.target })
    scans.set(catalog, pending)
  }
  return pending
}

type BrowserProps = {
  visible: boolean
  projectRoot: string
  target: string
  searchRef: RefObject<HTMLInputElement | null>
  focus?: AssetLocation
  connection?: Connection
  differentPackage: boolean
  inspect: (entity: string) => void
  source: (path: string, line: number) => void
  quote: (quotes: SourceQuote[]) => void
}
export function AssetPage({
  scene,
  visible,
  projectRoot,
  target,
  searchRef,
  ...links
}: BrowserProps & { scene: SceneActions }) {
  const [chosen, choose] = useState('')
  useEffect(() => {
    if (links.focus) choose('')
  }, [links.focus])
  const targets = useMemo(
    () => scene.targets.filter((t) => runnable(t) && t.harness && t.ci && t.visual),
    [scene.targets],
  )
  const selected = useMemo(() => chosen && targets.find((t) => t.key === chosen), [chosen, targets])
  const open = useCallback(() => {
    const preferred =
      targets.find((t) => t.name === 'material_preview') ??
      targets.find((t) => t.key === 'atom_terrain/example/resident') ??
      (target === 'bevy/example/server' ? targets.find((t) => t.key === 'bevy/example/pbr') : null) ??
      targets.find((t) => t.key === target) ??
      targets[0]
    choose(preferred.key)
  }, [targets, target])
  return (
    <>
      <AssetBrowser
        {...links}
        visible={visible && !selected}
        projectRoot={projectRoot}
        target={target}
        searchRef={searchRef}
        open={targets.length ? open : undefined}
      />
      {visible && selected && (
        <Suspense fallback={<Busy />}>
          <MaterialScene {...scene} targets={targets} selected={selected} choose={choose} />
        </Suspense>
      )}
    </>
  )
}

// Keep task polling out of the asset grid and preserve filters when returning from a scene.
const AssetBrowser = memo(function AssetBrowser({
  visible,
  projectRoot,
  target,
  searchRef,
  open,
  focus,
  connection,
  differentPackage,
  inspect,
  source,
  quote,
}: BrowserProps & { open?: () => void }) {
  const menu = useContextMenu()
  const [catalogs, setCatalogs] = useState<AssetCatalog[]>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [directory, setDirectory] = useState('')
  const [query, search] = useState('')
  const [kind, setKind] = useState('')
  const [folder, setFolder] = useState('')
  const [selection, setSelection] = useState<AssetLocation>({ path: '' })
  const select = (path: string) => setSelection({ path })
  const [relations, showRelations] = useState(false)
  const [audit, showAudit] = useState(false)
  const [scanned, setScanned] = useState<Analysis & { catalog: AssetCatalog }>()
  const [unresolved, setUnresolved] = useState<AssetLocation>()
  const handled = useRef<AssetLocation | undefined>(undefined)
  const [grid, setGrid] = useState(true)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!visible) return
    let ignore = false
    fail('')
    invoke<AssetCatalog[]>('list_assets', { target })
      .then((data) => {
        if (!ignore) setCatalogs(data)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
      setCatalogs(undefined)
    }
  }, [visible, target, revision])

  const catalog =
    catalogs?.find((c) => c.directory === directory) ??
    catalogs?.find((c) => c.entries.length) ??
    catalogs?.[0]
  const entries = catalog?.entries ?? []
  const folders = [...new Set(entries.map((item) => folderOf(item.path).split('/')[0]).filter(Boolean))]
  const results = filterAssets(entries, query, kind, folder)
  const selected = selection.path ? results.findIndex((item) => item.path === selection.path) : -1
  // A model's .bin file often sorts before the .gltf that can actually be previewed.
  const index =
    selected >= 0
      ? selected
      : Math.max(
          0,
          results
            .slice(0, pageSize)
            .findIndex((item) => kindOf(item) !== 'other' && item.bytes <= item.limit),
        )
  const asset = results[index]
  const start = Math.floor(index / pageSize) * pageSize
  const visit = (location: AssetLocation, dir = directory) => {
    setDirectory(dir)
    setUnresolved(undefined)
    setKind('')
    setFolder('')
    search('')
    setSelection(location)
    showAudit(false)
    showRelations(false)
  }
  useEffect(() => {
    if (!visible || !catalogs || !focus || handled.current === focus) return
    handled.current = focus
    const matches = matchingCatalogs(catalogs, focus.path)
    if (matches.length === 1) visit(focus, matches[0].directory)
    else setUnresolved(focus)
  }, [visible, catalogs, focus])
  const analyze = visible && (relations || audit)
  useEffect(() => {
    if (!catalog) {
      setScanned(undefined)
      return
    }
    if (!analyze || scanned?.catalog === catalog) return
    let ignore = false
    scanDependencies(catalog)
      .then((graph) => {
        if (!ignore) setScanned({ catalog, graph })
      })
      .catch((e) => {
        if (!ignore) setScanned({ catalog, error: String(e) })
      })
    return () => {
      ignore = true
    }
  }, [catalog, analyze, scanned?.catalog])
  const analysis = scanned && scanned.catalog === catalog ? scanned : {}
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [asset, grid, start])

  if (!visible) return null
  const clear = () => {
    search('')
    setFolder('')
    setKind('')
    select('')
    setUnresolved(undefined)
  }
  const navigate = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || !asset || !list.current) return
    const inList = list.current.contains(e.target as Node)
    const columns =
      grid && inList ? getComputedStyle(list.current).gridTemplateColumns.split(' ').length : 1
    const offset =
      e.key === 'ArrowDown'
        ? columns
        : e.key === 'ArrowUp'
          ? -columns
          : inList && e.key === 'ArrowRight'
            ? 1
            : inList && e.key === 'ArrowLeft'
              ? -1
              : 0
    if (!offset && (e.key !== 'Enter' || inList)) return
    e.preventDefault()
    select(results[Math.max(0, Math.min(results.length - 1, index + offset))].path)
    if (inList || e.key === 'Enter')
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus(),
      )
  }

  const reload = () => refresh((n) => n + 1)
  const assetMenu = (e: React.MouseEvent, item: AssetEntry) =>
    menu(
      e,
      fileName(item.path),
      [
        (item !== asset || relations) &&
          action(icons[kindOf(item)], '预览资产', () => {
            if (item !== asset) select(item.path)
            showRelations(false)
          }),
        action(Network, '查看依赖关系', () => {
          if (item !== asset) select(item.path)
          showRelations(true)
        }),
        catalog && action(Bot, '引用到 Agent', () => quote([assetQuote(item, catalog)])),
        copy('复制 Bevy 加载路径', item.path, FileCode2),
        catalog && copy('复制项目相对路径', catalog.directory + '/' + item.path),
        copy('复制文件名', fileName(item.path)),
      ],
      [action(ListChecks, '资产检查', () => showAudit(true)), action(RefreshCw, '刷新资产', reload)],
    )
  return (
    <section
      className="page assetsPage"
      onContextMenu={(e) =>
        menu(e, '项目资产', [
          action(Search, '搜索资产', () => searchRef.current?.select(), 'Ctrl+K'),
          catalog && action(ListChecks, '资产检查', () => showAudit(true)),
          (!!catalogs || !!error) && action(RefreshCw, '刷新资产', reload),
        ])
      }
    >
      <div className="heading">
        <h1>项目资产</h1>
        {catalogs && catalogs.length > 1 ? (
          <select
            aria-label="资产目录"
            value={catalog?.directory}
            onChange={(e) => {
              setDirectory(e.target.value)
              clear()
            }}
          >
            {catalogs.map((c) => (
              <option key={c.directory} value={c.directory}>
                {c.directory}/
              </option>
            ))}
          </select>
        ) : (
          <small className="row">
            <Folder />
            assets/
          </small>
        )}
        <span className="grow" />
        {open && (
          <button className="secondary" onClick={open}>
            <MonitorPlay />
            材质场景
          </button>
        )}
        <div className="search">
          <Search />
          <input
            ref={searchRef}
            aria-label="搜索资产"
            placeholder="搜索文件名或路径"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              select('')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) search('')
              navigate(e)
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
        <select
          aria-label="资产类型"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value)
            select('')
          }}
        >
          <option value="">全部类型</option>
          {Object.entries(assetKinds).map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
        <button className="secondary" disabled={!catalogs && !error} onClick={reload}>
          <RefreshCw />
          刷新
        </button>
      </div>
      {unresolved && catalogs && (
        <div className="row assetLocationNotice">
          <span className="grow ellipsis" title={unresolved.path}>
            {matchingCatalogs(catalogs, unresolved.path).length
              ? '同名资产，请选择目录'
              : '当前目录中找不到运行时资产'}{' '}
            · {unresolved.path}
          </span>
          {matchingCatalogs(catalogs, unresolved.path).map((c) => (
            <button
              key={c.directory}
              className="secondary"
              onClick={() => visit(unresolved, c.directory)}
            >
              {c.directory}/
            </button>
          ))}
          <button className="icon" title="关闭定位提示" onClick={() => setUnresolved(undefined)}>
            <X />
          </button>
        </div>
      )}
      {audit && catalog && (
        <Suspense fallback={<Busy />}>
          <AssetAudit
            {...{ analysis, catalog, visit }}
            source={(path, line) => {
              showAudit(false)
              source(path, line)
            }}
            close={() => showAudit(false)}
          />
        </Suspense>
      )}
      {error ? (
        <p className="red" role="alert">
          {error}
        </p>
      ) : !catalog ? (
        <Busy />
      ) : !entries.length ? (
        <div className="panel assetMessage">
          <FolderOpen />
          <h2>还没有项目资产</h2>
          <p>
            将图片、模型、音频或其他文件放入 <code>{catalog.directory}/</code>，然后点击刷新。
          </p>
          <button className="secondary" onClick={() => showAudit(true)}>
            <ListChecks />
            资产检查
          </button>
        </div>
      ) : (
        <div className="assetWorkspace">
          <div className="panel assetBrowser">
            <div className="toolbar row">
              <Folder />
              <select
                className="grow"
                aria-label="筛选子目录"
                value={folder}
                onChange={(e) => {
                  setFolder(e.target.value)
                  select('')
                }}
              >
                <option value="">所有目录</option>
                {folders.map((name) => (
                  <option value={name + '/'} key={name}>
                    {name}/
                  </option>
                ))}
                {folder && !folders.includes(folder.slice(0, -1)) && (
                  <option value={folder}>{folder}</option>
                )}
              </select>
              <small className="count">{results.length}</small>
              <button className="icon" title="资产检查" onClick={() => showAudit(true)}>
                <ListChecks />
              </button>
              <button
                className="icon"
                title="网格视图"
                aria-pressed={grid}
                onClick={() => setGrid(true)}
              >
                <LayoutGrid />
              </button>
              <button
                className="icon"
                title="列表视图"
                aria-pressed={!grid}
                onClick={() => setGrid(false)}
              >
                <List />
              </button>
            </div>
            {catalog.truncated && <small className="warn">目录过大，仅列出部分资产。</small>}
            {!asset ? (
              <div className="assetMessage">
                <p>没有匹配的资产</p>
                <button className="secondary" onClick={clear}>
                  清除筛选
                </button>
              </div>
            ) : (
              <div
                className={'scroll assetFiles ' + (grid ? 'assetGrid' : 'assetList')}
                ref={list}
                onKeyDown={navigate}
              >
                {results.slice(start, start + pageSize).map((item) => {
                  const type = kindOf(item)
                  const Icon = icons[type]
                  const name = fileName(item.path)
                  const dot = name.lastIndexOf('.')
                  const extension = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : ''
                  return (
                    <button
                      key={item.path}
                      title={item.path}
                      aria-current={item === asset}
                      onContextMenu={(e) => assetMenu(e, item)}
                      tabIndex={item === asset ? 0 : -1}
                      onClick={() => item !== asset && select(item.path)}
                    >
                      <span className={'assetTile ' + type}>
                        <Icon />
                        {grid &&
                          type === 'image' &&
                          item.mime !== 'image/ktx2' &&
                          item.bytes <= 2 * 1024 ** 2 && (
                            <Thumbnail item={item} target={catalog.target} />
                          )}
                      </span>
                      <span className="assetLabel">
                        <span className="assetName">
                          <span className="ellipsis">
                            {name.slice(0, name.length - extension.length)}
                          </span>
                          {extension}
                        </span>
                        {!grid && <small className="ellipsis">{folderOf(item.path) || './'}</small>}
                      </span>
                      {!grid && <small>{fileSize(item.bytes)}</small>}
                    </button>
                  )
                })}
              </div>
            )}
            {results.length > pageSize && (
              <div className="assetPager row">
                <button
                  className="icon"
                  disabled={!start}
                  title="上一页"
                  onClick={() => select(results[start - pageSize].path)}
                >
                  <ChevronLeft />
                </button>
                <small>
                  {start + 1} – {Math.min(start + pageSize, results.length)} / {results.length}
                </small>
                <button
                  className="icon"
                  disabled={start + pageSize >= results.length}
                  title="下一页"
                  onClick={() => select(results[start + pageSize].path)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </div>
          {asset ? (
            <section
              className="panel assetDetail"
              onContextMenu={(e) => assetMenu(e, asset)}
              key={catalog.directory + '/' + asset.path}
              aria-label="资产预览"
            >
              <div className="row assetTitle">
                <div className="grow">
                  <h2 className="ellipsis" title={asset.path}>
                    {fileName(asset.path)}
                  </h2>
                  <code className="ellipsis" title={asset.path}>
                    {catalog.directory}/{asset.path}
                  </code>
                </div>
                <button
                  className="secondary assetDependencyToggle"
                  aria-pressed={relations}
                  onClick={() => showRelations((v) => !v)}
                >
                  <Network />
                  {relations ? '返回预览' : '依赖关系'}
                </button>
                <button
                  className="icon"
                  title="引用到 Agent"
                  onClick={() => quote([assetQuote(asset, catalog)])}
                >
                  <Bot />
                </button>
                <CopyButton text={asset.path} title="复制相对于 assets/ 的加载路径" />
                <span className="separator" />
                <span className="chip">{assetKinds[kindOf(asset)]}</span>
                <small>{fileSize(asset.bytes)}</small>
              </div>
              {relations && (
                <Suspense fallback={<Busy />}>
                  <AssetRelations
                    {...{ analysis, catalog, visit, source, inspect, connection, differentPackage }}
                    path={asset.path}
                    ambiguous={matchingCatalogs(catalogs ?? [], asset.path).length > 1}
                    quote={(summary) => quote([assetQuote(asset, catalog, summary)])}
                  />
                </Suspense>
              )}
              <PreviewPane
                {...{ asset, catalog, projectRoot, quote }}
                hidden={relations}
                material={selected >= 0 ? selection.material : undefined}
              />
            </section>
          ) : (
            <div className="panel assetMessage">
              <File />
              <p>暂无预览</p>
            </div>
          )}
        </div>
      )}
    </section>
  )
})

// Keep the current editing controls while inspecting references. Do not
// start hidden previews as the user browses other assets in dependency mode.
function PreviewPane({
  hidden,
  material,
  ...props
}: React.ComponentProps<typeof AssetPreview> & { hidden: boolean; material?: number }) {
  const [seen, setSeen] = useState(!hidden)
  if (!hidden && !seen) setSeen(true)
  if (!seen || (hidden && ['audio', 'video'].includes(kindOf(props.asset)))) return null
  return (
    <div className="assetPreviewPane" hidden={hidden}>
      <AssetPreview key={material ?? 'file'} {...props} initialMaterialIndex={material} />
    </div>
  )
}

// Read only visible thumbnails and release their data as they leave the grid.
const Thumbnail = memo(function Thumbnail({
  item,
  target,
}: {
  item: AssetEntry
  target: string | null
}) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const img = ref.current!
    let generation = 0
    const release = () => {
      generation++
      if (img.src) URL.revokeObjectURL(img.src)
      img.removeAttribute('src')
      img.hidden = true
    }
    const observer = new IntersectionObserver(([entry]) => {
      release()
      if (!entry.isIntersecting) return
      const current = generation
      readAsset(target, item.path)
        .then((bytes) => {
          if (current === generation) img.src = previewUrl(item, bytes)
        })
        .catch(() => {}) // The full preview reports read and decode errors.
    })
    observer.observe(img.parentElement!)
    return () => {
      observer.disconnect()
      release()
    }
  }, [target, item])
  return (
    <img
      ref={ref}
      alt=""
      hidden
      onLoad={(e) => {
        e.currentTarget.hidden = false
      }}
    />
  )
})
