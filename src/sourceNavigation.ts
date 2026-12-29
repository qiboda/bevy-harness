export type Location = { path: string; line?: number; column?: number }
export type SourceHistory = { current: Location; back: Location[]; forward: Location[] }

export function sourceHistory(path: string): SourceHistory {
  return { current: { path: path.replaceAll('\\', '/') }, back: [], forward: [] }
}

// Save the cursor at the point of departure, including jumps within one file.
export function visit(
  history: SourceHistory,
  destination: Location | 'back' | 'forward',
  cursor?: { line: number; column: number },
): SourceHistory {
  const previous = { ...history.current, ...cursor }
  const current = typeof destination === 'string' ? history[destination].at(-1) : destination
  if (!current) return history
  if (destination === 'back')
    return { current, back: history.back.slice(0, -1), forward: [...history.forward, previous] }
  const back = [...history.back.slice(-79), previous]
  if (destination === 'forward') return { current, back, forward: history.forward.slice(0, -1) }
  if (
    current.path === previous.path &&
    (!current.line || (current.line === previous.line && current.column === previous.column))
  )
    return history
  return { current: { line: 1, column: 1, ...current }, back, forward: [] }
}

export function ancestors(path: string) {
  const folders = []
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) folders.push(path.slice(0, i))
  return folders
}

export function fileName(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

// An opaque capability for a dependency is not a project path and should never be copied as one.
export function previewPath(path: string) {
  return path.startsWith(':dep/') ? path.split('/').slice(2).join('/') : path
}

// Only link relative locations from Rust diagnostics. The IPC rechecks every file on open.
export function diagnosticLink(text: string) {
  const match = /^(\s*(?:-->|:::)\s+)([^:\r\n]+\.rs):([1-9]\d{0,7}):([1-9]\d{0,7})\s*$/i.exec(text)
  if (!match) return
  const path = match[2].replaceAll('\\', '/').replace(/^\.\//, '')
  if (path.split('/').some((part) => !part || part.startsWith('.'))) return
  return {
    prefix: match[1],
    location: { path, line: Number(match[3]), column: Number(match[4]) },
  }
}

type Folder = { files: string[]; folders: Set<string> }
export function fileTree(paths: string[]) {
  const tree = new Map<string, Folder>()
  const folder = (path: string) => {
    if (!tree.has(path)) tree.set(path, { files: [], folders: new Set() })
    return tree.get(path)!
  }
  for (const path of paths) {
    let parent = folder('')
    for (const name of ancestors(path)) {
      parent.folders.add(name)
      parent = folder(name)
    }
    parent.files.push(path)
  }
  return tree
}

// Accept paths copied from Rust diagnostics, including a one-based line and column.
export function fileQuery(query: string, paths: string[]) {
  const normalized = query.trim().replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase()
  const position = normalized.match(/:([1-9]\d{0,7})(?::([1-9]\d{0,7}))?$/)
  const term = normalized.slice(0, position?.index)
  const matches: string[][] = [[], [], [], []]
  for (const path of paths) {
    const lower = path.toLowerCase()
    if (!lower.includes(term)) continue
    const name = fileName(lower)
    const score =
      lower === term || name === term ? 0 : name.startsWith(term) ? 1 : name.includes(term) ? 2 : 3
    matches[score].push(path)
  }
  return {
    paths: matches.flat(),
    position: position && { line: Number(position[1]), column: Number(position[2] ?? 1) },
  }
}
