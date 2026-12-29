import { useMemo, useRef, useState, type RefObject } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  ChartNoAxesCombined,
  FileJson,
  FolderOpen,
  Mountain,
  PackagePlus,
  Puzzle,
  RefreshCw,
  ScanLine,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react'
import { type Project, type Summary, type Target, modes } from './types'
import { Busy, CopyButton, Modal } from './ui'
import {
  atomPanel,
  manifestBytes,
  parsePlugin,
  presetProblem,
  type Plugin,
  type Preset,
} from './plugins'
import { AtomInstall } from './AtomInstall'
import { AtomPanel } from './AtomPanel'
import { PluginPanel } from './PluginPanel'
import { readPosition, rememberPosition } from './navigation'
import type { usePlugins } from './usePlugins'
import example from '../examples/plugins/quick-check.json'
import './plugins.css'

type Manager = ReturnType<typeof usePlugins>
type Apply = (preset: Preset) => void
const origins = { builtin: '内置', project: '项目', local: '本机' }
const atomIcons = { ability: Sparkles, data: Table2, terrain: Mountain }

function presetInfo(p: Preset) {
  return [
    modes[p.mode],
    p.release === undefined ? '' : p.release ? 'Release' : 'Debug',
    p.frames && p.frames + ' 帧',
    p.headless && '离屏',
    p.capture && '截图',
    (p.capture || p.headless) && '自动连接 BRP',
    p.perfetto && 'Perfetto',
    p.timeout && '超时 ' + p.timeout + ' 秒',
    p.features && (p.features.join(', ') || '清空附加 Features'),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function PluginPresets({
  plugin,
  target,
  apply,
  showSource = false,
}: {
  plugin: Plugin
  target: Target
  apply?: Apply
  showSource?: boolean
}) {
  return (
    <section className="pluginPresets">
      <h2 className="row">
        <SlidersHorizontal />
        {showSource ? plugin.manifest.name : '运行预设'}
        {showSource && <small className="ellipsis">{plugin.manifest.id}</small>}
      </h2>
      {plugin.manifest.presets?.map((p) => {
        const problem = presetProblem(p, target)
        return (
          <div className="row" key={p.name}>
            <div className="grow">
              <b>{p.name}</b>
              <small>{presetInfo(p)}</small>
              {problem && <small className="warn">{problem}</small>}
            </div>
            <button className="secondary" disabled={!apply || !!problem} onClick={() => apply?.(p)}>
              应用到运行台 <ArrowRight />
            </button>
          </div>
        )
      })}
    </section>
  )
}

function Install({
  manager,
  close,
  select,
}: {
  manager: Manager
  close: () => void
  select: (id: string) => void
}) {
  const file = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [reading, wait] = useState(false)
  const [error, fail] = useState('')
  const draft = useMemo(() => {
    if (!text.trim()) return {}
    try {
      const manifest = parsePlugin(text)
      const existing = manager.plugins.find((p) => p.manifest.id === manifest.id)
      if (existing && existing.source !== 'local')
        return { problem: '该 ID 已被' + origins[existing.source] + '插件使用' }
      if (!existing && manager.plugins.filter((p) => p.source === 'local').length >= 32)
        return { problem: '每个项目最多安装 32 个本机插件' }
      return { manifest, existing }
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) }
    }
  }, [text, manager.plugins])
  const readFile = async (input: File) => {
    wait(true)
    fail('')
    setText('')
    try {
      if (input.size > manifestBytes) return fail('插件清单超过 32 KiB')
      setText(new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer()))
    } catch {
      fail('无法读取文件，请选择 UTF-8 编码的 JSON 清单')
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="安装本地插件" close={close}>
      <p>选择文件或粘贴 JSON 清单。仅在本机为当前项目保存副本，安装和更新后需手动启用。请勿填入密钥。</p>
      <div className="row">
        <button className="secondary" disabled={reading} onClick={() => file.current?.click()}>
          <FolderOpen /> 选择 JSON
        </button>
        <input
          type="file"
          hidden
          accept=".json,application/json"
          ref={file}
          onChange={(e) => {
            const input = e.target.files?.[0]
            e.target.value = ''
            if (input) readFile(input)
          }}
        />
        <button
          className="secondary"
          disabled={reading}
          onClick={() => {
            fail('')
            setText(JSON.stringify(example, null, 2))
          }}
        >
          填入示例
        </button>
        <small>API 1 · 最大 32 KiB</small>
      </div>
      <textarea
        className="pluginEditor"
        aria-label="插件清单"
        spellCheck={false}
        disabled={reading}
        placeholder="在此粘贴插件清单…"
        value={text}
        onChange={(e) => {
          fail('')
          setText(e.target.value)
        }}
      />
      {(error || draft.problem || manager.error) && (
        <p className="red" role="alert">
          {error || draft.problem || manager.error}
        </p>
      )}
      {draft.manifest && (
        <p>
          {draft.manifest.name} · {draft.manifest.id} · {draft.manifest.version}
          {draft.existing && (
            <span className="warn"> · 将替换本机版本 {draft.existing.manifest.version}</span>
          )}
        </p>
      )}
      <div className="row end">
        <button className="secondary" onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={!draft.manifest || reading}
          onClick={() => {
            const m = draft.manifest
            if (m && manager.update({ id: m.id, manifest: m })) {
              select(m.id)
              close()
            }
          }}
        >
          {draft.existing ? '确认替换' : '安装插件'}
        </button>
      </div>
    </Modal>
  )
}

