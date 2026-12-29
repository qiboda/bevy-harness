import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildHierarchy,
  filterHierarchy,
  groupedRows,
  hierarchyQuery,
  selectedNode,
  transform,
  treeParent,
  treeRows,
} from '../src/hierarchy.ts'

const name = 'bevy_ecs::name::Name'
const parent = 'bevy_ecs::hierarchy::ChildOf'
const children = 'bevy_ecs::hierarchy::Children'
const mesh = 'bevy_mesh::components::Mesh3d'
const resource = 'bevy_ecs::resource::IsResource'
const disabled = 'bevy_ecs::entity_disabling::Disabled'
const observer = 'bevy_ecs::observer::distributed_storage::Observer'
const scene = [
  { entity: '3v0', components: { [name]: 'satellite', [parent]: '2v0' }, has: { [mesh]: true } },
  { entity: '4v0', components: { [parent]: '1v0' } },
  { entity: '1v0', components: { [name]: 'planet', [children]: ['2v0', '4v0'] }, has: { [mesh]: true } },
  { entity: '2v0', components: { [name]: 'orbit_controller', [parent]: '1v0' }, has: { [mesh]: false } },
]
const ids = (rows) => rows.map(({ node }) => node.id)

test('ChildOf 决定父节点，Children 决定同级顺序，折叠只影响后代', () => {
  const tree = buildHierarchy(scene)
  const expanded = new Map()
  const rows = () => treeRows(tree, undefined, expanded)
  assert.deepEqual(ids(rows()), ['1v0', '2v0', '4v0'])
  expanded.set('2v0', true)
  assert.deepEqual(ids(rows()), ['1v0', '2v0', '3v0', '4v0'])
  assert.deepEqual(
    rows().map((r) => r.depth),
    [0, 1, 2, 1],
  )
  expanded.set('1v0', false)
  assert.deepEqual(ids(rows()), ['1v0'])
  expanded.set('1v0', true)
  assert.equal(rows()[1].open, true)
})

test('名称和 ID 搜索会临时展开祖先，清空后恢复原来的树', () => {
  const tree = buildHierarchy(scene)
  const collapsed = new Map([['1v0', false]])
  const selection = { id: '2v0', search: '', component: '' }
  for (const term of ['SATELLITE', '3v0']) {
    const filter = filterHierarchy(tree, term)
    assert.equal(filter.matches.size, 1)
    assert.deepEqual(ids(treeRows(tree, filter, new Map())), ['1v0', '2v0', '3v0'])
    assert.equal(selectedNode(tree, filter, selection, term).id, '3v0')
    assert.equal(selectedNode(tree, filter, { ...selection, search: term }, term).id, '2v0')
  }
  assert.deepEqual(ids(treeRows(tree, filterHierarchy(tree, ''), collapsed)), ['1v0'])
  assert.deepEqual(treeRows(tree, filterHierarchy(tree, 'missing'), new Map()), [])
})

test('按组件查询保留不含该组件的祖先，同时只统计匹配的实体', () => {
  assert.equal(hierarchyQuery(mesh).include_entity_kind, true)
  assert.deepEqual(hierarchyQuery(mesh).data, {
    option: [name, parent, children],
    has: [transform, resource, disabled, mesh],
  })
  assert.equal(hierarchyQuery(mesh).filter?.with, undefined)
  for (const type of [transform, resource, disabled]) {
    assert.deepEqual(hierarchyQuery(type).data.has, [transform, resource, disabled])
  }
  const tree = buildHierarchy(scene, mesh)
  const filter = filterHierarchy(tree, '')
  const rows = treeRows(tree, filter, new Map())
  assert.equal(filter.matches.size, 2)
  assert.deepEqual(ids(rows), ['1v0', '2v0', '3v0'])
  assert.deepEqual(
    rows.map((r) => r.context),
    [false, true, false],
  )
  assert.equal(filterHierarchy(tree, 'orbit').matches.size, 0)
})

const mixed = [
  {
    entity: '0v0',
    components: {},
    entity_kind: 'Resource',
    kind_name: 'bevy_asset::Assets<game::Image>',
  },
  { entity: '5v0', components: { [name]: '受击' }, entity_kind: 'Observer', kind_name: 'game::on_hit' },
  { entity: '6v0', components: {}, entity_kind: 'System' },
  {
    entity: '7v0',
    components: { [name]: 'Observer' },
    entity_kind: 'Entity',
    has: { [disabled]: true },
  },
  ...scene.map((entity) => ({ ...entity, entity_kind: 'Entity' })),
]

