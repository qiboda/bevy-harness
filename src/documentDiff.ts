import { diffChars, diffLines } from 'diff'
import type { DocumentReview } from './types'

export type ReviewList = { items: DocumentReview[]; active?: string }

// Follow a new revision of the open file. A dismissed comparison stays closed on polling.
export function updateReviews(prev: ReviewList, items: DocumentReview[]): ReviewList {
  const key = (row: DocumentReview) => (row.lane ?? '') + ':' + row.path
  const open = prev.items.find((row) => row.id === prev.active)
  const next = open && items.find((row) => key(row) === key(open))
  const seen = new Set(prev.items.map(key))
  const active = next ?? items.find((row) => !seen.has(key(row))) ?? (open ? items[0] : undefined)
  return { items, active: active?.id }
}

export type DiffLine = { n: number; text: string }
export type DiffRow = { skipped: number } | { left?: DiffLine; right?: DiffLine; equal: boolean }

const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const count = (text: string) => (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith('\n') ? 1 : 0)

export function documentDiff(original: string | null, after: string, full: boolean) {
  const before = original ?? ''
  const rows: DiffRow[] = []
  const oldCount = count(before)
  const newCount = count(after)
  // Bound both the edit search and DOM size. Always offer the full, untruncated sources.
  const changes =
    oldCount + newCount <= 30000
      ? diffLines(before, after, { maxEditLength: 800, timeout: 120 })
      : undefined
  if (!changes || (full && oldCount + newCount > 4000))
    return { raw: true, rows, added: newCount, removed: oldCount }
  let left = 1
  let right = 1
  let added = 0
  let removed = 0
  for (let i = 0; i < changes.length; i++) {
    const change = changes[i]
    if (!change.added && !change.removed) {
      const lines = split(change.value)
      const start = i === 0 ? 0 : 3
      const end = lines.length - (i === changes.length - 1 ? 0 : 3)
      for (let j = 0; j < lines.length; j++) {
        if (!full && j === start && end - start > 2) {
          rows.push({ skipped: end - start })
          left += end - start
          right += end - start
          j = end - 1
        } else {
          const text = lines[j]
          rows.push({ left: { n: left++, text }, right: { n: right++, text }, equal: true })
        }
      }
      continue
    }
    const old = change.removed ? split(change.value) : []
    if (change.removed && changes[i + 1]?.added) i++
    const next = changes[i].added ? split(changes[i].value) : []
    added += next.length
    removed += old.length
    for (let j = 0; j < Math.max(old.length, next.length); j++) {
      rows.push({
        left: j < old.length ? { n: left++, text: old[j] } : undefined,
        right: j < next.length ? { n: right++, text: next[j] } : undefined,
        equal: false,
      })
    }
  }
  return { raw: false, rows, added, removed }
}

export const content = (text: string) => text.replace(/\r?\n$/, '')

export function inlineChanges(left: string, right: string) {
  if (left.length + right.length > 2000) return
  return diffChars(content(left), content(right), { maxEditLength: 100 })
}