type Props = {
  project: Project
  target: Target
  tasks: Summary[]
  history: Summary[]
  pick: (t: Target) => void
  manager: Manager
  updated: (project: Project) => void
  locked: boolean
  searchRef: RefObject<HTMLInputElement | null>
  apply?: Apply
}
export function PluginPage({
  project,
  target,
  tasks,
  history,
  pick,
  manager,
  searchRef,
  apply,
  updated,
  locked,
}: Props) {
  const { plugins, active, loading, errors, error } = manager
  const [query, search] = useState('')
  const [selected, setSelected] = useState(() => readPosition('plugin', project.root) ?? '')
  const select = (id: string) => {
    rememberPosition('plugin', project.root, id)
    setSelected(id)
  }
  const [installing, install] = useState(false)
  const [removing, remove] = useState<Plugin>()
  const term = query.trim().toLowerCase()
  const matches = plugins.filter(({ manifest: m }) =>
    [m.name, m.id, m.description].some((s) => s?.toLowerCase().includes(term)),
  )
  const current =
    matches.find((p) => p.manifest.id === selected) ??
    matches.find((p) => active.includes(p)) ??
    matches[0]
  const m = current?.manifest
  const atom = atomPanel(current)
  const blocks = m?.panel?.filter(
    (block) =>
      !atom ||
      block.type !== 'targets' ||
      project.targets.some((t) => t.key.startsWith(block.filter ?? '')),
  )
  const enabled = active.includes(current)
  const showGraph = enabled && atom === 'ability'
  const json = JSON.stringify(m, null, 2)
  return (
    <section className="page pluginPage">
      <div className="heading">
        <h1>插件</h1>
        <small className="grow ellipsis">
          {project.name} · 已启用 {active.length} / {plugins.length}
        </small>
        <button className="secondary" disabled={loading} onClick={manager.refresh}>
          {loading ? <Busy /> : <RefreshCw />} 重新扫描
        </button>
        <button className="primary" disabled={loading} onClick={() => install(true)}>
          <PackagePlus /> 安装插件
        </button>
      </div>
      {error && (
        <div className="errorBar" role="alert">
          {error}
        </div>
      )}
      {!!errors.length && (
        <details className="pluginErrors scroll">
          <summary className="warn">
            <AlertTriangle /> 有 {errors.length} 条插件加载提示
          </summary>
          {errors.map((message, i) => (
            <p key={i}>{message}</p>
          ))}
        </details>
      )}
      <div className="pluginLayout">
        <section className="pluginCatalog">
          <div className="search">
            <Search />
            <input
              type="search"
              aria-label="搜索插件"
              placeholder="搜索插件名称或 ID"
              ref={searchRef}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {!query && <kbd>Ctrl K</kbd>}
          </div>
          <div className="scroll grow">
            {matches.map((plugin) => {
              const { manifest, source } = plugin
              const kind = atomPanel(plugin)
              const Icon = kind
                ? atomIcons[kind]
                : source === 'builtin'
                  ? manifest.presets
                    ? ScanLine
                    : ChartNoAxesCombined
                  : Puzzle
              return (
                <button
                  key={manifest.id}
                  className="pluginItem"
                  aria-pressed={current === plugin}
                  onClick={() => select(manifest.id)}
                  title={manifest.id}
                >
                  <Icon />
                  <span className="grow">
                    <b className="ellipsis">{manifest.name}</b>
                    <small>
                      {origins[source]} · {manifest.version}
                    </small>
                  </span>
                  {active.includes(plugin) ? (
                    <small className="accent">已启用</small>
                  ) : (
                    <small>未启用</small>
                  )}
                </button>
              )
            })}
            {!loading && !matches.length && <p className="center">没有匹配的插件</p>}
          </div>
          <p>
            将 JSON 清单放入项目的 <code>harness-plugins/</code> 目录，重新扫描即可发现。
          </p>
        </section>
        {current && (
          <section className="panel pluginDetail scroll" key={current.fingerprint}>
            <div className="row">
              <div className="grow">
                <h2>{m.name}</h2>
                {showGraph ? (
                  <small title={target.key}>{target.key}</small>
                ) : (
                  <small>
                    {m.id} · v{m.version} · {origins[current.source]}
                    {current.file && ' / ' + current.file}
                  </small>
                )}
              </div>
              {current.source === 'local' && (
                <button className="icon red" title="卸载插件" onClick={() => remove(current)}>
                  <Trash2 />
                </button>
              )}
              <button
                className={enabled ? 'secondary' : 'primary'}
                onClick={() => {
                  select(m.id)
                  manager.update({ toggle: current })
                }}
              >
                {enabled ? '停用插件' : '启用插件'}
              </button>
            </div>
            {m.description && !showGraph && <p>{m.description}</p>}
            {!enabled ? (
              <div className="pluginHint">
                <Puzzle />
                <b>启用后可在本项目中使用</b>
                <span>
                  {[
                    atom === 'terrain'
                      ? '可单独确认接入 3D 游戏'
                      : atom
                        ? '只读资产面板 · 可单独确认接入游戏'
                        : m.panel?.length && '自定义面板',
                    m.presets?.length && m.presets.length + ' 个运行预设',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ) : (
              <>
                {!showGraph && (
                  <div className="row pluginTarget">
                    <small>当前目标</small>
                    <code className="ellipsis" title={target.key}>
                      {target.key}
                    </code>
                  </div>
                )}
                {atom && (
                  <div key={JSON.stringify([project.root, target.key, atom])}>
                    {atom === 'ability' && <AtomPanel kind={atom} target={target.key} />}
                    <AtomInstall plugin={atom} {...{ project, target, locked, updated }} />
                    {atom === 'data' && <AtomPanel kind={atom} target={target.key} />}
                  </div>
                )}
                {!!m.presets?.length && <PluginPresets plugin={current} target={target} apply={apply} />}
                {!!blocks?.length && (
                  <PluginPanel blocks={blocks} {...{ project, target, tasks, history, pick }} />
                )}
              </>
            )}
            <details>
              <summary>
                <FileJson /> 查看插件清单
              </summary>
              <pre>{json}</pre>
              <CopyButton text={JSON.stringify(m)} label="复制清单" />
            </details>
          </section>
        )}
      </div>
      {installing && (
        <Install
          manager={manager}
          close={() => install(false)}
          select={(id) => {
            search('')
            select(id)
          }}
        />
      )}
      {removing && (
        <Modal title="卸载插件" close={() => remove(undefined)}>
          <p>从当前项目卸载「{removing.manifest.name}」并移除本机保存的清单副本？原始文件会保留。</p>
          {error && (
            <p className="red" role="alert">
              {error}
            </p>
          )}
          <div className="row end">
            <button className="secondary" onClick={() => remove(undefined)}>
              取消
            </button>
            <button
              className="danger"
              onClick={() => {
                if (manager.update({ id: removing.manifest.id })) remove(undefined)
              }}
            >
              卸载插件
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}
