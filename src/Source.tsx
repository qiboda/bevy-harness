import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  FileCode2,
  MessageSquareQuote,
  TextQuote,
  Maximize2,
  Minimize2,
  RefreshCw,
  Star,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  FileDiff,
  Search,
  CornerUpLeft,
  LocateFixed,
  ChevronDown,
  Braces,
  CodeXml,
  ListTree,
  TextSearch,
  Power,
  Settings2,
  BookOpen,
  Hash,
  X,
} from 'lucide-react'
import {
  type SourceDefinitions,
  type SemanticNavigation,
  type Target,
  type Spec,
  taskSpec,
  kinds,
  invoke,
} from './types'
import { action, copy, useContextMenu } from './ContextMenu'
import { Busy, CopyButton, Glyph, Modal, desc } from './ui'
import { Scene } from './Scene'
import { LoreDifference } from './LorePage'
import type { LoreStatus } from './lore'
import type { SourceBrowser } from './useSourceBrowser'
import type { SourceQuote } from './attachments'
import type { CodeRange } from './codePosition'
import type { CodeApi, CodePosition, NavigationAction } from './CodeView'
import { fileName, previewPath } from './sourceNavigation'

const CodeView = lazy(() => import('./CodeView').then((module) => ({ default: module.CodeView })))

function SourceDiff({
  root,
  path,
  quote,
}: {
  root: string
  path: string
  quote: (quotes: SourceQuote[]) => void
}) {
  const [message, show] = useState<string>()
  useEffect(() => {
    let ignore = false
    invoke<LoreStatus>('lore_status', { root, lane: null })
      .then((status) => {
        if (ignore) return
        if (!status.available) show('尚未安装 Lore。请在工作台根目录运行 npm run lore:install。')
        else if (!status.enabled)
          show(status.blocked ?? '该项目尚未启用 Lore。可在「版本」页启用并保存检查点。')
        else if (!status.changes.some((file) => file.path === path)) show('Lore 未检测到该文件的变更。')
        else show('')
      })
      .catch((e) => {
        if (!ignore) show(String(e))
      })
    return () => {
      ignore = true
    }
  }, [root, path])
  return (
    <div className="sourceDiff">
      {message === '' ? (
        <LoreDifference scope={{ root, lane: null }} view={{ path }} quote={quote} />
      ) : (
        <p>{message || <Busy />}</p>
      )}
    </div>
  )
}

type Results = SourceDefinitions & { title: string; warning?: string }

const commands = {
  definition: ['定义', LocateFixed, 'F12'],
  declaration: ['声明', Braces, undefined],
  typeDefinition: ['类型定义', CodeXml, 'Alt+F12'],
  implementation: ['实现', ListTree, 'Ctrl+F12'],
  references: ['引用', TextSearch, 'Shift+F12'],
} as const

