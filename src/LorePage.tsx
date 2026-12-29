import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  Check,
  FileDiff,
  MessageSquareQuote,
  GitBranch,
  GitMerge,
  GitCommitHorizontal,
  History,
  RefreshCw,
  FolderPlus,
  Terminal,
} from 'lucide-react'
import { invoke, type Project } from './types'
import { Busy, CopyButton, Modal } from './ui'
import { loreDiff, type LoreStatus } from './lore'
import type { SourceQuote } from './attachments'
import './lore.css'

type Scope = { root: string; lane: string | null }
type Preview = { path: string; revision?: never } | { path: null; revision: string }
type Copy = { key: string; root: string }
const actions: Record<string, string> = { add: '新增', modify: '修改', delete: '删除', rename: '重命名' }
const install = 'npm run lore:install'
const maxFiles = 4096
const LoreMerge = lazy(() => import('./LoreMergePanel'))

type Quote = (quotes: SourceQuote[]) => void

export function LoreDifference({ scope, view, quote }: { scope: Scope; view: Preview; quote?: Quote }) {
  const [diff, show] = useState<ReturnType<typeof loreDiff>>()
  const content = useRef<HTMLDivElement>(null)
  const [error, fail] = useState('')
  const { root, lane } = scope
  const { path, revision } = view
  const quoteDiff =
    quote && diff?.blocks.some((b) => b.kind !== 'context')
      ? () =>
          quote([
            {
              kind: 'diff',
              path: path ?? '检查点 ' + revision,
              text: diff.blocks.map((block) => block.text).join(''),
            },
          ])
      : undefined
  useEffect(() => {
    let ignore = false
    invoke<string>('lore_diff', { root, lane, path, revision })
      .then((text) => {
        if (!ignore) show(loreDiff(text))
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, lane, path, revision])
  useEffect(() => {
    if (content.current?.closest('dialog')) content.current.focus()
  }, [diff])
  return (
    <section
      className="panel"
      aria-label="版本差异"
      onKeyDown={(e) => {
        if (quoteDiff && e.ctrlKey && e.key.toLowerCase() === 'l' && !e.shiftKey && !e.altKey) {
          e.preventDefault()
          if (!e.repeat) quoteDiff()
        }
      }}
    >
      <div className="toolbar row">
        <FileDiff />
        <code className="ellipsis grow" title={path ?? revision}>
          {path ?? '检查点 ' + revision.slice(0, 12)}
        </code>
        {diff && (
          <>
            <code className="accent">+{diff.added}</code>
            <code className="red">−{diff.removed}</code>
          </>
        )}
        {quoteDiff && (
          <button className="icon" title="引用差异到 Agent (Ctrl+L)" onClick={quoteDiff}>
            <MessageSquareQuote />
          </button>
        )}
        <CopyButton text={path ?? revision} title={path ? '复制文件路径' : '复制版本号'} />
      </div>
      {error ? (
        <p className="errorBar" role="alert">
          {error}
        </p>
      ) : diff?.blocks.length ? (
        <div className="loreDiff grow scroll" tabIndex={0} ref={content}>
          <pre>
            {diff.blocks.map((b, i) => (
              <span className={b.kind} key={i}>
                {b.text}
              </span>
            ))}
          </pre>
        </div>
      ) : (
        <div className="empty grow">{diff ? '没有可显示的文本差异' : <Busy />}</div>
      )}
    </section>
  )
}

export function LorePage({
  project,
  updateVersion,
  quote,
  mergeBusy,
  setMerging,
  reloadProject,
}: {
  project: Project
  updateVersion: (root: string, branch: string, revision: string) => void
  quote: Quote
  mergeBusy: boolean
  setMerging: (value: boolean) => void
  reloadProject: () => void
}) {
  const [copies, list] = useState<Copy[]>([])
  const [copiesError, failCopies] = useState('')
  const [lane, choose] = useState('')
  const [reload, refresh] = useState(0)
  const [status, update] = useState<LoreStatus>()
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const [notice, notify] = useState('')
  const [view, preview] = useState<Preview>()
  const [checked, select] = useState(() => new Set<string>())
  const [message, edit] = useState('')
  const [recover, setRecover] = useState(false)
  const [comparing, compare] = useState(false)
  const [name, rename] = useState('')
  const scope = { root: project.root, lane: lane || null }
  const directory = lane ? copies.find((c) => c.key === lane)?.root : project.root
  const changes = status?.changes ?? []
  const blocked = !!status?.blocked
  const canCommit = !busy && !blocked && !!message.trim() && !!checked.size && checked.size <= maxFiles
  const switchWorkspace = (key: string) => {
    // Clear the old selection before rendering any requests for the new workspace.
    update(undefined)
    notify('')
    preview(undefined)
    edit('')
    choose(key)
  }
  useEffect(() => {
    if (!lane && status?.enabled && status.available) {
      updateVersion(
        project.root,
        status.branch,
        /^0+$/.test(status.revision) ? '' : status.revision.slice(0, 10),
      )
    }
  }, [lane, status, project.root, updateVersion])

  // Keep other workspaces accessible if Lore cannot open one of the repositories.
  useEffect(() => {
    let ignore = false
    failCopies('')
    invoke<Copy[]>('agent_copies')
      .then((items) => {
        if (!ignore) list(items)
      })
      .catch((e) => {
        if (!ignore) failCopies('无法读取工作区列表 · ' + String(e))
      })
    return () => {
      ignore = true
    }
  }, [project.root, reload])

  useEffect(() => {
    let ignore = false
    wait(true)
    fail('')
    preview(undefined)
    select(new Set())
    update(undefined)
    invoke<LoreStatus>('lore_status', { root: project.root, lane: lane || null })
      .then((result) => {
        if (!ignore) update(result)
      })
      .catch((e) => {
        if (!ignore) fail(String(e))
      })
      .finally(() => {
        if (!ignore) wait(false)
      })
    return () => {
      ignore = true
    }
  }, [project.root, lane, reload])

  const save = async () => {
    if (!status?.available || busy || blocked || (status.enabled && !canCommit)) return
    wait(true)
    fail('')
    notify('')
    try {
      const next = status.enabled
        ? await invoke<LoreStatus>('lore_commit', {
            ...scope,
            paths: [...checked],
            message: message.trim(),
            revision: status.revision,
          })
        : await invoke<LoreStatus>('lore_init', scope)
      update(next)
      preview(undefined)
      select(new Set())
      edit('')
      notify(status.enabled ? '已创建本机检查点' : '已启用本机 Lore')
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }

  const fork = async () => {
    if (!view?.revision || lane || busy) return
    wait(true)
    fail('')
    try {
      const copy = await invoke<Copy>('lore_fork', {
        root: project.root,
        revision: view.revision,
        key: name,
      })
      list((items) => [...items, copy])
      switchWorkspace(copy.key)
      setRecover(false)
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }

  if (comparing) {
    return (
      <section className="page lorePage">
        <Suspense fallback={<Busy />}>
          <LoreMerge
            root={project.root}
            copies={copies}
            initialLane={lane}
            close={() => compare(false)}
            busy={mergeBusy}
            setMerging={setMerging}
            merged={(result) => {
              compare(false)
              switchWorkspace('')
              notify(result)
              refresh((n) => n + 1)
              reloadProject()
            }}
          />
        </Suspense>
      </section>
    )
  }

  return (
    <section className="page lorePage">
      <div className="heading">
        <h1>版本</h1>
        <select
          aria-label="版本工作区"
          value={lane}
          disabled={busy}
          title={directory}
          onChange={(e) => switchWorkspace(e.target.value)}
        >
          <option value="">主项目</option>
          {copies.map((c) => (
            <option key={c.key} value={c.key}>
              工作区 · {c.key}
            </option>
          ))}
        </select>
        {status?.enabled && (
          <span className="row ellipsis" title={status.revision}>
            <GitBranch className="accent" />
            <code className="ellipsis">
              {status.branch}
              {status.revision && !/^0+$/.test(status.revision) && ' · ' + status.revision.slice(0, 10)}
            </code>
          </span>
        )}
        <small className="grow ellipsis" title={directory}>
          {status?.enabled ? 'Lore · 本机' : directory}
        </small>
        {notice && (
          <small className="accent" role="status">
            <Check /> {notice}
          </small>
        )}
        {!!copies.length && (
          <button className="secondary" onClick={() => compare(true)} disabled={busy}>
            <GitMerge />
            分支合并
          </button>
        )}
        <button
          className="secondary"
          onClick={() => {
            notify('')
            refresh((n) => n + 1)
          }}
          disabled={busy}
        >
          {busy ? <Busy /> : <RefreshCw />}刷新
        </button>
      </div>
      {recover && (
        <Modal
          title="从检查点恢复到新工作区"
          close={() => {
            setRecover(false)
            fail('')
          }}
          locked={busy}
        >
          <form
            className="baselineForm"
            onSubmit={(e) => {
              e.preventDefault()
              fork()
            }}
          >
            <p>
              将主项目检查点 <code>{view?.revision?.slice(0, 10)}</code>{' '}
              恢复到同级新目录，保留当前目录及未提交修改。新工作区使用独立的 Lore 分支，可在 Agent
              页打开。
            </p>
            <label>
              工作区名称
              <input
                autoFocus
                required
                pattern="[a-z0-9_\-]+"
                maxLength={36}
                placeholder="如 replay"
                value={name}
                onChange={(e) => rename(e.target.value.toLowerCase())}
                disabled={busy}
              />
            </label>
            <code>
              {project.root}-agent-{name || '…'}
            </code>
            {error && (
              <span role="alert" className="red">
                {error}
              </span>
            )}
            <button className="primary" disabled={busy || !name}>
              {busy ? <Busy /> : <FolderPlus />}恢复到新工作区
            </button>
          </form>
        </Modal>
      )}
      {!recover && (error || copiesError) && (
        <div className="errorBar" role="alert">
          {error || copiesError}
        </div>
      )}
      {status?.blocked && (
        <p className="warn loreBlocked scroll" role="alert">
          {status.blocked}
        </p>
      )}
      {!status ? (
        <div className="empty grow">{busy ? <Busy /> : '无法读取版本状态，请刷新重试。'}</div>
      ) : !status.available ? (
        <section className="panel loreSetup scroll">
          <h2 className="row">
            <Terminal className="accent" />
            未找到 Lore CLI
          </h2>
          <p>在工作台源码根目录运行以下命令，或将 Lore CLI 0.16.0 加入 PATH 后重启工作台。</p>
          <div className="row">
            <code className="grow">{install}</code>
            <CopyButton text={install} label="复制命令" />
          </div>
          <p>安装后点击“刷新”。Lore 可在本机离线使用，无需连接服务器。</p>
        </section>
      ) : !status.enabled ? (
        <section className="panel loreSetup scroll">
          <h2 className="row">
            <GitBranch className="accent" />
            在此工作区启用 Lore
          </h2>
          <p>
            勾选变更文件，保存为本机检查点，随时查看版本间的差异。新建的 Agent 工作区各自使用独立分支。
          </p>
          <code>{directory}</code>
          <p>仅在本机初始化，不覆盖已有配置。工作台不会自动上传项目或版本历史。</p>
          <button className="primary" disabled={busy || blocked} onClick={save}>
            {busy ? <Busy /> : <GitBranch />}启用本机 Lore
          </button>
        </section>
      ) : (
        <div className="loreGrid grow">
          <section className="panel loreFiles">
            <div className="toolbar row">
              <input
                type="checkbox"
                aria-label="选择全部变更"
                disabled={busy || blocked || !changes.length || changes.length > maxFiles}
                checked={!!changes.length && checked.size === changes.length}
                ref={(el) => {
                  if (el) el.indeterminate = checked.size > 0 && checked.size < changes.length
                }}
                onChange={(e) => select(new Set(e.target.checked ? changes.map((c) => c.path) : []))}
              />
              <h2 className="grow">文件变更</h2>
              <small>
                已选 {checked.size} / {changes.length}
              </small>
            </div>
            <div className="grow scroll">
              {!changes.length && <div className="empty">工作区没有变更</div>}
              {changes.map(({ path, action, staged }) => (
                <div className="row loreFile" key={path}>
                  <input
                    type="checkbox"
                    aria-label={'选择 ' + path}
                    disabled={busy || blocked}
                    checked={checked.has(path)}
                    onChange={(e) => {
                      const next = new Set(checked)
                      if (e.target.checked) {
                        next.add(path)
                        preview({ path })
                      } else next.delete(path)
                      select(next)
                    }}
                  />
                  <button
                    className="grow"
                    aria-pressed={view?.path === path}
                    title={path}
                    onClick={() => preview({ path })}
                  >
                    <span className="ellipsis grow">{path}</span>
                    <small className={action === 'add' ? 'accent' : action === 'delete' ? 'red' : ''}>
                      {staged && '已暂存 · '}
                      {actions[action] ?? action}
                    </small>
                  </button>
                </div>
              ))}
            </div>
            <form
              className="loreForm"
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <input
                aria-label="检查点说明"
                placeholder="简要说明本次变更"
                maxLength={240}
                disabled={busy || blocked}
                value={message}
                onChange={(e) => edit(e.target.value)}
              />
              <button className="primary" disabled={!canCommit}>
                {busy ? <Busy /> : <GitCommitHorizontal />}创建检查点
              </button>
              <small className={checked.size > maxFiles ? 'warn' : ''}>
                {changes.length > maxFiles
                  ? '每次最多选择 4096 个文件'
                  : '只提交勾选的文件，不自动上传。'}
              </small>
            </form>
          </section>
          {view ? (
            <LoreDifference
              key={JSON.stringify(view)}
              scope={scope}
              view={view}
              quote={lane ? undefined : quote}
            />
          ) : (
            <section className="panel empty">
              <FileDiff />
              点击文件名或下方的检查点查看差异
            </section>
          )}
          <section className="panel">
            <div className="toolbar row">
              <History />
              <h2 className="grow">最近检查点</h2>
              {!lane && view?.revision && (
                <button
                  className="secondary"
                  disabled={busy || blocked}
                  onClick={() => {
                    rename('')
                    fail('')
                    setRecover(true)
                  }}
                >
                  <FolderPlus />
                  恢复到新工作区
                </button>
              )}
            </div>
            <div className="loreHistory scroll grow">
              {!status.history.length && <div className="empty">尚未创建检查点</div>}
              {status.history.map(({ number, revision, message }) => (
                <button
                  key={revision}
                  className="row"
                  aria-pressed={view?.revision === revision}
                  title={revision + ' · ' + message}
                  onClick={() => preview({ path: null, revision })}
                >
                  <small>#{number}</small>
                  <span className="ellipsis grow">{message}</span>
                  <code>{revision.slice(0, 10)}</code>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
    </section>
  )
}
