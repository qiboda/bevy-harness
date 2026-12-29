import { useEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Crosshair,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  MessageSquareQuote,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { invoke, type SourceCatalog } from './types'
import { action, copy, useContextMenu } from './ContextMenu'
import { Busy } from './ui'
import { ancestors, fileName, fileQuery, fileTree } from './sourceNavigation'
import type { SourceBrowser } from './useSourceBrowser'
import './source.css'

function FileIcon({ path }: { path: string }) {
  const ext = path.split('.').at(-1)?.toLowerCase()
  if (ext === 'rs') return <FileCode2 className="rustFile" />
  if (ext === 'toml' || ext === 'lock') return <Settings2 className="configFile" />
  if (ext === 'json' || ext === 'ron') return <FileJson className="dataFile" />
  if (ext === 'md' || ext === 'txt') return <FileText />
  return <FileCode2 />
}

type Props = { root: string; browser: SourceBrowser; searchRef: RefObject<HTMLInputElement | null> }

export function SourceFiles({ root, browser, searchRef }: Props) {
  const { history, navigate, revision, entry } = browser
  const path = history.current.path
  const linked = path.startsWith(':dep/')
  const menu = useContextMenu()
  const list = useRef<HTMLDivElement>(null)
  const [catalog, setCatalog] = useState<SourceCatalog>()
  const [error, fail] = useState('')
  const [quoteError, failQuote] = useState('')
  const [expanded, expand] = useState(() => new Set(ancestors(path)))
  const [query, search] = useState('')
  const [cursor, point] = useState(0)
  const [limit, setLimit] = useState(150)
  const tree = useMemo(() => fileTree(catalog?.paths ?? []), [catalog])
  const results = useMemo(
    () => (query.trim() ? fileQuery(query, catalog?.paths ?? []) : null),
    [query, catalog],
  )
  const paths = results?.paths.slice(0, limit)

  useEffect(() => {
    let ignore = false
    setCatalog(undefined)
    fail('')
    invoke<SourceCatalog>('source_files', { root })
      .then((data) => {
        if (!ignore) setCatalog(data)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, revision])

  const reveal = () => {
    expand((open) => new Set([...open, ...ancestors(path)]))
    requestAnimationFrame(() => {
      list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
    })
  }
  useEffect(() => {
    if (!results && !linked) reveal()
  }, [path, catalog, !!results])
  useEffect(() => {
    if (results) list.current?.querySelector('.cursorRow')?.scrollIntoView({ block: 'nearest' })
  }, [cursor, results])

  const change = (term: string) => {
    failQuote('')
    search(term)
    point(0)
    setLimit(150)
    list.current?.scrollTo(0, 0)
  }
  const open = (file: string) => {
    if (results) change('')
    navigate({ path: file, ...results?.position })
  }
  const quote = async (file: string) => {
    const panel = list.current
    if (!panel) return
    failQuote('')
    try {
      const text = await invoke<string>('source_file', { root, path: file })
      if (panel === list.current) browser.quote([{ kind: 'file', path: file, text }])
    } catch (error) {
      if (panel === list.current) failQuote(String(error))
    }
  }
  const toggle = (folder: string) => {
    const next = new Set(expanded)
    if (!next.delete(folder)) next.add(folder)
    expand(next)
  }
  const row = (file: string, depth: number, highlighted = false) => (
    <button
      key={file}
      className={'fileRow' + (highlighted ? ' cursorRow' : '')}
      style={{ paddingLeft: 10 + Math.min(depth, 6) * 13 }}
      title={file}
      aria-current={file === path ? 'page' : undefined}
      onClick={() => open(file)}
      onContextMenu={(e) =>
        menu(e, file, [
          action(MessageSquareQuote, '引用整个文件到 Agent', () => void quote(file)),
          copy('复制文件路径', file),
        ])
      }
    >
      <FileIcon path={file} />
      <span className="grow ellipsis">
        {fileName(file)}
        {results && <small className="ellipsis">{file}</small>}
      </span>
      {file === entry && <small className="fileEntry">入口</small>}
    </button>
  )
  const branch = (folder: string, depth: number): ReactNode => {
    const children = tree.get(folder)
    if (!children) return null
    return (
      <>
        {[...children.folders].map((dir) => {
          const opened = expanded.has(dir)
          return (
            <div key={dir}>
              <button
                className="fileRow directory"
                title={dir}
                aria-expanded={opened}
                style={{ paddingLeft: 6 + Math.min(depth, 6) * 13 }}
                onClick={() => toggle(dir)}
                onContextMenu={(e) => menu(e, dir, [copy('复制目录路径', dir)])}
              >
                {opened ? <ChevronDown /> : <ChevronRight />}
                {opened ? <FolderOpen /> : <Folder />}
                <span className="ellipsis">{fileName(dir)}</span>
              </button>
              {opened && branch(dir, depth + 1)}
            </div>
          )
        })}
        {children.files.map((file) => row(file, depth))}
      </>
    )
  }
  return (
    <>
      <div className="row searchTools">
        <div className="search grow">
          <Search />
          <input
            aria-label="搜索项目文件"
            placeholder="搜索文件或路径"
            title="按文件名或路径搜索，可附加行号，如 src/main.rs:12"
            value={query}
            ref={searchRef}
            onChange={(e) => change(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') change('')
              if (!paths?.length) return
              if (e.key === 'Enter') open(paths[cursor] ?? paths[0])
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                point((cursor + (e.key === 'ArrowUp' ? -1 : 1) + paths.length) % paths.length)
              }
            }}
          />
          {query ? (
            <button
              className="icon"
              title="清除搜索"
              onClick={() => {
                change('')
                searchRef.current?.focus()
              }}
            >
              <X />
            </button>
          ) : (
            <kbd>Ctrl P</kbd>
          )}
        </div>
      </div>
      <div className="fileTreeHeading row">
        <span className="grow">
          {results ? '搜索结果' : '项目文件'}
          {catalog && ' · ' + (results ?? catalog).paths.length}
        </span>
        <button
          className="icon"
          title="定位当前文件"
          disabled={linked}
          onClick={() => {
            change('')
            reveal()
          }}
        >
          <Crosshair />
        </button>
        <button
          className="icon"
          title="全部折叠"
          disabled={!!results || !expanded.size}
          onClick={() => expand(new Set())}
        >
          <ChevronsDownUp />
        </button>
      </div>
      {catalog?.truncated && <p className="fileNotice warn">已达到扫描上限，只显示部分文件。</p>}
      {quoteError && (
        <p className="fileNotice red" role="alert">
          {quoteError}
        </p>
      )}
      <div className="scroll grow fileTree" aria-label="项目文件列表" ref={list}>
        {error ? (
          <p className="fileNotice red" role="alert">
            {error}
          </p>
        ) : !catalog ? (
          <div className="empty">
            <Busy />
          </div>
        ) : !(results ?? catalog).paths.length ? (
          <p className="fileNotice">{results ? '没有匹配的文件' : '没有可预览的项目文件'}</p>
        ) : paths ? (
          <>
            {paths.map((file, i) => row(file, 0, cursor === i))}
            {results && results.paths.length > limit && (
              <button className="fileRow" onClick={() => setLimit(limit + 150)}>
                显示更多
              </button>
            )}
          </>
        ) : (
          branch('', 0)
        )}
      </div>
    </>
  )
}
