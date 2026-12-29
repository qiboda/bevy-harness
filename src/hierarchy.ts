export const transform = 'bevy_transform::components::transform::Transform'
const nameType = 'bevy_ecs::name::Name'
const childOf = 'bevy_ecs::hierarchy::ChildOf'
const children = 'bevy_ecs::hierarchy::Children'
const resource = 'bevy_ecs::resource::IsResource'
const disabled = 'bevy_ecs::entity_disabling::Disabled'
const observer = 'bevy_ecs::observer::distributed_storage::Observer'
const system = 'bevy_ecs::system::system_registry::SystemIdMarker'

const kinds = ['Resource', 'Observer', 'System', 'Disabled', 'Entity'] as const
export type EntityKind = (typeof kinds)[number]

export type Entity = {
  entity: string
  components: Record<string, unknown>
  has?: Record<string, boolean>
  entity_kind?: Exclude<EntityKind, 'Disabled'>
  kind_name?: string
}

export function hierarchyQuery(component: string) {
  // A BRP "with" filter would drop ancestors which lack the requested component.
  // Mention Disabled to include disabled entities. IsResource also works on older engines.
  const has = [transform, resource, disabled]
  if (component && !has.includes(component)) has.push(component)
  return {
    data: { option: [nameType, childOf, children], has },
    strict: false,
    include_entity_kind: true,
  }
}

function entityKind({ entity_kind, has }: Entity): EntityKind {
  if (entity_kind === 'Resource' || has?.[resource]) return 'Resource'
  if (entity_kind === 'Observer' || has?.[observer]) return 'Observer'
  if (entity_kind === 'System' || has?.[system]) return 'System'
  return has?.[disabled] ? 'Disabled' : 'Entity'
}

// Remove module paths while keeping generic arguments, e.g. Assets<Image> and Assets<Mesh>.
export function short(name: string) {
  return name.replace(/(?:\w+::)+(?=\w)/g, '')
}

export type EntityNode = {
  id: string
  label: string
  kind: EntityKind
  kindName?: string
  parent?: EntityNode
  children: EntityNode[]
  matchesComponent: boolean
  priority: number
}

// Keep the real parent for breadcrumbs and navigation, even across group boundaries.
export function treeParent(node: EntityNode) {
  return node.parent?.kind === node.kind ? node.parent : undefined
}

export function buildHierarchy(entities: Entity[], component = '') {
  const nodes = new Map<string, EntityNode>()
  for (const entity of entities) {
    const { entity: id, components, has, kind_name: kindName } = entity
    const kind = entityKind(entity)
    const name = components[nameType]
    const named = typeof name === 'string' && name.length > 0
    const fallback =
      kind === 'Entity' || kind === 'Disabled' ? (has?.[transform] ? 'Transform' : 'Entity') : kind
    nodes.set(id, {
      id,
      kind,
      kindName,
      label: named ? name : kindName ? short(kindName) : fallback,
      children: [],
      matchesComponent:
        !component ||
        !!has?.[component] ||
        (kind === 'Resource' && (component === resource || component === kindName)) ||
        (kind === 'Observer' && component === observer) ||
        (kind === 'System' && component === system),
      priority: Number(named) + (has?.[transform] ? 2 : 0),
    })
  }
  for (const { entity, components } of entities) {
    const parent = components[childOf]
    if (typeof parent === 'string') nodes.get(entity)!.parent = nodes.get(parent)
  }

  // Break a malformed parent loop once, keeping every entity reachable from a root.
  const visited = new Set<EntityNode>()
  for (const start of nodes.values()) {
    if (!start.parent || visited.has(start)) continue
    const chain = new Set<EntityNode>()
    for (let n: EntityNode | undefined = start; n && !visited.has(n); n = n.parent) {
      chain.add(n)
      if (n.parent && chain.has(n.parent)) n.parent = undefined
    }
    for (const n of chain) visited.add(n)
  }

  const roots: EntityNode[] = []
  const totals = new Map<EntityKind, number>()
  for (const node of nodes.values()) {
    totals.set(node.kind, (totals.get(node.kind) ?? 0) + 1)
    const parent = treeParent(node)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  // ChildOf owns the relationship. Children only determines sibling order.
  for (const { entity, components } of entities) {
    const order = components[children]
    const siblings = nodes.get(entity)!.children
    if (!Array.isArray(order) || siblings.length < 2) continue
    const index = new Map(order.map((id, i) => [id, i]))
    siblings.sort((a, b) => (index.get(a.id) ?? order.length) - (index.get(b.id) ?? order.length))
  }
  roots.sort(
    (a, b) =>
      Number(a.kind !== 'Entity') - Number(b.kind !== 'Entity') ||
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
      Number(!!b.children.length) - Number(!!a.children.length) ||
      b.priority - a.priority ||
      (a.kind !== 'Entity' ? a.label.localeCompare(b.label) : 0) ||
      parseInt(a.id) - parseInt(b.id),
  )
  const groups = kinds
    .filter((kind) => totals.has(kind))
    .map((kind) => ({
      kind,
      count: totals.get(kind)!,
      roots: roots.filter((node) => node.kind === kind),
    }))
  const legacy = entities.length > 0 && !entities[0].entity_kind
  return { nodes, roots, groups, component, legacy }
}

export type Hierarchy = ReturnType<typeof buildHierarchy>

// Use the same depth-first order for the first search hit and keyboard navigation.
function* walk(roots: EntityNode[], descend: (node: EntityNode, depth: number) => boolean) {
  const stack = roots
    .slice()
    .reverse()
    .map((node) => ({ node, depth: 0 }))
  while (stack.length) {
    const entry = stack.pop()!
    yield entry
    const { node, depth } = entry
    if (!descend(node, depth)) continue
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], depth: depth + 1 })
    }
  }
}

