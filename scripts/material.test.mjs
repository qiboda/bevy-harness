import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialMaterial, materialTexture, supportsMaterial, textureSlots } from '../src/material.ts'
import { materialFrames } from '../src/materialFrames.ts'
import {
  presetKey,
  readPresets,
  restoreSettings,
  savedSettings,
  writePresets,
} from '../src/materialStorage.ts'

const entry = (path, bytes = 1024) => ({ path, bytes, limit: 1024 })
const textures = (...paths) => paths.map((path) => entry(path))

test('原生预览仅对支持且未超限的资产显示入口', () => {
  for (const ext of ['png', 'JPG', 'jpeg', 'WebP', 'ktx2', 'glTF', 'GLB', 'WGSL', 'wesl']) {
    assert.ok(supportsMaterial(entry('材质.' + ext)))
    assert.ok(!supportsMaterial(entry('材质.' + ext, 1025)))
  }
  for (const ext of ['ron', 'png.bak', 'gif', 'glsl', 'svg', 'hdr', 'bin'])
    assert.ok(!supportsMaterial(entry('材质.' + ext)))
  assert.deepEqual(
    textures('a.png', 'a.glb', 'a.wesl', 'b.jpg').filter(materialTexture),
    textures('a.png', 'b.jpg'),
  )
})

test('从头盔的任一贴图识别同目录同材质的颜色、法线和 ORM', () => {
  const prefix = 'models/FlightHelmet/FlightHelmet_Materials_LeatherPartsMat_'
  const files = textures(
    prefix + 'BaseColor.png',
    prefix + 'Normal.png',
    prefix + 'OcclusionRoughMetal.png',
  )
  const other = textures(
    'other/FlightHelmet_Materials_LeatherPartsMat_Normal.png',
    prefix + 'Lining_Normal.png',
  )
  for (const item of files) {
    const spec = initialMaterial(item, [...other, ...files])
    assert.equal(spec.baseTexture, files[0].path)
    assert.equal(spec.normalTexture, files[1].path)
    assert.equal(spec.metallicRoughnessTexture, files[2].path)
    assert.equal(spec.occlusionTexture, files[2].path)
    assert.equal(spec.emissiveTexture, null)
    assert.equal(spec.metallic, 1)
    assert.equal(spec.roughness, 1)
  }
})

test('兼容多种 PBR 命名，区分独立遮蔽和金属粗糙度贴图，优先选中项', () => {
  const files = textures(
    '墙-Base_Color.jpg',
    '墙-albedo.webp',
    '墙_NRM.PNG',
    '墙.Metallic_Roughness.ktx2',
    '墙_ao.png',
    '墙 emissive.png',
  )
  const spec = initialMaterial(files[1], files)
  assert.equal(spec.baseTexture, files[1].path)
  assert.equal(spec.normalTexture, files[2].path)
  assert.equal(spec.metallicRoughnessTexture, files[3].path)
  assert.equal(spec.occlusionTexture, files[4].path)
  assert.equal(spec.emissiveTexture, files[5].path)
  const lamp = textures(
    'lamp_basecolor.jpeg',
    'Lamp_normalbump.ktx2',
    'lamp_occlusionroughnessmetal.ktx2',
  )
  const sample = initialMaterial(lamp[0], lamp)
  assert.equal(sample.normalTexture, lamp[1].path)
  assert.equal(sample.occlusionTexture, lamp[2].path)
  assert.equal(sample.metallicRoughnessTexture, lamp[2].path)
})

test('无后缀贴图默认用作基础色，单独的金属度和粗糙度不作为打包贴图', () => {
  const files = textures('platform.png', 'platform_roughness.png', 'platform_metallic.png')
  const spec = initialMaterial(files[0], files)
  assert.equal(spec.baseTexture, files[0].path)
  assert.equal(spec.metallicRoughnessTexture, null)
  assert.equal(spec.occlusionTexture, null)
  assert.equal(spec.metallic, 0)
  assert.equal(spec.roughness, 0.5)
  const packed = initialMaterial(entry('platform_ORM.png'), files)
  assert.equal(packed.baseTexture, files[0].path)
  assert.equal(packed.occlusionTexture, 'platform_ORM.png')
  assert.equal(packed.metallicRoughnessTexture, packed.occlusionTexture)
})

test('模型材质以实际索引和自带参数初始化，模型和着色器都不混入同名贴图', () => {
  const texturesInFolder = textures('a.png', 'a_normal.png', 'a_orm.png')
  const material = { index: 4, baseColor: '#ffaa77', metallic: 0.8, roughness: 0.4, baseTexture: true }
  const spec = initialMaterial(entry('a.glb'), texturesInFolder, material)
  assert.equal(spec.model, 'a.glb')
  assert.equal(spec.shape, 'model')
  assert.equal(spec.pitch, 0)
  assert.equal(spec.zoom, 1)
  assert.equal(spec.materialIndex, 4)
  assert.equal(spec.baseColor, material.baseColor)
  assert.equal(spec.metallic, material.metallic)
  assert.equal(spec.roughness, material.roughness)
  assert.equal(spec.shader, null)
  for (const key of Object.keys(textureSlots)) assert.equal(spec[key], null)
  for (const path of ['a.wgsl', 'a.WESL']) {
    const shader = initialMaterial(entry(path), texturesInFolder)
    assert.equal(shader.shader, path)
    assert.equal(shader.model, undefined)
    for (const key of Object.keys(textureSlots)) assert.equal(shader[key], null)
  }
})

function memory() {
  const data = new Map()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, text) => data.set(key, text),
    removeItem: (key) => data.delete(key),
  }
}

