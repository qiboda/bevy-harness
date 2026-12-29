import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Network, RefreshCw, Search, Table2 } from 'lucide-react'
import { AssetPreview } from './AssetPreview'
import { fileName, fileSize } from './assets'
import {
  atomFiles,
  catalogTable,
  cellText,
  matchingRows,
  tableFields,
  type AtomFile,
  type AtomKind,
  type AtomTable,
  type TableRow,
} from './atom'
import { invoke, readAsset, type AssetCatalog } from './types'
import { Busy, CopyButton } from './ui'
import './atom.css'

const pageSize = 25
const fileLimit = 250
const AtomScriptView = lazy(() => import('./AtomScriptView'))

export function AtomPanel({ kind, target }: { kind: AtomKind; target: string }) {
  const [catalogs, setCatalogs] = useState<AssetCatalog[]>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [query, search] = useState('')
  const [path, select] = useState('')

  useEffect(() => {
    let ignore = false
    fail('')
    setCatalogs(undefined)
    invoke<AssetCatalog[]>('list_assets', { target })
      .then((data) => {
        if (!ignore) setCatalogs(data)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [target, revision])

  const files = useMemo(() => atomFiles(catalogs ?? [], kind, query), [catalogs, kind, query])
  // A package's ability_catalog.json sorts before its scripts. Open a graph first.
  const choices = useMemo(
    () =>
      files
        .slice()
        .sort((a, b) => Number(a.format === '词表') - Number(b.format === '词表'))
        .slice(0, fileLimit),
    [files],
  )
  const file = choices.find((f) => f.path === path) ?? choices[0]
  const ability = kind === 'ability'
  const Icon = ability ? Network : Table2
  const refreshButton = (
    <button
      className="icon"
      title="刷新资产"
      disabled={!catalogs && !error}
      onClick={() => refresh((n) => n + 1)}
    >
      {catalogs || error ? <RefreshCw /> : <Busy />}
    </button>
  )
  return (
    <section className={'atomPanel' + (ability ? ' atomAbilities' : '')}>
      {(!ability || !catalogs) && (
        <div className="row">
          <h2 className="row grow">
            <Icon />
            {ability ? '技能与 Buff 节点图' : '数据表'}
            {catalogs && <small>{files.length} 个文件</small>}
          </h2>
          {refreshButton}
        </div>
      )}
      {error && (
        <p role="alert" className="red">
          {error}
        </p>
      )}
      {catalogs?.some((c) => c.truncated) && <small className="warn">目录过大，仅列出部分资产。</small>}
      {catalogs && (
        <>
          <div className="row atomControls">
            <label className="search">
              <Search />
              <input
                type="search"
                aria-label="搜索资产路径"
                placeholder={ability ? '搜索技能、Buff 或词表' : '搜索文件名或路径'}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {ability && <small>{files.length}</small>}
            </label>
            {file && (
              <select
                value={file.path}
                aria-label="选择资产文件"
                onChange={(e) => select(e.target.value)}
              >
                {choices.map((f) => (
                  <option key={f.path} value={f.path}>
                    {fileName(f.path)} · {f.path.slice(0, f.path.lastIndexOf('/'))}
                  </option>
                ))}
              </select>
            )}
            {ability && refreshButton}
          </div>
          {files.length > fileLimit && <small>仅列出前 {fileLimit} 个文件，请按路径缩小范围。</small>}
          {file ? (
            <Preview file={file} key={file.path} />
          ) : (
            <p>
              {query.trim()
                ? '没有匹配的文件。'
                : ability
                  ? '当前包和工作区的 assets/ 下没有 .ability、.buff 或 ability_catalog.json。'
                  : '当前包和工作区的 assets/datatables/ 下没有 JSON、RON 或 TOML 数据表。'}
            </p>
          )}
        </>
      )}
    </section>
  )
}

function Preview({ file }: { file: AtomFile }) {
  const { entry, catalog, path, format } = file
  const [source, showSource] = useState(false)
  if (format === '脚本' && entry.bytes <= entry.limit)
    return (
      <Suspense fallback={<Busy />}>
        <AtomScriptView file={file} />
      </Suspense>
    )
  const tabular = format !== '脚本' && entry.bytes <= entry.limit
  return (
    <>
      <div className="row atomPath">
        <code className="grow">{path}</code>
        <CopyButton text={path} title="复制项目相对路径" />
        <small>{fileSize(entry.bytes)}</small>
        {tabular && (
          <div className="segment">
            <button
              className={source ? '' : 'on'}
              aria-pressed={!source}
              onClick={() => showSource(false)}
            >
              {format === '词表' ? '节点' : '表格'}
            </button>
            <button
              className={source ? 'on' : ''}
              aria-pressed={source}
              onClick={() => showSource(true)}
            >
              原文
            </button>
          </div>
        )}
      </div>
      {tabular && !source ? (
        <TablePreview file={file} />
      ) : (
        <div className="atomSource assetDetail panel">
          <AssetPreview asset={entry} catalog={catalog} />
        </div>
      )}
    </>
  )
}

function TablePreview({ file: { entry, catalog, format } }: { file: AtomFile }) {
  const [table, setTable] = useState<AtomTable & { fields: string[] }>()
  const [error, fail] = useState('')
  useEffect(() => {
    let ignore = false
    const { target } = catalog
    const { path } = entry
    const request =
      format === '词表'
        ? readAsset(target, path).then((bytes) => catalogTable(new TextDecoder().decode(bytes)))
        : invoke<TableRow[]>('atom_table', { target, path }).then((rows) => ({ rows }))
    request
      .then((data) => {
        if (!ignore) setTable({ ...data, fields: tableFields(data.rows) })
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [entry, catalog, format])
  if (error)
    return (
      <p role="alert" className="red">
        {error}
      </p>
    )
  if (!table) return <Busy />
  if (!table.rows.length) return <p>{format === '词表' ? '词表中没有节点。' : '数据表中没有记录。'}</p>
  return <RowBrowser {...table} />
}

function RowBrowser({ game, rows, fields }: AtomTable & { fields: string[] }) {
  const [query, search] = useState('')
  const [column, choose] = useState('')
  const [start, page] = useState(0)
  const indices = useMemo(
    () => matchingRows(rows, column === '' ? undefined : fields[Number(column)], query),
    [rows, query, fields, column],
  )
  const end = Math.min(start + pageSize, indices.length)
  return (
    <>
      <div className="row atomControls">
        <select
          value={column}
          aria-label="选择筛选字段"
          onChange={(e) => {
            choose(e.target.value)
            page(0)
          }}
        >
          <option value="">所有字段</option>
          {fields.map((field, i) => (
            <option key={field} value={i}>
              {field}
            </option>
          ))}
        </select>
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="筛选字段值"
            placeholder="筛选字段值"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              page(0)
            }}
          />
        </label>
      </div>
      <div className="row">
        <small className="grow">
          {game && game + ' · '}
          {fields.length} 个字段 · {indices.length} / {rows.length} {game ? '个节点' : '行'}
        </small>
        {indices.length > pageSize && (
          <>
            <button
              className="icon"
              title="上一页"
              disabled={!start}
              onClick={() => page(start - pageSize)}
            >
              <ChevronLeft />
            </button>
            <small>
              {start + 1} – {end}
            </small>
            <button
              className="icon"
              title="下一页"
              disabled={end === indices.length}
              onClick={() => page(end)}
            >
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      {!indices.length ? (
        <p>没有匹配的记录。</p>
      ) : (
        <div className="atomGrid scroll" key={start} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">#</th>
                {fields.map((field) => (
                  <th scope="col" key={field} title={field}>
                    {field}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {indices.slice(start, end).map((i) => (
                <tr key={i}>
                  <th scope="row">{i + 1}</th>
                  {fields.map((field) => {
                    const text = cellText(rows[i], field)
                    return (
                      <td key={field} title={text}>
                        {text}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
