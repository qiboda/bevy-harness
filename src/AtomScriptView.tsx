import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Braces,
  ChevronsRight,
  Expand,
  FileCode2,
  Info,
  MousePointer2,
  Network,
  Shrink,
  TriangleAlert,
  X,
} from 'lucide-react'
import { AtomCanvas, nodeTitle, resolved } from './AtomCanvas'
import type { AtomDrawing, Point } from './atomGraph'
import type { AtomParam } from './atomScript'
import type { AtomFile } from './atom'
import { fileName } from './assets'
import { readAsset } from './types'
import { Busy, CopyButton } from './ui'
import './atom-graph.css'

type Result = { drawing?: AtomDrawing; error?: string }
export default function AtomScriptView({ file }: { file: AtomFile }) {
  const [text, setText] = useState<string>()
  const [result, setResult] = useState<Result>({})
  useEffect(() => {
    let ignore = false,
      worker: Worker | undefined
    readAsset(file.catalog.target, file.entry.path)
      .then((bytes) => {
        if (ignore) return
        const raw = new TextDecoder().decode(bytes)
        setText(raw)
        worker = new Worker(new URL('./atom.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = ({ data }: MessageEvent<Result>) => {
          if (!ignore) setResult(data)
          worker?.terminate()
        }
        worker.onerror = (event) => {
          if (!ignore) setResult({ error: event.message || '无法加载节点图' })
          worker?.terminate()
        }
        worker.postMessage(raw)
      })
      .catch((e) => {
        if (!ignore) setResult({ error: String(e) })
      })
    return () => {
      ignore = true
      worker?.terminate()
    }
  }, [file.catalog, file.entry])
  if (text === undefined)
    return result.error ? (
      <p role="alert" className="red">
        {result.error}
      </p>
    ) : (
      <Busy />
    )
  return <Viewer {...{ file, text, ...result }} />
}

function Viewer({ file, text, drawing, error }: Result & { file: AtomFile; text: string }) {
  const [selected, choose] = useState<string>()
  const [positions, setPositions] = useState(new Map<string, Point>())
  const [revision, bump] = useState(0)
  const [source, setSource] = useState(false)
  const [expanded, expand] = useState(false)
  const [line, jump] = useState<number>()
  const dialog = useRef<HTMLDialogElement>(null)
  const inspector = useRef<HTMLElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const stage = useMemo(() => {
    if (!drawing || !positions.size) return drawing
    const cards = new Map(drawing.cards)
    positions.forEach((p, id) => cards.set(id, { ...cards.get(id)!, ...p }))
    const wires = drawing.wires.map((w) =>
      positions.has(w.from) || positions.has(w.to) ? { ...w, via: [] } : w,
    )
    return { ...drawing, cards, wires }
  }, [drawing, positions])
  const node = selected ? drawing?.cards.get(selected)?.node : undefined
  const info = (name: string) => drawing?.meta.find((p) => p.name === name)?.value
  const buff = file.path.toLowerCase().endsWith('.buff')
  const title = info('name') || fileName(file.path)
  const scriptTitle = buff ? 'Buff' : '技能'
  const tab = (toSource: boolean, at?: number) => {
    jump(at)
    setSource(toSource)
  }
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal()
  }, [expanded])
  useLayoutEffect(() => {
    if (expanded) return
    if (source) bar.current?.scrollIntoView({ block: 'nearest' })
    else if (selected !== undefined)
      inspector.current?.firstElementChild?.scrollIntoView({ block: 'nearest' })
  }, [selected, source, expanded])
  const view = (
    <div className="atomScript">
      <div className="row atomBar" ref={bar}>
        <span className="atomSlot">{buff ? 'Buff' : info('slot') || '技能'}</span>
        <b className="grow ellipsis" title={title}>
          {title}
        </b>
        <div className="segment">
          <button aria-pressed={!source} className={!source ? 'on' : ''} onClick={() => tab(false)}>
            <Network />
            节点图
          </button>
          <button
            aria-pressed={source}
            className={source ? 'on' : ''}
            onClick={() => tab(true, node?.line)}
          >
            <FileCode2 />
            文本
          </button>
        </div>
        <button
          title={expanded ? '退出全屏 (Esc)' : '全屏查看'}
          className="icon"
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Shrink /> : <Expand />}
        </button>
      </div>
      <div className="atomStage">
        <div className="atomDisplay" hidden={source}>
          {error ? (
            <div className="assetMessage">
              <TriangleAlert className="warn" />
              <p role="alert">
                无法生成节点图
                <br />
                {error}
              </p>
              <button className="secondary" onClick={() => tab(true)}>
                <FileCode2 />
                查看文本
              </button>
            </div>
          ) : !stage ? (
            <div className="assetMessage">
              <Busy />
            </div>
          ) : (
            <>
              <AtomCanvas
                key={revision}
                drawing={stage}
                {...{ selected, choose }}
                moved={!!positions.size}
                move={(id, p) => setPositions((old) => new Map(old).set(id, p))}
                reset={() => {
                  setPositions(new Map())
                  bump((n) => n + 1)
                }}
              />
              {selected !== undefined && (
                <section className="atomInspector scroll" key={selected} ref={inspector}>
                  <div className="row">
                    <b className="grow ellipsis">{node ? nodeTitle(node.kind) : scriptTitle + '属性'}</b>
                    {node && (
                      <button
                        className="atomLine"
                        onClick={() => tab(true, node.line)}
                        title="在文本中定位节点"
                      >
                        <FileCode2 />第 {node.line} 行
                      </button>
                    )}
                    <button className="icon" title="关闭详情" onClick={() => choose(undefined)}>
                      <X />
                    </button>
                  </div>
                  {node ? (
                    <>
                      <code>
                        {node.id} · {node.kind}
                      </code>
                      <Fields title="参数" fields={node.inputs} values={stage.values} />
                      <h3>关联节点</h3>
                      {stage.wires
                        .filter((w) => w.from === selected || w.to === selected)
                        .map((w, i) => {
                          const id = w.from === selected ? w.to : w.from
                          return (
                            <button
                              className={'atomConnection ' + w.kind}
                              key={i}
                              onClick={() => choose(id)}
                              title={'查看 ' + id}
                            >
                              <span>{w.kind === 'exec' ? '执行' : '数据'}</span>
                              {w.from}.{w.output} → {w.to}.{w.input}
                            </button>
                          )
                        })}
                      {!stage.wires.some((w) => w.from === selected || w.to === selected) && (
                        <small>没有连线</small>
                      )}
                    </>
                  ) : (
                    <>
                      <Fields title="基础信息" fields={stage.meta} />
                      <Fields title="逐级数值" fields={stage.values} />
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </div>
        <div className="atomTextPane" hidden={!source}>
          {source && <Source text={text} line={line} />}
        </div>
      </div>
      <div className="row atomScriptFoot">
        {!source && drawing && (
          <button
            aria-pressed={selected === ''}
            onClick={() => choose(selected === '' ? undefined : '')}
          >
            <Info />
            {scriptTitle}属性
          </button>
        )}
        {!source && !error && (
          <small className="row">
            <MousePointer2 />
            拖动平移 · 滚轮缩放 · 点选节点查看详情
          </small>
        )}
        {source && node && (
          <button onClick={() => tab(false)}>
            <Network />
            {node.id}
          </button>
        )}
        <code className="grow ellipsis" title={file.path}>
          {file.path}
        </code>
        <CopyButton text={source ? text : file.path} title={source ? '复制文本' : '复制项目相对路径'} />
      </div>
    </div>
  )
  return expanded ? (
    <dialog
      className="atomFull"
      aria-label={title + ' · ' + scriptTitle}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        expand(false)
      }}
    >
      {view}
    </dialog>
  ) : (
    view
  )
}

function Fields({
  title,
  fields,
  values = [],
}: {
  title: string
  fields: AtomParam[]
  values?: AtomParam[]
}) {
  if (!fields.length) return null
  return (
    <>
      <h3>
        <Braces />
        {title}
      </h3>
      <dl>
        {fields.map((p) => {
          const v = resolved(p, values)
          return (
            <div key={p.name}>
              <dt>{p.name}</dt>
              <dd>
                {p.value}
                {v !== undefined && (
                  <b>
                    <ChevronsRight />
                    {v}
                  </b>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </>
  )
}

function Source({ text, line }: { text: string; line?: number }) {
  const pane = useRef<HTMLDivElement>(null)
  const mark = useRef<HTMLElement>(null)
  const lines = useMemo(() => text.split('\n'), [text])
  const numbers = useMemo(() => lines.map((_, i) => i + 1).join('\n'), [lines])
  useLayoutEffect(() => {
    if (!mark.current || !pane.current) return
    const el = pane.current
    el.scrollTop = mark.current.offsetTop - el.clientHeight * 0.33
    el.scrollLeft = 0
  }, [line])
  return (
    <div className="scroll" ref={pane} tabIndex={0}>
      <pre className="source">
        <span className="lineNumbers" aria-hidden="true">
          {numbers}
        </span>
        <code>
          {line ? (
            <>
              {lines.slice(0, line - 1).join('\n')}
              {line > 1 && '\n'}
              <mark ref={mark}>{lines[line - 1]}</mark>
              {line < lines.length && '\n'}
              {lines.slice(line).join('\n')}
            </>
          ) : (
            text
          )}
        </code>
      </pre>
    </div>
  )
}
