import { useState, useEffect, useMemo, useCallback } from 'react'
import {
  Boxes,
  RefreshCw,
  ChevronRight,
  PenLine,
  Radio,
  Component,
  ArrowDownLeft,
  ArrowUpRight,
  Network,
} from 'lucide-react'
import { rpc, type AssetLocation, type Connection } from './types'
import { EntityAssets } from './RuntimeAssets'
import { CopyButton, Busy, Modal } from './ui'
import { EntityTree } from './EntityTree'
import { action, copy, useContextMenu } from './ContextMenu'
import {
  reflectedRelations,
  relationshipTypes,
  type RegistrySchema,
  type Relation,
  type RelationTypes,
} from './relationships'
import {
  type Entity,
  type EntityNode,
  type Hierarchy,
  buildHierarchy,
  filterHierarchy,
  hierarchyQuery,
  selectedNode,
  short,
  transform,
} from './hierarchy'

type Data = {
  name: string
  type_path?: string
  value: string | null
  serialized_value: unknown
  component_id: number
  memory_size: number
}
type Inspection = {
  entity: string
  components: Data[]
  total_memory_size: number
  relationships?: Relation[]
}
type Field = { data: Data; path?: string; value?: string }
function Values({ data, edit }: { data: Data; edit: (v: Field) => void }) {
  const raw = data.serialized_value
  if (data.type_path === transform && raw && typeof raw === 'object') {
    const vectors = raw as Record<string, unknown>
    return (
      <div className="vectors">
        {['translation', 'rotation', 'scale'].map((name) => {
          const v = vectors[name]
          if (!Array.isArray(v)) return null
          return (
            <div key={name}>
              <span>{name}</span>
              {v.map((n: number, i) => {
                const axis = 'xyzw'[i]
                return (
                  <button
                    key={axis}
                    title={name + '.' + axis + ' = ' + n}
                    onClick={() => edit({ data, path: name + '.' + axis, value: String(n) })}
                  >
                    <b>{axis.toUpperCase()}</b>
                    {Number(n).toFixed(3)}
                  </button>
                )
              })}
            </div>
          )
        })}
      </div>
    )
  }
  return <pre>{raw != null ? JSON.stringify(raw, null, 2) : (data.value ?? 'null')}</pre>
}

