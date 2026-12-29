import { useLayoutEffect, useRef } from 'react'
import { EditorState, StateEffect } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { standardKeymap } from '@codemirror/commands'
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  syntaxHighlighting,
} from '@codemirror/language'
import { rust } from '@codemirror/lang-rust'
import { tags as t } from '@lezer/highlight'
import {
  closeSearchPanel,
  gotoLine,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from '@codemirror/search'
import './code-view.css'
import {
  codeExcerpt,
  codeSelection,
  rustPosition,
  rustSymbol,
  type CodeExcerpt,
  type CodePosition,
  type CodeRange,
} from './codePosition'

export type { CodeExcerpt, CodePosition, CodeRange }
export type NavigationAction =
  'definition' | 'typeDefinition' | 'implementation' | 'references' | 'declaration'

export type CodeApi = {
  focus: () => void
  jump: (line: number, column?: number) => void
  position: () => { line: number; column: number }
  lineAt: (x: number, y: number) => { line: number; text: string } | null
  find: () => void
  goToLine: () => void
  targetAt: (x?: number, y?: number) => CodePosition
  quote: () => void
  selection: () => CodeExcerpt[]
  symbolAt: (x?: number, y?: number) => CodeExcerpt | undefined
  excerpt: (range: CodeRange) => CodeExcerpt | undefined
  definition: (action?: NavigationAction, x?: number, y?: number) => void
}

const codeColors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.comment, color: '#8ea99f', fontStyle: 'italic' },
    { tag: [t.keyword, t.meta], color: '#ccabfc' },
    { tag: [t.typeName, t.namespace, t.className, t.tagName], color: '#f0c38b' },
    { tag: t.propertyName, color: '#65dcbb' },
    {
      tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName, t.standard(t.name)],
      color: '#83c5ff',
    },
    { tag: [t.string, t.regexp], color: '#9bd6a1' },
    { tag: [t.number, t.bool, t.atom, t.escape], color: '#f6a398' },
    { tag: t.heading, color: '#83c5ff', fontWeight: 'bold' },
    { tag: t.link, color: '#65dcbb', textDecoration: 'underline' },
    { tag: t.strong, fontWeight: 'bold' },
    { tag: t.emphasis, fontStyle: 'italic' },
  ]),
)
const rustNames = syntaxHighlighting(HighlightStyle.define([{ tag: t.name, class: 'codeName' }]))

const labels = EditorState.phrases.of({
  Find: '查找',
  next: '下一个',
  previous: '上一个',
  all: '全选',
  'match case': '区分大小写',
  regexp: '正则',
  'by word': '全词',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '所在行',
  'Go to line': '跳转到行',
  go: '跳转',
  'Fold line': '折叠',
  'Unfold line': '展开',
  'folded code': '已折叠的代码',
  unfold: '展开',
  'Folded lines': '已折叠行',
  'Unfolded lines': '已展开行',
  to: '至',
})

function goToLine(view: EditorView) {
  closeSearchPanel(view)
  return gotoLine(view)
}

function offsetAt(view: EditorView, x?: number, y?: number) {
  if (x === undefined || y === undefined) return view.state.selection.main.head
  const bounds = view.contentDOM.getBoundingClientRect()
  if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return null
  return view.posAtCoords({ x, y })
}