test('手动保存、恢复与删除预设，按项目、资产目录、路径、索引和名称隔离', () => {
  const store = memory()
  const model = { index: 3, name: '外壳', baseColor: '#ffee00', metallic: 0.8, roughness: 0.3 }
  const spec = initialMaterial(entry('models/car.glb'), [], model)
  const key = presetKey('demo', 'assets', spec.model, model)
  const edited = { ...spec, yaw: 32, pitch: -85, zoom: 2.2, uvScale: 16, light: 'warm', shape: 'cube' }
  const list = [{ name: '反光', settings: savedSettings(edited) }]
  writePresets(key, list, store)
  assert.doesNotMatch(store.getItem(key), /car\.glb|materialIndex|shader/)
  const saved = readPresets(key, store)
  assert.deepEqual(restoreSettings(spec, saved[0], []), edited)
  for (const other of [
    presetKey('sample', 'assets', spec.model, model),
    presetKey('demo', 'game/assets', spec.model, model),
    presetKey('demo', 'assets', 'car.glb', model),
    presetKey('demo', 'assets', spec.model, { ...model, index: 4 }),
    presetKey('demo', 'assets', spec.model, { ...model, name: '车轮' }),
  ])
    assert.deepEqual(readPresets(other, store), [])
  writePresets(key, [], store)
  assert.equal(store.getItem(key), null)
})

test('拒绝损坏、越界或带有额外字段的预设，不恢复丢失的贴图或其他材质', () => {
  const store = memory()
  const files = textures('铝.png', '铝_normal.png')
  const spec = initialMaterial(files[0], files)
  const preset = { name: '金属', settings: savedSettings(spec) }
  assert.deepEqual(restoreSettings(spec, preset, files), spec)
  assert.throws(() => restoreSettings(spec, preset, [files[0]]), /未找到/)
  assert.throws(() => restoreSettings(initialMaterial(entry('a.wgsl'), []), preset, files), /不匹配/)
  for (const patch of [
    { pitch: 86 },
    { yaw: -1 },
    { zoom: 3.1 },
    { uvScale: 0.09 },
    { baseColor: '#fff' },
    { metallic: 2 },
    { roughness: -1 },
    { shape: 'other' },
    { shader: 'x.wgsl' },
    { model: 'a.glb' },
    { baseTexture: '../x.png' },
    { baseTexture: 'https://example.invalid/metal.png' },
    { normalTexture: 'D:/x.png' },
    { emissiveTexture: 'a.ogg' },
  ]) {
    store.setItem('k', JSON.stringify([{ ...preset, settings: { ...preset.settings, ...patch } }]))
    assert.throws(() => readPresets('k', store), /无效/)
  }
  store.setItem('k', '{')
  assert.throws(() => readPresets('k', store))
  assert.throws(() => writePresets('k', [preset, preset], store))
  assert.throws(() =>
    writePresets(
      'k',
      Array.from({ length: 13 }, (_, i) => ({ ...preset, name: String(i) })),
      store,
    ),
  )
  assert.throws(
    () =>
      writePresets('k', [preset], {
        setItem() {
          throw new Error('quota')
        },
      }),
    /quota/,
  )
})

function renderer(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = [],
    pictures = [],
    errors = [],
    cancelled = []
  let busy = false
  const queue = materialFrames({
    render(frame) {
      const pending = Promise.withResolvers()
      sent.push({ ...frame, ...pending })
      return pending.promise
    },
    cancel: async (id) => {
      cancelled.push(id)
    },
    display: (spec) => pictures.push(spec),
    fail: (message) => errors.push(message),
    busy: (value) => {
      busy = value
    },
  })
  return {
    queue,
    sent,
    pictures,
    errors,
    cancelled,
    busy: () => busy,
    tick: () => t.mock.timers.tick(25),
  }
}

test('连续拖动只保留最新参数，同一时间只渲染一帧，重载时更换会话', async (t) => {
  const { queue, sent, pictures, busy, tick } = renderer(t)
  queue.request({ yaw: 1 })
  queue.request({ yaw: 2 })
  tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].spec.yaw, 2)
  for (let yaw = 3; yaw <= 120; yaw++) queue.request({ yaw })
  tick()
  assert.equal(sent.length, 1)
  sent[0].resolve()
  await Promise.resolve()
  tick()
  assert.equal(sent.length, 2)
  assert.equal(sent[1].spec.yaw, 120)
  assert.notEqual(sent[0].id, sent[1].id)
  assert.equal(sent[0].session, sent[1].session)
  assert.equal(busy(), true)
  sent[1].resolve()
  await Promise.resolve()
  assert.deepEqual(pictures, [{ yaw: 2 }, { yaw: 120 }])
  assert.equal(busy(), false)
  queue.request({ yaw: 60 }, true)
  tick()
  assert.notEqual(sent[2].session, sent[1].session)
  queue.dispose()
})

test('切换材质、取消和卸载时丢弃迟到的画面，渲染失败后可以重试', async (t) => {
  const { queue, sent, pictures, errors, cancelled, tick } = renderer(t)
  queue.request({ materialIndex: 0 })
  tick()
  queue.request({ materialIndex: 1 })
  sent[0].resolve()
  await Promise.resolve()
  tick()
  assert.deepEqual(pictures, [])
  sent[1].reject('渲染失败')
  await Promise.resolve()
  assert.deepEqual(errors, ['渲染失败'])
  queue.request({ materialIndex: 1 }, true)
  tick()
  queue.stop()
  queue.request({ materialIndex: 2 })
  tick()
  assert.equal(sent.length, 3)
  sent[2].resolve()
  await Promise.resolve()
  tick()
  assert.equal(sent[3].spec.materialIndex, 2)
  queue.dispose()
  sent[3].resolve()
  await Promise.resolve()
  assert.deepEqual(pictures, [])
  assert.deepEqual(cancelled, [sent[2].id, sent[3].id])
})
