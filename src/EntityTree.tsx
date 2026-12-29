import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleOff,
  Cpu,
  Database,
  Eye,
  FoldVertical,
  Search,
  UnfoldVertical,
  X,
} from 'lucide-react'
import { type Hierarchy, type TreeFilter, groupedRows, treeParent } from './hierarchy'
import { action, copy, useContextMenu } from './ContextMenu'

const groups = {
  Entity: ['常规实体', Boxes],
  Resource: ['资源', Database],
  Observer: ['观察者', Eye],
  System: ['注册系统', Cpu],
  Disabled: ['已禁用', CircleOff],
} as const

type Props = {
  tree: Hierarchy
  filter: TreeFilter
  search: string
  onSearch: (term: string) => void
  selected: string
  reveal?: { id: string }
  select: (id: string) => void
  loading: boolean
}

function highlight(text: string, term: string) {
  if (!term) return text
  const start = text.toLowerCase().indexOf(term)
  if (start < 0) return text
  const end = start + term.length
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  )
}

export const EntityTree = memo(function EntityTree({
  tree,
  filter,
  search,
  onSearch,
  selected,
  reveal,
  select,
  loading,
}: Props) {
  const menu = useContextMenu()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const revealed = useRef<Props['reveal']>(undefined)
  const [normal, setNormal] = useState(new Map<string, boolean>())
  const [filtered, setFiltered] = useState(new Map<string, boolean>())
  const [expanded, setExpanded] = filter ? [filtered, setFiltered] : [normal, setNormal]
  const rows = useMemo(() => groupedRows(tree, filter, expanded), [tree, filter, expanded])
  const term = search.trim().toLowerCase()
  const selectedIndex = rows.findIndex(({ node }) => node?.id === selected)
  useEffect(() => {
    setFiltered(new Map())
    list.current?.scrollTo(0, 0)
  }, [search, tree.component])
  useEffect(() => {
    if (!reveal || reveal === revealed.current || reveal.id !== selected) return
    revealed.current = reveal
    setExpanded((previous) => {
      const next = new Map(previous)
      const node = tree.nodes.get(selected)!
      next.set(node.kind, true)
      for (let p = treeParent(node); p; p = treeParent(p)) next.set(p.id, true)
      return next
    })
    requestAnimationFrame(() =>
      list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' }),
    )
  }, [reveal, selected, tree, setExpanded])
  const toggle = (id: string, open: boolean) => setExpanded(new Map(expanded).set(id, open))
  const toggleAll = (open: boolean) => {
    const next = new Map<string, boolean>()
    for (const { kind } of tree.groups) next.set(kind, open)
    for (const node of tree.nodes.values()) {
      if (node.children.length) next.set(node.id, open)
    }
    setExpanded(next)
  }
  const focusRow = (index: number) => {
    const row = rows[index]
    if (!row) return
    if (row.node) select(row.node.id)
    list.current?.querySelectorAll<HTMLButtonElement>('[role=treeitem]')[index]?.focus()
  }
  const navigate = (key: string, index: number) => {
    const row = rows[index]
    const { node, open } = row
    const keyId = row.group ? row.group : row.node.id
    switch (key) {
      case 'Home':
        focusRow(0)
        break
      case 'End':
        focusRow(rows.length - 1)
        break
      case 'ArrowDown':
        focusRow(index + 1)
        break
      case 'ArrowUp':
        focusRow(index - 1)
        break
      case 'ArrowRight':
        if (open) focusRow(index + 1)
        else if (row.group || row.branch) toggle(keyId, true)
        break
      case 'ArrowLeft':
        if (open) toggle(keyId, false)
        else if (node) {
          const parent = treeParent(node)
          focusRow(rows.findIndex((r) => (parent ? r.node === parent : r.group === node.kind)))
        }
        break
      default:
        return false
    }
    return true
  }
  return (
    <div className="entities">
      <div className="row treeHeading">
        <h2>实体层级</h2>
        <small className="grow">
          {filter ? filter.matches.size + ' 个匹配' : tree.groups.length + ' 个分组'}
        </small>
        <button
          className="icon"
          title="全部展开"
          onClick={() => toggleAll(true)}
          disabled={!rows.some((r) => (r.group || r.branch) && !r.open)}
        >
          <UnfoldVertical />
        </button>
        <button
          className="icon"
          title="全部收起"
          onClick={() => toggleAll(false)}
          disabled={!rows.some((r) => r.open)}
        >
          <FoldVertical />
        </button>
      </div>
      <div className="search">
        <Search />
        <input
          ref={input}
          aria-label="搜索实体名称或 ID"
          placeholder="实体名称或 ID"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') onSearch('')
            if (e.key === 'Enter') focusRow(rows.findIndex((r) => r.node && !r.context))
          }}
        />
        {search && (
          <button
            className="icon"
            title="清除搜索"
            onClick={() => {
              onSearch('')
              input.current?.focus()
            }}
          >
            <X />
          </button>
        )}
      </div>
      {tree.legacy && (
        <small className="legacyKinds">当前引擎未提供完整分类，观察者和注册系统可能归入常规实体。</small>
      )}
      <div className="scroll" role="tree" aria-label="实体层级" ref={list}>
        {rows.map((row, index) => {
          const { open, group } = row
          const item = {
            role: 'treeitem',
            tabIndex: index === Math.max(0, selectedIndex) ? 0 : -1,
            onKeyDown(e: KeyboardEvent) {
              if (navigate(e.key, index)) e.preventDefault()
            },
          }
          if (group) {
            const [title, Icon] = groups[group]
            return (
              <button
                key={group}
                className="entityGroup"
                {...item}
                aria-level={1}
                aria-expanded={open}
                onClick={() => toggle(group, !open)}
              >
                {open ? <ChevronDown /> : <ChevronRight />}
                <Icon />
                {title}
                <small className="grow">{group}</small>
                <span className="count">{row.count}</span>
              </button>
            )
          }
          const { node, depth, branch, context } = row
          return (
            <button
              key={node.id}
              {...item}
              aria-level={depth + 2}
              aria-expanded={branch ? open : undefined}
              aria-selected={node.id === selected}
              title={(node.kindName || node.label) + ' · ' + node.id}
              className={
                'entityRow' + (node.id === selected ? ' selected' : '') + (context ? ' ancestor' : '')
              }
              onClick={() => select(node.id)}
              onContextMenu={(e) =>
                menu(e, node.label, [
                  node.id !== selected && action(Search, '查看实体组件', () => select(node.id)),
                  branch &&
                    action(open ? ChevronRight : ChevronDown, open ? '收起子实体' : '展开子实体', () =>
                      toggle(node.id, !open),
                    ),
                  copy('复制实体 ID', node.id),
                  copy('复制实体名称', node.label),
                ])
              }
            >
              <span className="treeGuides" style={{ width: depth * 16 }} />
              {branch ? (
                <span
                  className="disclosure"
                  title={open ? '收起子实体' : '展开子实体'}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggle(node.id, !open)
                  }}
                >
                  {open ? <ChevronDown /> : <ChevronRight />}
                </span>
              ) : (
                <span className="disclosure leaf" />
              )}
              <span className="grow ellipsis">{context ? node.label : highlight(node.label, term)}</span>
              <code>{context ? node.id : highlight(node.id, term)}</code>
            </button>
          )
        })}
        {!rows.length && <p className="muted center">{loading ? '正在读取实体…' : '暂无匹配实体'}</p>}
      </div>
    </div>
  )
})
