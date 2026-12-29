export type LoreStatus = {
  available: boolean
  enabled: boolean
  repository: string
  branch: string
  revision: string
  changes: { path: string; action: string; staged: boolean }[]
  history: { revision: string; message: string; number: number }[]
  blocked: string | null
}

type DiffBlock = { kind: 'meta' | 'add' | 'remove' | 'context'; text: string }

// Group adjacent rows of one colour so a large new file needs only one element.
export function loreDiff(text: string) {
  const blocks: DiffBlock[] = []
  let inHunk = false
  let added = 0
  let removed = 0
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    let kind: DiffBlock['kind'] = 'context'
    if (line.startsWith('diff ') || line.startsWith('@@')) {
      inHunk = line.startsWith('@@')
      kind = 'meta'
    } else if (!inHunk && /^(--- |\+\+\+ |index )/.test(line)) {
      kind = 'meta'
    } else if (line.startsWith('+')) {
      kind = 'add'
      added++
    } else if (line.startsWith('-')) {
      kind = 'remove'
      removed++
    }
    const last = blocks.at(-1)
    if (last?.kind === kind) last.text += line
    else blocks.push({ kind, text: line })
  }
  return { blocks, added, removed }
}
