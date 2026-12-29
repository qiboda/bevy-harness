import { useState, useEffect, useMemo, useRef, type RefObject } from 'react'
import { Channel } from '@tauri-apps/api/core'
import {
  ArrowUp,
  Bot,
  Code2,
  Boxes,
  PanelTop,
  SquarePen,
  Square,
  Cable,
  ArrowUpRight,
  Wrench,
  ChevronDown,
  KeyRound,
  Palette,
  FileCheck2,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  BookOpenCheck,
  FilePlus2,
  Maximize2,
  PencilLine,
  TextQuote,
  X,
} from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  invoke,
  read,
  store,
  type AgentAttachmentInfo,
  type ArtPermission,
  type Project,
  type Target,
} from './types'
import { ArtTools } from './ArtTools'
import { AttachmentList } from './AttachmentList'
import { NoteReferences } from './NoteReferences'
import {
  appendQuotes,
  imageUrl,
  readAttachments,
  turnAttachments,
  type DraftAttachment,
  type SourceQuote,
} from './attachments'
import { addReference, withReferences, type DocumentPanel, type NoteReference } from './foam'
import { Busy, CopyButton } from './ui'
import { Conversations, type Conversation } from './Conversations'
import { action, copy, useContextMenu } from './ContextMenu'

type Message = {
  kind: 'user' | 'final' | 'error' | 'progress' | 'tool' | 'result' | 'warning'
  text: string
  sessionId?: string
  attachments?: AgentAttachmentInfo[]
}
type Draft = { prompt: string; attachments: DraftAttachment[]; references: NoteReference[] }
const emptyDraft: Draft = { prompt: '', attachments: [], references: [] }
const hasDraft = (d: Draft) => d.prompt || d.attachments.length || d.references.length
type Transcript = { messages: Message[]; model: string | null; target: string | null }
const suggestions = [
  [Code2, '梳理游戏逻辑', '阅读当前目标入口和相关模块，说明插件、资源和系统如何协作，列出关键文件。'],
  [PanelTop, '检查编译问题', '对当前目标运行 Cargo 检查，读取日志，定位首个错误并给出修复建议。'],
  [
    Boxes,
    '检查运行场景',
    '获取当前游戏截图，结合 BRP 读取的实体、摄像机和诊断数据检查画面。如果没有游戏在运行，请用当前目标做一次离屏定帧截图测试。',
  ],
] as const
const noteSuggestions = [
  [BookOpenCheck, '检查矛盾', '检查引用的文档，指出前后矛盾或描述不清的规则，先给出修改建议。'],
  [PencilLine, '润色表述', '润色引用的内容，保留原意、术语和双链。'],
] as const
const overview = [
  [FilePlus2, '整理文档总览', '请根据项目源码和已有文档整理游戏设计总览，串联相关主题。'],
] as const

function TranscriptView({ messages, provider }: { messages: Message[]; provider: string }) {
  const menu = useContextMenu()
  return messages.map((m, i) => {
    if (m.kind === 'user' || m.kind === 'final' || m.kind === 'error') {
      const intermediate = m.kind === 'final' && messages[i + 1]?.kind === 'tool'
      if (intermediate)
        return (
          <div className="row activity" key={i}>
            {m.text}
          </div>
        )
      return (
        <div
          key={i}
          className={'chatLine ' + m.kind}
          onContextMenu={(e) => {
            const code = (e.target as Element).closest('pre')?.textContent
            menu(e, m.kind === 'user' ? '你的消息' : provider, [
              copy('复制代码块', code ?? undefined, Code2),
              copy('复制整条消息', m.text),
            ])
          }}
        >
          <div className="row">
            <strong>{m.kind === 'user' ? '你' : m.kind === 'error' ? '任务未完成' : provider}</strong>
            <CopyButton text={m.text} />
          </div>
          {m.kind === 'final' ? (
            <div className="answer">
              <Markdown
                skipHtml
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ children }) => <span>{children}</span>,
                  img: ({ alt }) => <span>{alt}</span>,
                  table: ({ children }) => (
                    <div className="tableWrap">
                      <table>{children}</table>
                    </div>
                  ),
                }}
              >
                {m.text}
              </Markdown>
            </div>
          ) : (
            <p>{m.text}</p>
          )}
          {m.attachments && <AttachmentList items={m.attachments.map((info) => ({ info }))} />}
        </div>
      )
    }
    return (
      <div key={i} className={'row activity ' + (m.kind === 'warning' ? 'warn' : '')}>
        {m.kind === 'tool' && <Wrench />}
        {m.kind === 'result' && <FileCheck2 className="accent" />}
        {m.text}
      </div>
    )
  })
}

