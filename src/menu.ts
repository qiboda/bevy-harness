import { Copy, type LucideIcon } from 'lucide-react'

export type Item = {
  icon: LucideIcon
  label: string
  shortcut?: string
  danger?: boolean
} & ({ run: () => void } | { text: string })

export type Choice = Item | false | undefined | null | '' | 0

export function action(icon: LucideIcon, label: string, run: () => void, shortcut?: string): Item {
  return { icon, label, run, shortcut }
}

export function copy(label: string, text?: string, icon = Copy): Choice {
  return text ? { icon, label, text } : false
}

export function menuGroups(groups: Choice[][], selected?: string) {
  const visible = groups.map((g) => g.filter((v): v is Item => !!v)).filter((g) => g.length)
  if (selected) visible.unshift([{ icon: Copy, label: '复制所选文本', text: selected }])
  return visible
}

export function menuOffset(pos: number, size: number, bound: number) {
  const margin = 6
  const end = bound - margin - size
  return Math.max(margin, Math.min(end, pos <= end ? pos : pos - size))
}

export function menuIndex(key: string, index: number, count: number) {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return (index + 1) % count
  if (key === 'ArrowUp') return (index + count - 1) % count
}
