import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendQuotes, readAttachments, turnAttachments } from '../src/attachments.ts'
import { attachments } from './agent-attachments.mjs'
import { promptBlocks } from '../agent/attachments.mjs'

const text = new File([attachments[0].data], '示例.rs')
const image = new File([Buffer.from(attachments[1].data, 'base64')], 'icon.png')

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
