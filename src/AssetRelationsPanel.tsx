import { useMemo, useState, type ReactNode } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ChevronRight,
  Copy,
  FileCode2,
  Layers,
  Orbit,
  TriangleAlert,
} from 'lucide-react'
import {
  auditAssets,
  edgeDetail,
  materialNames,
  referenceSummary,
  referencesFor,
} from './assetRelations'
import { AssetEntities } from './RuntimeAssets'
import { Busy, Modal } from './ui'
import { fileName } from './assets'
import type { AssetCatalog, AssetEdge, AssetLocation, Connection, DependencyGraph } from './types'

export type Analysis = { graph?: DependencyGraph; error?: string }
type Navigation = {
  catalog: AssetCatalog
  analysis: Analysis
  visit: (asset: AssetLocation) => void
  source: (path: string, line: number) => void
}

function Scanned({
  analysis,
  children,
}: {
  analysis: Analysis
  children: (graph: DependencyGraph) => ReactNode
}) {
  if (analysis.error)
    return (
      <p className="red" role="alert">
        {analysis.error}
      </p>
    )
  if (!analysis.graph)
    return (
      <div className="row">
        <Busy />
        正在分析模型、贴图和源码…
      </div>
    )
  return (
    <>
      {analysis.graph.truncated && <p className="warn">已达到扫描上限，结果可能不完整。</p>}
      {children(analysis.graph)}
    </>
  )
}

function More<T>({ items, render }: { items: T[]; render: (item: T, index: number) => ReactNode }) {
  const [count, increase] = useState(40)
  return (
    <>
      {items.slice(0, count).map(render)}
      {items.length > count && (
        <button className="secondary" onClick={() => increase(count + 60)}>
          显示更多 · 剩余 {items.length - count}
        </button>
      )}
    </>
  )
}
function Link({
  path,
  detail,
  open,
  missing = false,
  line,
}: {
  path: string
  detail?: string
  open?: () => void
  missing?: boolean
  line?: number | null
}) {
  const title = path + (line ? ':' + line : '')
  return (
    <button className="assetLink" title={title} disabled={!open} onClick={open}>
      <span className="grow">
        <span className={'ellipsis' + (missing ? ' warn' : '')}>
          {fileName(path)}
          {line ? ':' + line : ''}
          {missing && ' · 缺失'}
        </span>
        <small className="ellipsis">
          {[detail, path.includes('/') && path].filter(Boolean).join(' · ')}
        </small>
      </span>
      {open && (line ? <FileCode2 /> : <ChevronRight />)}
    </button>
  )
}

type DependencyProps = Navigation & {
  path: string
  inspect: (entity: string) => void
  connection?: Connection
  differentPackage: boolean
  ambiguous: boolean
  quote: (text: string) => void
}
export function AssetRelations(props: DependencyProps) {
  return (
    <div className="scroll assetRelations" aria-label="资产依赖关系">
      <AssetEntities {...props} />
      <Scanned analysis={props.analysis}>
        {(graph) => <FileReferences {...props} graph={graph} />}
      </Scanned>
    </div>
  )
}

function FileReferences({
  graph,
  path,
  source,
  visit,
  quote,
  catalog,
}: DependencyProps & { graph: DependencyGraph }) {
  const { incoming, outgoing, indirect, duplicates, issues, materials } = useMemo(
    () => referencesFor(graph, path),
    [graph, path],
  )
  const names = useMemo(() => materialNames(graph), [graph])
  const paths = useMemo(() => new Set(catalog.entries.map((e) => e.path)), [catalog])
  const links = (items: AssetEdge[], reverse: boolean) => (
    <More
      items={items}
      render={(e, i) => {
        const dest = reverse ? e.from : e.to
        const embedded = e.from === e.to && e.kind !== 'rust'
        const open =
          e.kind === 'rust'
            ? () => source(dest, e.line ?? 1)
            : embedded || e.missing || !paths.has(dest)
              ? undefined
              : () => visit({ path: dest })
        const detail = edgeDetail(e, names)
        return (
          <div className="row assetEdge" key={i}>
            <Link path={dest} open={open} missing={e.missing} line={e.line} detail={detail} />
            {e.material != null && paths.has(e.from) && (
              <button
                className="icon"
                title={'预览材质 · ' + detail}
                onClick={() => visit({ path: e.from, material: e.material! })}
              >
                <Orbit />
              </button>
            )}
          </div>
        )
      }}
    />
  )
  return (
    <>
      {issues.length > 0 && (
        <section className="assetGroup">
          <h3 className="row">
            <TriangleAlert />
            检查提示
          </h3>
          <More
            items={issues}
            render={(issue, i) => (
              <p key={i} className="warn">
                {issue.message}
              </p>
            )}
          />
        </section>
      )}
      <section className="assetGroup">
        <div className="row">
          <h3 className="row grow">
            <ArrowDownLeft />
            引用来源 <small>{incoming.length}</small>
          </h3>
          <button className="secondary" onClick={() => quote(referenceSummary(graph, path))}>
            <Bot />
            引用依赖到 Agent
          </button>
        </div>
        {incoming.length ? links(incoming, true) : <p>未发现静态引用。动态拼接的路径可能未被识别。</p>}
      </section>
      {materials.length > 0 && (
        <section className="assetGroup">
          <h3 className="row">
            <Layers />
            模型材质 <small>{materials.length}</small>
          </h3>
          <div className="assetMaterials">
            <More
              items={materials}
              render={(m) => (
                <button
                  className="secondary"
                  title={'预览 ' + m.name}
                  key={m.index}
                  onClick={() => visit({ path, material: m.index })}
                >
                  <Orbit />
                  <span className="ellipsis">
                    {m.index + 1} · {m.name}
                  </span>
                </button>
              )}
            />
          </div>
        </section>
      )}
      <section className="assetGroup">
        <h3 className="row">
          <ArrowUpRight />
          依赖项 <small>{outgoing.length}</small>
        </h3>
        {outgoing.length ? links(outgoing, false) : <p>未发现文件依赖。</p>}
      </section>
      {duplicates.length > 0 && (
        <section className="assetGroup">
          <h3 className="row">
            <Copy />
            内容相同的贴图 <small>{duplicates.length}</small>
          </h3>
          <More
            items={duplicates}
            render={(file) => <Link key={file} path={file} open={() => visit({ path: file })} />}
          />
        </section>
      )}
      {indirect.length > 0 && (
        <section className="assetGroup">
          <h3 className="row">
            <FileCode2 />
            间接加载位置 <small>{indirect.length}</small>
          </h3>
          <More
            items={indirect}
            render={(e, i) => (
              <Link
                key={i}
                path={e.from}
                line={e.line}
                detail={'通过 ' + fileName(e.to) + (e.label ? '#' + e.label : '')}
                open={() => source(e.from, e.line ?? 1)}
              />
            )}
          />
        </section>
      )}
    </>
  )
}

