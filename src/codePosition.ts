import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'

export type CodePosition = { symbol: string; line: number; column: number }
export type CodeRange = { line: number; column: number; endLine: number; endColumn: number }
export type CodeExcerpt = CodeRange & { text: string; name?: string }

// Preserve the exact selection, including indentation and a possible final newline.
function excerpt(state: EditorState, from: number, to: number): CodeExcerpt {
  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  return {
    line: first.number,
    column: from - first.from + 1,
    endLine: last.number,
    endColumn: to - last.from + 1,
    text: state.sliceDoc(from, to),
  }
}

export function codeSelection(state: EditorState): CodeExcerpt[] {
  return state.selection.ranges
    .filter((range) => !range.empty)
    .map(({ from, to }) => excerpt(state, from, to))
}

// Unlike a navigation cursor, a quoted range must never be clamped to fit a stale preview.
export function codeExcerpt(state: EditorState, range: CodeRange): CodeExcerpt | undefined {
  const offset = (line: number, column: number) => {
    if (!Number.isInteger(line) || line < 1 || line > state.doc.lines) return
    const row = state.doc.line(line)
    if (!Number.isInteger(column) || column < 1 || column > row.length + 1) return
    if (/[\uDC00-\uDFFF]/.test(row.text.charAt(column - 1))) return
    return row.from + column - 1
  }
  const from = offset(range.line, range.column)
  const to = offset(range.endLine, range.endColumn)
  if (from === undefined || to === undefined || to <= from) return
  return { ...range, text: state.sliceDoc(from, to) }
}

const rustNames = new Map([
  ['FunctionItem', 'BoundIdentifier'],
  ['ConstItem', 'BoundIdentifier'],
  ['StaticItem', 'BoundIdentifier'],
  ['StructItem', 'TypeIdentifier'],
  ['EnumItem', 'TypeIdentifier'],
  ['TraitItem', 'TypeIdentifier'],
  ['UnionItem', 'TypeIdentifier'],
  ['TypeItem', 'TypeIdentifier'],
  ['MacroDefinition', 'Identifier'],
])

// Offline fallback for rust-analyzer. Lezer wraps an annotated item and its attributes in AttributeItem.
export function rustSymbol(state: EditorState, pos: number | null): CodeExcerpt | undefined {
  if (pos === null) return
  const tree = ensureSyntaxTree(state, state.doc.length, 40) ?? syntaxTree(state)
  let node = tree.resolveInner(pos, 1)
  if (node.from !== pos && pos > 0) node = tree.resolveInner(pos, -1)
  while (node.parent) {
    const item = node.name === 'AttributeItem' ? node.lastChild : node
    const identifier = item && rustNames.get(item.name)
    if (item && identifier) {
      const id = item.getChild(identifier)
      if (!id || id.to <= id.from) return
      // An unfinished parse may have inserted a missing closing brace.
      let end = item
      while (end.lastChild) end = end.lastChild
      if (end.type.isError) return
      const from = node.parent.name === 'AttributeItem' ? node.parent.from : node.from
      return { ...excerpt(state, from, item.to), name: state.sliceDoc(id.from, id.to) }
    }
    node = node.parent
  }
}

// CodeMirror offsets and LSP columns both count UTF-16 code units. Our IPC uses one-based positions.
export function rustPosition(state: EditorState, pos: number | null): CodePosition {
  const head = pos ?? state.selection.main.head
  const line = state.doc.lineAt(head)
  const empty = { symbol: '', line: line.number, column: head - line.from + 1 }
  if (pos === null) return empty

  let word = state.wordAt(pos)
  if (!word) return empty
  const tree = ensureSyntaxTree(state, word.to, 20) ?? syntaxTree(state)
  const node = tree.resolveInner(word.from, 1)
  if (/Comment|String|^Char$|^Escape$/.test(node.name)) return empty

  // In a raw identifier the prefix and the name are separate CodeMirror words.
  if (state.sliceDoc(word.from, word.to + 1) === 'r#') {
    word = state.wordAt(word.to + 1)
    if (!word) return empty
  }
  const symbol = state.sliceDoc(word.from, word.to)
  if (!/^[_\p{XID_Start}]\p{XID_Continue}*$/u.test(symbol)) return empty

  // A selection can end just after a name, on a punctuation token. Keep the request inside the name.
  let index = Math.max(0, Math.min(pos - word.from, symbol.length - 1))
  if (/[\uDC00-\uDFFF]/.test(symbol[index])) index--
  return { symbol, line: line.number, column: word.from - line.from + index + 1 }
}
