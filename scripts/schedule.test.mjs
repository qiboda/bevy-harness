import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleGraph, subgraph, systemAccess } from '../src/schedule.ts'
import { layoutSchedule } from '../src/scheduleLayout.ts'

const system = (name) => ({
  name,
  apply_deferred: false,
  deferred: false,
  exclusive: false,
  filtered_accesses: [],
})
const data = {
  name: 'Update',
  systems: [
    system('game::move'),
    system('game::move'),
    system('game::draw::<game::Player>'),
    system('unused'),
  ],
  system_sets: [
    { name: 'Gameplay', conditions: [] },
    { name: 'Movement', conditions: [] },
  ],
  hierarchy: [
    [0, { SystemSet: 1 }],
    [1, { System: 0 }],
  ],
  dependency: [
    [{ System: 0 }, { System: 1 }, { kind: 'Strict' }],
    [{ System: 1 }, { System: 2 }, { kind: 'Weak' }],
    [{ SystemSet: 0 }, { System: 2 }, { kind: 'BuildPass' }],
  ],
  components: [{ name: 'game::Position' }, { name: 'game::Speed' }],
  conflicts: [],
}

test('同名系统和同编号系统集保持独立，聚焦保留直接前后依赖和所属集合', () => {
  const graph = scheduleGraph(data)
  assert.equal(graph.nodes.size, 6)
  assert.equal(graph.nodes.get('s2').label, 'draw')
  assert.equal(graph.first, 's1')
  assert.deepEqual(subgraph(graph, 'focus', 's0'), {
    ids: ['s0', 's1', 'g1'],
    links: [
      { from: 's0', to: 's1', kind: 'Strict' },
      { from: 'g1', to: 's0', kind: 'Member' },
    ],
  })
  assert.deepEqual(subgraph(graph, 'focus', 's3'), { ids: ['s3'], links: [] })
  assert.deepEqual(subgraph(graph, 'order', '').links, [
    { from: 's0', to: 's1', kind: 'Strict' },
    { from: 's1', to: 's2', kind: 'Weak' },
    { from: 'g0', to: 's2', kind: 'BuildPass' },
  ])
  assert.deepEqual(subgraph(graph, 'sets', '').links, [
    { from: 'g0', to: 'g1', kind: 'Member' },
    { from: 'g1', to: 's0', kind: 'Member' },
  ])
})

test('图布局保留孤立节点和平行边，所有节点都有独立的可见位置', () => {
  const input = subgraph(scheduleGraph(data), 'order', '')
  input.links.push({ ...input.links[0], kind: 'Weak' })
  const { boxes, lines, width, height, nodeWidth, nodeHeight } = layoutSchedule(input)
  assert.equal(boxes.length, input.ids.length)
  assert.equal(lines.length, input.links.length)
  assert.equal(lines.filter((e) => e.from === 's0' && e.to === 's1').length, 2)
  for (const line of lines) assert.doesNotMatch(line.path, /NaN|Infinity/)
  for (const box of boxes) {
    assert(box.x >= 0 && box.x + nodeWidth <= width)
    assert(box.y >= 0 && box.y + nodeHeight <= height)
    for (const other of boxes) {
      if (box !== other)
        assert(Math.abs(box.x - other.x) >= nodeWidth || Math.abs(box.y - other.y) >= nodeHeight)
    }
  }
})

test('空调度、只有集合和未知索引不会产生虚构系统', () => {
  const sets = { ...data, systems: [], dependency: [], hierarchy: [data.hierarchy[0]] }
  assert.equal(scheduleGraph(sets).first, 'g0')
  assert.equal(scheduleGraph({ ...sets, system_sets: [], hierarchy: [] }).nodes.size, 0)
  assert.throws(() => scheduleGraph({ ...data, hierarchy: [[0, { System: 9 }]] }), /无效/)
  const conflict = { system_1: 0, system_2: 1, conflicting_access: { Components: [99] } }
  assert.throws(() => scheduleGraph({ ...data, conflicts: [conflict] }), /无效/)
})

test('多次查询访问同一组件只列一次，反向访问集合不作为普通组件列表', () => {
  const filtered_accesses = [
    { access: { reads: [0, 1], writes: [0] } },
    { access: { reads: [1], writes: [1], writes_inverted: true } },
  ]
  assert.deepEqual(systemAccess({ ...data, systems: [{ ...system('update'), filtered_accesses }] }, 0), {
    reads: ['game::Position', 'game::Speed'],
    writes: ['game::Position', '广泛写入（范围未列出）'],
  })
})
