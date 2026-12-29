import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Square } from 'lucide-react'
import { action, copy, menuGroups, menuIndex, menuOffset } from '../src/menu.ts'

test('菜单隐藏不可用项和空分组，优先复制所选文本', () => {
  const groups = [
    [false, undefined, null],
    [copy('复制内容', ''), copy('复制路径', 'src/main.rs')],
  ]
  const result = menuGroups(groups, 'fn main')
  assert.deepEqual(
    result.map((g) => g.map((item) => item.label)),
    [['复制所选文本'], ['复制路径']],
  )
  assert.equal(result[0][0].text, 'fn main')
  assert.equal(result[1][0].text, 'src/main.rs')
  assert.equal(menuGroups(groups).length, 1)
  assert.deepEqual(menuGroups([[], [false]]), [])
})

test('打开菜单不执行操作，选择后只对右击的实例执行一次', () => {
  const stopped = []
  const items = ['first', 'second'].map((id) => action(Square, '停止此实例', () => stopped.push(id)))
  const menu = menuGroups([[items[1]]])
  assert.deepEqual(stopped, [])
  menu[0][0].run()
  assert.deepEqual(stopped, ['second'])
})

test('菜单贴近鼠标并在右下边缘反向展开', () => {
  assert.equal(menuOffset(80, 226, 940), 80)
  assert.equal(menuOffset(935, 226, 940), 708)
  assert.equal(menuOffset(635, 256, 640), 378)
  for (const bound of [640, 880, 940, 1360]) {
    for (const size of [64, 226, 380, bound - 12]) {
      for (const p of [0, 1, bound / 2, bound - 1, bound]) {
        const start = menuOffset(p, size, bound)
        assert.ok(start >= 6 && start + size <= bound - 6)
      }
    }
  }
})

test('键盘上下循环，Home 和 End 定位，确认交给按钮本身', () => {
  assert.equal(menuIndex('ArrowUp', 0, 4), 3)
  assert.equal(menuIndex('ArrowDown', 3, 4), 0)
  assert.equal(menuIndex('Home', 2, 4), 0)
  assert.equal(menuIndex('End', 1, 4), 3)
  assert.equal(menuIndex('ArrowUp', 0, 1), 0)
  assert.equal(menuIndex('Enter', 2, 4), undefined)
})
