import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reflectedRelations, relationshipTypes } from '../src/relationships.ts'

const outgoing = { componentInfo: { relationshipKind: 'Relationship' } }
const incoming = { componentInfo: { relationshipKind: 'RelationshipTarget' } }
const entity = { $ref: '#/bevy_ecs::entity::Entity' }
const component = (name, serialized_value, component_id = 0) => ({
  name,
  serialized_value,
  component_id,
})

test('缺少关系扩展和注册表时，父子链接仍保留方向、代数和集合顺序', () => {
  const parent = 'bevy_ecs::hierarchy::ChildOf'
  const children = 'bevy_ecs::hierarchy::Children'
  const result = reflectedRelations([component(parent, '1v7'), component(children, ['7v0', '5v1'], 2)])
  assert.deepEqual(result, [
    { component_id: 0, name: parent, kind: 'Relationship', entities: ['1v7'] },
    { component_id: 2, name: children, kind: 'RelationshipTarget', entities: ['7v0', '5v1'] },
  ])
})

test('按注册表的关系类型提取自定义关系，不将普通 Entity 字段误认为关系', () => {
  const types = relationshipTypes({
    'app::Follows': outgoing,
    'app::FollowedBy': incoming,
    'app::Selection': { properties: { target: entity } },
  })
  const result = reflectedRelations(
    [
      { ...component('Follows', '3v0'), type_path: 'app::Follows' },
      component('app::FollowedBy', ['7v0', '4v2'], 1),
      component('app::Selection', { target: '1v0' }, 2),
      component('app::Owner', '8v0', 3),
    ],
    types,
  )
  assert.deepEqual(
    result.map((r) => [r.name, r.kind, r.entities]),
    [
      ['app::Follows', 'Relationship', ['3v0']],
      ['app::FollowedBy', 'RelationshipTarget', ['7v0', '4v2']],
    ],
  )
})

test('有额外字段时按反射类型选择唯一端点，遇到歧义或调试文本不猜测', () => {
  const types = relationshipTypes({
    Named: { ...outgoing, properties: { name: { $ref: '#/alloc::string::String' }, target: entity } },
    Tuple: { ...outgoing, prefixItems: [{ $ref: '#/usize' }, entity] },
    Ambiguous: { ...outgoing, properties: { other: entity, target: entity } },
    DebugOnly: outgoing,
    Invalid: incoming,
  })
  const result = reflectedRelations(
    [
      component('Named', { name: '1v0', target: '2v0' }),
      component('Tuple', [0, '3v0']),
      component('Ambiguous', { other: '4v0', target: '5v0' }),
      { ...component('DebugOnly', null), value: 'DebugOnly(6v0)' },
      component('Invalid', ['7v0', 'not an ID']),
    ],
    types,
  )
  assert.deepEqual(
    result.map((r) => r.entities),
    [['2v0'], ['3v0'], [], [], []],
  )
})
