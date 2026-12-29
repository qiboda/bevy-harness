export type ScheduleList = {
  schedule_labels: string[]
  unavailable_schedule_labels: string[]
  empty_schedule_labels: string[]
}

type Index = { System: number } | { SystemSet: number }
type Access = { reads: number[]; writes: number[]; reads_inverted: boolean; writes_inverted: boolean }
type System = {
  name: string
  apply_deferred: boolean
  exclusive: boolean
  deferred: boolean
  filtered_accesses: { access: Access }[]
}
type SystemSet = { name: string; conditions: { name: string }[] }
type Dependency = 'Strict' | 'Weak' | 'BuildPass'
export type ScheduleData = {
  name: string
  systems: System[]
  system_sets: SystemSet[]
  hierarchy: [number, Index][]
  dependency: [Index, Index, { kind: Dependency }][]
  components: { name: string }[]
  conflicts: {
    system_1: number
    system_2: number
    conflicting_access: 'World' | { Components: number[] }
  }[]
}

export const kinds = { Strict: '严格依赖', Weak: '弱依赖', BuildPass: '构建时插入', Member: '集合包含' }
export const modes = { focus: '聚焦', order: '执行依赖', sets: '集合层级' }
export type GraphMode = keyof typeof modes
export type Link = { from: string; to: string; kind: keyof typeof kinds }
export type GraphNode = { id: string; index: number; name: string; label: string; set: boolean }

function key(index: Index) {
  return 'System' in index ? 's' + index.System : 'g' + index.SystemSet
}

function label(name: string) {
  const path = name.replace(/^SystemTypeSet:/, '')
  // Ignore :: inside a generic argument when shortening a Rust function name.
  const base = path.split('<', 1)[0].replace(/::$/, '')
  return base.split('::').pop() || path
}

export function scheduleGraph(data: ScheduleData) {
  // Reject incompatible BRP responses while loading, before a click can expose
  // an invalid component or system index in the detail pane.
  const validComponent = (id: number) => typeof data.components[id]?.name === 'string'
  for (const system of data.systems) {
    for (const { access } of system.filtered_accesses) {
      if (
        (!access.reads_inverted && !access.reads.every(validComponent)) ||
        (!access.writes_inverted && !access.writes.every(validComponent))
      ) {
        throw new Error('系统访问包含无效的组件索引。')
      }
    }
  }
  for (const { system_1, system_2, conflicting_access } of data.conflicts) {
    if (
      !data.systems[system_1] ||
      !data.systems[system_2] ||
      (conflicting_access !== 'World' && !conflicting_access.Components.every(validComponent))
    ) {
      throw new Error('访问冲突包含无效的系统或组件索引。')
    }
  }
  const nodes = new Map<string, GraphNode>()
  data.systems.forEach(({ name }, index) => {
    const id = key({ System: index })
    nodes.set(id, { id, index, name, label: label(name), set: false })
  })
  data.system_sets.forEach(({ name }, index) => {
    const id = key({ SystemSet: index })
    nodes.set(id, { id, index, name, label: label(name), set: true })
  })
  const links: Link[] = []
  const incident = new Map<string, Link[]>()
  for (const id of nodes.keys()) incident.set(id, [])
  const add = (from: string, to: string, kind: Link['kind']) => {
    if (!nodes.has(from) || !nodes.has(to) || !Object.hasOwn(kinds, kind)) {
      throw new Error('调度图包含无效的节点索引或依赖类型。')
    }
    const link = { from, to, kind }
    links.push(link)
    incident.get(from)!.push(link)
    incident.get(to)!.push(link)
  }
  for (const [from, to, relation] of data.dependency) add(key(from), key(to), relation.kind)
  for (const [group, child] of data.hierarchy) add(key({ SystemSet: group }), key(child), 'Member')

  // Start at a readable part of large schedules, with both directions visible if possible.
  let first = ''
  let best = -Infinity
  for (const [id, edges] of incident) {
    const node = nodes.get(id)!
    const before = edges.some((e) => e.kind !== 'Member' && e.to === id)
    const after = edges.some((e) => e.kind !== 'Member' && e.from === id)
    const score =
      Number(before) +
      Number(after) -
      Math.abs(edges.length - 4) / 5 -
      Number(node.set) -
      Number(!node.set && !!data.systems[node.index].apply_deferred)
    if (score > best) {
      first = id
      best = score
    }
  }
  return { data, nodes, links, incident, first }
}

export type ScheduleGraph = ReturnType<typeof scheduleGraph>

export function subgraph(graph: ScheduleGraph, mode: GraphMode, selected: string) {
  if (mode === 'focus') {
    const links = graph.incident.get(selected) ?? []
    const ids = new Set([selected])
    for (const { from, to } of links) {
      ids.add(from)
      ids.add(to)
    }
    return { ids: [...ids], links }
  }
  const links = graph.links.filter((e) => (e.kind === 'Member') === (mode === 'sets'))
  return { ids: [...graph.nodes.keys()], links }
}

export function systemAccess(data: ScheduleData, index: number) {
  const reads = new Set<string>()
  const writes = new Set<string>()
  for (const { access } of data.systems[index].filtered_accesses) {
    if (access.reads_inverted) reads.add('广泛读取（范围未列出）')
    else for (const id of access.reads) reads.add(data.components[id].name)
    if (access.writes_inverted) writes.add('广泛写入（范围未列出）')
    else for (const id of access.writes) writes.add(data.components[id].name)
  }
  return { reads: [...reads], writes: [...writes] }
}
