import { useState, useEffect } from 'react'
import {
  Boxes,
  RefreshCw,
  Plug,
  Search,
  PenLine,
  Play,
  Radio,
  Box,
  Component,
  Settings2,
  TerminalSquare,
} from 'lucide-react'
import { type Info, type Target, rpc, short } from './types'
import { CopyButton, Busy, Modal } from './ui'

type Entity = { entity: string; components: Record<string, unknown>; has?: Record<string, boolean> }
type Data = {
  name: string
  type_path?: string
  value: string | null
  serialized_value: unknown
  component_id: number
  memory_size: number
}
type Inspection = { entity: string; components: Data[]; total_memory_size: number }
const nameType = 'bevy_ecs::name::Name'
const transform = 'bevy_transform::components::transform::Transform'
const integration =
  'use bevy::remote::{http::RemoteHttpPlugin, RemotePlugin};\n\n// 在 DefaultPlugins 之后添加\napp.add_plugins((RemotePlugin::default(), RemoteHttpPlugin::default()));'
function label(e: Entity) {
  const name = e.components[nameType]
  return typeof name === 'string'
    ? name
    : Object.keys(e.has ?? {})
        .filter((k) => e.has?.[k])
        .map(short)[0] || 'Entity'
}
function score(e: Entity) {
  return (e.components[nameType] ? 1 : 0) + (e.has?.[transform] ? 2 : 0)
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
type Props = {
  port: number
  info: Info | null
  connect: () => void
  connecting: boolean
  error: string
  editPort: () => void
  target?: Target
  running?: string
  start?: () => void
  managed: boolean
  openLogs: () => void
}
export function Inspector({
  port,
  info,
  connect,
  connecting,
  error,
  editPort,
  target,
  running,
  start,
  managed,
  openLogs,
}: Props) {
  const [list, setList] = useState<Entity[]>([])
  const [id, select] = useState('')
  const [find, query] = useState('')
  const [detail, setDetail] = useState<Inspection>()
  const [issue, setIssue] = useState('')
  const [tick, refresh] = useState(0)
  const [live, watch] = useState(false)
  const [edit, modify] = useState<Field>()
  const [loading, setLoading] = useState(false)
  const [stats, setStats] = useState<number>()
  const [match, setMatch] = useState('')
  const [filter, setFilter] = useState('')
  const reload = () => refresh((i) => i + 1)
  useEffect(() => {
    if (!info) return
    let ignore = false
    setLoading(true)
    setIssue('')
    rpc<Entity[]>(port, 'world.query', {
      data: { option: [nameType], has: [transform] },
      filter: { with: match ? [match] : [] },
      strict: !!match,
    })
      .then((es) => {
        if (ignore) return
        es.sort((a, b) => score(b) - score(a))
        setList(es)
        select((old) => (es.some((e) => e.entity === old) ? old : es[0]?.entity || ''))
      })
      .catch((e) => {
        if (!ignore) {
          setIssue(String(e))
          setList([])
          select('')
        }
      })
      .finally(() => {
        if (!ignore) setLoading(false)
      })
    rpc<{ total_archetypes: number }>(port, 'world.summarize')
      .then((s) => {
        if (!ignore) setStats(s.total_archetypes)
      })
      .catch(() => {})
    return () => {
      ignore = true
    }
  }, [port, !!info, tick, match])
  useEffect(() => {
    if (!info || !id) return
    let ignore = false,
      timer: number
    const update = () =>
      rpc<Inspection>(port, 'world.inspect', { entity: id })
        .then((r) => {
          if (ignore) return
          setDetail(r)
          setIssue('')
          if (live) timer = window.setTimeout(update, 800)
        })
        .catch((e) => {
          if (!ignore) {
            setIssue(String(e))
            watch(false)
          }
        })
    update()
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [port, id, tick, live, !!info])

  if (!info)
    return (
      <section className="page scroll connectPage">
        <div className="heading">
          <h1>ECS 检查器</h1>
          <span className="grow" />
          {running && (
            <button className="secondary" onClick={openLogs}>
              <TerminalSquare />
              查看运行日志
            </button>
          )}
        </div>
        <div className="connectionOptions">
          <div className="panel block">
            <div className="row">
              {running ? <Busy /> : <Boxes className="accent" />}
              <h2 className="ellipsis">{running ? running + ' 正在运行' : '从工作区启动'}</h2>
            </div>
            {running ? (
              <>
                <p>
                  {!port
                    ? '编译完成并加载 DefaultPlugins 后，应用会报告独立端口。连接后将自动显示实体和组件。'
                    : '正在等待 BRP 响应。连接成功后将自动显示实体和组件。'}
                </p>
                <small className="row">
                  <Radio />
                  {port ? '正在探测 127.0.0.1:' + port : '等待动态端口'}
                </small>
              </>
            ) : target ? (
              <>
                <p>
                  {target.harness
                    ? '启动当前目标并等待 BRP 连接。启用自动连接时，DefaultPlugins 会分配独立端口。'
                    : '如果目标已注册 RemotePlugin 和 RemoteHttpPlugin，启动后将尝试连接配置的本机端口。'}
                </p>
                <button className="primary" onClick={start} title={target.key} disabled={!start}>
                  <Play fill="currentColor" />
                  启动<span className="ellipsis">{target.name}</span>
                </button>
              </>
            ) : (
              <p>当前项目没有程序或示例。请在外部启动支持 BRP 的应用。</p>
            )}
          </div>
          <div className="panel block">
            <div className="row">
              <Plug className="accent" />
              <h2>连接本机应用</h2>
            </div>
            <p>
              {!port
                ? '等待本次任务报告端口，期间不会连接其他应用。'
                : '已在外部启动应用时，请先确认本机地址与应用的 BRP 端口一致。'}
            </p>
            <div className="row">
              <button className="secondary" onClick={editPort} disabled={!port || managed}>
                <Settings2 />
                {port ? '127.0.0.1:' + port : '动态端口'}
              </button>
              <button className="secondary" onClick={connect} disabled={connecting || !port}>
                {connecting ? <Busy /> : <Plug />}连接 BRP
              </button>
            </div>
            {error && !!port && (
              <p role="alert" className="red">
                {error}
              </p>
            )}
          </div>
        </div>
        <div className="panel block">
          <div className="row">
            <h2>接入自己的项目</h2>
            <span className="grow" />
            <CopyButton text={integration} title="复制插件代码" />
          </div>
          <p>
            为 Bevy 启用 <code>bevy_remote</code> 特性并注册以下插件。默认监听本机 15702
            端口，建议仅在开发环境启用。
          </p>
          <pre>{integration}</pre>
        </div>
      </section>
    )
  const rows = list.filter((e) => (label(e) + ' ' + e.entity).toLowerCase().includes(find.toLowerCase()))
  return (
    <div className="page ecs">
      <div className="heading">
        <h1>ECS 检查器</h1>
        <small className="ellipsis">
          {info.app_name} · {info.sub_app} · {info.bevy_version} · 127.0.0.1:{port}
        </small>
        <span className="grow" />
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
      <div className="row">
        <span className="muted">
          {list.length} 个实体 {stats != null && '· ' + stats + ' 个原型'}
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
            onChange={(e) => setFilter(e.target.value)}
            placeholder="按组件完整类型路径筛选"
          />
          <button className="secondary">查询</button>
        </form>
      </div>
      {issue && <div className="red">{issue}</div>}
      <div className="panel explorer">
        <div className="entities">
          <label className="search">
            <Search />
            <input placeholder="实体名称或 ID" value={find} onChange={(e) => query(e.target.value)} />
          </label>
          <div className="scroll">
            {rows.map((e) => (
              <button
                key={e.entity}
                className={id === e.entity ? 'selected' : ''}
                onClick={() => select(e.entity)}
              >
                <Box />
                <span className="grow ellipsis">{label(e)}</span>
                <code>{e.entity}</code>
              </button>
            ))}
            {!rows.length && <p className="muted center">暂无匹配实体</p>}
          </div>
        </div>
        <div className="inspect scroll">
          {id && detail?.entity === id && list.some((e) => e.entity === id) ? (
            <>
              <div className="row">
                <Boxes className="accent" />
                <h2 className="ellipsis">
                  {label(list.find((e) => e.entity === id)!)} · {id}
                </h2>
                <small>
                  {detail.components.length} 个组件 · {detail.total_memory_size} B
                </small>
              </div>
              {[...detail.components]
                .sort((a, b) => Number(b.type_path === transform) - Number(a.type_path === transform))
                .map((c) => (
                  <details key={id + c.component_id} open={c.type_path === transform}>
                    <summary title={c.name}>
                      <Component />
                      {short(c.name)}
                      <span className="grow" />
                      <small>{c.memory_size} B</small>
                    </summary>
                    <div className="row">
                      <code className="grow">{c.type_path || c.name}</code>
                      <CopyButton text={c.type_path || c.name} />
                      {c.type_path && (
                        <button
                          className="icon"
                          title="修改组件字段"
                          onClick={() => modify({ data: c })}
                        >
                          <PenLine />
                        </button>
                      )}
                    </div>
                    <Values data={c} edit={modify} />
                  </details>
                ))}
            </>
          ) : id && !issue ? (
            <Busy />
          ) : (
            <p>选择左侧实体查看组件</p>
          )}
        </div>
      </div>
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
  port: number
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