export function filterHierarchy(tree: Hierarchy, search: string) {
  const term = search.trim().toLowerCase()
  if (!term && !tree.component) return
  const matches = new Set<EntityNode>()
  const kept = new Set<EntityNode>()
  const counts = new Map<EntityKind, number>()
  for (const group of tree.groups) {
    for (const { node } of walk(group.roots, () => true)) {
      if (!node.matchesComponent) continue
      const text = node.label + ' ' + node.id
      if (!text.toLowerCase().includes(term) && !node.kindName?.toLowerCase().includes(term)) continue
      matches.add(node)
      counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1)
      for (let n: EntityNode | undefined = node; n && !kept.has(n); n = treeParent(n)) kept.add(n)
    }
  }
  return { matches, kept, counts }
}

export type TreeFilter = ReturnType<typeof filterHierarchy>

export function selectedNode(
  tree: Hierarchy,
  filter: TreeFilter,
  selection: { id: string; search: string; component: string },
  search: string,
) {
  const node = tree.nodes.get(selection.id)
  if (!filter) return node ?? tree.roots[0]
  const sameQuery = selection.search === search && selection.component === tree.component
  if (node && (filter.matches.has(node) || (sameQuery && filter.kept.has(node)))) return node
  return filter.matches.values().next().value
}

export function treeRows(
  tree: Pick<Hierarchy, 'roots'>,
  filter: TreeFilter,
  expanded: ReadonlyMap<string, boolean>,
) {
  const rows = []
  const isOpen = (node: EntityNode, depth: number) => expanded.get(node.id) ?? (!!filter || depth === 0)
  for (const { node, depth } of walk(tree.roots, isOpen)) {
    if (filter && !filter.kept.has(node)) continue
    const branch = filter ? node.children.some((n) => filter.kept.has(n)) : !!node.children.length
    const open = branch && isOpen(node, depth)
    rows.push({ node, depth, branch, open, context: !!filter && !filter.matches.has(node) })
  }
  return rows
}

type Row =
  | { group: EntityKind; count: number; open: boolean; node?: never }
  | (ReturnType<typeof treeRows>[number] & { group?: never })

export function groupedRows(
  tree: Hierarchy,
  filter: TreeFilter,
  expanded: ReadonlyMap<string, boolean>,
) {
  const rows: Row[] = []
  for (const group of tree.groups) {
    const { kind } = group
    const count = filter ? filter.counts.get(kind) : group.count
    if (!count) continue
    const open = expanded.get(kind) ?? (!!filter || kind === tree.roots[0]?.kind)
    rows.push({ group: kind, count, open })
    if (open) {
      for (const row of treeRows(group, filter, expanded)) rows.push(row)
    }
  }
  return rows
}
