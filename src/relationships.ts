export type Relation = {
  component_id: number
  name: string
  kind: 'Relationship' | 'RelationshipTarget'
  entities: string[]
}

type Component = {
  component_id: number
  name: string
  type_path?: string
  serialized_value: unknown
}

type Schema = {
  componentInfo?: { relationshipKind?: Relation['kind'] }
  properties?: Record<string, { $ref?: string }>
  prefixItems?: { $ref?: string }[]
}

export type RegistrySchema = Record<string, Schema>
export type RelationTypes = Map<string, Schema>

export function relationshipTypes(schema: RegistrySchema): RelationTypes {
  return new Map(Object.entries(schema).filter(([, value]) => value?.componentInfo?.relationshipKind))
}

const builtins: Record<string, Relation['kind']> = {
  'bevy_ecs::hierarchy::ChildOf': 'Relationship',
  'bevy_ecs::hierarchy::Children': 'RelationshipTarget',
}

function entityId(value: unknown): value is string {
  return typeof value === 'string' && /^\d+v\d+$/.test(value)
}

// Standard BRP only exposes relationship kinds and reflected values. Never
// treat an arbitrary Entity field (or a debug string) as a relationship.
export function reflectedRelations(components: Component[], types?: RelationTypes) {
  const result: Relation[] = []
  for (const c of components) {
    const name = c.type_path || c.name
    const schema = types?.get(name)
    const kind = schema?.componentInfo?.relationshipKind ?? builtins[name]
    if (kind !== 'Relationship' && kind !== 'RelationshipTarget') continue
    let value = c.serialized_value
    if (value && typeof value === 'object' && (!Array.isArray(value) || schema?.prefixItems)) {
      const ref =
        kind === 'Relationship'
          ? '#/bevy_ecs::entity::Entity'
          : '#/alloc::vec::Vec<bevy_ecs::entity::Entity>'
      const shape = Array.isArray(value) ? schema?.prefixItems : schema?.properties
      const fields = Object.entries(shape ?? {}).filter(([, field]) => field.$ref === ref)
      if (fields.length === 1) value = (value as Record<string, unknown>)[fields[0][0]]
      else value = null
    }
    const ids = Array.isArray(value) ? value : [value]
    const entities =
      ids.every(entityId) && (kind === 'RelationshipTarget' || ids.length === 1) ? ids : []
    result.push({ component_id: c.component_id, name, kind, entities })
  }
  return result
}
