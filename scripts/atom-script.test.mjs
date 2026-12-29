import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseAtomScript } from '../src/atomScript.ts'

test('技能保留行号、注释中的换行、逐级数值及转义后的显示名', () => {
  const script = parseAtomScript(
    [
      '\uFEFF/* 开始',
      ' * */',
      'meta { name = "甲 // \\"乙\\" \\n\\t\\\\", slot = Q; ranks = 2 }',
      'values { power = [-.5, 20,], speed = 8 } // 速度',
      'root: ability.entry { start [',
      '  shot: external.projectile { speed = $speed; on_hit { amount = $power, tags = ["debuff.cc", "burn"] } }',
      '] }',
    ].join('\r\n'),
  )
  assert.deepEqual(script.meta[0], { name: 'name', value: '甲 // "乙" \n\t\\', line: 3 })
  assert.deepEqual(script.values, [
    { name: 'power', value: '[-.5, 20]', line: 4 },
    { name: 'speed', value: '8', line: 4 },
  ])
  assert.deepEqual(script.nodes[1], {
    id: 'shot',
    kind: 'external.projectile',
    line: 6,
    inputs: [
      { name: 'speed', value: '$speed', line: 6 },
      { name: 'on_hit.amount', value: '$power', line: 6 },
      { name: 'on_hit.tags', value: '[debuff.cc, burn]', line: 6 },
    ],
  })
  assert.deepEqual(script.edges, [
    { from: 'root', to: 'shot', output: 'start', input: 'start', kind: 'exec', line: 6 },
  ])
})

test('Buff 的分支支持多入边、前向引用、无参数节点与节点间数据槽', () => {
  const graph = parseAtomScript(
    [
      'buff { series = flame, interval = 0.5, start_added = ["!state.a", "state.b"], max_layer = 1 }',
      'root: buff.entry {',
      '  start [hit, source: acquire.target { finish [hit] } ]',
      '  looper [hit: apply.damage { units = source.units, on_hit { power = provider.value } }]',
      '  end [provider: get.power]',
      '}',
    ].join('\n'),
  )
  assert.equal(graph.meta[2].value, '[!state.a, state.b]')
  assert.deepEqual(
    graph.nodes.map((node) => node.id),
    ['root', 'source', 'hit', 'provider'],
  )
  assert.deepEqual(
    graph.edges.filter((e) => e.to === 'hit' && e.kind === 'exec').map((e) => [e.from, e.output]),
    [
      ['root', 'start'],
      ['source', 'finish'],
      ['root', 'looper'],
    ],
  )
  assert.deepEqual(
    graph.edges.filter((e) => e.kind === 'data'),
    [
      { from: 'source', to: 'hit', output: 'units', input: 'units', kind: 'data', line: 4 },
      { from: 'provider', to: 'hit', output: 'value', input: 'on_hit.power', kind: 'data', line: 4 },
    ],
  )
})

test('字符串中的点号与隐式来源不生成悬空连线，未知节点类型按原名保留', () => {
  const graph = parseAtomScript(
    'a: vendor.node { tag = "a.hit" unit = trigger.victim nest = [[a.hit]] }',
  )
  assert.equal(graph.nodes[0].kind, 'vendor.node')
  assert.equal(graph.nodes[0].inputs[1].value, 'trigger.victim')
  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0].input, 'nest')
})

test('结构错误和无效引用都给出行号', () => {
  for (const [source, reason] of [
    ['a: x\na: y', /第 2 行.*重复/],
    ['a: x {\nfinish [b] }', /第 2 行.*找不到.*b/],
    ['a: x {\nfinish [b: y, b] }', /第 2 行.*重复/],
    ['a: x { arg=1\narg=2 }', /第 2 行.*重复/],
    ['a: x\n/* unclosed', /第 2 行.*块注释/],
    ['a: x {\nmsg="oops }', /第 2 行.*字符串/],
    ['a: x {\nmsg="\\r" }', /第 2 行.*转义/],
    ['a: x {\nnext [b: c', /第 2 行.*缺少/],
    ['values {\na=[] } a: x', /第 2 行.*不能为空/],
    ['meta {\nranks=0 } a: x', /第 2 行.*正整数/],
    ['// empty', /第 1 行.*没有节点/],
  ])
    assert.throws(() => parseAtomScript(source), reason)
})

test('节点、连线和嵌套都有上限', () => {
  const series = (length, item) => Array.from({ length }, (_, i) => item(i)).join(' ')
  assert.throws(() => parseAtomScript(series(129, (i) => 'n' + i + ': t')), /节点超过 128/)
  assert.throws(
    () => parseAtomScript('a: t {' + series(257, (i) => 'out' + i + ' [a]') + '}'),
    /连线超过 256/,
  )
  assert.throws(() => parseAtomScript(series(49, (i) => 'n' + i + ': t { start [')), /节点嵌套/)
  assert.throws(() => parseAtomScript('a: t { arg = ' + '['.repeat(10000)), /参数嵌套/)
})
