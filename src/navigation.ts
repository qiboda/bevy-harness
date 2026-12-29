import type { Location } from './foam'
import type { Environment } from './types'

export type EcsView = 'entities' | 'schedule'

// Keep only navigation in this window. Project data and job ownership come from Desktop.
type Positions = {
  workspace: {
    page: string
    ecsView?: EcsView
    home: boolean
    target: string
    taskId?: string
    archiveId: string
    currentOnly: boolean
  }
  document: Location
  plugin: string
}

export function rememberPosition<K extends keyof Positions>(
  key: K,
  root: string,
  position: Positions[K],
) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ root, position }))
  } catch {
    // An unavailable WebView store must not interrupt navigation.
  }
}

export function readPosition<K extends keyof Positions>(key: K, root: string): Positions[K] | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (saved?.root === root) return saved.position
  } catch {
    // The desktop session can still be restored without a saved position.
  }
}

export function resumeWorkspace({ project, tasks, agentBusy }: NonNullable<Environment['active']>) {
  const saved = readPosition('workspace', project.root)
  const running = tasks.filter((task) => task.state === 'running')
  const summary =
    tasks.find((task) => task.id === saved?.taskId) ?? (running.length === 1 ? running[0] : undefined)
  const target = project.targets.find((t) => t.key === saved?.target)?.key ?? summary?.spec.target
  // Older windows stored the schedule graph as a top-level page.
  const page = saved?.page === 'schedule' ? 'ecs' : saved?.page
  const ecsView: EcsView =
    saved?.page === 'schedule' || saved?.ecsView === 'schedule' ? 'schedule' : 'entities'
  return {
    summary,
    target,
    home: saved?.home === true && !running.length && !agentBusy,
    page: page ?? (running.length > 1 ? 'tasks' : agentBusy && !summary ? 'agent' : 'run'),
    ecsView,
    archiveId: typeof saved?.archiveId === 'string' ? saved.archiveId : '',
    currentOnly: saved?.currentOnly === true,
  }
}
