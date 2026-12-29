import { z } from 'zod'
import type { AssetCatalog, AssetEntry } from './types'

export type AtomKind = 'ability' | 'data'
export type AtomFile = {
  catalog: AssetCatalog
  entry: AssetEntry
  path: string
  format: '脚本' | '词表' | '数据表'
}

export function atomFiles(catalogs: AssetCatalog[], kind: AtomKind, query: string): AtomFile[] {
  const term = query.toLowerCase().trim().replaceAll('\\', '/')
  const files: AtomFile[] = []
  for (const catalog of catalogs) {
    for (const entry of catalog.entries) {
      const path = catalog.directory + '/' + entry.path
      if (term && !path.toLowerCase().includes(term)) continue
      if (kind === 'data') {
        if (entry.path.startsWith('datatables/') && /\.(json|ron|toml)$/i.test(entry.path))
          files.push({ catalog, entry, path, format: '数据表' })
      } else if (/\.(ability|buff)$/i.test(entry.path)) {
        files.push({ catalog, entry, path, format: '脚本' })
      } else if (/(^|\/)ability_catalog\.json$/i.test(entry.path)) {
        files.push({ catalog, entry, path, format: '词表' })
      }
    }
  }
  return files
}

// Only the display fields of atom_ability_core::script::CatalogFile are needed here.
const ports = z.array(z.object({ name: z.string() })).default([])
const catalogSchema = z.object({
  schema: z.literal(1),
  game: z.string(),
  kinds: z.array(
    z.object({
      kind: z.string(),
      type_path: z.string().optional(),
      timing: z.string(),
      params: ports,
      on_hit: ports,
      slots: ports,
      outputs: ports,
      units_in: z.boolean(),
      units_out: z.boolean(),
    }),
  ),
})

export type TableRow = Record<string, unknown>
export type AtomTable = { game?: string; rows: TableRow[] }

export function catalogTable(text: string): AtomTable {
  let input: unknown
  try {
    input = JSON.parse(text)
  } catch {
    throw new Error('节点词表不是有效的 JSON。')
  }
  const result = catalogSchema.safeParse(input)
  if (!result.success) throw new Error('无法读取节点词表，请检查 schema 版本（支持 1）和节点字段。')
  const names = (items: { name: string }[]) => items.map((item) => item.name).join(' · ')
  return {
    game: result.data.game,
    rows: result.data.kinds.map((node) => ({
      节点: node.kind,
      执行出口: names(node.outputs),
      输入槽: names(node.slots),
      参数: names(node.params),
      on_hit: names(node.on_hit),
      时序: node.timing,
      units_in: node.units_in,
      units_out: node.units_out,
      组件: node.type_path ?? '',
    })),
  }
}

// A small, sparse file can still produce a very wide table. Leave the raw view available.
export function tableFields(rows: TableRow[]) {
  const fields = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      fields.add(key)
      if (fields.size > 128) throw new Error('数据表超过 128 个字段，请切换到原文查看。')
    }
  }
  return [...fields]
}

export function cellText(row: TableRow, field: string) {
  if (!Object.hasOwn(row, field)) return '—'
  const value = row[field]
  return typeof value === 'string' ? value : JSON.stringify(value)
}

export function matchingRows(rows: TableRow[], field: string | undefined, query: string) {
  const term = query.trim().toLowerCase()
  const matches: number[] = []
  rows.forEach((row, i) => {
    if (
      !term ||
      (field === undefined
        ? Object.keys(row).some((key) => cellText(row, key).toLowerCase().includes(term))
        : Object.hasOwn(row, field) && cellText(row, field).toLowerCase().includes(term))
    )
      matches.push(i)
  })
  return matches
}