export function Source({
  root,
  spec,
  t,
  sourceBrowser,
  searchFiles,
  starred,
  toggle,
  max,
  zoom,
}: {
  root: string
  spec: Spec
  t: Target
  sourceBrowser: SourceBrowser
  searchFiles: () => void
  starred: boolean
  toggle: () => void
  max: boolean
  zoom: () => void
}) {
  const menu = useContextMenu()
  const { api, history, entry, navigate, revision, refresh } = sourceBrowser
  const { current } = history
  const { path } = current
  const external = path.startsWith(':dep/')
  const display = previewPath(path)
  const rust = path.toLowerCase().endsWith('.rs')
  const name = fileName(path)
  const [code, setCode] = useState<string>()
  const [err, setErr] = useState('')
  const [editor, setEditor] = useState<CodeApi | null>(null)
  const [diff, showDiff] = useState(false)
  const [candidates, showCandidates] = useState<Results>()
  const [notice, notify] = useState('')
  const [searching, wait] = useState('')
  const [slow, setSlow] = useState(false)
  const [macroPrompt, promptMacros] = useState(false)
  const lookup = useRef(0)
  const ready = useCallback(
    (view: CodeApi | null) => {
      api.current = view
      setEditor(view)
    },
    [api],
  )

  useEffect(() => {
    let ignore = false
    setErr('')
    invoke<string>('source_file', { root, path })
      .then((s) => {
        if (!ignore) setCode(s)
      })
      .catch((e) => {
        if (!ignore) {
          setErr(String(e))
          setCode(undefined)
        }
      })
    return () => {
      ignore = true
    }
  }, [root, path, t, revision])
  // Invalidate delayed lookups even after a jump within the same file.
  useEffect(() => {
    notify('')
    wait('')
    showCandidates(undefined)
    return () => {
      lookup.current++
    }
  }, [current, diff, revision, spec])
  useEffect(() => {
    if (current.line) editor?.jump(current.line, current.column)
  }, [editor, current])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(''), 4500)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    setSlow(false)
    if (!searching) return
    const timer = setTimeout(() => setSlow(true), 3500)
    return () => clearTimeout(timer)
  }, [searching])

  const stop = async () => {
    lookup.current++
    wait('')
    try {
      await invoke('source_stop', { root })
      notify('已停止 rust-analyzer，下次跳转时重新启动。')
    } catch (e) {
      notify(String(e))
    }
  }

  const languageRequest = (target: CodePosition, action: NavigationAction) => {
    const { target: targetKey, mode, features, autoBrp, headless, capture, perfetto } = taskSpec(spec)
    return {
      root,
      query: {
        path,
        ...target,
        action,
        macros: sourceBrowser.macros,
        spec: { target: targetKey, mode, features, autoBrp, headless, capture, perfetto },
      },
    }
  }

  const quoteSymbol = async (point?: readonly [number, number]) => {
    if (!editor || searching) return
    const cursor = point ? editor.targetAt(...point) : editor.targetAt()
    const fallback = point ? editor.symbolAt(...point) : editor.symbolAt()
    const id = ++lookup.current
    notify('')
    wait('rust-analyzer 正在定位所在函数或类型')
    try {
      const range = await invoke<CodeRange & { name: string }>(
        'source_symbol',
        languageRequest(cursor, 'definition'),
      ).catch((error) => {
        if (!fallback || /已取消|已变化/.test(String(error))) throw error
        return fallback
      })
      if (lookup.current !== id) return
      const disk = await invoke<string>('source_file', { root, path })
      if (lookup.current !== id) return
      const excerpt = disk === code && editor.excerpt(range)
      if (!excerpt) {
        notify('源码位置已变化，请刷新文件后重试。')
        return
      }
      sourceBrowser.quote([{ kind: 'symbol', path, ...excerpt, name: range.name }])
    } catch (e) {
      if (lookup.current !== id) return
      notify(String(e))
    } finally {
      if (lookup.current === id) wait('')
    }
  }
  const quoteFile = () => {
    if (code !== undefined) sourceBrowser.quote([{ kind: 'file', path, text: code }])
  }
  const quoteSelection = (selection = editor?.selection()) => {
    if (!selection?.length) return quoteFile()
    sourceBrowser.quote(selection.map((item) => ({ kind: 'selection', path, ...item })))
  }
  const quoteItems = (point?: readonly [number, number]) => {
    if (!editor) return []
    const selected = editor.selection()
    return [
      selected.length && action(TextQuote, '引用选区到 Agent', () => quoteSelection(selected), 'Ctrl+L'),
      rust && !searching && action(Braces, '引用所在函数或类型到 Agent', () => void quoteSymbol(point)),
      action(FileCode2, '引用整个文件到 Agent', quoteFile, selected.length ? undefined : 'Ctrl+L'),
    ]
  }

  const definition = async (target: CodePosition, operation: NavigationAction) => {
    if (!rust || searching) return
    const { symbol } = target
    if (!symbol) {
      notify('请将光标放在 Rust 标识符上。')
      return
    }
    const id = ++lookup.current
    notify('')
    const label = commands[operation][0]
    wait('rust-analyzer 正在查找' + label + ' · ' + symbol)
    try {
      const result = await invoke<SemanticNavigation>(
        'source_navigate',
        languageRequest(target, operation),
      )
      if (lookup.current !== id) return
      const { matches, truncated, partial } = result
      const warning = partial ? 'rust-analyzer 未能加载全部依赖，结果可能不完整。' : undefined
      if (matches.length === 1 && !truncated && operation !== 'references') navigate(matches[0])
      else if (matches.length)
        showCandidates({
          title: label + ' · ' + symbol,
          warning,
          truncated,
          matches: matches.map((m) => ({ ...m, kind: label })),
        })
      else if (truncated) notify('跳转目标超出可读源码范围或文件已变化。')
      else if (warning && operation === 'definition' && !external) throw new Error(warning)
      else notify((warning ?? '') + '未找到 ' + symbol + ' 的' + label + '。')
    } catch (e) {
      if (lookup.current !== id) return
      const reason = String(e)
      if (
        operation !== 'definition' ||
        external ||
        reason.includes('位置已变化') ||
        reason.includes('已取消')
      ) {
        notify(reason)
        return
      }
      // Never auto-jump to a same-name item when semantic resolution failed.
      wait('正在按名称查找 · ' + symbol)
      try {
        const result = await invoke<SourceDefinitions>('source_definitions', { root, path, symbol })
        if (lookup.current !== id) return
        if (result.matches.length)
          showCandidates({
            ...result,
            title: '同名声明 · ' + symbol,
            warning: reason + ' 以下仅按名称匹配。',
          })
        else notify(reason + ' 未找到同名声明。')
      } catch {
        if (lookup.current === id) notify(reason)
      }
    } finally {
      if (lookup.current === id) wait('')
    }
  }
  const items = (point?: readonly [number, number]) => {
    if (!rust || !editor || searching) return []
    const target = point ? editor.targetAt(...point) : editor.targetAt()
    return (Object.keys(commands) as NavigationAction[]).map((op) => {
      const [label, icon, key] = commands[op]
      return action(
        icon,
        (op === 'references' ? '查找' : '转到') + label,
        () => {
          if (point && target.symbol) editor.jump(target.line, target.column)
          void definition(target, op)
        },
        key,
      )
    })
  }
  const entryFile = entry === path
  const description =
    t.description || t.title !== t.name
      ? desc(t)
      : (entryFile && code?.match(/^\/\/!\s*(.+)/)?.[1]) || entry
  return (
    <section
      className={'panel sourcePane' + (entryFile ? '' : ' browsing')}
      onKeyDown={(e) => {
        if (candidates || diff || macroPrompt) {
          e.stopPropagation()
          return
        }
        if (e.key === 'Escape' && searching && !e.defaultPrevented) {
          e.stopPropagation()
          void stop()
        } else if (e.key === 'Escape' && notice) {
          notify('')
          e.stopPropagation()
        }
      }}
      onContextMenu={(e) => {
        if ((e.target as Element).closest('dialog')) return
        const point = e.button === 2 ? ([e.clientX, e.clientY] as const) : undefined
        const row =
          (e.target as Element).closest('.codeView') && editor && point ? editor.lineAt(...point) : null
        menu(
          e,
          display,
          quoteItems(row ? point : undefined),
          items(row ? point : undefined),
          [
            editor && action(Search, '在文件中查找', editor.find, 'Ctrl+F'),
            editor && action(Hash, '跳转到行', editor.goToLine, 'Ctrl+G'),
            !entryFile && action(CornerUpLeft, '返回目标入口', () => navigate({ path: entry })),
            !external && action(FileDiff, '查看 Lore 差异', () => showDiff(true)),
          ],
          [
            row && copy('复制位置（第 ' + row.line + ' 行）', display + ':' + row.line),
            copy('复制当前行', row?.text),
            copy('复制全部源码', code),
            copy(entryFile ? '复制入口路径' : '复制文件路径', display, FileCode2),
          ],
          [
            action(RefreshCw, '重新读取源码', refresh),
            action(max ? Minimize2 : Maximize2, max ? '还原布局' : '展开源码', zoom),
          ],
        )
      }}
    >
      {!max && (
        <div className="targetInfo">
          <Scene />
          <div className="targetText">
            <div className="row crumb">
              <Glyph category={t.category} />
              {kinds[t.kind]}
              <ChevronRight />
              <span className="ellipsis" title={t.category}>
                {t.category}
              </span>
              {t.package !== 'bevy' && t.package !== t.name && (
                <>
                  <ChevronRight />
                  <span className="ellipsis">{t.package}</span>
                </>
              )}
            </div>
            <div className="row targetTitle">
              <h1 className="ellipsis" title={t.key}>
                {t.name}
              </h1>
              <button
                className={'icon ' + (starred ? 'saved' : '')}
                aria-pressed={starred}
                title={starred ? '取消收藏' : '收藏目标'}
                onClick={toggle}
              >
                <Star />
              </button>
            </div>
            <p title={description}>{description}</p>
          </div>
        </div>
      )}
      <div className="toolbar fileBar row">
        <button
          className="icon"
          title="后退 (Alt+←)"
          disabled={!history.back.length}
          onClick={() => navigate('back')}
        >
          <ArrowLeft />
        </button>
        <button
          className="icon"
          title="前进 (Alt+→)"
          disabled={!history.forward.length}
          onClick={() => navigate('forward')}
        >
          <ArrowRight />
        </button>
        <button
          className="grow filePath"
          onClick={searchFiles}
          title={(external ? '依赖源码（只读） · ' : '') + display + ' · 搜索项目文件 (Ctrl+P)'}
        >
          {external ? <BookOpen className="accent" aria-label="依赖源码（只读）" /> : <FileCode2 />}
          <code className="ellipsis">{display.slice(0, -name.length)}</code>
          <code className="ellipsis">{name}</code>
        </button>
        {!entryFile && (
          <button
            className="icon"
            title={'返回目标入口 · ' + entry}
            onClick={() => navigate({ path: entry })}
          >
            <CornerUpLeft />
          </button>
        )}
        {rust && (
          <button
            className="icon sourceDefinition"
            title="转到定义 (F12 或 Ctrl+点击)"
            aria-busy={!!searching}
            disabled={!editor || !!searching}
            onClick={() => editor?.definition()}
          >
            {searching ? <Busy /> : <LocateFixed />}
          </button>
        )}
        {rust && (
          <button
            className="icon sourceNavMenu"
            title="Rust 代码导航 · rust-analyzer"
            aria-haspopup="menu"
            onClick={(e) =>
              menu(e, 'Rust · rust-analyzer', items(), [
                !searching &&
                  action(Settings2, sourceBrowser.macros ? '停用过程宏' : '启用过程宏…', () => {
                    if (sourceBrowser.macros) {
                      sourceBrowser.setMacros(false)
                    } else promptMacros(true)
                  }),
                action(Power, '停止语言服务', () => void stop()),
              ])
            }
          >
            <ChevronDown />
          </button>
        )}
        <button className="icon" title="查找 (Ctrl+F)" onClick={() => editor?.find()} disabled={!editor}>
          <Search />
        </button>
        <button
          className="icon sourceQuote"
          title="引用到 Agent (Ctrl+L)"
          aria-haspopup="menu"
          disabled={!editor}
          onClick={(e) => menu(e, '引用到主项目 Agent', quoteItems())}
        >
          <MessageSquareQuote />
        </button>
        {!external && (
          <button className="icon" title="查看 Lore 差异" onClick={() => showDiff(true)}>
            <FileDiff />
          </button>
        )}
        <button className="icon" title="重新读取源码" onClick={refresh}>
          <RefreshCw />
        </button>
        <CopyButton text={code ?? ''} title="复制源码" />
        <button className="icon" title={max ? '还原' : '展开源码'} onClick={zoom}>
          {max ? <Minimize2 /> : <Maximize2 />}
        </button>
      </div>
      <div className="grow sourceBody" aria-label={entryFile ? '入口源码' : '项目文件预览'}>
        {err ? (
          <p className="sourceMessage red" role="alert">
            {err}
          </p>
        ) : code === undefined ? (
          <div className="sourceMessage">
            <Busy />
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="sourceMessage">
                <Busy />
              </div>
            }
          >
            <CodeView
              path={path}
              text={code}
              onDefinition={definition}
              onReady={ready}
              onQuote={quoteSelection}
            />
          </Suspense>
        )}
        {searching ? (
          <div className="sourceNotice row" role="status">
            <Busy />
            <span className="grow">
              {searching}
              {slow && (
                <small className="sourceWait">
                  {sourceBrowser.macros ? '分析过程宏可能需要几分钟' : '大型项目首次分析可能需要数十秒'}
                  ，按 Esc 取消
                </small>
              )}
            </span>
            <button className="icon" title="取消查询并停止语言服务" onClick={() => void stop()}>
              <X />
            </button>
          </div>
        ) : (
          notice && (
            <div className="sourceNotice row" role="status">
              <span className="grow">{notice}</span>
              <button className="icon" title="关闭提示" onClick={() => notify('')}>
                <X />
              </button>
            </div>
          )
        )}
      </div>
      {candidates && (
        <Modal
          title={candidates.title + ' · ' + candidates.matches.length}
          close={() => showCandidates(undefined)}
        >
          {candidates.warning && <p className="warn">{candidates.warning}</p>}
          {candidates.truncated && <p className="warn">部分位置不可读或已达到查询上限。</p>}
          <div className="definitionList scroll">
            {candidates.matches.map((match) => (
              <button
                key={JSON.stringify(match)}
                title={previewPath(match.path) + ':' + match.line + ':' + match.column}
                onClick={() => {
                  showCandidates(undefined)
                  navigate(match)
                }}
              >
                <code>{match.kind}</code>
                <span className="grow">
                  <code className="ellipsis">{previewPath(match.path)}</code>
                  {match.snippet && <code className="ellipsis">{match.snippet}</code>}
                </span>
                <small>
                  第 {match.line} 行 · {match.column} 列
                </small>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {macroPrompt && (
        <Modal title="启用过程宏" close={() => promptMacros(false)}>
          <p>
            下次跳转时，rust-analyzer 会离线调用
            Cargo，编译并执行项目及依赖的构建脚本和过程宏。仅在信任项目时启用。首次分析可能需要几分钟。
          </p>
          <p>仅用于当前运行目标，切换目标或重新加载项目后关闭。</p>
          <div className="row end">
            <button className="secondary" onClick={() => promptMacros(false)}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                sourceBrowser.setMacros(true)
                promptMacros(false)
              }}
            >
              启用过程宏
            </button>
          </div>
        </Modal>
      )}
      {diff && (
        <Modal title="Lore · 当前文件差异" close={() => showDiff(false)}>
          <SourceDiff root={root} path={path} quote={sourceBrowser.quote} />
        </Modal>
      )}
    </section>
  )
}
