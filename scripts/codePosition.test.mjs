import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorSelection, EditorState } from '@codemirror/state'
import { rust } from '@codemirror/lang-rust'
import { codeExcerpt, codeSelection, rustPosition, rustSymbol } from '../src/codePosition.ts'

const editor = (doc) => EditorState.create({ doc, extensions: [rust()] })

test('多选引用保留反向选择、缩进、空行和尾换行，忽略空光标', () => {
  const state = EditorState.create({
    doc: '🚀玩家\r\n  二\r\n\r\n三\r\n最后',
    extensions: [EditorState.allowMultipleSelections.of(true)],
  })
  assert.deepEqual(codeSelection(state), [])
  const selection = EditorSelection.create([
    EditorSelection.range(4, 2),
    EditorSelection.range(state.doc.line(2).from, state.doc.line(5).from),
    EditorSelection.cursor(state.doc.length),
  ])
  const ranges = codeSelection(state.update({ selection }).state)
  assert.deepEqual(ranges, [
    { text: '玩家', line: 1, column: 3, endLine: 1, endColumn: 5 },
    { text: '  二\n\n三\n', line: 2, column: 1, endLine: 5, endColumn: 1 },
  ])
  for (const { text, ...range } of ranges) assert.equal(codeExcerpt(state, range)?.text, text)
})

test('语义范围按 UTF-16 精确提取，拒绝拆分字符、越界、空范围与倒置范围', () => {
  const state = editor('🚀玩家\nabc')
  const range = { line: 1, column: 3, endLine: 2, endColumn: 4 }
  assert.equal(codeExcerpt(state, range).text, '玩家\nabc')
  for (const invalid of [
    { line: 0 },
    { line: 1.5 },
    { column: 0 },
    { column: 2 },
    { endLine: 3 },
    { endColumn: 5 },
    { endLine: 1, endColumn: 3 },
    { endLine: 1, endColumn: 1 },
  ])
    assert.equal(codeExcerpt(state, { ...range, ...invalid }), undefined)
})

test('离线引用展开 Rust 多个属性与完整结构体，选择最内层方法或嵌套函数', () => {
  const item = '#[derive(Component)]\n#[cfg(test)]\npub struct Player { speed: f32 }'
  const inner = 'fn boost() -> f32 { 3.0 }'
  const method = '#[inline]\n    fn step(&self) {\n        ' + inner + '\n        boost();\n    }'
  const doc = '// 场景\n' + item + '\nimpl Player {\n    ' + method + '\n}'
  const state = editor(doc)
  for (const text of ['derive', 'cfg', 'struct', 'speed']) {
    const result = rustSymbol(state, doc.indexOf(text))
    assert.equal(result?.text, item)
    assert.equal(result?.name, 'Player')
    assert.equal(result?.line, 2)
  }
  assert.equal(rustSymbol(state, doc.indexOf('3.0')).text, inner)
  const result = rustSymbol(state, doc.lastIndexOf('boost'))
  assert.equal(result.text, method)
  assert.equal(result.name, 'step')
  assert.equal(codeExcerpt(state, result).text, method)
  assert.equal(rustSymbol(state, null), undefined)
  assert.equal(rustSymbol(state, 1), undefined)
})

test('离线引用区分相邻声明、trait 方法与枚举，跳过未闭合函数', () => {
  const doc = 'trait Turn { fn turn(&self); }enum Mode { A, B }\nfn broken() {'
  const state = editor(doc)
  assert.equal(rustSymbol(state, 0).name, 'Turn')
  assert.equal(rustSymbol(state, doc.indexOf('&self')).text, 'fn turn(&self);')
  assert.equal(rustSymbol(state, doc.indexOf('enum')).name, 'Mode')
  assert.equal(rustSymbol(state, doc.indexOf('\n')).text, 'enum Mode { A, B }')
  assert.equal(rustSymbol(state, doc.indexOf('broken')), undefined)
})

test('Rust 跳转按当前行的 UTF-16 列区分同名标识符，行尾光标向前修正', () => {
  const line = '    /* 🚀 */ let 玩家 = 玩家'
  const state = editor('fn main() {\r\n' + line)
  const start = state.doc.line(2).from
  assert.deepEqual(rustPosition(state, start + line.indexOf('玩家')), {
    symbol: '玩家',
    line: 2,
    column: line.indexOf('玩家') + 1,
  })
  assert.deepEqual(rustPosition(state, state.doc.length), {
    symbol: '玩家',
    line: 2,
    column: line.length,
  })
  const astral = editor('let x𐐀 = 1;')
  assert.deepEqual(rustPosition(astral, 7), { symbol: 'x𐐀', line: 1, column: 6 })
})

test('保留 Rust 模块、宏、self、字段、方法和原始标识符的定位', () => {
  const code = 'fn run() { crate::world::init(); step!(self.speed); self.update(); let r#type = 1; }'
  const state = editor(code)
  for (const name of ['crate', 'world', 'init', 'step', 'self', 'speed', 'update', 'type']) {
    const index = code.indexOf(name)
    assert.deepEqual(rustPosition(state, index + 1), { symbol: name, line: 1, column: index + 2 })
    assert.equal(rustPosition(state, index + name.length).column, index + name.length)
  }
  assert.deepEqual(rustPosition(state, code.indexOf('r#')), {
    symbol: 'type',
    line: 1,
    column: code.indexOf('type') + 1,
  })
})

test('不跳转到注释、字符串、字符或非标识符的位置', () => {
  const code = '/* foo */ let c = \'Z\'; let raw = r#"bar"#; println!("hello\\n"); let n = 20; // abc'
  const state = editor(code)
  for (const word of ['foo', 'Z', 'bar', 'hello', 'n"', '20', 'abc', '=']) {
    assert.equal(rustPosition(state, code.indexOf(word)).symbol, '', word)
  }
  assert.equal(rustPosition(state, null).symbol, '')
})
