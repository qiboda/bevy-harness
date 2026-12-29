import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  FileDiff,
  FileText,
  Link2,
  PanelLeft,
  RefreshCw,
  Search,
  TextQuote,
  X,
} from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  foamLinks,
  imagePath,
  resolver,
  wikiLink,
  type DocumentPanel,
  type NoteReference,
  type Note,
  type Location,
  type NoteCatalog,
} from './foam'
import { action, copy, selectedText, useContextMenu } from './ContextMenu'
import { DocumentReviewPanel, useDocumentReviews } from './DocumentReview'
import { readPosition, rememberPosition } from './navigation'
import { invoke } from './types'
import { Busy, CopyButton } from './ui'

function Illustration({ path, alt }: { path: string; alt: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [url, show] = useState('')
  const [error, fail] = useState(false)
  useEffect(() => {
    let disposed = false
    let blob = ''
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || disposed) return
      observer.disconnect()
      invoke<ArrayBuffer>('foam_image', { path })
        .then((bytes) => {
          if (disposed) return
          blob = URL.createObjectURL(new Blob([bytes]))
          show(blob)
        })
        .catch(() => fail(true))
    })
    observer.observe(box.current!)
    return () => {
      disposed = true
      observer.disconnect()
      if (blob) URL.revokeObjectURL(blob)
    }
  }, [path])
  return (
    <span className="noteImage" ref={box} title={path}>
      {error ? (
        '图片不可用 · ' + (alt || path)
      ) : url ? (
        <img src={url} alt={alt} onError={() => fail(true)} />
      ) : (
        <Busy />
      )}
    </span>
  )
}

