import { Boxes, Workflow } from 'lucide-react'
import { BrpConnection, type ConnectionProps } from './BrpConnection'
import { Inspector } from './Inspector'
import { SchedulePage } from './SchedulePage'
import type { EcsView } from './navigation'
import type { Connection, Info } from './types'

const views = [
  ['entities', '实体', Boxes],
  ['schedule', '调度图', Workflow],
] as const

type Props = Omit<ConnectionProps, 'port'> & {
  connection: Connection
  info: Info | null
  view: EcsView
  onView: (view: EcsView) => void
}

export function EcsPage({ connection, info, view, onView, ...setup }: Props) {
  const Panel = view === 'schedule' ? SchedulePage : Inspector
  const app =
    info && `${info.app_name} · ${info.sub_app} · ${info.bevy_version} · 127.0.0.1:${connection.port}`
  return (
    <section className={info ? 'page ecs' : 'page ecs connectPage'}>
      <div className="heading">
        <h1>ECS 检查器</h1>
        <div className="segment" role="group" aria-label="ECS 视图">
          {views.map(([id, label, Icon]) => (
            <button
              key={id}
              className={view === id ? 'on' : ''}
              aria-pressed={view === id}
              onClick={() => onView(id)}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
        {app && (
          <small className="ellipsis" title={app}>
            {app}
          </small>
        )}
      </div>
      {info ? (
        <Panel key={connection.runId ?? connection.port} port={connection} />
      ) : (
        <BrpConnection port={connection.port} {...setup} />
      )}
    </section>
  )
}