type AuditProps = Navigation & { close: () => void }
export function AssetAudit(props: AuditProps) {
  return (
    <Modal title="资产检查" close={props.close}>
      <div className="assetAudit">
        <p>
          <code>{props.catalog.directory}/</code> · 仅分析当前目录与项目内可识别的静态引用。
        </p>
        <Scanned analysis={props.analysis}>{(graph) => <AuditList {...props} graph={graph} />}</Scanned>
      </div>
    </Modal>
  )
}
function AuditList({ catalog, graph, source, visit }: AuditProps & { graph: DependencyGraph }) {
  const { missing, issues, duplicates, unknown } = useMemo(
    () => auditAssets(graph, catalog),
    [graph, catalog],
  )
  const [tab, choose] = useState(0)
  const tabs = [
    '缺失与异常 · ' + (missing.length + issues.length),
    '重复贴图 · ' + duplicates.length,
    '未发现引用 · ' + unknown.length,
  ]
  const paths = useMemo(() => new Set(catalog.entries.map((e) => e.path)), [catalog])
  const locate = (path: string, line: number | null) =>
    paths.has(path)
      ? () => visit({ path })
      : /\.rs$/i.test(path)
        ? () => source(path, line ?? 1)
        : undefined
  return (
    <>
      <div className="segment" aria-label="检查类型" role="group">
        {tabs.map((title, i) => (
          <button
            key={i}
            className={tab === i ? 'on' : ''}
            aria-pressed={tab === i}
            onClick={() => choose(i)}
          >
            {title}
          </button>
        ))}
      </div>
      <div className="scroll" key={tab}>
        {tab === 0 ? (
          <>
            {!missing.length && !issues.length && <p>扫描范围内未发现异常。</p>}
            <More
              items={missing}
              render={(e, i) => (
                <div className="assetProblem" key={i}>
                  <span className="warn">缺少 {e.to}</span>
                  <Link
                    path={e.from}
                    detail="引用位置"
                    line={e.line}
                    open={e.kind === 'rust' ? () => source(e.from, e.line ?? 1) : locate(e.from, e.line)}
                  />
                </div>
              )}
            />
            <More
              items={issues}
              render={(issue, i) => (
                <div className="assetProblem" key={i}>
                  <span className="warn">{issue.message}</span>
                  <Link path={issue.path} open={locate(issue.path, null)} />
                </div>
              )}
            />
          </>
        ) : tab === 1 ? (
          <>
            <p>按文件内容分组。不同路径可能分别被引用。</p>
            {!duplicates.length && <p>未发现内容相同的贴图。</p>}
            <More
              items={duplicates}
              render={(files, i) => (
                <section className="assetGroup" key={i}>
                  <h3>
                    第 {i + 1} 组 · {files.length} 张
                  </h3>
                  <More
                    items={files}
                    render={(file) => <Link path={file} key={file} open={locate(file, null)} />}
                  />
                </section>
              )}
            />
          </>
        ) : (
          <>
            <p>动态加载、外部项目或自定义格式可能仍在使用这些文件。请核对后再处理。</p>
            <More
              items={unknown}
              render={(e) => <Link key={e.path} path={e.path} open={() => visit({ path: e.path })} />}
            />
          </>
        )}
      </div>
    </>
  )
}
