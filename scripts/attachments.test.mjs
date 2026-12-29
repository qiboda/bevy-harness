import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendQuotes,
  assetQuote,
  materialQuote,
  readAttachments,
  turnAttachments,
} from '../src/attachments.ts'
import { initialMaterial } from '../src/material.ts'
import { attachments } from './agent-attachments.mjs'
import { promptBlocks } from '../agent/attachments.mjs'

const text = new File([attachments[0].data], '示例.rs')
const image = new File([Buffer.from(attachments[1].data, 'base64')], 'icon.png')

const asset = { path: 'models/头盔.glb', mime: 'model/gltf-binary', bytes: 1024, limit: 4096 }
const catalog = { directory: 'game/assets' }
const model = { index: 0, name: 'MetalPartsMat', baseColor: '#ee9933', metallic: 1, roughness: 0.4 }

test('资产引用保留工作区与 Bevy 两种路径，跨包同名资产分开，发送时剥离界面数据', () => {
  const one = assetQuote(asset, catalog, '引用位置 · game/src/main.rs:10')
  const other = assetQuote(asset, { directory: 'assets' })
  const draft = appendQuotes([], [one, one, other])
  assert.equal(draft.length, 2)
  assert.equal(draft[0].assetLabel, '资产引用')
  const [file, second] = turnAttachments(draft)
  assert.deepEqual(Object.keys(file).sort(), ['data', 'info'])
  assert.equal(file.info.bytes, Buffer.byteLength(file.data))
  assert.match(file.data, /项目资产 · "头盔.glb"/)
  assert.match(file.data, /工作区相对路径 · "game\/assets\/models\/头盔.glb"/)
  assert.match(file.data, /Bevy 加载路径 · "models\/头盔.glb"/)
  assert.match(file.data, /模型 · model\/gltf-binary · 1024 B/)
  assert.match(file.data, /引用位置 · game\/src\/main.rs:10/)
  assert.doesNotMatch(second.data, /game\//)
  for (const path of ['../a.glb', '/x.glb', 'a//b.glb', 'C:/x.glb', '.folder/x.glb', 'a\\b.glb'])
    assert.throws(() => appendQuotes([], [assetQuote({ ...asset, path }, catalog)]), /路径/)
  assert.throws(() => appendQuotes([], [assetQuote(asset, { directory: '../assets' })]), /路径/)
})

test('材质参数和同一帧 PNG 进入可看图的草稿，文本模型、过期画面和错误只附文本', async () => {
  const spec = initialMaterial(asset, [], model)
  const snapshot = { spec, bytes: await image.arrayBuffer() }
  const quote = materialQuote(asset, catalog, spec, model, snapshot)
  const draft = appendQuotes([], [quote, quote], true)
  assert.equal(draft.length, 2)
  const [text, picture] = turnAttachments(draft)
  assert.match(text.data, /MetalPartsMat.*materialIndex 0/)
  assert.match(text.data, /"baseColor": "#ee9933"/)
  assert.match(text.data, /"shape": "model"/)
  assert.equal(picture.info.mimeType, 'image/png')
  assert.equal(picture.info.bytes, image.size)
  assert.equal(picture.data, attachments[1].data)
  assert.deepEqual(
    promptBlocks('检查材质', [text, picture]).map((block) => block.type),
    ['text', 'text', 'text', 'image'],
  )
  const pro = appendQuotes([], [quote], false)
  assert.equal(pro.length, 1)
  assert.match(pro[0].data, /不支持图片/)
  const changed = materialQuote(asset, catalog, { ...spec, yaw: 90 }, model, snapshot)
  const withoutImage = appendQuotes([], [changed], true)
  assert.equal(withoutImage.length, 1)
  assert.match(withoutImage[0].data, /"yaw": 90/)
  assert.match(withoutImage[0].data, /没有匹配的预览图/)
  const mismatch = materialQuote(asset, catalog, spec, { ...model, index: 1 }, snapshot)
  assert.throws(() => appendQuotes([], [mismatch], true), /不匹配/)
})

test('着色器错误仅保留当前诊断，忽略本机路径和旧帧', async () => {
  const shader = { ...asset, path: 'shaders/test.wgsl', mime: 'text/plain' }
  const spec = initialMaterial(shader, [])
  const quote = materialQuote(
    shader,
    catalog,
    spec,
    undefined,
    { spec, bytes: await image.arrayBuffer() },
    'unexpected token in fragment\nD:/temp/staging/shader.wgsl\n/tmp/staging/test.rs',
  )
  const draft = appendQuotes([], [quote], true)
  assert.equal(draft.length, 1)
  assert.match(draft[0].data, /着色器预览错误\nunexpected token in fragment/)
  assert.doesNotMatch(draft[0].data, /staging/)
})

test('引用材质共享附件上限，超限或损坏的预览图不会留下半组附件', async () => {
  const spec = initialMaterial(asset, [], model)
  const quote = materialQuote(asset, catalog, spec, model, { spec, bytes: await image.arrayBuffer() })
  const existing = Array(7).fill(attachments[0])
  assert.throws(() => appendQuotes(existing, [quote], true), /8 个/)
  assert.equal(existing.length, 7)
  assert.equal(appendQuotes(existing, [quote], false).length, 8)
  const invalid = materialQuote(asset, catalog, spec, model, { spec, bytes: await text.arrayBuffer() })
  assert.throws(() => appendQuotes([], [invalid], true), /预览图格式/)
  assert.throws(() => appendQuotes([], [assetQuote(asset, catalog, '中'.repeat(90_000))]), /256 KiB/)
})

test('引用快照保留 UTF-16 行列、名称、原始选区和相对路径，发送时只包含附件字段', () => {
  const quote = {
    kind: 'symbol',
    name: 'fly',
    path: 'src/角色.rs',
    line: 3,
    column: 5,
    endLine: 6,
    endColumn: 1,
    text: 'fn fly() {\n    // 🚀\n}\n',
  }
  const draft = appendQuotes(
    [],
    [quote, quote, { kind: 'file', path: 'src/main.rs', text: 'fn main() {}' }],
  )
  assert.equal(draft.length, 2)
  assert.match(draft[0].info.name, /角色.rs · L3–5 · fly/)
  assert.equal(draft[0].info.bytes, Buffer.byteLength(draft[0].data))
  const [file, other] = turnAttachments(draft)
  assert.deepEqual(Object.keys(file).sort(), ['data', 'info'])
  assert.ok(other.data.includes('完整文件'))
  const blocks = promptBlocks('解释速度', [file, other])
  assert.equal(blocks[0].text, '解释速度')
  assert.match(blocks[1].text, /src\/角色\.rs.*3:5–6:1/)
  assert.ok(blocks[1].text.endsWith(quote.text))
})

test('引用依赖隐藏内部标识，Lore 保留增删，拒绝越界路径和空白选区', () => {
  const dep = { kind: 'file', path: ':dep/01af/bevy_app/src/app.rs', text: 'pub struct App;' }
  const diff = { kind: 'diff', path: 'src/main.rs', text: '@@\n-before\n+after\n' }
  const batch = turnAttachments(appendQuotes([], [dep, diff]))
  assert.doesNotMatch(JSON.stringify(batch), /:dep|01af/)
  assert.match(batch[0].data, /依赖源码（只读）.*bevy_app\/src\/app.rs/)
  assert.match(batch[1].data, /Lore 差异/)
  assert.ok(batch[1].data.endsWith(diff.text))
  for (const path of ['../x.rs', '/x.rs', 'D:\\a.rs', 'src/../x.rs']) {
    assert.throws(() => appendQuotes([], [{ ...dep, path }]), /路径/)
  }
  assert.throws(() => appendQuotes([], [{ ...dep, text: '  \n' }]), /非空/)
})

test('引用和普通附件共用数量及字节上限，超限时保留全部原始草稿', async () => {
  const draft = await readAttachments([text, image])
  const good = { kind: 'file', path: 'src/main.rs', text: 'fn main() {}' }
  assert.throws(() => appendQuotes(draft, [good, { ...good, text: '中'.repeat(90000) }]), /256 KiB/)
  assert.throws(
    () =>
      appendQuotes(
        draft,
        Array.from({ length: 7 }, (_, i) => ({ ...good, path: i + '.rs' })),
      ),
    /8 个/,
  )
  assert.deepEqual(draft, attachments)
  const snapshot = appendQuotes(draft, [good])
  await assert.rejects(readAttachments(Array(6).fill(image), snapshot), /8 个/)
  await assert.rejects(
    readAttachments([new File(['x'.repeat(256 * 1024 - draft[0].info.bytes)], 'x.txt')], snapshot),
    /256 KiB/,
  )
})

test('多选源码和图片，保留 UTF-8、图片字节及顺序，不依赖浏览器声明的类型', async () => {
  const mixed = await readAttachments([text, image])
  assert.deepEqual(mixed, attachments)
  assert.deepEqual(await readAttachments([image], [mixed[0]]), mixed)
  const blocks = promptBlocks('检查场景', mixed)
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['text', 'text', 'text', 'image'],
  )
  assert.equal(blocks[0].text, '检查场景')
  assert.ok(blocks[1].text.endsWith(attachments[0].data))
  assert.equal(blocks[3].data, attachments[1].data)
  assert.equal(blocks[3].mimeType, 'image/png')
  assert.deepEqual(promptBlocks('继续'), [{ type: 'text', text: '继续' }])
})

