import assert from 'node:assert/strict'
import { test } from 'node:test'
import { documentDiff, inlineChanges, updateReviews } from '../src/documentDiff.ts'

test('并排对齐 Markdown 增删和替换，保留两侧原始行号和换行', () => {
  const before = '# 关卡\r\n\n旧规则\n删除这行\n\n结束'
  const after = '# 关卡\r\n\n新规则\n\n结束\n'
  const { rows, added, removed } = documentDiff(before, after, false)
  assert.equal(added, 2)
  assert.equal(removed, 3)
  assert.equal(rows[2].left.text, '旧规则\n')
  assert.equal(rows[2].right.text, '新规则\n')
  assert.equal(rows[3].right, undefined)
  assert.equal(rows[5].left.n, 6)
  assert.equal(rows[5].right.n, 5)
  for (const [side, text] of [
    ['left', before],
    ['right', after],
  ]) {
    assert.equal(rows.map((row) => row[side]?.text).join(''), text)
  }
  const parts = inlineChanges('消耗一格灯油。\r\n', '消耗两格灯油。\n')
  assert.equal(parts.find((part) => part.removed).value, '一')
  assert.equal(parts.find((part) => part.added).value, '两')
  assert.equal(documentDiff('正文\r\n', '正文\n', false).removed, 1)
})

test('折叠长段未改内容，展开后可以还原完整原文和建议', () => {
  const block = '保留\n'.repeat(12)
  const before = block + '甲\n' + block + '乙\n' + block
  const after = before.replace('甲', '一').replace('乙', '二')
  const { rows } = documentDiff(before, after, false)
  assert.deepEqual(
    rows.flatMap((row) => row.skipped ?? []),
    [9, 6, 9],
  )
  assert.deepEqual(
    rows.filter((row) => row.equal === false).map((row) => row.right.n),
    [13, 26],
  )
  const full = documentDiff(before, after, true)
  assert.equal(full.rows.map((row) => row.left.text).join(''), before)
  assert.equal(full.rows.map((row) => row.right.text).join(''), after)
})

test('新建、清空和超过对比上限的文件仍能查看全部内容', () => {
  const file = documentDiff(null, '新建\n\n', false)
  assert.equal(file.added, 2)
  assert.equal(file.rows[0].left, undefined)
  assert.equal(documentDiff(null, '', false).rows.length, 0)
  assert.equal(documentDiff('原文', '', false).rows[0].right, undefined)
  const large = documentDiff(null, '行\n'.repeat(30100), false)
  assert.ok(large.raw)
  assert.equal(large.added, 30100)
  assert.equal(inlineChanges('长'.repeat(3000), '短'), undefined)
})

test('按工作区跟踪同一篇文档的后续修订，关闭后不因轮询反复弹出', () => {
  const a = { id: 'a', path: 'docs/index.md', lane: null }
  const b = { ...a, id: 'b', lane: '副本' }
  const c = { ...a, id: 'c' }
  const first = updateReviews({ items: [] }, [a, b])
  assert.equal(first.active, 'a')
  assert.equal(updateReviews(first, [b, c]).active, 'c')
  assert.equal(updateReviews(first, [b]).active, 'b')
  assert.equal(updateReviews({ items: [a, b] }, [a, b]).active, undefined)
  assert.equal(updateReviews({ items: [a, b] }, [c, b]).active, undefined)
  assert.equal(updateReviews({ items: [b] }, [b, c]).active, 'c')
  assert.equal(updateReviews(first, []).active, undefined)
})
