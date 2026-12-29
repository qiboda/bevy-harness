import { useState, type RefObject } from 'react'
import { MessageSquare, SquarePen, Search, X, Ellipsis, Pencil, Trash2, Check } from 'lucide-react'
import { invoke } from './types'
import { Busy, Modal } from './ui'
import { action, copy, useContextMenu } from './ContextMenu'

export type Conversation = { id: string; title: string; updated: number }
const group = (ms: number) => {
  const date = new Date(ms)
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  if (date >= day) return '今天'
  day.setDate(day.getDate() - 1)
  if (date >= day) return '昨天'
  day.setDate(day.getDate() - 6)
  if (date >= day) return '过去 7 天'
  return date.getFullYear() + ' 年 ' + (date.getMonth() + 1) + ' 月'
}
export function Conversations({
  lane,
  items,
  active,
  locked,
  searchRef,
  select,
  rename,
  remove,
}: {
  lane?: string
  items: Conversation[]
  active?: string
  locked: boolean
  searchRef: RefObject<HTMLInputElement | null>
  select: (id?: string) => void
  rename: (id: string, title: string) => void
  remove: (id: string) => void
}) {
  const menu = useContextMenu()
  const [query, search] = useState('')
  const [editing, edit] = useState<Conversation>()
  const [deleting, confirm] = useState(false)
  const [title, setTitle] = useState('')
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  const manage = (s: Conversation) => {
    fail('')
    edit(s)
    setTitle(s.title)
    confirm(false)
  }
  const visible = items.filter((s) => s.title.toLowerCase().includes(query.trim().toLowerCase()))
  const save = async () => {
    if (!editing || pending || locked) return
    wait(true)
    fail('')
    try {
      if (deleting) {
        await invoke('delete_agent_session', { id: editing.id, lane })
        remove(editing.id)
      } else {
        await invoke('rename_agent_session', { id: editing.id, title: title.trim(), lane })
        rename(editing.id, title.trim())
      }
      edit(undefined)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <button
        className="primary startChat"
        disabled={locked}
        onClick={() => {
          search('')
          select()
        }}
      >
        <SquarePen />
        新对话
      </button>
      <label className="search">
        <Search />
        <input
          placeholder="搜索对话…"
          ref={searchRef}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && visible[0] && !locked) select(visible[0].id)
          }}
        />
        {query ? (
          <button className="icon" onClick={() => search('')}>
            <X />
          </button>
        ) : (
          <kbd>Ctrl K</kbd>
        )}
      </label>
      <div className="scroll grow threads">
        {visible.map((s, i) => (
          <div key={s.id}>
            {(!i || group(s.updated) !== group(visible[i - 1].updated)) && (
              <div className="caption">{group(s.updated)}</div>
            )}
            <div
              className={'target thread ' + (active === s.id ? 'selected' : '')}
              onContextMenu={(e) =>
                menu(e, s.title, [
                  !locked && active !== s.id && action(MessageSquare, '打开对话', () => select(s.id)),
                  copy('复制对话标题', s.title),
                  !locked && action(Pencil, '管理对话', () => manage(s)),
                ])
              }
            >
              <button
                className="grow"
                aria-current={active === s.id ? 'page' : undefined}
                disabled={locked}
                title={
                  (s.id.startsWith('chatgpt-') ? 'ChatGPT' : 'DeepSeek') +
                  ' · ' +
                  s.title +
                  ' · ' +
                  new Date(s.updated).toLocaleString()
                }
                onClick={() => select(s.id)}
              >
                <MessageSquare />
                <span className="ellipsis">{s.title}</span>
              </button>
              <button
                className="icon more"
                disabled={locked}
                title="管理对话"
                aria-label={'管理对话 ' + s.title}
                onClick={() => manage(s)}
              >
                <Ellipsis />
              </button>
            </div>
          </div>
        ))}
        {!visible.length && (
          <p className="muted center">{query ? '未找到匹配的对话' : '这个项目还没有对话'}</p>
        )}
      </div>
      {editing && (
        <Modal
          title={deleting ? '删除对话？' : '管理对话'}
          close={() => {
            if (!pending) edit(undefined)
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            {deleting ? (
              <p>将永久删除本机对话「{editing.title}」及其会话记录。项目文件会保留。</p>
            ) : (
              <label>
                对话标题
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
            )}
            {error && <small className="red">{error}</small>}
            <div className="row end">
              {!deleting && (
                <button type="button" className="red" disabled={pending} onClick={() => confirm(true)}>
                  <Trash2 />
                  删除对话
                </button>
              )}
              <span className="grow" />
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => (deleting ? confirm(false) : edit(undefined))}
              >
                取消
              </button>
              <button
                className={deleting ? 'danger' : 'primary'}
                disabled={pending || (!deleting && !title.trim())}
              >
                {pending ? <Busy /> : deleting ? <Check /> : <Pencil />}
                {deleting ? '确认删除' : '重命名'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