export type AgentProps = {
  incoming?: { quotes: SourceQuote[]; consumed: () => void }
  sidebar?: DocumentPanel & { consumed: () => void; close: () => void; expand: () => void }
  lane?: string
  runId?: string
  pendingId?: string
  visible: boolean
  p: Project
  searchRef: RefObject<HTMLInputElement | null>
  apiKey: string
  onBusy: (busy: boolean) => void
  onTarget: (t: Target) => void
  connected: boolean
  target: Target
  port: number
  tools: (project: Project) => void
  configure: (chatgpt: boolean) => void
  refreshProject: () => Promise<void>
}
export function Agent({
  incoming,
  sidebar,
  lane,
  runId,
  pendingId,
  visible,
  p,
  searchRef,
  apiKey,
  onBusy,
  onTarget,
  connected,
  target,
  port,
  tools,
  configure,
  refreshProject,
}: AgentProps) {
  const menu = useContextMenu()
  const [collapsed, collapse] = useState(false)
  const modelKey = 'agent:model:' + p.root
  const [model, setModel] = useState(() => read(modelKey, 'deepseek-flash'))
  const chatgpt = model === 'chatgpt'
  const provider = chatgpt ? 'ChatGPT' : 'DeepSeek'
  const [draft, setDraft] = useState(emptyDraft)
  const { prompt, attachments, references } = draft
  const inSidebar = !!sidebar
  const reference = sidebar?.reference
  const setPrompt = (prompt: string) => setDraft((prev) => ({ ...prev, prompt }))
  const [reading, setReading] = useState(false)
  const [dropping, setDropping] = useState(false)
  const [allowEdit, setEdit] = useState(false)
  const [documentEdit, setDocumentEdit] = useState(false)
  const [art, setArt] = useState<ArtPermission>('off')
  const edit = sidebar ? documentEdit : allowEdit || art !== 'off'
  const [showArt, setShowArt] = useState(false)
  const [control, setControl] = useState(false)
  const [busy, setBusy] = useState(false)
  const taskId = useRef('')
  const [loading, load] = useState(false)
  const [error, fail] = useState('')
  const [sessionId, session] = useState<string>()
  const [items, setItems] = useState<Conversation[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const log = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const drafts = useRef(new Map<string, Draft>())
  const draftKey = sessionId ?? provider
  const initialized = useRef(false)
  const [sessionsReady, ready] = useState(false)
  const lastKey = 'agent:last:' + p.root
  const active = items.find((s) => s.id === sessionId)
  const locked = busy || !!pendingId || loading || reading
  const imageBlocked =
    model === 'deepseek-v4-pro' && attachments.some((file) => file.info.mimeType !== 'text/plain')
  const text = useMemo(
    () => withReferences(prompt.trim() || '请分析附件。', references),
    [prompt, references],
  )
  const tooLong = useMemo(() => new TextEncoder().encode(text).length > 100_000, [text])
  const canSend =
    !locked &&
    !reference &&
    !incoming &&
    !tooLong &&
    !imageBlocked &&
    (!!lane || !!port) &&
    (!!prompt.trim() || !!attachments.length)
  const add = (m: Message) => setMessages((prev) => [...prev, m])
  const remember = (id?: string) => {
    session(id)
    store(lastKey, id ?? '')
  }
  const switchDraft = (key: string) => {
    if (key !== draftKey && hasDraft(draft)) drafts.current.set(draftKey, draft)
    setDraft(drafts.current.get(key) ?? emptyDraft)
    drafts.current.delete(key)
  }

  const attach = async (files: File[]) => {
    if (!files.length || locked) return
    setReading(true)
    fail('')
    try {
      const next = await readAttachments(files, attachments)
      for (const file of next.slice(attachments.length)) {
        if (file.info.mimeType === 'text/plain') continue
        const image = new Image()
        image.src = imageUrl(file)
        await image.decode().catch(() => {
          throw Error(file.info.name + ' 图片损坏或无法解码')
        })
      }
      setDraft((prev) => ({ ...prev, attachments: next }))
    } catch (e) {
      fail('未添加这批附件 · ' + (e instanceof Error ? e.message : '读取失败'))
    } finally {
      setReading(false)
      box.current?.focus()
    }
  }

  const select = async (id?: string, restoreTarget = true) => {
    if (locked || (id && id === sessionId)) return
    setArt('off')
    setDocumentEdit(false)
    fail('')
    load(true)
    try {
      const data = id ? await invoke<Transcript>('agent_session', { id, lane }) : null
      switchDraft(id ?? provider)
      remember(id)
      setMessages(data?.messages ?? [])
      if (id) {
        const next = id.startsWith('chatgpt-')
          ? 'chatgpt'
          : data?.model === 'deepseek-v4-pro'
            ? data.model
            : 'deepseek-flash'
        setModel(next)
        store(modelKey, next)
      }
      const previous = p.targets.find((t) => t.key === data?.target)
      if (restoreTarget && previous && previous.key !== target.key) onTarget(previous)
    } catch (e) {
      fail(String(e))
    } finally {
      load(false)
    }
  }

  // Only the selected id and model are stored in the WebView. Text stays in local session files.
  useEffect(() => {
    if (!visible || initialized.current) return
    initialized.current = true
    load(true)
    invoke<Conversation[]>('agent_sessions', { lane })
      .then(async (rows) => {
        setItems(rows)
        const last = read<string | null>(lastKey, null)
        const initial = last === null ? rows[0] : rows.find((row) => row.id === last)
        if (initial) await select(initial.id, false)
      })
      .catch((e) => fail(String(e)))
      .finally(() => {
        load(false)
        ready(true)
      })
  }, [visible])
  // Restore the main project's actual conversation before appending to its unsent draft.
  useEffect(() => {
    if (!incoming || !visible || !sessionsReady || loading || reading) return
    try {
      const next = appendQuotes(attachments, incoming.quotes, chatgpt || model === 'deepseek-flash')
      setDraft((prev) => ({ ...prev, attachments: next }))
      fail('')
    } catch (e) {
      fail('未添加这批引用 · ' + (e instanceof Error ? e.message : '无法添加引用'))
    }
    incoming.consumed()
    box.current?.focus()
  }, [incoming, visible, sessionsReady, loading, reading, attachments, model])
  useEffect(() => {
    if (!inSidebar || !sessionsReady || loading) return
    if (reference) {
      if (!sidebar.defaultOnly || (!busy && !pendingId)) {
        setDraft((prev) => ({
          ...prev,
          references: addReference(prev.references, reference, sidebar.defaultOnly),
        }))
      }
      sidebar.consumed()
    }
    box.current?.focus()
  }, [inSidebar, reference, sessionsReady, loading])
  useEffect(() => {
    setDocumentEdit(false)
  }, [inSidebar, model, sessionId, target.key])
  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, visible, loading, inSidebar])
  useEffect(() => {
    setArt('off')
    setShowArt(false)
  }, [model, sessionId, target.key])

  const send = async () => {
    if (!canSend) return
    fail('')
    setBusy(true)
    taskId.current = crypto.randomUUID()
    onBusy(true)
    let current = sessionId
    const events = new Channel<Message>()
    events.onmessage = (m) => {
      if (m.sessionId) current = m.sessionId
      add(m)
    }
    add({ kind: 'user', text, attachments: attachments.map(({ info }) => info) })
    setDraft(emptyDraft)
    try {
      const response = await invoke<Message>('agent_turn', {
        turn: {
          lane,
          taskId: taskId.current,
          runId,
          apiKey: chatgpt ? '' : apiKey,
          model,
          edit,
          documentsOnly: inSidebar,
          art: !sidebar && edit && art !== 'off',
          computer: !sidebar && edit && art === 'computer',
          control: !sidebar && control,
          prompt: text,
          attachments: turnAttachments(attachments),
          sessionId: sessionId ?? null,
          port,
          target: target.key,
        },
        events,
      })
      current = response.sessionId
      remember(current)
      add(response)
    } catch (e) {
      add({ kind: 'error', text: String(e) })
      setDraft((prev) => (hasDraft(prev) ? prev : draft))
    } finally {
      setDocumentEdit(false)
      setArt('off')
      try {
        if (edit && !sidebar) await refreshProject()
        const rows = await invoke<Conversation[]>('agent_sessions', { lane })
        setItems(rows)
        if (current && rows.some((s) => s.id === current)) remember(current)
      } catch (e) {
        fail('无法刷新对话列表 · ' + String(e))
      }
      setBusy(false)
      onBusy(false)
    }
  }

  useEffect(() => {
    if (!visible || inSidebar) return
    const search = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]'))
        collapse(false)
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [visible, inSidebar])
  const starters = sidebar ? (references.length ? noteSuggestions : overview) : suggestions
  return (
    <div
      className="agentWorkspace"
      hidden={!visible}
      onContextMenu={(e) =>
        menu(e, 'Agent · ' + p.name, [
          !locked && action(SquarePen, '新对话', () => select()),
          !sidebar &&
            action(
              collapsed ? PanelLeftOpen : PanelLeftClose,
              collapsed ? '显示对话列表' : '收起对话列表',
              () => collapse(!collapsed),
            ),
          copy('复制当前目标路径', target.path.replaceAll('\\', '/'), Code2),
          copy('复制工作区路径', p.root),
        ])
      }
    >
      {showArt && (
        <ArtTools
          permission={art}
          edit={allowEdit}
          provider={provider}
          pkg={target.package}
          close={() => setShowArt(false)}
          apply={(permission) => {
            setArt(permission)
            setShowArt(false)
          }}
        />
      )}
      <aside className="sessionsPanel" hidden={collapsed || inSidebar}>
        <div className="row paneHeading">
          <h2>项目对话</h2>
          <small className="count">{items.length}</small>
          <span className="grow" />
          <button className="icon" title="收起对话列表" onClick={() => collapse(true)}>
            <PanelLeftClose />
          </button>
        </div>
        <Conversations
          lane={lane}
          items={items}
          active={sessionId}
          locked={locked}
          searchRef={searchRef}
          select={select}
          rename={(id, title) =>
            setItems((prev) => prev.map((s) => (s.id === id ? { ...s, title } : s)))
          }
          remove={(id) => {
            setItems((prev) => prev.filter((s) => s.id !== id))
            drafts.current.delete(id)
            if (sessionId === id) {
              remember()
              setMessages([])
              setDraft(drafts.current.get(provider) ?? emptyDraft)
              drafts.current.delete(provider)
              fail('')
            }
          }}
        />
      </aside>
      <section
        className={'page agent' + (dropping ? ' dropping' : '')}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = locked ? 'none' : 'copy'
          setDropping(!locked)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={(e) => {
          setDropping(false)
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          attach(Array.from(e.dataTransfer.files))
        }}
      >
        {sidebar && (
          <div className="row documentAgentHead">
            <Bot className="accent" />
            <h2>文档 Agent</h2>
            <small className="grow">主项目</small>
            <button className="icon" title="新对话" disabled={locked} onClick={() => select()}>
              <SquarePen />
            </button>
            <button className="icon" title="在 Agent 页打开主项目对话" onClick={sidebar.expand}>
              <Maximize2 />
            </button>
            <button className="icon" title="收起文档 Agent" onClick={sidebar.close}>
              <X />
            </button>
          </div>
        )}
        <div className="row conversationHead">
          {!sidebar && collapsed && (
            <button className="icon" title="显示对话列表" onClick={() => collapse(false)}>
              <PanelLeftOpen />
            </button>
          )}
          {sidebar && items.length ? (
            <select
              className="grow"
              aria-label="切换主项目对话"
              title={active?.title || '切换主项目对话'}
              disabled={locked}
              value={sessionId ?? ''}
              onChange={(e) => select(e.target.value || undefined, false)}
            >
              <option value="">新对话</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · {item.id.startsWith('chatgpt-') ? 'ChatGPT' : 'DeepSeek'}
                </option>
              ))}
            </select>
          ) : (
            <h2 className="grow ellipsis" title={active?.title}>
              {active?.title ?? (busy ? '处理中…' : '新对话')}
            </h2>
          )}
          {!sidebar && collapsed && (
            <button className="icon" title="新对话" disabled={locked} onClick={() => select()}>
              <SquarePen />
            </button>
          )}
          <select
            disabled={locked}
            aria-label="模型"
            value={model}
            onChange={(e) => {
              const next = e.target.value
              if ((next === 'chatgpt') !== chatgpt) {
                switchDraft(next === 'chatgpt' ? 'ChatGPT' : 'DeepSeek')
                remember()
                setMessages([])
                fail('')
              }
              setModel(next)
              store(modelKey, next)
            }}
          >
            <option value="chatgpt">ChatGPT · Codex</option>
            <option value="deepseek-flash">DeepSeek V4.1 Flash</option>
            <option value="deepseek-v4-pro">DeepSeek V4 Pro</option>
          </select>
          <button
            className="icon"
            title={chatgpt ? 'ChatGPT 登录与账号' : '配置 DeepSeek API'}
            onClick={() => configure(chatgpt)}
          >
            <KeyRound />
          </button>
          <button className="secondary" hidden={inSidebar} onClick={() => tools(p)}>
            <Cable />
            MCP 配置
          </button>
        </div>
        {error && (
          <p className="red" role="alert">
            {error}
          </p>
        )}
        <div className="scroll grow chat" ref={log} role="log" aria-live="polite">
          {loading ? (
            <div className="agentIntro">
              <Busy />
            </div>
          ) : !messages.length ? (
            <div className="agentIntro">
              {sidebar ? (
                <>
                  <TextQuote className="accent" />
                  <h2>一起修订文档</h2>
                  <p>
                    选中文字或右击文档即可引用。
                    <br />
                    勾选「生成修改建议」，对比后再决定是否保存。
                  </p>
                </>
              ) : (
                <>
                  <Bot className="accent" />
                  <h2>从 {target.name} 开始</h2>
                  <p>
                    {connected
                      ? 'BRP 已连接，可以直接检查当前场景。'
                      : '可以阅读入口源码、排查编译错误，或在应用启动后检查场景。'}
                  </p>
                </>
              )}
              <div className="row">
                {starters.map(([Icon, title, text]) => (
                  <button
                    className="panel"
                    key={title}
                    onClick={() => {
                      setPrompt(sidebar && prompt ? prompt + '\n' + text : text)
                      box.current?.focus()
                    }}
                  >
                    <Icon />
                    {title}
                    <ArrowUpRight />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <TranscriptView messages={messages} provider={provider} />
          )}
          {busy && (
            <div className="row activity accent">
              <Busy />
              处理中…
            </div>
          )}
        </div>
        <div className="panel composer">
          <div className="row muted">
            <Code2 />
            <label className="targetPicker" title={target.path}>
              <code className="ellipsis">{target.key}</code>
              <ChevronDown />
              <select
                aria-label="对话运行目标"
                disabled={locked}
                value={target.key}
                onChange={(e) => {
                  const t = p.targets.find((t) => t.key === e.target.value)
                  if (t) onTarget(t)
                }}
              >
                {p.targets.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.key}
                  </option>
                ))}
              </select>
            </label>
            <span className="grow" />
            {sidebar && port
              ? null
              : lane
                ? '独立 BRP'
                : connected
                  ? 'BRP · ' + port
                  : !port
                    ? '等待 BRP 端口'
                    : target.harness
                      ? '自动 BRP'
                      : '手动 BRP · ' + port}
            <input
              hidden
              type="file"
              multiple
              ref={picker}
              disabled={locked}
              onChange={(e) => {
                attach(Array.from(e.target.files ?? []))
                e.target.value = ''
              }}
            />
            <button
              className="attachButton"
              title="添加文件或图片 · 最多 8 个，文本合计 256 KiB，单图 5 MiB，总计 10 MiB"
              aria-label="添加文件或图片"
              disabled={locked}
              onClick={() => picker.current?.click()}
            >
              {reading ? <Busy /> : <Paperclip />}
              附件
            </button>
          </div>
          <NoteReferences
            items={references}
            remove={(index) =>
              setDraft({ ...draft, references: references.filter((_, i) => i !== index) })
            }
          />
          <AttachmentList
            items={attachments}
            disabled={locked}
            remove={(index) => {
              fail('')
              setDraft({ ...draft, attachments: attachments.filter((_, i) => i !== index) })
            }}
          />
          {imageBlocked && (
            <small className="attachmentNotice warn" role="alert">
              DeepSeek V4 Pro 不支持图片，请切换到 Flash 或移除图片。
            </small>
          )}
          {tooLong && (
            <small className="attachmentNotice warn" role="alert">
              消息和引用合计超过 100,000 字节，请缩短内容后再发送。
            </small>
          )}
          {!sidebar && art !== 'off' && !prompt && !locked && !attachments.length && (
            <button
              className="artPrompt"
              onClick={() => {
                setPrompt(
                  '用 Blender 创作一棵低多边形松树，' +
                    (art === 'computer' ? '在专用视口中检查造型后导出 GLB，' : '导出 GLB，') +
                    '导入当前项目，在 3D 场景中加载，并对当前目标运行 Cargo 检查。',
                )
                box.current?.focus()
              }}
            >
              <ArrowUpRight />
              试试创作低多边形松树
            </button>
          )}
          <textarea
            ref={box}
            rows={3}
            value={prompt}
            disabled={loading}
            placeholder={
              dropping
                ? '松开以添加附件'
                : sidebar
                  ? '提问，或描述要修改的内容…'
                  : '描述任务，拖入文件或粘贴截图…'
            }
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => {
              if (!e.clipboardData.files.length) return
              e.preventDefault()
              attach(Array.from(e.clipboardData.files))
            }}
            onKeyDown={(e) => {
              if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className="row permissionRow">
            <label
              className="row"
              title={
                sidebar
                  ? '本轮仅可提出 Markdown 修改，接受后才写入主项目'
                  : 'Markdown 修改需在文档页接受，其他文件可直接编辑'
              }
            >
              <input
                type="checkbox"
                checked={edit}
                disabled={locked}
                onChange={(e) => {
                  if (sidebar) return setDocumentEdit(e.target.checked)
                  setEdit(e.target.checked)
                  if (!e.target.checked) setArt('off')
                }}
              />
              {sidebar ? '生成修改建议' : '允许编辑文件'}
            </label>
            <label
              className="row"
              hidden={inSidebar}
              title="允许修改组件、创建和删除实体、暂停、单步和模拟输入。删除实体可能同时删除子实体。"
            >
              <input
                type="checkbox"
                checked={control}
                disabled={locked}
                onChange={(e) => setControl(e.target.checked)}
              />
              允许控制场景
            </label>
            <button
              className="artButton"
              hidden={inSidebar}
              disabled={locked}
              aria-pressed={art !== 'off'}
              title="美术工具 · Blender、FFmpeg 与 Computer Use"
              onClick={() => setShowArt(true)}
            >
              <Palette />
              {art === 'computer' ? '美术 + 视口' : art === 'assets' ? '本轮美术' : '美术工具'}
            </button>
            <span className="grow" />
            {busy || pendingId ? (
              <button
                className="danger"
                onClick={() =>
                  invoke('agent_stop', { lane, taskId: busy ? taskId.current : pendingId }).catch((e) =>
                    add({ kind: 'error', text: String(e) }),
                  )
                }
              >
                <Square />
                停止
              </button>
            ) : (
              <button className="primary" disabled={!canSend} onClick={send}>
                <ArrowUp />
                发送<kbd>Ctrl ↵</kbd>
              </button>
            )}
          </div>
        </div>
        <small className="row">
          {sidebar ? (
            <>消息、引用、附件及工具结果会发给 {provider}。请勿附带密钥。</>
          ) : (
            <>
              任务、引用、附件和工具读取的内容（含游戏截图）会发送给 {provider}。请勿附带密钥。
              <span className="grow" />
              {chatgpt ? 'Codex · 0.180.0' : 'DSH · 0.4.0-rc.1'}
            </>
          )}
        </small>
      </section>
    </div>
  )
}
