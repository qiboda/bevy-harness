import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  conflictBlocks,
  mergeRequest,
  messageError,
  resolutionLabel,
  reviewMerge,
} from '../src/loreMerge.ts'

const source = { branch: 'agent-combat', revision: 'source-tip' }
const target = { branch: 'main', revision: 'target-tip' }
const expected = { source, target, baseRevision: 'base' }
const file = {
  path: 'src/main.rs',
  action: 'modify',
  conflict: false,
  autoMerged: true,
  patch: '@@ -1 +1 @@\n-原文\n+修改',
}
const text = { ...file, path: '关卡/挑战.txt', conflict: true, autoMerged: false }
const binary = { ...text, path: 'assets/level.png', action: 'delete', patch: '' }
const preview = { ...expected, files: [text, file, binary], blocked: null }

test('每个冲突都要明确选择，自动合并与其他路径的选择不计入', () => {
  const choices = new Map([
    [file.path, 'mine'],
    ['other', 'theirs'],
    [binary.path, 'invalid'],
    [text.path, 'mine'],
  ])
  const review = reviewMerge(preview, choices)
  assert.equal(review.automatic, 1)
  assert.equal(review.kept, 1)
  assert.deepEqual(review.conflicts, [text, binary])
  assert.deepEqual(review.pending, [binary])
  assert.equal(mergeRequest(preview, choices, '合并'), undefined)
  choices.set(binary.path, 'theirs')
  assert.deepEqual(mergeRequest(preview, choices, ' 合并工作区 combat '), {
    expected,
    message: '合并工作区 combat',
    resolutions: [
      { path: text.path, choice: 'mine' },
      { path: binary.path, choice: 'theirs' },
    ],
  })
})

test('没有冲突时只传版本与说明，预览中的文件内容不进入合并请求', () => {
  const clean = { ...preview, files: [file] }
  assert.deepEqual(mergeRequest(clean, new Map(), '更新'), {
    expected,
    resolutions: [],
    message: '更新',
  })
})

test('没有变更或后端阻止时，即使选择完毕也不能合并', () => {
  const choices = new Map([[text.path, 'theirs']])
  const blocked = { ...preview, files: [text], blocked: '主项目有未保存改动' }
  assert.equal(reviewMerge(blocked, choices).blocked, blocked.blocked)
  assert.equal(mergeRequest(blocked, choices, '更新'), undefined)
  assert.equal(mergeRequest({ ...preview, files: [] }, choices, '更新'), undefined)
})

test('删除冲突明确标注哪一侧删除文件，避免把恢复显示成普通修改', () => {
  const removed = { ...text, action: 'add', mineDeleted: true }
  assert.equal(resolutionLabel(removed, 'mine'), '保留主项目（删除）')
  assert.equal(resolutionLabel(removed, 'theirs'), '采用来源（恢复）')
  assert.equal(resolutionLabel(binary, 'mine'), '保留主项目')
  assert.equal(resolutionLabel(binary, 'theirs'), '采用来源（删除）')
})

test('合并说明限制为 1 到 240 个字符，不能含控制字符', () => {
  const clean = { ...preview, files: [file] }
  assert.equal(messageError('🎮'.repeat(240)), '')
  for (const invalid of ['   ', '换\n行', '换\u2028行', '合并\t工作区', '试'.repeat(241)]) {
    assert.ok(messageError(invalid))
    assert.equal(mergeRequest(clean, new Map(), invalid), undefined)
  }
})

test('多处冲突区分主项目、共同祖先与来源，保留换行、空侧和上下文', () => {
  const region = [
    '<<<<<<< target@2',
    '主项目版本',
    '||||||| base@1',
    '初始版本',
    '=======',
    '来源版本',
    '>>>>>>> source@2',
  ].join('\r\n')
  const patch = '上下文\n' + region + '\r\n' + region.replace('主项目版本\r\n', '')
  const blocks = conflictBlocks(patch)
  assert.equal(blocks.map((b) => b.text).join(''), patch)
  assert.deepEqual(
    blocks.filter((b) => b.kind !== 'marker').map((b) => b.kind),
    ['context', 'mine', 'base', 'theirs', 'base', 'theirs'],
  )
  assert.deepEqual(
    blocks.slice(0, 8).flatMap((b) => (b.label ? [b.label] : [])),
    ['主项目', '共同祖先', '来源'],
  )
})

test('缺少冲突标记时保留原文，避免给不完整的片段错误上色', () => {
  const patch = '<<<<<<< target@2\n没有完整标记\n'
  assert.deepEqual(conflictBlocks(patch), [{ kind: 'context', text: patch }])
  assert.deepEqual(conflictBlocks(''), [])
})