test('按实际内容识别粘贴的截图与常见图片格式', async () => {
  for (const [header, mimeType] of [
    ['\xff\xd8\xff', 'image/jpeg'],
    ['GIF89a', 'image/gif'],
    ['RIFF....WEBP', 'image/webp'],
  ]) {
    const file = new File([Buffer.from(header, 'latin1')], 'image', { type: 'text/plain' })
    const [item] = await readAttachments([file])
    assert.equal(item.info.mimeType, mimeType)
    assert.equal(item.data, Buffer.from(header, 'latin1').toString('base64'))
  }
})

test('拒绝空文件、路径、损坏的文本、二进制和超限附件，保留已有草稿', async () => {
  const draft = await readAttachments([text])
  for (const file of [
    new File([], 'empty'),
    new File(['x'], '../outside'),
    new File(['x'], 'fake.png'),
    new File([Uint8Array.of(255, 1)], 'invalid.txt'),
    new File(['%PDF-1.7'], 'notes.pdf'),
    new File(['a\0b'], 'binary'),
    new File(['a'.repeat(256 * 1024)], 'huge.log'),
    new File([new Uint8Array(5 * 1024 ** 2 + 1)], 'big.png'),
  ])
    await assert.rejects(readAttachments([image, file], draft))
  await assert.rejects(readAttachments(Array(8).fill(image), draft), /8 个/)
  const large = new File([new Uint8Array(5 * 1024 ** 2)], 'screen.png')
  await assert.rejects(readAttachments([large, large], draft), /10 MiB/)
  assert.deepEqual(draft, [attachments[0]])
})
