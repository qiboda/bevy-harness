import { memo, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  AudioLines,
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
  RefreshCw,
  Search,
  Type,
  X,
} from 'lucide-react'
import { invoke, readAsset, type AssetCatalog, type AssetEntry } from './types'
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

type Props = { visible: boolean; target: string; searchRef: RefObject<HTMLInputElement | null> }
export const AssetPage = memo(function AssetPage({ visible, target, searchRef }: Props) {
  const menu = useContextMenu()
  const [catalogs, setCatalogs] = useState<AssetCatalog[]>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [directory, setDirectory] = useState('')
  const [query, search] = useState('')
  const [kind, setKind] = useState('')
  const [folder, setFolder] = useState('')
  const [selection, select] = useState('')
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
  const selected = selection ? results.findIndex((item) => item.path === selection) : -1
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
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [asset, grid, start])

  if (!visible) return null
  const clear = () => {
    search('')
    setFolder('')
    setKind('')
    select('')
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
        item !== asset && action(icons[kindOf(item)], '预览资产', () => select(item.path)),
        copy('复制 Bevy 加载路径', item.path, FileCode2),
        catalog && copy('复制项目相对路径', catalog.directory + '/' + item.path),
        copy('复制文件名', fileName(item.path)),
      ],
      [action(RefreshCw, '刷新资产', reload)],
    )
  return (
    <section
      className="page assetsPage"
      onContextMenu={(e) =>
        menu(e, '项目资产', [
          action(Search, '搜索资产', () => searchRef.current?.select(), 'Ctrl+K'),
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
                      onClick={() => select(item.path)}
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
                <CopyButton text={asset.path} title="复制相对于 assets/ 的加载路径" />
                <span className="separator" />
                <span className="chip">{assetKinds[kindOf(asset)]}</span>
                <small>{fileSize(asset.bytes)}</small>
              </div>
              <AssetPreview {...{ asset, catalog }} />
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
