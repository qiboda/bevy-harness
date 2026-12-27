import { useState, useEffect, useRef, type RefObject } from 'react'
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
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { invoke, read, store, type Project, type Target } from './types'
import { Busy, CopyButton } from './ui'
import { Conversations, type Conversation } from './Conversations'

type Message = {
  kind: 'user' | 'final' | 'error' | 'progress' | 'tool' | 'result' | 'warning'
  text: string
  sessionId?: string
}
type Transcript = { messages: Message[]; model: string | null; target: string | null }
const suggestions = [
  [Code2, '梳理游戏逻辑', '阅读当前目标入口和相关模块，说明插件、资源和系统如何协作，列出关键文件。'],
  [PanelTop, '检查编译问题', '对当前目标运行 Cargo 检查，读取日志，定位首个错误并给出修复建议。'],
  [Boxes, '检查运行场景', '通过 BRP 读取当前运行场景，汇总主要实体、摄像机和诊断数据。'],
] as const

function TranscriptView({ messages, provider }: { messages: Message[]; provider: string }) {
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
        <div key={i} className={'chatLine ' + m.kind}>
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
        </div>
      )
    }
    return (
      <div key={i} className={'row activity ' + (m.kind === 'warning' ? 'warn' : '')}>
        {m.kind === 'tool' && <Wrench />}
        {m.text}
      </div>
    )
  })
}

type Props = {
  visible: boolean
  p: Project
  searchRef: RefObject<HTMLInputElement | null>
  apiKey: string
  onBusy: (busy: boolean) => void
  onTarget: (t: Target) => void
  connected: boolean
  target: Target
  port: number
  tools: () => void
  configure: (chatgpt: boolean) => void
  refreshProject: () => Promise<void>
}
export function Agent({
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
}: Props) {
  const [collapsed, collapse] = useState(false)
  const modelKey = 'agent:model:' + p.root
  const [model, setModel] = useState(() => read(modelKey, 'deepseek-flash'))
  const chatgpt = model === 'chatgpt'
  const provider = chatgpt ? 'ChatGPT' : 'DeepSeek'
  const [prompt, setPrompt] = useState('')
  const [edit, setEdit] = useState(false)
  const [control, setControl] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, load] = useState(false)
  const [error, fail] = useState('')
  const [sessionId, session] = useState<string>()
  const [items, setItems] = useState<Conversation[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const log = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const drafts = useRef(new Map<string, string>())
  const initialized = useRef(false)
  const lastKey = 'agent:last:' + p.root
  const active = items.find((s) => s.id === sessionId)
  const locked = busy || loading
  const add = (m: Message) => setMessages((prev) => [...prev, m])
  const remember = (id?: string) => {
    session(id)
    store(lastKey, id ?? '')
  }

  const select = async (id?: string, restoreTarget = true) => {
    if (locked || (id && id === sessionId)) return
    fail('')
    load(true)
    try {
      const data = id ? await invoke<Transcript>('agent_session', { id }) : null
      if (sessionId || id) drafts.current.set(sessionId ?? '', prompt)
      else drafts.current.delete('')
      remember(id)
      setMessages(data?.messages ?? [])
      setPrompt(drafts.current.get(id ?? '') ?? '')
      if (data?.model && ['chatgpt', 'deepseek-flash', 'deepseek-v4-pro'].includes(data.model)) {
        setModel(data.model)
        store(modelKey, data.model)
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
    invoke<Conversation[]>('agent_sessions')
      .then(async (rows) => {
        setItems(rows)
        const last = read<string | null>(lastKey, null)
        const initial = last === null ? rows[0] : rows.find((row) => row.id === last)
        if (initial) await select(initial.id, false)
      })
      .catch((e) => fail(String(e)))
      .finally(() => load(false))
  }, [visible])
  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, visible, loading])

  const send = async () => {
    if (!prompt.trim() || locked || !port) return
    fail('')
    setBusy(true)
    onBusy(true)
    let current = sessionId
    const events = new Channel<Message>()
    events.onmessage = (m) => {
      if (m.sessionId) current = m.sessionId
      add(m)
    }
    add({ kind: 'user', text: prompt.trim() })
    drafts.current.delete(sessionId ?? '')
    setPrompt('')
    try {
      const response = await invoke<Message>('agent_turn', {
        turn: {
          apiKey: chatgpt ? '' : apiKey,
          model,
          edit,
          control,
          prompt: prompt.trim(),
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
      setPrompt((prev) => prev || prompt)
    } finally {
      try {
        if (edit) await refreshProject()
        const rows = await invoke<Conversation[]>('agent_sessions')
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
    if (!visible) return
    const search = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]'))
        collapse(false)
    }
    window.addEventListener('keydown', search)
    return () => window.removeEventListener('keydown', search)
  }, [visible])
  return (
    <div className="agentWorkspace" hidden={!visible}>
      <aside className="sessionsPanel" hidden={collapsed}>
        <div className="row paneHeading">
          <h2>项目对话</h2>
          <small className="count">{items.length}</small>
          <span className="grow" />
          <button className="icon" title="收起对话列表" onClick={() => collapse(true)}>
            <PanelLeftClose />
          </button>
        </div>
        <Conversations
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
              setPrompt('')
              fail('')
            }
          }}
        />
      </aside>
      <section className="page agent">
        <div className="row conversationHead">
          {collapsed && (
            <button className="icon" title="显示对话列表" onClick={() => collapse(false)}>
              <PanelLeftOpen />
            </button>
          )}
          <h2 className="grow ellipsis" title={active?.title}>
            {active?.title ?? (busy ? '处理中…' : '新对话')}
          </h2>
          {collapsed && (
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
                if (sessionId) {
                  drafts.current.set(sessionId, prompt)
                  setPrompt('')
                }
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
          <button className="secondary" onClick={tools}>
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
              <Bot className="accent" />
              <h2>从 {target.name} 开始</h2>
              <p>
                {connected
                  ? 'BRP 已连接，可以直接检查当前场景。'
                  : '可以阅读入口源码、排查编译错误，或在应用启动后检查场景。'}
              </p>
              <div className="row">
                {suggestions.map(([Icon, title, text]) => (
                  <button
                    className="panel"
                    key={title}
                    onClick={() => {
                      setPrompt(text)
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
            {connected
              ? 'BRP · ' + port
              : !port
                ? '等待 BRP 端口'
                : target.harness
                  ? '自动 BRP'
                  : '手动 BRP · ' + port}
          </div>
          <textarea
            ref={box}
            rows={3}
            value={prompt}
            disabled={loading}
            placeholder="描述游戏开发任务，或粘贴报错信息…"
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={edit}
                disabled={locked}
                onChange={(e) => setEdit(e.target.checked)}
              />
              允许编辑文件
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={control}
                disabled={locked}
                onChange={(e) => setControl(e.target.checked)}
              />
              允许控制场景
            </label>
            <span className="grow" />
            {busy ? (
              <button
                className="danger"
                onClick={() =>
                  invoke('agent_stop').catch((e) => add({ kind: 'error', text: String(e) }))
                }
              >
                <Square />
                停止
              </button>
            ) : (
              <button className="primary" disabled={locked || !port || !prompt.trim()} onClick={send}>
                <ArrowUp />
                发送<kbd>Ctrl ↵</kbd>
              </button>
            )}
          </div>
        </div>
        <small className="row">
          任务和工具读取的内容会发送给 {provider}。请只打开可信项目。
          <span className="grow" />
          {chatgpt ? 'Codex · 0.180.0' : 'DSH · 0.4.0-rc.1'}
        </small>
      </section>
    </div>
  )
}
