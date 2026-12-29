import assert from 'node:assert/strict'
import { test } from 'node:test'
import { atomFiles, catalogTable, cellText, matchingRows, tableFields } from '../src/atom.ts'

const catalog = (directory, paths, target = null) => ({
  target,
  directory,
  entries: paths.map((path) => ({ path })),
})

test('脚本和节点词表区分工作区与当前包，按完整路径搜索', () => {
  const paths = [
    'data/a.ability',
    'data/buffs/speed.BUFF',
    'data/ability_catalog.json',
    'data/ability_catalog.json.bak',
    'other_ability_catalog.json',
  ]
  const catalogs = [catalog('game/assets', paths, 'game/bin/game'), catalog('assets', paths)]
  const files = atomFiles(catalogs, 'ability', '')
  assert.deepEqual(
    files.map((f) => f.format),
    ['脚本', '脚本', '词表', '脚本', '脚本', '词表'],
  )
  assert.equal(files[0].catalog.target, 'game/bin/game')
  assert.equal(files[3].catalog.target, null)
  assert.deepEqual(atomFiles(catalogs, 'ability', ' Game\\Assets\\data\\A.Ability '), [files[0]])
})

test('只列出 datatables 和子目录中的 JSON、RON、TOML 表', () => {
  const tables = ['datatables/Item.json', 'datatables/sub/Item.ron', 'datatables/sub/Item.TOML']
  const files = catalog('assets', [
    ...tables,
    'datatables/sub/Item.bytes',
    'data/datatables/Item.json',
    'datatables2/Item.ron',
    'DataTables/Item.ron',
  ])
  assert.deepEqual(
    atomFiles([files], 'data', '').map((f) => f.entry.path),
    tables,
  )
  assert.deepEqual(atomFiles([], 'data', ''), [])
})

test('词表读出执行出口、参数、数据槽和可选的组件路径', () => {
  const node = {
    kind: 'test.cast',
    timing: 'instant',
    units_in: true,
    units_out: false,
    params: [{ name: 'amount' }],
    slots: [{ name: 'source' }],
    outputs: [
      { name: 'start', immediate: true },
      { name: 'finish', immediate: false },
    ],
  }
  const input = {
    game: 'demo',
    schema: 1,
    kinds: [node, { ...node, kind: 'test.hit', type_path: 'game::Hit' }],
  }
  const { game, rows } = catalogTable(JSON.stringify(input))
  assert.equal(game, 'demo')
  assert.equal(rows[0].执行出口, 'start · finish')
  assert.equal(rows[0].参数, 'amount')
  assert.equal(rows[0].输入槽, 'source')
  assert.equal(rows[0].组件, '')
  assert.equal(rows[1].组件, 'game::Hit')
  assert.throws(() => catalogTable('{'), /JSON/)
  assert.throws(() => catalogTable(JSON.stringify({ ...input, schema: 2 })), /schema/)
  assert.throws(
    () => catalogTable(JSON.stringify({ ...input, kinds: [{ ...node, outputs: [null] }] })),
    /字段/,
  )
})

test('跨行收集字段，筛选保留原行号，不读取原型链上的同名属性', () => {
  const rows = [
    { id: 10, name: 'Bolt', value: false },
    { id: 20, name: '雷霆', other: ['BOLT'], value: null },
    JSON.parse('{"id":30,"constructor":0,"__proto__":"rare"}'),
  ]
  assert.deepEqual(tableFields(rows), ['id', 'name', 'value', 'other', 'constructor', '__proto__'])
  assert.equal(cellText(rows[0], 'constructor'), '—')
  assert.equal(cellText(rows[2], 'constructor'), '0')
  assert.equal(cellText(rows[2], '__proto__'), 'rare')
  assert.deepEqual(matchingRows(rows, undefined, ' bolt '), [0, 1])
  assert.deepEqual(matchingRows(rows, 'name', 'bolt'), [0])
  assert.deepEqual(matchingRows(rows, 'value', 'false'), [0])
  assert.deepEqual(matchingRows(rows, 'value', 'null'), [1])
  assert.deepEqual(matchingRows(rows, 'constructor', ''), [0, 1, 2])
  assert.throws(() => tableFields(Array.from({ length: 129 }, (_, i) => ({ [i]: 1 }))), /128/)
})
