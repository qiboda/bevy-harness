type Tip = { branch: string; revision: string }
export type MergeExpected = { source: Tip; target: Tip; baseRevision: string }
export type MergeFile = {
  path: string
  action: 'add' | 'modify' | 'delete'
  conflict: boolean
  mineDeleted: boolean
  autoMerged: boolean
  patch: string
}
export type MergePreview = MergeExpected & { files: MergeFile[]; blocked: string | null }
export type MergeResolution = { path: string; choice: 'mine' | 'theirs' }
type Choices = ReadonlyMap<string, MergeResolution['choice']>

export function resolutionLabel(file: MergeFile, choice: MergeResolution['choice']) {
  if (choice === 'mine') return file.mineDeleted ? '保留主项目（删除）' : '保留主项目'
  if (file.mineDeleted) return '采用来源（恢复）'
  return file.action === 'delete' ? '采用来源（删除）' : '采用来源'
}

export function reviewMerge(preview: MergePreview, choices: Choices) {
  const conflicts: MergeFile[] = []
  const pending: MergeFile[] = []
  const resolutions: MergeResolution[] = []
  let automatic = 0
  let kept = 0
  for (const file of preview.files) {
    if (file.conflict) {
      conflicts.push(file)
      const choice = choices.get(file.path)
      if (choice !== 'mine' && choice !== 'theirs') pending.push(file)
      else {
        resolutions.push({ path: file.path, choice })
        if (choice === 'mine') kept++
      }
    } else if (file.autoMerged) automatic++
  }
  const blocked =
    preview.blocked ||
    (!preview.files.length ? '没有可合并的变更' : pending.length ? '请先处理全部冲突' : '')
  return { conflicts, pending, resolutions, automatic, kept, blocked }
}

export function messageError(message: string) {
  const text = message.trim()
  if (!text) return '请填写合并说明'
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) || [...text].length > 240)
    return '请填写 1 到 240 字的单行合并说明'
  return ''
}

// Only send the reviewed endpoints and explicit conflict choices. Patches stay in the preview.
export function mergeRequest(preview: MergePreview, choices: Choices, message: string) {
  const { blocked, resolutions } = reviewMerge(preview, choices)
  if (blocked || messageError(message)) return
  const { source, target, baseRevision } = preview
  return { expected: { source, target, baseRevision }, resolutions, message: message.trim() }
}

type Side = 'mine' | 'base' | 'theirs' | 'context'
type ConflictBlock = { kind: Side | 'marker'; text: string; label?: string }

// Lore embeds three-way conflict regions in the surrounding file. Keep every line verbatim,
// including line endings. If a marker is missing, show plain text rather than mislabel a side.
export function conflictBlocks(patch: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = []
  let side: Side = 'context'
  const plain = (): ConflictBlock[] => [{ kind: 'context', text: patch }]
  for (const text of patch.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const line = text.replace(/\r?\n$/, '')
    if (/^<<<<<<<(?:\s|$)/.test(line)) {
      if (side !== 'context') return plain()
      side = 'mine'
      blocks.push({ kind: 'marker', text, label: '主项目' })
    } else if (side === 'mine' && /^\|{7}(?:\s|$)/.test(line)) {
      side = 'base'
      blocks.push({ kind: 'marker', text, label: '共同祖先' })
    } else if (side === 'base' && line === '=======') {
      side = 'theirs'
      blocks.push({ kind: 'marker', text, label: '来源' })
    } else if (side === 'theirs' && /^>>>>>>>(?:\s|$)/.test(line)) {
      side = 'context'
      blocks.push({ kind: 'marker', text })
    } else {
      const last = blocks.at(-1)
      if (last?.kind === side) last.text += text
      else blocks.push({ kind: side, text })
    }
  }
  return side === 'context' ? blocks : plain()
}