const Document = memo(function Document({
  note,
  files,
  jump,
}: {
  note: Note
  files: Note[]
  jump: (where: Location) => void
}) {
  const resolve = useMemo(() => resolver(files), [files])
  return (
    <article className="answer noteText">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm, foamLinks]}
        components={{
          a: ({ href, children }) => {
            const dest = href && resolve(note.path, href)
            return dest ? (
              <button
                className="noteLink"
                title={dest.path}
                data-note={dest.path}
                data-section={dest.section}
                onClick={() => jump(dest)}
              >
                {children}
              </button>
            ) : (
              <span
                className="noteMissing"
                title={href?.startsWith('#foam/') ? '文档不存在或有同名文件' : href}
              >
                {children}
              </span>
            )
          },
          img: ({ src, alt }) => {
            const path = typeof src === 'string' && imagePath(note.path, src)
            return path ? (
              <Illustration key={path} path={path} alt={alt ?? ''} />
            ) : (
              <span className="muted">{alt || '外部图片'}</span>
            )
          },
          table: ({ children }) => (
            <div className="tableWrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {note.text}
      </Markdown>
      {!note.text.trim() && <p>这篇文档还没有正文。</p>}
    </article>
  )
})

type Props = {
  root: string
  visible: boolean
  searchRef: RefObject<HTMLInputElement | null>
  agentOpen: boolean
  setPanel: (panel?: DocumentPanel) => void
  documentRevision: number
  agentBusy: boolean
  onReviewCount: (n: number) => void
}

const empty: Location = { path: '', section: '' }
function articleSelection(body: HTMLElement | null) {
  const selection = window.getSelection()
  if (
    selection?.rangeCount &&
    !selection.isCollapsed &&
    body?.contains(selection.getRangeAt(0).commonAncestorContainer)
  )
    return selection
}

export const FoamPage = memo(function FoamPage({
  root,
  visible,
  searchRef,
  agentOpen,
  setPanel,
  documentRevision,
  agentBusy,
  onReviewCount,
}: Props) {
  const menu = useContextMenu()
  const [notes, setNotes] = useState<Note[]>([])
  const [busy, wait] = useState(true)
  const [truncated, limit] = useState(false)
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const reviews = useDocumentReviews(visible, agentBusy, revision, documentRevision, onReviewCount)
  const { open: openReview, current } = reviews
  const [notice, notify] = useState<{ path: string; text: string }>()
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => notify(undefined), 3500)
    return () => clearTimeout(timer)
  }, [notice])
  const [query, search] = useState('')
  const [location, select] = useState(() => {
    const saved = readPosition('document', root)
    return typeof saved?.path === 'string' && typeof saved.section === 'string' ? saved : empty
  })
  const [trail, remember] = useState<Location[]>([])
  const [linked, showLinks] = useState(true)
  const [pane, setPane] = useState<'list' | 'links'>()
  const [selected, setSelected] = useState(false)
  const linksVisible = agentOpen ? pane === 'links' : linked
  const article = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setPane(undefined)
    if (!visible) return
    const selection = () => setSelected(!!articleSelection(article.current))
    const searchNotes = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        openReview()
        if (agentOpen) setPane('list')
      }
    }
    selection()
    document.addEventListener('selectionchange', selection)
    window.addEventListener('keydown', searchNotes)
    return () => {
      document.removeEventListener('selectionchange', selection)
      window.removeEventListener('keydown', searchNotes)
    }
  }, [visible, agentOpen, openReview])
  useEffect(() => {
    if (!visible) return
    let disposed = false
    wait(true)
    fail('')
    const worker = new Worker(new URL('./foam.worker.ts', import.meta.url), { type: 'module' })
    const failed = (e: unknown) => {
      if (disposed) return
      fail(String(e))
      wait(false)
      worker.terminate()
    }
    worker.onerror = () => failed('无法加载 Foam 文档索引。')
    invoke<NoteCatalog>('foam_notes')
      .then((data) => {
        if (disposed) return
        worker.onmessage = ({ data: result }: MessageEvent<{ notes: Note[]; error?: string }>) => {
          if (disposed) return
          if (result.error) return failed(result.error)
          setNotes(result.notes)
          // Keep the open document even if a new overview moves to the top on refresh.
          const first = result.notes[0]
          if (first) select((prev) => (prev.path ? prev : { path: first.path, section: '' }))
          limit(data.truncated)
          wait(false)
          worker.terminate()
        }
        worker.postMessage(data.notes)
      })
      .catch(failed)
    return () => {
      disposed = true
      worker.terminate()
    }
  }, [visible, revision, documentRevision])
  const byPath = useMemo(() => new Map(notes.map((note) => [note.path, note])), [notes])
  const note = byPath.get(location.path) ?? notes[0]
  useEffect(() => {
    if (note)
      rememberPosition('document', root, {
        path: note.path,
        section: note.path === location.path ? location.section : '',
      })
  }, [root, note, location])
  const term = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      notes.filter(
        (entry) =>
          !term || [entry.path, entry.title, entry.text].some((v) => v.toLowerCase().includes(term)),
      ),
    [notes, term],
  )
  const jump = useCallback(
    (next: Location) => {
      setPane(undefined)
      if (note && (note.path !== next.path || location.section !== next.section))
        remember((list) => [...list.slice(-49), { path: note.path, section: location.section }])
      select(next)
    },
    [note, location],
  )
  useEffect(() => {
    const body = article.current
    if (!body) return
    body.scrollTop = 0
    if (location.section && location.path === note?.path) {
      const slug = (s: string) =>
        s
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_\s-]/gu, '')
          .replace(/\s+/g, '-')
      const heading = [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(
        (el) => slug(el.textContent ?? '') === slug(location.section),
      )
      heading?.scrollIntoView({ block: 'start' })
    }
  }, [visible, location, note?.path])
  if (!visible) return null
  const back = () => {
    select(trail.at(-1)!)
    remember(trail.slice(0, -1))
  }
  const reload = () => refresh((n) => n + 1)
  const openAgent = (reference?: NoteReference, defaultOnly = false) => {
    setPane(undefined)
    setPanel({ reference, defaultOnly })
  }
  const cite = () => {
    const quote = articleSelection(article.current)?.toString().trim() || undefined
    openAgent(note ? { path: note.path, section: '', quote } : undefined, !agentOpen && !quote)
  }
  return (
    <section
      className={'foamPage' + (agentOpen ? ' withAgent' : '')}
      onContextMenu={(e) => {
        if (current) return
        const target = e.target as Element
        const link = target.closest<HTMLElement>('[data-note]')?.dataset
        const file = link?.note ? byPath.get(link.note) : note
        const heading = target.closest('.noteText :is(h1,h2,h3,h4,h5,h6)')
        const section = (link ? link.section : heading?.textContent?.trim()) || ''
        const dest = file && { path: file.path, section }
        const quote = articleSelection(article.current) && selectedText(e)?.trim()
        menu(
          e,
          file?.title || '游戏文档',
          [
            dest &&
              link &&
              (file !== note || !!section) &&
              action(BookOpen, '打开文档', () => jump(dest)),
            !link && trail.length > 0 && action(ArrowLeft, '返回上一篇文档', back),
            note &&
              quote &&
              action(TextQuote, '引用选文到 Agent', () =>
                openAgent({ path: note.path, section: '', quote }),
              ),
            dest &&
              action(Bot, section ? '引用章节到 Agent' : '引用文档到 Agent', () => openAgent(dest)),
          ],
          [
            dest && copy(section ? '复制章节双链' : '复制文档双链', wikiLink(dest), Link2),
            copy('复制文档路径', file?.path),
            copy('复制 Markdown 正文', file?.text),
          ],
          [!busy && action(RefreshCw, '刷新文档', reload)],
        )
      }}
    >
      <div className="heading">
        <button
          className="icon noteListToggle"
          hidden={!!current}
          title="文档列表 (Ctrl+K)"
          aria-expanded={pane === 'list'}
          onClick={() => setPane(pane === 'list' ? undefined : 'list')}
        >
          <PanelLeft />
        </button>
        <h1>游戏文档</h1>
        <span className="chip">Foam</span>
        <span className="grow" />
        {truncated && !current && (
          <small className="warn" title="文件过大、格式不支持或超出扫描上限">
            部分文档未加载
          </small>
        )}
        {reviews.items.length > 0 && (
          <button
            className="secondary reviewToggle"
            aria-pressed={!!current}
            onClick={() => openReview(current ? undefined : reviews.items[0].id)}
          >
            <FileDiff />
            待审阅 {reviews.items.length}
          </button>
        )}
        <button className="secondary" disabled={busy} onClick={reload}>
          {busy ? <Busy /> : <RefreshCw />}刷新
        </button>
        <button
          className="secondary"
          aria-pressed={agentOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (agentOpen ? setPanel() : current ? openAgent() : cite())}
          title={
            agentOpen
              ? '收起文档 Agent，保留对话和草稿'
              : current
                ? '打开主项目对话'
                : '打开主项目对话，引用选文或当前文档'
          }
        >
          <Bot />
          文档 Agent
        </button>
      </div>
      {(error || reviews.error) && (
        <p className="red" role="alert">
          {error || reviews.error}
        </p>
      )}
      {notice && notice.path !== current?.path && (
        <small className="ellipsis accent" role="status" title={notice.text}>
          {notice.text}
        </small>
      )}
      {current && (
        <DocumentReviewPanel
          key={current.id + ':' + revision}
          current={current}
          items={reviews.items}
          open={openReview}
          resolved={(item, accepted) => {
            reviews.remove(item.id)
            notify({
              path: item.path,
              text:
                (accepted ? '已接受修改' : '已拒绝修改') +
                ' · ' +
                (item.lane ? '工作区 ' + item.lane + ' · ' : '') +
                item.path,
            })
            if (accepted && !item.lane && item.path !== note?.path)
              jump({ path: item.path, section: '' })
            reload()
          }}
        />
      )}
      <div className="panel noteBrowser" hidden={!!current}>
        {agentOpen && pane === 'list' && (
          <button
            className="noteListShade"
            aria-label="收起文档列表"
            onClick={() => setPane(undefined)}
          />
        )}
        <div className={'noteList' + (pane === 'list' ? ' open' : '')}>
          <div className="search">
            <Search />
            <input
              ref={searchRef}
              placeholder="搜索文档和正文"
              aria-label="搜索文档和正文"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (query) search('')
                  else setPane(undefined)
                }
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length)
                  jump({ path: matches[0].path, section: '' })
              }}
            />
            {query && (
              <button className="icon" title="清除搜索" onClick={() => search('')}>
                <X />
              </button>
            )}
          </div>
          <div className="row noteCount">
            <small>{term ? '搜索结果' : '工作区文档'}</small>
            <span className="grow" />
            <small>{matches.length}</small>
          </div>
          <div className="scroll grow">
            {!matches.length && !!notes.length && <small>没有匹配的文档</small>}
            {matches.map((file) => (
              <button
                className="row noteEntry"
                key={file.path}
                data-note={file.path}
                aria-current={file === note ? 'page' : undefined}
                title={file.path}
                onClick={() => jump({ path: file.path, section: '' })}
              >
                <FileText />
                <span className="grow">
                  <b className="ellipsis">{file.title}</b>
                  <small className="ellipsis">{file.path}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
        {note ? (
          <div className="noteMain">
            <div className="row toolbar">
              <button className="icon" title="返回上一篇文档" disabled={!trail.length} onClick={back}>
                <ArrowLeft />
              </button>
              <code className="grow ellipsis" title={note.path}>
                {note.path}
              </code>
              <CopyButton text={note.path} title="复制文档路径" />
              {(agentOpen || selected) && (
                <button
                  className="secondary citeNote"
                  title={selected ? '引用所选文字和文档路径到 Agent' : '引用当前文档路径到 Agent'}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={cite}
                >
                  <TextQuote />
                  {selected ? '引用选文' : '引用本文'}
                </button>
              )}
              <button
                className="secondary"
                aria-pressed={linksVisible}
                onClick={() =>
                  agentOpen ? setPane(linksVisible ? undefined : 'links') : showLinks(!linked)
                }
              >
                <Link2 />
                关联 {note.links.length + note.backlinks.length}
              </button>
            </div>
            <div className="noteContent">
              <div className="scroll grow" ref={article}>
                <Document key={note.path + revision} note={note} files={notes} jump={jump} />
              </div>
              {linksVisible && (
                <div className="noteConnections scroll">
                  {(['backlinks', 'links'] as const).map((key) => (
                    <div key={key}>
                      <h2>
                        {key === 'backlinks' ? '反向链接' : '本文链接'} <small>{note[key].length}</small>
                      </h2>
                      {!note[key].length && <small>暂无</small>}
                      {note[key].map((path) => (
                        <button
                          key={path}
                          data-note={path}
                          className="row"
                          title={path}
                          onClick={() => jump({ path, section: '' })}
                        >
                          <span className="grow ellipsis">{byPath.get(path)?.title}</span>
                          <ArrowUpRight />
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="empty">
            {busy ? (
              <>
                <Busy />
                正在读取工作区文档…
              </>
            ) : (
              <>
                <BookOpen />
                <h2>{error ? '无法读取文档' : '还没有游戏文档'}</h2>
                <p>
                  可以让 Agent 从 <code>docs/index.md</code> 开始，用 <code>[[核心玩法]]</code>{' '}
                  串联设计文档。
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  )
})
