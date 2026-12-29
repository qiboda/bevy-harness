import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ancestors,
  diagnosticLink,
  fileQuery,
  fileTree,
  previewPath,
  sourceHistory,
  visit,
} from '../src/sourceNavigation.ts'

test('依赖路径只展示包名与文件路径，保留项目相对路径', () => {
  assert.equal(previewPath(':dep/27/bevy_app/src/app.rs'), 'bevy_app/src/app.rs')
  assert.equal(previewPath('src/main.rs'), 'src/main.rs')
})

test('目录路径按项目区分同名文件，一级目录与多级目录可独立折叠', () => {
  const files = ['Cargo.toml', 'crates/a/src/lib.rs', 'crates/b/src/lib.rs', 'src/main.rs']
  const tree = fileTree(files)
  assert.deepEqual([...tree.get('').folders], ['crates', 'src'])
  assert.deepEqual(tree.get('').files, ['Cargo.toml'])
  assert.deepEqual(tree.get('crates/b/src').files, ['crates/b/src/lib.rs'])
  assert.deepEqual(ancestors(files[1]), ['crates', 'crates/a', 'crates/a/src'])
  assert.deepEqual(ancestors('Cargo.lock'), [])
})

test('快速打开按文件名优先、兼容 Windows 分隔符与路径行列号', () => {
  const files = ['main/math.rs', 'src/old_main.rs', 'src/main.rs', 'src/main_test.rs']
  assert.deepEqual(fileQuery(' MAIN ', files).paths, [files[2], files[3], files[1], files[0]])
  assert.deepEqual(fileQuery('.\\SRC\\main.rs:24:8', files), {
    paths: ['src/main.rs'],
    position: { line: 24, column: 8 },
  })
  assert.deepEqual(fileQuery('src/main.rs:30', files).position, { line: 30, column: 1 })
  assert.deepEqual(fileQuery('missing', files).paths, [])
})

test('历史记录在同文件和跨文件跳转时保存离开位置，新路径清空前进记录', () => {
  let history = sourceHistory('src\\main.rs')
  const first = { path: 'src/main.rs', line: 5, column: 12 }
  assert.equal(visit(history, 'back'), history)
  assert.equal(visit(history, { path: first.path }), history)
  history = visit(history, { path: first.path, line: 2, column: 4 }, first)
  history = visit(history, { path: 'src/player.rs' })
  history = visit(history, 'back', { line: 32, column: 2 })
  assert.deepEqual(history.current, { path: first.path, line: 2, column: 4 })
  assert.deepEqual(visit(history, 'forward').current, { path: 'src/player.rs', line: 32, column: 2 })
  history = visit(history, 'back')
  assert.deepEqual(history.current, first)
  history = visit(history, { path: 'Cargo.toml' })
  assert.equal(history.forward.length, 0)
  for (let line = 2; line < 100; line++) history = visit(history, { path: 'Cargo.toml', line })
  assert.equal(history.back.length, 80)
})

test('仅链接 Rust 诊断中的项目相对位置，跳过绝对路径、越界和普通日志', () => {
  assert.deepEqual(diagnosticLink('  --> src\\角色 1.rs:15:9'), {
    prefix: '  --> ',
    location: { path: 'src/角色 1.rs', line: 15, column: 9 },
  })
  assert.equal(diagnosticLink(' ::: ./src/game.rs:1:1').location.path, 'src/game.rs')
  for (const line of [
    '--> ../outside.rs:2:4',
    '--> C:\\src\\main.rs:2:4',
    '--> /root/src.rs:1:1',
    '--> .lore/config.rs:1:1',
    'see src/main.rs:1:1',
    '--> src/main.rs:0:2',
  ])
    assert.equal(diagnosticLink(line), undefined)
})
