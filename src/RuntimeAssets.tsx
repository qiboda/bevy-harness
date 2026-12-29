import { useEffect, useState } from 'react'
import { Boxes, ChevronRight, FolderOpen, RefreshCw } from 'lucide-react'
import { rpc, type AssetLocation, type AssetUsage, type Connection } from './types'
import { runtimeGroups, runtimeLocation, slotName } from './assetRelations'
import { Busy } from './ui'
import './assetRelations.css'

type Request = { entity: string } | { path: string }
type Reading = { data?: AssetUsage; error?: string }
function AssetQuery({
  connection,
  query,
  tick,
  live = false,
  children,
}: {
  connection: Connection
  query: Request
  tick: number
  live?: boolean
  children: (data: AssetUsage) => React.ReactNode
}) {
  const [state, set] = useState<Reading>({})
  const key = 'entity' in query ? 'entity' : 'path'
  const value = 'entity' in query ? query.entity : query.path
  useEffect(() => {
    let ignore = false
    let timer: number | undefined
    set({})
    const update = async () => {
      try {
        const data = await rpc<AssetUsage>(connection, 'assets.inspect', { [key]: value, limit: 256 })
        if (ignore) return
        if (
          !Array.isArray(data?.references) ||
          data.references.some(
            (ref) =>
              !ref ||
              typeof ref.entity !== 'string' ||
              typeof ref.component !== 'string' ||
              typeof ref.slot !== 'string' ||
              (ref.path != null && typeof ref.path !== 'string') ||
              (ref.name != null && typeof ref.name !== 'string') ||
              (ref.label != null && typeof ref.label !== 'string'),
          )
        )
          throw Error('游戏未返回有效的资产引用列表')
        set({ data })
        // Only poll the selected entity. Looking up a path can walk the whole world.
        if (live && key === 'entity') timer = window.setTimeout(update, 1600)
      } catch (e) {
        const error = String(e)
        if (!ignore)
          set({
            error: /-32601|method not found|unknown method/i.test(error)
              ? '此实例不支持 assets.inspect。请用带资产检查功能的 harness 引擎重新编译，并启用自动连接。'
              : error,
          })
      }
    }
    void update()
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [connection, key, value, tick, live])
  return state.error ? (
    <p className="warn">{state.error}</p>
  ) : state.data ? (
    <>
      {children(state.data)}
      {state.data.truncated && <p className="warn">实例仅返回了部分引用。</p>}
    </>
  ) : (
    <div className="row">
      <Busy />
      正在查询实例…
    </div>
  )
}

export function EntityAssets({
  connection,
  entity,
  tick,
  live,
  openAsset,
}: {
  connection: Connection
  entity: string
  tick: number
  live: boolean
  openAsset: (location: AssetLocation) => void
}) {
  const [shown, show] = useState(false)
  return (
    <details className="entityAssets" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        <FolderOpen />
        关联资产
      </summary>
      {shown && (
        <div className="scroll">
          <AssetQuery {...{ connection, tick, live }} query={{ entity }}>
            {(data) => {
              const refs = data.references.filter((r) => r.entity === entity)
              if (!refs.length) return <p>未发现该实体直接使用的资产。可选择下级网格查看材质和贴图。</p>
              return refs.map((r, i) => {
                const loc = runtimeLocation(r, refs)
                const label = r.label ? '#' + r.label : ''
                const title = loc ? loc.path + label : '运行时创建或未记录文件路径'
                return (
                  <button
                    key={i}
                    className="assetLink"
                    disabled={!loc}
                    onClick={() => loc && openAsset(loc)}
                    title={title}
                  >
                    <span className="grow">
                      <span className="ellipsis">
                        {slotName(r.slot)} · {r.component}
                      </span>
                      <code className="ellipsis">{title}</code>
                    </span>
                    {loc?.material != null && <small className="accent">原生材质</small>}
                    {loc && <ChevronRight />}
                  </button>
                )
              })
            }}
          </AssetQuery>
        </div>
      )}
    </details>
  )
}

export function AssetEntities({
  connection,
  path,
  inspect,
  differentPackage,
  ambiguous,
}: {
  connection?: Connection
  path: string
  inspect: (entity: string) => void
  differentPackage: boolean
  ambiguous: boolean
}) {
  const [tick, refresh] = useState(0)
  return (
    <section className="assetGroup">
      <h3 className="row">
        <Boxes />
        运行时实体
        {connection && (
          <>
            <small className="grow">
              {connection.runId ? '当前实例' : '手动连接'} · {connection.port}
            </small>
            <button className="icon" title="刷新运行时实体" onClick={() => refresh((v) => v + 1)}>
              <RefreshCw />
            </button>
          </>
        )}
      </h3>
      {!connection ? (
        <p>
          {differentPackage
            ? '所选实例正在运行其他包，请切换到对应的目标。'
            : '连接游戏后可查看直接使用此资产的实体。'}
        </p>
      ) : (
        <>
          {ambiguous && (
            <p className="warn">
              多个目录有相同路径。以下是游戏中按加载路径匹配的实体，无法确认所属目录。
            </p>
          )}
          <AssetQuery
            key={JSON.stringify([connection.runId, connection.port, path])}
            connection={connection}
            query={{ path }}
            tick={tick}
          >
            {(data) => {
              const groups = runtimeGroups(data.references, path)
              return groups.length ? (
                groups.map((g) => (
                  <button
                    key={g.entity}
                    className="assetLink"
                    title={'在 ECS 中定位 ' + g.entity}
                    onClick={() => inspect(g.entity)}
                  >
                    <span className="grow">
                      <span className="ellipsis">
                        {g.name || '未命名实体'} · {g.entity}
                      </span>
                      <small className="ellipsis">{[...g.slots].join('、')}</small>
                    </span>
                    <ChevronRight />
                  </button>
                ))
              ) : (
                <p>当前实例没有返回使用此路径的实体。</p>
              )
            }}
          </AssetQuery>
        </>
      )}
    </section>
  )
}