export function CodeView({
  path,
  text,
  onDefinition,
  onQuote,
  onReady,
}: {
  path: string
  text: string
  onDefinition: (target: CodePosition, action: NavigationAction) => void
  onQuote: () => void
  onReady: (api: CodeApi | null) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  // Parent renders (e.g. task status changes) must preserve selection, folds and scroll.
  const callbacks = useRef({ onDefinition, onQuote, onReady })
  useLayoutEffect(() => {
    callbacks.current = { onDefinition, onQuote, onReady }
  })

  useLayoutEffect(() => {
    const isRust = /\.rs$/i.test(path)
    const hint = (event: MouseEvent | KeyboardEvent) => {
      host.current?.classList.toggle('showCodeLinks', isRust && (event.ctrlKey || event.metaKey))
    }
    const definition = (
      view: EditorView,
      action: NavigationAction = 'definition',
      x?: number,
      y?: number,
    ) => {
      if (!isRust) return false
      const pos = offsetAt(view, x, y)
      const target = rustPosition(view.state, pos)
      if (pos !== null && x !== undefined) {
        view.focus()
        view.dispatch({ selection: { anchor: pos } })
      }
      callbacks.current.onDefinition(target, action)
      return true
    }
    const view = new EditorView({
      parent: host.current!,
      doc: text,
      extensions: [
        EditorState.readOnly.of(true),
        EditorState.allowMultipleSelections.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': '文件预览 · ' + path }),
        EditorView.theme({}, { dark: true }),
        labels,
        lineNumbers(),
        foldGutter(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSpecialChars(),
        drawSelection(),
        bracketMatching(),
        isRust ? [rust(), rustNames] : [],
        codeColors,
        search({ top: true }),
        highlightSelectionMatches(),
        keymap.of([
          { key: 'F12', run: definition, preventDefault: true },
          { key: 'Shift-F12', run: (view) => definition(view, 'references'), preventDefault: true },
          { key: 'Mod-F12', run: (view) => definition(view, 'implementation'), preventDefault: true },
          { key: 'Alt-F12', run: (view) => definition(view, 'typeDefinition'), preventDefault: true },
          {
            key: 'Mod-l',
            run: () => {
              callbacks.current.onQuote()
              return true
            },
            preventDefault: true,
          },
          { key: 'Mod-g', scope: 'editor search-panel', run: goToLine },
          ...searchKeymap,
          ...foldKeymap,
          ...standardKeymap,
        ]),
        EditorView.domEventHandlers({
          mousemove: hint,
          keydown: hint,
          keyup: hint,
          mouseleave() {
            host.current?.classList.remove('showCodeLinks')
          },
          mousedown(event, view) {
            if (event.button === 0 && (event.ctrlKey || event.metaKey)) {
              return definition(view, 'definition', event.clientX, event.clientY)
            }
          },
        }),
      ],
    })
    // Keep Markdown, scripts and other parsers out of the initial Rust preview.
    let active = true
    if (!isRust) {
      import('./codeLanguage').then(
        ({ codeLanguage }) => {
          if (active) view.dispatch({ effects: StateEffect.appendConfig.of(codeLanguage(path, text)) })
        },
        () => {
          /* Plain text remains usable without the optional language chunk. */
        },
      )
    }
    callbacks.current.onReady({
      focus: () => view.focus(),
      jump(line, column = 1) {
        const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)))
        const anchor = target.from + Math.max(0, Math.min(column - 1, target.length))
        view.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        })
        view.focus()
      },
      position() {
        const pos = view.state.selection.main.head
        const line = view.state.doc.lineAt(pos)
        return { line: line.number, column: pos - line.from + 1 }
      },
      lineAt(x, y) {
        const bounds = view.scrollDOM.getBoundingClientRect()
        if (y < bounds.top || y >= bounds.bottom) return null
        const pos = view.posAtCoords({ x, y })
        if (pos === null) return null
        const line = view.state.doc.lineAt(pos)
        return { line: line.number, text: line.text }
      },
      find: () => openSearchPanel(view),
      goToLine: () => goToLine(view),
      targetAt: (x, y) => rustPosition(view.state, isRust ? offsetAt(view, x, y) : null),
      quote: () => callbacks.current.onQuote(),
      selection: () => codeSelection(view.state),
      symbolAt: (x, y) => (isRust ? rustSymbol(view.state, offsetAt(view, x, y)) : undefined),
      excerpt: (range) => codeExcerpt(view.state, range),
      definition: (action, x, y) => definition(view, action, x, y),
    })
    return () => {
      active = false
      callbacks.current.onReady(null)
      view.destroy()
    }
  }, [path, text])

  return (
    <div
      className="codeView"
      ref={host}
      onInput={(event) => {
        // CodeMirror commits the query on keyup/change. Include context-menu pastes before Enter.
        const field = event.target
        if (field instanceof HTMLInputElement && field.name === 'search') {
          field.dispatchEvent(new Event('change'))
        }
      }}
      onKeyDown={(event) => {
        // Escape closes the active CodeMirror panel before the surrounding maximized view.
        if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation()
      }}
    />
  )
}
