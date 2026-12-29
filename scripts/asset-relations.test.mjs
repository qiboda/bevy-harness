import assert from 'node:assert/strict'
import test from 'node:test'
import {
  auditAssets,
  referencesFor,
  referenceSummary,
  runtimeLocation,
  runtimeGroups,
  matchingCatalogs,
} from '../src/assetRelations.ts'

const model = 'models/helmet.gltf'
const image = 'maps/color.png'
const graph = {
  truncated: false,
  edges: [
    { kind: 'rust', from: 'src/main.rs', line: 22, label: 'Scene0', to: model },
    { kind: 'image', from: model, to: image, material: 0, slot: '基础色' },
    { kind: 'image', from: model, to: model, material: 0, slot: '法线', label: 'Image2' },
    { kind: 'buffer', from: model, to: 'models/helmet.bin', missing: true },
  ],
  materials: [{ path: model, index: 0, name: 'Metal' }],
  issues: [],
  duplicates: [[image, 'copy.png']],
}
const catalog = {
  directory: 'assets',
  entries: [model, image, 'copy.png', 'unused.wav'].map((path) => ({ path })),
}
test('模型与贴图可双向定位，内嵌贴图不计作外部引用', () => {
  const links = referencesFor(graph, model)
  assert.equal(links.incoming.length, 1)
  assert.equal(links.incoming[0].line, 22)
  assert.equal(links.outgoing.length, 3)
  const texture = referencesFor(graph, image)
  assert.equal(texture.incoming[0].material, 0)
  assert.equal(texture.indirect[0].line, 22)
  assert.match(referenceSummary(graph, image), /间接加载.*src\/main.rs:22/)
  assert.deepEqual(texture.duplicates, ['copy.png'])
  const text = referenceSummary(graph, model)
  assert.match(text, /src\/main.rs:22.*#Scene0/)
  assert.match(text, /Metal · 基础色/)
  assert.match(text, /内嵌 · Image2/)
  assert.match(text, /缺失.*helmet\.bin/)
  const audit = auditAssets(graph, catalog)
  assert.equal(audit.missing.length, 1)
  assert.deepEqual(
    audit.unknown.map((e) => e.path),
    ['copy.png', 'unused.wav'],
  )
  assert.equal(auditAssets({ ...graph, edges: graph.edges.slice(1) }, catalog).unknown[0].path, model)
})
test('嵌套 Shader 引用和循环只列出一次间接源码位置', () => {
  const edges = [
    { from: 'a.wesl', to: 'b.wesl', kind: 'shader' },
    { from: 'b.wesl', to: 'c.wesl', kind: 'shader' },
    { from: 'c.wesl', to: 'b.wesl', kind: 'shader' },
    { from: 'src/effects.rs', to: 'a.wesl', line: 8, kind: 'rust' },
  ]
  assert.deepEqual(referencesFor({ ...graph, edges }, 'c.wesl').indirect, [edges[3]])
})
test('同路径多目录不自动选目录，运行时材质索引 0 可定位，贴图不套用父材质索引', () => {
  const other = { ...catalog, directory: 'crates/demo/assets' }
  assert.deepEqual(matchingCatalogs([catalog, other], image), [catalog, other])
  assert.equal(matchingCatalogs([catalog], 'missing.png').length, 0)
  const material = { path: model, material_index: 0, slot: 'material' }
  assert.deepEqual(runtimeLocation(material), { path: model, material: 0 })
  assert.deepEqual(runtimeLocation({ ...material, path: image, slot: 'base_color_texture' }), {
    path: image,
  })
  for (const path of [
    null,
    '/temp/tex',
    'D:/private',
    'a/../tex',
    'a/.env',
    'http://t',
    'maps\\bad',
    'a\n',
  ])
    assert.equal(runtimeLocation({ path }), undefined)
})
test('仅在同一实体的材质和内嵌贴图来自同一模型时打开对应材质', () => {
  const material = {
    entity: '9v1',
    component: 'MeshMaterial3d',
    path: 'Fox.glb',
    slot: 'material',
    material_index: 2,
  }
  const texture = { ...material, slot: 'normal_map_texture', label: 'Texture4' }
  assert.deepEqual(runtimeLocation(texture, [material, texture]), { path: 'Fox.glb', material: 2 })
  for (const mismatch of [{ path: 'other.glb' }, { entity: '9v2' }, { material_index: 3 }]) {
    assert.deepEqual(runtimeLocation(texture, [{ ...material, ...mismatch }, texture]), {
      path: 'Fox.glb',
    })
  }
})
test('同一实体合并多个槽位，实体代次和路径必须严格匹配', () => {
  const base = { path: image, name: 'Mesh', slot: 'image', entity: '8v1' }
  const groups = runtimeGroups(
    [
      base,
      base,
      { ...base, slot: 'base_color_texture' },
      { ...base, entity: '8v2' },
      { ...base, path: 'other.png', entity: '99v0' },
    ],
    image,
  )
  assert.deepEqual(
    groups.map((g) => g.entity),
    ['8v1', '8v2'],
  )
  assert.deepEqual([...groups[0].slots], ['图像', '基础色'])
})
test('依赖引用摘要限制行数并标记截断', () => {
  const data = { ...graph, edges: Array(200).fill(graph.edges[0]) }
  const summary = referenceSummary(data, model)
  assert.equal(summary.split('\n').length, 26)
  assert.match(summary, /仅列出部分结果/)
})
