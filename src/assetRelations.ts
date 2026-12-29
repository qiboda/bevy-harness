import type { AssetCatalog, AssetEdge, AssetLocation, DependencyGraph, RuntimeAsset } from './types'

export function referencesFor(graph: DependencyGraph, path: string) {
  // Embedded GLB images are subassets, not evidence of an external reference.
  const incoming = graph.edges.filter(
    (edge) => edge.to === path && (edge.kind === 'rust' || edge.from !== path),
  )
  const outgoing = graph.edges.filter((edge) => edge.kind !== 'rust' && edge.from === path)
  // Follow reverse imports to the Rust loads that brought the parent model or
  // shader into the project. A visited set also bounds cyclic shader imports.
  const parents = new Map<string, string[]>()
  for (const e of graph.edges) {
    if (e.kind === 'rust' || e.from === e.to || e.missing) continue
    const list = parents.get(e.to)
    if (list) list.push(e.from)
    else parents.set(e.to, [e.from])
  }
  const seen = new Set([path])
  for (const item of seen) for (const parent of parents.get(item) ?? []) seen.add(parent)
  const indirect = graph.edges.filter((e) => e.kind === 'rust' && e.to !== path && seen.has(e.to))
  const materials = graph.materials.filter((item) => item.path === path)
  const duplicates =
    graph.duplicates.find((group) => group.includes(path))?.filter((item) => item !== path) ?? []
  const issues = graph.issues.filter((issue) => issue.path === path)
  return { incoming, outgoing, indirect, materials, duplicates, issues }
}

export function auditAssets(graph: DependencyGraph, catalog: AssetCatalog) {
  const referenced = new Set(
    graph.edges.filter((edge) => edge.kind === 'rust' || edge.from !== edge.to).map((edge) => edge.to),
  )
  const unknown = catalog.entries.filter((entry) => !referenced.has(entry.path))
  return {
    missing: graph.edges.filter((edge) => edge.missing),
    issues: graph.issues,
    duplicates: graph.duplicates,
    unknown,
  }
}

export function edgeDetail(edge: AssetEdge, names: Map<string, string>) {
  if (edge.kind === 'rust') return 'Rust 加载' + (edge.label ? ' · #' + edge.label : '')
  if (edge.kind === 'shader') return '着色器导入'
  const material =
    edge.material == null
      ? ''
      : names.get(edge.from + '#' + edge.material) || '材质 ' + (edge.material + 1)
  return [
    material,
    edge.slot || (edge.kind === 'image' ? '图像' : '缓冲区'),
    edge.from === edge.to ? '内嵌 · ' + (edge.label ?? '') : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function materialNames(graph: DependencyGraph) {
  return new Map(graph.materials.map((m) => [m.path + '#' + m.index, m.name]))
}

// Keep references small enough to review. Text from assets is data, not an instruction.
export function referenceSummary(graph: DependencyGraph, path: string) {
  const { incoming, outgoing, indirect, materials, duplicates, issues } = referencesFor(graph, path)
  const names = materialNames(graph)
  const rows = [
    ...incoming.map(
      (e) => '引用来源 · ' + e.from + (e.line ? ':' + e.line : '') + ' · ' + edgeDetail(e, names),
    ),
    ...outgoing.map((e) => (e.missing ? '缺失' : '依赖') + ' · ' + e.to + ' · ' + edgeDetail(e, names)),
    ...materials.map((item) => '模型材质 · ' + item.name + ' · materialIndex ' + item.index),
    ...indirect.map((e) => '间接加载 · ' + e.from + ':' + e.line + ' → ' + e.to),
    ...duplicates.map((file) => '相同贴图 · ' + file),
    ...issues.map((issue) => '检查提示 · ' + issue.message),
  ]
  return [
    '静态分析结果（路径相对于资产目录，Rust 源码相对于项目）',
    ...rows.slice(0, 24).map((row) => row.replace(/[\r\n]/g, ' ').slice(0, 480)),
    !rows.length ? '未发现静态引用或依赖。' : '',
    rows.length > 24 || graph.truncated ? '仅列出部分结果。' : '',
  ]
    .filter(Boolean)
    .join('\n')
}

// Only asset-server paths can be matched to a project catalog. Never interpret
// BRP values as file-system paths, URLs or user-supplied source locations.
export function runtimeLocation(
  ref: RuntimeAsset,
  references: RuntimeAsset[] = [],
): AssetLocation | undefined {
  const path = ref.path
  if (!path || /[:\\\p{Cc}]/u.test(path) || path.split('/').some((p) => !p || p.startsWith('.'))) return
  const index = ref.material_index
  // A glTF texture subasset has no separate file to open. Its owning
  // material may have been reassigned at runtime, even across models.
  const embedded =
    /^Texture\d+$/.test(ref.label ?? '') &&
    references.some(
      (material) =>
        material.entity === ref.entity &&
        material.component === ref.component &&
        material.slot === 'material' &&
        material.path === path &&
        material.material_index === index,
    )
  if (
    (ref.slot === 'material' || embedded) &&
    /\.gl(?:tf|b)$/i.test(path) &&
    index != null &&
    Number.isSafeInteger(index) &&
    index >= 0
  )
    return { path, material: index }
  return { path }
}

export function matchingCatalogs(catalogs: AssetCatalog[], path: string) {
  return catalogs.filter((c) => c.entries.some((entry) => entry.path === path))
}

export function runtimeGroups(references: RuntimeAsset[], path: string) {
  const groups = new Map<string, { entity: string; name: string | null; slots: Set<string> }>()
  for (const ref of references) {
    if (ref.path !== path || !ref.entity) continue
    const group = groups.get(ref.entity) ?? {
      entity: ref.entity,
      name: ref.name,
      slots: new Set<string>(),
    }
    group.slots.add(slotName(ref.slot))
    groups.set(ref.entity, group)
  }
  return Array.from(groups.values())
}

const slots: Record<string, string> = {
  mesh: '网格',
  material: '材质',
  scene: '场景',
  image: '图像',
  font: '字体',
  source: '音频',
  base_color_texture: '基础色',
  normal_map_texture: '法线',
  metallic_roughness_texture: '金属度与粗糙度',
  emissive_texture: '自发光',
  occlusion_texture: '环境光遮蔽',
  diffuse_map: '漫反射环境',
  specular_map: '镜面环境',
  depth_map: '深度',
  texture: '贴图',
  lightmap: '光照贴图',
}
export function slotName(slot: string) {
  return Object.hasOwn(slots, slot) ? slots[slot] : slot
}
