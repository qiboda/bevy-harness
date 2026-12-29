import type { Connection } from './types'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownRight, ArrowUpLeft, Layers, RefreshCw, Search, X, Zap } from 'lucide-react'
import { rpc } from './types'
import { Busy, CopyButton } from './ui'
import {
  kinds,
  modes,
  scheduleGraph,
  systemAccess,
  type GraphMode,
  type ScheduleData,
  type ScheduleGraph,
  type ScheduleList,
} from './schedule'
import { ScheduleCanvas } from './ScheduleCanvas'
import { StepBar, type Cursor } from './StepBar'
import './schedule.css'

export function SchedulePage({ port }: { port: Connection }) {
  const [list, setList] = useState<ScheduleList>()
  const [label, setLabel] = useState('')
  const [cursor, setCursor] = useState<Cursor>()
  const [error, setError] = useState('')
  const [tick, refresh] = useState(0)
  useEffect(() => {
    let ignore = false
    setList(undefined)
    setError('')
    rpc<ScheduleList>(port, 'schedule.list')
      .then((result) => {
        if (ignore) return
        const available = result.schedule_labels.sort()
        setLabel((old) =>
          available.includes(old)
            ? old
            : available.includes('PostUpdate')
              ? 'PostUpdate'
              : (available[0] ?? ''),
        )
        setList(result)
      })
      .catch((e) => {
        if (!ignore) setError(String(e))
      })
    return () => {
      ignore = true
    }
  }, [port, tick])
  return (
    <>
      <div className="row schedules">
        <select
          aria-label="选择调度"
          value={label}
          disabled={!list}
          onChange={(e) => setLabel(e.target.value)}
        >
          {list?.schedule_labels.map((name) => (
            <option key={name}>{name}</option>
          ))}
          {list && !label && <option value="">暂无可用调度</option>}
          {!!list?.unavailable_schedule_labels?.length && (
            <optgroup label="运行中 · 暂不可用" disabled>
              {list.unavailable_schedule_labels.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </optgroup>
          )}
          {!!list?.empty_schedule_labels?.length && (
            <optgroup label="空调度" disabled>
              {list.empty_schedule_labels.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </optgroup>
          )}
        </select>
        <button className="secondary" onClick={() => refresh((i) => i + 1)}>
          <RefreshCw />
          刷新
        </button>
      </div>
      <div className="ecsContent">
        <StepBar
          port={port}
          locate={(next) => {
            setLabel(next.schedule)
            setCursor(next)
          }}
        />
        {error ? (
          <p role="alert" className="red">
            无法读取 schedule.list，请检查应用的 BRP 支持。{error}
          </p>
        ) : !list ? (
          <Busy />
        ) : !label ? (
          <p>没有可读取的调度。运行中的调度可能暂时不可用，请稍后刷新。</p>
        ) : (
          <ScheduleQuery
            key={label}
            port={port}
            label={label}
            cursor={cursor?.schedule === label ? cursor : undefined}
          />
        )}
      </div>
    </>
  )
}

function ScheduleQuery({ port, label, cursor }: { port: Connection; label: string; cursor?: Cursor }) {
  const [graph, setGraph] = useState<ScheduleGraph>()
  const [error, setError] = useState('')
  useEffect(() => {
    let ignore = false
    rpc<{ schedule_data: ScheduleData }>(port, 'schedule.graph', { schedule_label: label })
      .then(({ schedule_data }) => {
        if (!ignore) setGraph(scheduleGraph(schedule_data))
      })
      .catch((e) => {
        if (!ignore) setError(String(e))
      })
    return () => {
      ignore = true
    }
  }, [port, label])
  if (error)
    return (
      <p role="alert" className="red">
        无法读取 {label}，请刷新或切换调度。{error}
      </p>
    )
  if (!graph) return <Busy />
  if (!graph.nodes.size) return <p>{label} 没有系统或系统集。</p>
  return <ScheduleExplorer graph={graph} cursor={cursor} />
}

const ScheduleExplorer = memo(function ScheduleExplorer({
  graph,
  cursor,
}: {
  graph: ScheduleGraph
  cursor?: Cursor
}) {
  const [mode, setMode] = useState<GraphMode>('focus')
  const [selected, setSelected] = useState(graph.first)
  const [search, setSearch] = useState<string | null>(null)
  const pane = useRef<HTMLDivElement>(null)
  const select = useCallback((id: string) => {
    setSelected(id)
    setSearch(null)
    pane.current?.scrollTo(0, 0)
  }, [])
  const { data } = graph
  useEffect(() => {
    if (!cursor) return
    const matches = [...graph.nodes.values()].filter((node) => !node.set && node.name === cursor.system)
    if (matches.length === 1) {
      select(matches[0].id)
      setMode('focus')
    } else setSearch(cursor.system)
  }, [graph, cursor, select])
  const term = search?.trim().toLowerCase()
  const results =
    search === null
      ? []
      : [...graph.nodes.values()].filter(
          (node) =>
            !term ||
            node.name.toLowerCase().includes(term) ||
            node.id === term ||
            '#' + node.index === term,
        )
  return (
    <>
      <div className="row graphBar">
        <div className="segment" aria-label="调度图视图">
          {Object.entries(modes).map(([key, title]) => (
            <button
              key={key}
              className={mode === key ? 'on' : ''}
              aria-pressed={mode === key}
              onClick={() => setMode(key as GraphMode)}
            >
              {title}
            </button>
          ))}
        </div>
        <small>
          {data.systems.length} 个系统 · {data.system_sets.length} 个系统集 · {data.dependency.length}{' '}
          条依赖
        </small>
        <span className="grow" />
        <small className="graphHint">拖动画布平移 · 滚轮缩放</small>
      </div>
      <div className="panel scheduleBody">
        <ScheduleCanvas {...{ graph, mode, selected, select }} />
        <div className="nodeInspector">
          <div className="search">
            <Search />
            <input
              aria-label="搜索系统或系统集"
              placeholder="搜索系统或系统集"
              value={search ?? ''}
              onFocus={() => setSearch((old) => old ?? '')}
              onClick={() => setSearch((old) => old ?? '')}
              onChange={(e) => {
                setSearch(e.target.value)
                pane.current?.scrollTo(0, 0)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') select(selected)
                if (e.key === 'Enter' && results.length) select(results[0].id)
              }}
            />
            {search !== null && (
              <button className="icon" title="返回节点详情" onClick={() => select(selected)}>
                <X />
              </button>
            )}
          </div>
          <div className="scroll" ref={pane}>
            {search === null ? (
              <NodeDetails {...{ graph, selected, select }} />
            ) : (
              <>
                <small>{results.length ? results.length + ' 个节点' : '没有匹配的系统或系统集'}</small>
                {results.map((node) => (
                  <button
                    key={node.id}
                    className="nodeResult"
                    title={node.name}
                    onClick={() => select(node.id)}
                  >
                    {node.set ? <Layers className="setColor" /> : <Zap className="accent" />}
                    <span className="grow ellipsis">{node.label}</span>
                    <small>#{node.index}</small>
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </>
  )
})

function NodeDetails({
  graph,
  selected,
  select,
}: {
  graph: ScheduleGraph
  selected: string
  select: (id: string) => void
}) {
  const { data } = graph
  const node = graph.nodes.get(selected)!
  const system = node.set ? null : data.systems[node.index]
  const access = system && systemAccess(data, node.index)
  const conditions = node.set ? (data.system_sets[node.index].conditions ?? []) : []
  const conflicts = system
    ? data.conflicts.filter((c) => c.system_1 === node.index || c.system_2 === node.index)
    : []
  const edges = graph.incident.get(selected)!
  return (
    <>
      <div className="row">
        {node.set ? <Layers className="setColor" /> : <Zap className="accent" />}
        <h2 className="grow">
          {node.set ? '系统集' : '系统'} · {node.index}
        </h2>
        <CopyButton text={node.name} title="复制完整名称" />
      </div>
      <code className="nodeName">{node.name}</code>
      {system && (
        <small>
          {[
            system.exclusive && '独占访问',
            system.deferred && '延迟缓冲',
            system.apply_deferred && '同步点',
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      )}
      {conditions.length > 0 && (
        <details open>
          <summary>运行条件 · {conditions.length}</summary>
          {conditions.map((c, i) => (
            <code key={i}>{c.name}</code>
          ))}
        </details>
      )}
      {(['before', 'after', 'member'] as const).map((type) => {
        const links = edges.filter((edge) =>
          edge.kind === 'Member'
            ? type === 'member'
            : type === (edge.to === selected ? 'before' : 'after'),
        )
        if (!links.length) return null
        return (
          <details key={type} open>
            <summary>
              {{ before: '前置依赖', after: '后续依赖', member: '集合关系' }[type]} · {links.length}
            </summary>
            {links.map(({ from, to, kind }, i) => {
              const upstream = to === selected
              const other = graph.nodes.get(upstream ? from : to)!
              return (
                <button
                  className="nodeResult"
                  key={i}
                  title={other.name}
                  onClick={() => select(other.id)}
                >
                  {upstream ? <ArrowUpLeft /> : <ArrowDownRight />}
                  <span className="grow ellipsis">{other.label}</span>
                  <small>#{other.index}</small>
                  <small>{kind === 'Member' ? (upstream ? '所属集合' : '成员') : kinds[kind]}</small>
                </button>
              )
            })}
          </details>
        )
      })}
      {!edges.length && <p className="muted">该节点没有直接依赖或集合关系。</p>}
      {conflicts.length > 0 && (
        <details open>
          <summary>访问冲突 · {conflicts.length}</summary>
          {conflicts.map(({ system_1, system_2, conflicting_access }, i) => {
            const other = graph.nodes.get('s' + (system_1 === node.index ? system_2 : system_1))!
            return (
              <div key={i}>
                <button className="nodeResult" title={other.name} onClick={() => select(other.id)}>
                  <span className="grow ellipsis">{other.label}</span>
                  <small>#{other.index}</small>
                </button>
                <code>
                  {conflicting_access === 'World'
                    ? 'World'
                    : conflicting_access.Components.map((n) => data.components[n].name).join(', ')}
                </code>
              </div>
            )
          })}
        </details>
      )}
      {access &&
        Object.entries(access).map(
          ([key, values]) =>
            values.length > 0 && (
              <details key={key}>
                <summary>
                  {key === 'reads' ? '读取' : '写入'} · {values.length}
                </summary>
                {values.map((value) => (
                  <code key={value}>{value}</code>
                ))}
              </details>
            ),
        )}
    </>
  )
}
