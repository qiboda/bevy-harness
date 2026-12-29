import { useCallback, useRef, useState } from 'react'
import type { CodeApi } from './CodeView'
import type { SourceQuote } from './attachments'
import type { Target } from './types'
import { sourceHistory, visit, type Location } from './sourceNavigation'

export type SourceBrowser = ReturnType<typeof useSourceBrowser>

export function useSourceBrowser(
  target: Target | undefined,
  quoteInAgent: (quotes: SourceQuote[]) => void,
) {
  const entry = target?.path.replaceAll('\\', '/') ?? ''
  const api = useRef<CodeApi | null>(null)
  const [revision, reload] = useState(0)
  const [files, showFiles] = useState(false)
  const [state, setState] = useState(() => ({ target, history: sourceHistory(entry), macros: false }))
  // A fresh Cargo scan also replaces the target object. Do not show a path from a previous workspace.
  if (state.target !== target) setState({ target, history: sourceHistory(entry), macros: false })
  const { history } = state
  const navigate = useCallback(
    (destination: Location | 'back' | 'forward') => {
      const cursor = api.current?.position()
      const next = visit(history, destination, cursor)
      if (next !== history) setState({ ...state, history: next })
      else if (typeof destination !== 'string') {
        // Re-selecting this file also brings a preview hidden by the console back into view.
        setState({ ...state, history: { ...history, current: { path: destination.path, ...cursor } } })
        api.current?.focus()
      }
    },
    [state, history],
  )
  return {
    entry,
    api,
    files,
    showFiles,
    navigate,
    quote(quotes: SourceQuote[]) {
      // Returning from the Agent should reopen the source at the original cursor.
      const cursor = api.current?.position()
      setState((prev) => ({
        ...prev,
        history: { ...prev.history, current: { ...prev.history.current, ...cursor } },
      }))
      quoteInAgent(quotes)
    },
    history,
    revision,
    macros: state.macros,
    setMacros: (macros: boolean) => setState((prev) => ({ ...prev, macros })),
    refresh() {
      reload((n) => n + 1)
    },
  }
}