test('实体按 ECS 标记分组，每组统计全部成员，默认选中并展开常规实体', () => {
  const tree = buildHierarchy(mixed)
  const rows = groupedRows(tree, undefined, new Map())
  assert.equal(tree.legacy, false)
  assert.deepEqual(
    rows.filter((r) => r.group).map((r) => [r.group, r.count, r.open]),
    [
      ['Resource', 1, false],
      ['Observer', 1, false],
      ['System', 1, false],
      ['Disabled', 1, false],
      ['Entity', 4, true],
    ],
  )
  assert.deepEqual(ids(rows.filter((r) => r.node)), ['1v0', '2v0', '4v0'])
  assert.equal(selectedNode(tree, undefined, { id: '', search: '', component: '' }, '').id, '1v0')
  assert.equal(tree.nodes.get('0v0').label, 'Assets<Image>')
  assert.equal(tree.nodes.get('5v0').label, '受击')
  const all = new Map([...tree.groups.map((g) => [g.kind, true]), ['2v0', true]])
  const shown = groupedRows(tree, undefined, all).filter((r) => r.node)
  assert.deepEqual(ids(shown).sort(), mixed.map((e) => e.entity).sort())
})

test('按完整类型、观察者系统名或组件筛选时展开对应组，隐藏空组，不统计上下文', () => {
  const tree = buildHierarchy(mixed)
  for (const [term, group, id] of [
    ['bevy_asset::Assets', 'Resource', '0v0'],
    ['GAME::ON_HIT', 'Observer', '5v0'],
    ['satellite', 'Entity', '3v0'],
  ]) {
    const rows = groupedRows(tree, filterHierarchy(tree, term), new Map())
    assert.deepEqual(rows[0], { group, count: 1, open: true })
    assert.deepEqual(ids(rows.filter((r) => r.node && !r.context)), [id])
  }
  for (const type of [observer, resource, mixed[0].kind_name]) {
    const filtered = buildHierarchy(mixed, type)
    assert.equal(filterHierarchy(filtered, '').matches.size, 1)
  }
  assert.deepEqual(groupedRows(tree, filterHierarchy(tree, 'missing'), new Map()), [])
  assert.deepEqual(
    groupedRows(tree, undefined, new Map([['Entity', false]])).filter((r) => r.node),
    [],
  )
})

test('跨组子实体仅出现一次，保留真实父级供关系跳转，分组不根据名称推断', () => {
  const tree = buildHierarchy([
    { entity: '1v0', components: { [name]: 'Observer' } },
    {
      entity: '2v0',
      components: { [parent]: '1v0' },
      entity_kind: 'Observer',
      kind_name: 'game::click',
    },
    { entity: '3v0', components: {}, has: { [resource]: true } },
  ])
  const child = tree.nodes.get('2v0')
  assert.equal(child.label, 'click')
  assert.equal(child.parent.kind, 'Entity')
  assert.equal(treeParent(child), undefined)
  assert.equal(tree.nodes.get('3v0').kind, 'Resource')
  assert.equal(tree.legacy, true)
  const rows = groupedRows(tree, filterHierarchy(tree, 'v0'), new Map())
  assert.deepEqual(ids(rows.filter((r) => r.node)).sort(), ['1v0', '2v0', '3v0'])
})

test('刷新后按完整 ID 跟随换父，父节点缺失或索引复用时不会误挂', () => {
  const selection = { id: '3v0', search: '', component: '' }
  const updated = buildHierarchy([...scene.slice(1), { entity: '3v0', components: { [parent]: '1v0' } }])
  assert.equal(selectedNode(updated, undefined, selection, '').parent.id, '1v0')
  const missing = buildHierarchy([scene[0], { entity: '2v1', components: {} }])
  assert.equal(missing.roots.length, 2)
  assert.equal(missing.nodes.get('3v0').parent, undefined)
})

test('自引用和循环关系不会导致实体丢失、重复或死循环', () => {
  const tree = buildHierarchy(
    ['0v0', '2v0', '1v0', '2v0'].map((id, i) => ({
      entity: i + 'v0',
      components: { [parent]: id },
    })),
  )
  const all = treeRows(tree, filterHierarchy(tree, 'v0'), new Map())
  assert.deepEqual(ids(all).sort(), ['0v0', '1v0', '2v0', '3v0'])
})

test('深层路径使用迭代遍历', () => {
  const rows = Array.from({ length: 12000 }, (_, i) => ({
    entity: i + 'v0',
    components: { [parent]: i - 1 + 'v0' },
  }))
  const tree = buildHierarchy(rows.reverse())
  assert.equal(treeRows(tree, filterHierarchy(tree, '11999v0'), new Map()).at(-1).depth, 11999)
})
