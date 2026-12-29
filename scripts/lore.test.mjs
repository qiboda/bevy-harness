import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loreDiff } from '../src/lore.ts'

test('多文件差异跳过路径和区块标题，保留正文中的连续加减号', () => {
  const text = [
    'diff src/a.rs',
    '--- src/a.rs',
    '+++ src/a.rs',
    '@@ -1,2 +1,2 @@',
    ' fn run() {}',
    '--- 旧值',
    '+++ 新值',
    'diff docs/游戏 说明.md',
    '--- docs/游戏 说明.md',
    '+++ docs/游戏 说明.md',
    '@@ -1 +1,2 @@',
    ' 第一章',
    '+第二章',
  ].join('\r\n')
  const { blocks, added, removed } = loreDiff(text)
  assert.equal(added, 2)
  assert.equal(removed, 1)
  assert.equal(blocks.map((block) => block.text).join(''), text)
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ['meta', 'context', 'remove', 'add', 'meta', 'context', 'add'],
  )
})

test('空差异没有增删，首次检查点的连续新增路径合并显示', () => {
  assert.deepEqual(loreDiff(''), { blocks: [], added: 0, removed: 0 })
  const text = '+ Cargo.toml\n+ src/main.rs\n'
  assert.deepEqual(loreDiff(text), { blocks: [{ kind: 'add', text }], added: 2, removed: 0 })
})
