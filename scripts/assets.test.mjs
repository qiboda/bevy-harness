import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterAssets, fileSize, kindOf, modelFiles } from '../src/assets.ts'

const image = { path: 'textures/山 A.PNG', mime: 'image/png', bytes: 128 }
const buffer = { path: 'models/cube.bin', mime: 'application/octet-stream', bytes: 1024 }
const files = [image, buffer, { ...image, path: 'textures2/山 A.png' }]

test('搜索兼容 Windows 路径，类型和目录筛选可以叠加', () => {
  assert.deepEqual(filterAssets(files, ' TEXTURES\\山 ', 'image', ''), [image])
  assert.deepEqual(filterAssets(files, '山', '', 'textures/'), [image])
  assert.deepEqual(filterAssets(files, '', 'image', 'models/'), [])
  assert.equal(kindOf(buffer), 'other')
  assert.equal(fileSize(1536), '1.5 KiB')
  assert.equal(fileSize(1024 ** 2), '1 MiB')
})

const encode = (obj) => new TextEncoder().encode(JSON.stringify(obj)).buffer
const resolve = (doc) => modelFiles(encode(doc), 'models/cube.gltf', files)
test('glTF 和 GLB 的依赖在资产目录内解析，跳过内嵌数据', () => {
  const uri = '../textures/%E5%B1%B1%20A.PNG'
  const document = {
    buffers: [{ uri: 'cube.bin' }, { uri: 'data:application/octet-stream;base64,AQ==' }],
    images: [{ uri }, { bufferView: 2 }, { uri }],
  }
  const expected = new Map([
    ['cube.bin', buffer],
    [uri, image],
  ])
  assert.deepEqual(resolve(document), expected)
  const json = encode(document)
  const glb = new ArrayBuffer(20 + json.byteLength)
  new Uint32Array(glb, 0, 5).set([0x46546c67, 2, glb.byteLength, json.byteLength, 0x4e4f534a])
  new Uint8Array(glb, 20).set(new Uint8Array(json))
  assert.deepEqual(modelFiles(glb, 'models/cube.glb', files), expected)
})

test('拒绝网络地址、盘符、目录外引用、未知或超限的模型依赖', () => {
  for (const uri of [
    'https://example.invalid/file',
    '//host/a',
    'C:/test.bin',
    'blob:x',
    '\\\\server\\test',
    '%2e%2e/../models/cube.bin',
  ])
    assert.throws(() => resolve({ buffers: [{ uri }] }), /外部地址|超出/)
  assert.throws(() => resolve({ images: [{ uri: 'missing.png' }] }), /找不到/)
  const data = encode({ buffers: [{ uri: 'cube.bin' }] })
  assert.throws(
    () => modelFiles(data, 'models/cube.gltf', [{ ...buffer, mime: 'text/plain' }]),
    /不支持/,
  )
  assert.throws(
    () => modelFiles(data, 'models/cube.gltf', [{ ...buffer, bytes: 64 * 1024 ** 2 }]),
    /64 MiB/,
  )
})