type OpenAsset = (location: AssetLocation) => void
export function Inspector({
  port,
  initialEntity,
  openAsset,
}: {
  port: Connection
  initialEntity?: string
  openAsset: OpenAsset
}) {
  const [tree, setTree] = useState(() => buildHierarchy([]))
  const [selection, setSelection] = useState({ id: initialEntity ?? '', search: '', component: '' })
  const [find, query] = useState('')
  const visible = useMemo(() => filterHierarchy(tree, find), [tree, find])
  const missing =
    !!initialEntity && selection.id === initialEntity && !tree.nodes.has(initialEntity) && !visible
  const current = missing ? undefined : selectedNode(tree, visible, selection, find)
  const select = useCallback(
    (id: string) => setSelection({ id, search: find, component: tree.component }),
    [find, tree.component],
  )
  const [issue, setIssue] = useState('')
  const [tick, refresh] = useState(0)
  const [live, watch] = useState(false)
  const [loading, setLoading] = useState(false)
  const [stats, setStats] = useState<number>()
  const [match, setMatch] = useState('')
  const [filter, setFilter] = useState('')
  const [reveal, setReveal] = useState<{ id: string } | undefined>(() =>
    initialEntity ? { id: initialEntity } : undefined,
  )
  const [legacy, setLegacy] = useState(false)
  const [types, setTypes] = useState<RelationTypes>()
  const [schemaError, setSchemaError] = useState(false)
  const reload = () => refresh((i) => i + 1)
  const jump = (id: string) => {
    const node = tree.nodes.get(id)
    if (!node) return
    if (visible && !visible.kept.has(node)) {
      query('')
      setMatch('')
      setFilter('')
    }
    select(id)
    setReveal({ id })
  }
  useEffect(() => {
    if (!legacy) return
    let ignore = false
    rpc<RegistrySchema>(port, 'registry.schema', {
      type_limit: { with: ['Component'] },
    })
      .then((schema) => {
        if (!ignore) {
          setTypes(relationshipTypes(schema))
          setSchemaError(false)
        }
      })
      .catch(() => {
        if (!ignore) setSchemaError(true)
      })
    return () => {
      ignore = true
    }
  }, [legacy, port, tick])
  useEffect(() => {
    let ignore = false
    let timer: number
    setLoading(true)
    setIssue('')
    const update = async () => {
      try {
        const entities = await rpc<Entity[]>(port, 'world.query', hierarchyQuery(match))
        if (ignore) return
        setTree(buildHierarchy(entities, match))
        setIssue('')
      } catch (e) {
        if (!ignore) {
          setIssue(String(e))
          setTree(buildHierarchy([], match))
        }
      } finally {
        if (!ignore) {
          setLoading(false)
          if (live) timer = window.setTimeout(update, 1600)
        }
      }
    }
    update()
    rpc<{ total_archetypes: number }>(port, 'world.summarize')
      .then((s) => {
        if (!ignore) setStats(s.total_archetypes)
      })
      .catch(() => {})
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [port, tick, match, live])

  return (
    <>
      <div className="row">
        <button
          aria-pressed={live}
          className={'secondary ' + (live ? 'accent' : '')}
          onClick={() => watch(!live)}
        >
          <Radio />
          {live ? '实时读取中' : '实时读取'}
        </button>
        <button className="secondary" onClick={reload}>
          {loading ? <Busy /> : <RefreshCw />}刷新
        </button>
      </div>
      <div className="ecsContent">
        <div className="row">
          <span className="muted">
            {tree.nodes.size} 个实体 {stats != null && '· ' + stats + ' 个原型'}
          </span>
          <span className="grow" />
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              setMatch(filter.trim())
            }}
          >
            <input
              value={filter}
              aria-label="按组件完整类型路径筛选"
              onChange={(e) => setFilter(e.target.value)}
              placeholder="按组件完整类型路径筛选"
            />
            <button className="secondary">查询</button>
            {match && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setFilter('')
                  setMatch('')
                }}
              >
                清除筛选
              </button>
            )}
          </form>
        </div>
        {issue && <div className="red">{issue}</div>}
        <div className="panel explorer">
          <EntityTree
            tree={tree}
            filter={visible}
            search={find}
            onSearch={query}
            selected={current?.id ?? ''}
            select={select}
            reveal={reveal}
            loading={loading}
          />
          {current ? (
            <EntityDetails
              key={current.id}
              node={current}
              openAsset={openAsset}
              {...{ port, tick, live, jump, reload, tree, types, setLegacy, schemaError }}
            />
          ) : (
            <div className="inspect">
              <p>
                {!loading && missing
                  ? '当前实例已找不到实体 ' + initialEntity + '，请刷新或重新选择。'
                  : !loading && match
                    ? '没有匹配的实体，请检查组件类型路径或搜索条件。'
                    : '选择左侧实体查看组件'}
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function EntityDetails({
  node,
  openAsset,
  port,
  live,
  tick,
  jump,
  tree,
  types,
  setLegacy,
  schemaError,
  reload,
}: {
  node: EntityNode
  openAsset: OpenAsset
  port: Connection
  live: boolean
  tick: number
  jump: (id: string) => void
  tree: Hierarchy
  types?: RelationTypes
  setLegacy: (legacy: boolean) => void
  schemaError: boolean
  reload: () => void
}) {
  const menu = useContextMenu()
  const id = node.id
  const [detail, setDetail] = useState<Inspection>()
  const [issue, setIssue] = useState('')
  const [edit, modify] = useState<Field>()
  useEffect(() => {
    let ignore = false
    let timer: number
    const update = async () => {
      try {
        const result = await rpc<Inspection>(port, 'world.inspect', {
          entity: id,
          include_relationships: true,
        })
        if (ignore) return
        setLegacy(!result.relationships)
        setDetail(result)
        setIssue('')
      } catch (e) {
        if (!ignore) setIssue(String(e))
      } finally {
        if (!ignore && live) timer = window.setTimeout(update, 800)
      }
    }
    update()
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [port, id, tick, live, setLegacy])
  const relations = detail?.relationships ?? reflectedRelations(detail?.components ?? [], types)
  const path = []
  for (let n = node.parent; n; n = n.parent) path.push(n)
  return (
    <div className="inspect scroll">
      {path.length > 0 && (
        <div className="entityPath" aria-label="父实体路径">
          {path.reverse().map((p) => (
            <button key={p.id} title={p.label + ' · ' + p.id} onClick={() => jump(p.id)}>
              <span className="ellipsis">{p.label}</span>
              <ChevronRight />
            </button>
          ))}
          <span className="ellipsis">{node.label}</span>
        </div>
      )}
      {issue ? (
        <p className="red">{issue}</p>
      ) : detail?.entity === id ? (
        <>
          <div className="row">
            <Boxes className="accent" />
            <h2 className="ellipsis" title={node.label + ' · ' + id}>
              {node.label} · {id}
            </h2>
            <small>
              {detail.components.length} 个组件 · {detail.total_memory_size} B
            </small>
          </div>
          {node.kindName && (
            <div className="row entityKindName">
              <code className="grow">{node.kindName}</code>
              <CopyButton text={node.kindName} title="复制完整名称" />
            </div>
          )}
          <EntityAssets connection={port} entity={id} {...{ tick, live, openAsset }} />
          {relations.length > 0 && (
            <details open className="relations">
              <summary>
                <Network />
                实体关系<small>{relations.length} 种</small>
              </summary>
              <div className="scroll">
                {relations.map((r) => {
                  const outgoing = r.kind === 'Relationship'
                  return (
                    <div className="relation" key={r.component_id}>
                      <span className="row" title={r.kind + ' · ' + r.name}>
                        {outgoing ? <ArrowUpRight /> : <ArrowDownLeft />}
                        {outgoing ? '指向' : '来自'}
                        <code className="ellipsis">{short(r.name)}</code>
                      </span>
                      <div className="relationLinks">
                        {r.entities.map((other) => {
                          const target = tree.nodes.get(other)
                          return (
                            <button
                              key={other}
                              disabled={!target}
                              title={
                                target
                                  ? '定位 ' + target.label + ' · ' + other
                                  : '当前实体列表中找不到该实体，请刷新'
                              }
                              onClick={() => jump(other)}
                            >
                              <span className="ellipsis">{target?.label ?? '未找到'}</span>
                              <code>{other}</code>
                              <ChevronRight />
                            </button>
                          )
                        })}
                        {!r.entities.length && (
                          <small>{detail.relationships ? '暂无关联实体' : '无法从反射值确定端点'}</small>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </details>
          )}
          {!detail.relationships && (
            <small>
              {schemaError ? '关系元数据不可用，仅显示父子关系。' : '当前应用仅支持通过反射读取关系。'}
            </small>
          )}
          {[...detail.components]
            .sort((a, b) => Number(b.type_path === transform) - Number(a.type_path === transform))
            .map((c) => (
              <details
                key={id + c.component_id}
                open={c.type_path === transform}
                onContextMenu={(e) =>
                  menu(e, short(c.name), [
                    copy('复制组件类型', c.type_path || c.name, Component),
                    copy(
                      '复制组件值',
                      c.serialized_value != null
                        ? JSON.stringify(c.serialized_value, null, 2)
                        : (c.value ?? undefined),
                    ),
                    copy('复制实体 ID', id),
                    action(RefreshCw, '刷新实体', reload),
                  ])
                }
              >
                <summary title={c.name}>
                  <Component />
                  {short(c.name)}
                  <span className="grow" />
                  <small>{c.memory_size} B</small>
                </summary>
                <div className="row">
                  <code className="grow">{c.type_path || c.name}</code>
                  <CopyButton text={c.type_path || c.name} />
                  {c.type_path &&
                    !relations.some(
                      (r) => r.component_id === c.component_id && r.kind === 'RelationshipTarget',
                    ) && (
                      <button className="icon" title="修改组件字段" onClick={() => modify({ data: c })}>
                        <PenLine />
                      </button>
                    )}
                </div>
                <Values data={c} edit={modify} />
              </details>
            ))}
        </>
      ) : (
        <Busy />
      )}
      {edit && (
        <Edit port={port} field={edit} entity={id} close={() => modify(undefined)} reload={reload} />
      )}
    </div>
  )
}
function Edit({
  field,
  entity,
  port,
  close,
  reload,
}: {
  field: Field
  entity: string
  port: Connection
  close: () => void
  reload: () => void
}) {
  const data = field.data
  const [path, setPath] = useState(field.path ?? '')
  const [value, setValue] = useState(field.value ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="修改组件字段" close={close}>
      <p>
        {entity} · {data.type_path}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            await rpc(port, 'world.mutate_components', {
              entity,
              component: data.type_path,
              path,
              value: JSON.parse(value),
            })
            reload()
            close()
          } catch (e) {
            setError(String(e))
            setBusy(false)
          }
        }}
      >
        <label>
          反射字段路径
          <input
            required
            value={path}
            placeholder="translation.x"
            onChange={(e) => setPath(e.target.value)}
          />
        </label>
        <label>
          新的 JSON 值
          <textarea
            required
            rows={3}
            placeholder="1.5"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <p>写入会立即改变当前应用的运行状态。</p>
        {error && <p className="red">{error}</p>}
        <div className="row end">
          <button type="button" className="secondary" onClick={close}>
            取消
          </button>
          <button disabled={busy} className="primary">
            写入组件
          </button>
        </div>
      </form>
    </Modal>
  )
}
