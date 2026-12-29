import { ChevronRight, History, ListFilter } from 'lucide-react'
import { renderTemplate, type PluginBlock, type PluginValues } from './plugins'
import { elapsed, kinds, modes, states, type Project, type Summary, type Target } from './types'
import { Glyph } from './ui'
import './plugin-panel.css'

type Props = {
  blocks: PluginBlock[]
  project: Project
  target: Target
  tasks: Summary[]
  history: Summary[]
  pick: (target: Target) => void
}

export function PluginPanel({ blocks, project, target, tasks, history, pick }: Props) {
  const recent = history.filter((item) => item.spec.target === target.key)
  const last = recent[0]
  const successes = recent.filter((item) => item.state === 'success').length
  // Only these display strings are available to templates, never entire project or task objects.
  const values: PluginValues = {
    'project.name': project.name,
    'project.version': project.version,
    'project.branch': project.branch || '—',
    'project.revision': project.revision || '—',
    'project.rust': project.rust || '—',
    'project.targets': String(project.targets.length),
    'target.name': target.name,
    'target.key': target.key,
    'target.kind': kinds[target.kind],
    'target.package': target.package,
    'target.required': target.required.join(', ') || '—',
    'tasks.running': String(tasks.filter((item) => item.state === 'running').length),
    'history.count': String(recent.length),
    'history.successRate': recent.length ? Math.round((100 * successes) / recent.length) + '%' : '—',
    'history.lastState': last ? states[last.state] : '—',
    'history.lastDuration': last ? elapsed(last.duration) : '—',
  }
  return (
    <div className="pluginPanel">
      {blocks.map((block, index) => {
        if (block.type === 'text') return <p key={index}>{renderTemplate(block.text, values)}</p>
        if (block.type === 'metrics')
          return (
            <dl key={index}>
              {block.items.map(({ label, value }, i) => (
                <div key={i}>
                  <dt>{label}</dt>
                  <dd>{renderTemplate(value, values)}</dd>
                </div>
              ))}
            </dl>
          )
        if (block.type === 'history') {
          const all = block.scope === 'project'
          const items = (all ? history : recent).slice(0, block.limit ?? 5)
          return (
            <section key={index}>
              <h2 className="row">
                <History />
                最近记录 · {all ? '整个项目' : '当前目标'}
              </h2>
              {!items.length && <small>暂无已结束的任务</small>}
              {items.map(({ spec, state, id, duration, started }) => (
                <div key={id} className="row pluginRecord">
                  <i className={'dot ' + state} />
                  <span className="grow ellipsis" title={spec.target}>
                    {spec.target}
                  </span>
                  <small>{modes[spec.mode]}</small>
                  <span className={state}>{states[state]}</span>
                  <code>{elapsed(duration)}</code>
                  <time title={new Date(started).toLocaleString('zh-CN')}>
                    {new Date(started).toLocaleTimeString('zh-CN', { hour12: false })}
                  </time>
                </div>
              ))}
            </section>
          )
        }
        const term = block.filter?.trim().toLowerCase()
        const matches = project.targets.filter(
          (t) =>
            (!block.kind || t.kind === block.kind) &&
            (!term || [t.key, t.title, t.category].some((s) => s.toLowerCase().includes(term))),
        )
        return (
          <section key={index}>
            <h2 className="row">
              <ListFilter />
              {block.kind ? kinds[block.kind] : '运行目标'}
              {block.filter && <small className="ellipsis">{block.filter}</small>}
              <small className="count">{matches.length}</small>
            </h2>
            {!matches.length && <small>没有匹配的目标</small>}
            {matches.slice(0, block.limit ?? 5).map((t) => (
              <button
                key={t.key}
                title={t.key + ' · 在运行台打开'}
                aria-current={t.key === target.key}
                onClick={() => pick(t)}
              >
                <Glyph category={t.category} />
                <span className="grow ellipsis">{t.name}</span>
                <small className="ellipsis">{t.package}</small>
                <ChevronRight />
              </button>
            ))}
          </section>
        )
      })}
    </div>
  )
}
