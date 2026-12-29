import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Crosshair, Layers, Maximize, Minus, Plus, Zap } from 'lucide-react'
import { kinds, subgraph, type GraphMode, type ScheduleGraph } from './schedule'
import type { Drawing } from './scheduleLayout'
import { Busy } from './ui'
import { action, copy, useContextMenu } from './ContextMenu'

type Props = {
  graph: ScheduleGraph
  mode: GraphMode
  selected: string
  select: (id: string) => void
}
const colors = { Strict: '#68d9b0', Weak: '#ebbb73', BuildPass: '#bb9dfa', Member: '#77afe7' }
const strokes = { Strict: '', Weak: '6 4', BuildPass: '', Member: '2 3' }
const hints = {
  Strict: '箭头指向的节点必须等待前置节点完成',
  Weak: '仅在访问冲突时等待前置节点完成',
  BuildPass: '调度构建阶段插入的严格依赖，例如延迟命令的同步点',
  Member: '从系统集指向它包含的系统或子集',
}

// Keep the SVG and buttons intact when panning or zooming the viewport.
const Diagram = memo(function Diagram({
  graph,
  selected,
  select,
  drawing,
}: Omit<Props, 'mode'> & { drawing: Drawing }) {
  const menu = useContextMenu()
  return (
    <>
      <svg className="scheduleLines" style={{ width: drawing.width, height: drawing.height }}>
        <defs>
          {Object.entries(colors).map(([kind, color]) => (
            <marker
              key={kind}
              id={'arrow' + kind}
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10Z" fill={color} />
            </marker>
          ))}
        </defs>
        {drawing.lines.map(({ from, to, path, kind }, i) => (
          <path
            key={i}
            d={path}
            fill="none"
            stroke={colors[kind]}
            strokeWidth={1.8}
            opacity={from === selected || to === selected ? 1 : 0.36}
            strokeDasharray={strokes[kind]}
            markerEnd={'url(#arrow' + kind + ')'}
          >
            <title>
              {graph.nodes.get(from)!.name} → {graph.nodes.get(to)!.name} · {kinds[kind]}
            </title>
          </path>
        ))}
      </svg>
      {drawing.boxes.map(({ id, x, y }) => {
        const node = graph.nodes.get(id)!
        const system = !node.set && graph.data.systems[node.index]
        return (
          <button
            key={id}
            className={'scheduleNode' + (node.set ? ' isSet' : '')}
            style={{ left: x, top: y, width: drawing.nodeWidth, height: drawing.nodeHeight }}
            onClick={() => select(id)}
            onContextMenu={(e) =>
              menu(e, node.label, [
                selected !== id && action(Crosshair, '查看节点详情', () => select(id)),
                copy(node.set ? '复制系统集名称' : '复制系统名称', node.name),
                node.name !== node.label && copy('复制简短名称', node.label),
              ])
            }
            title={node.name}
            aria-pressed={selected === id}
            tabIndex={selected === id ? 0 : -1}
          >
            <small>
              {node.set ? <Layers /> : <Zap />}
              {node.set ? '系统集' : system && system.apply_deferred ? '同步点' : '系统'} · {node.index}
            </small>
            <b className="ellipsis">{node.label}</b>
          </button>
        )
      })}
    </>
  )
})

export const ScheduleCanvas = memo(function ScheduleCanvas({ graph, mode, selected, select }: Props) {
  const menu = useContextMenu()
  const focus = mode === 'focus' ? selected : ''
  const input = useMemo(() => subgraph(graph, mode, focus), [graph, mode, focus])
  const [drawing, setDrawing] = useState<Drawing>()
  const [error, setError] = useState('')
  useEffect(() => {
    setDrawing(undefined)
    setError('')
    let worker: Worker
    try {
      worker = new Worker(new URL('./schedule.worker.ts', import.meta.url), { type: 'module' })
    } catch (e) {
      setError(String(e))
      return
    }
    worker.onmessage = ({ data }) => {
      if (data.error) setError(data.error)
      else setDrawing(data.drawing)
      worker.terminate()
    }
    worker.onerror = (event) => {
      setError(event.message || '无法加载图布局')
      worker.terminate()
    }
    worker.postMessage(input)
    return () => worker.terminate()
  }, [input])

  const viewport = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  function center(all: boolean) {
    const area = viewport.current
    if (!drawing || !area) return
    const w = area.clientWidth,
      h = area.clientHeight
    if (w <= 36 || h <= 36) return
    const fit = Math.min((w - 36) / drawing.width, (h - 36) / drawing.height, 1.15)
    const box = drawing.boxes.find((b) => b.id === selected)
    if (all || !box || fit >= 0.7) {
      setView({ x: (w - drawing.width * fit) / 2, y: (h - drawing.height * fit) / 2, k: fit })
    } else {
      setView({
        x: w / 2 - box.x - drawing.nodeWidth / 2,
        y: h / 2 - box.y - drawing.nodeHeight / 2,
        k: 1,
      })
    }
  }
  useLayoutEffect(() => {
    if (!drawing || !viewport.current) return
    center(false)
    const observer = new ResizeObserver(() => center(false))
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [drawing, selected])
  function zoom(factor: number, x?: number, y?: number) {
    const area = viewport.current!
    const px = x ?? area.clientWidth / 2
    const py = y ?? area.clientHeight / 2
    setView((old) => {
      const k = Math.max(0.005, Math.min(2.5, old.k * factor))
      return { x: px - ((px - old.x) * k) / old.k, y: py - ((py - old.y) * k) / old.k, k }
    })
  }
  return (
    <div
      className="schedulePlot"
      onContextMenu={(e) =>
        menu(e, '调度图', [
          action(Maximize, '适应画布', () => center(true)),
          !!selected && action(Crosshair, '定位选中节点', () => center(false)),
          action(Plus, '放大', () => zoom(1.25)),
          action(Minus, '缩小', () => zoom(0.8)),
        ])
      }
    >
      <div
        ref={viewport}
        className="scheduleViewport"
        aria-label="调度图画布"
        onWheel={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          zoom(Math.exp(-Math.sign(e.deltaY) * 0.18), e.clientX - rect.left, e.clientY - rect.top)
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as Element).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          setView({ ...view, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        {error ? (
          <p role="alert" className="red">
            {error}
          </p>
        ) : !drawing ? (
          <Busy />
        ) : (
          <div
            className="scheduleWorld"
            style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')' }}
          >
            <Diagram {...{ drawing, graph, selected, select }} />
          </div>
        )}
      </div>
      <div className="row graphControls">
        <button className="icon" title="缩小" onClick={() => zoom(0.8)}>
          <Minus />
        </button>
        <small>{Math.round(view.k * 100)}%</small>
        <button className="icon" title="放大" onClick={() => zoom(1.25)}>
          <Plus />
        </button>
        <button className="icon" title="适应画布" onClick={() => center(true)}>
          <Maximize />
        </button>
        <button className="icon" title="定位选中节点" onClick={() => center(false)}>
          <Crosshair />
        </button>
      </div>
      <div className="row scheduleLegend">
        {Object.entries(kinds)
          .filter(([key]) => input.links.some((e) => e.kind === key))
          .map(([key, text]) => (
            <small key={key} title={hints[key as keyof typeof hints]}>
              <i
                style={{
                  borderColor: colors[key as keyof typeof colors],
                  borderStyle: key === 'Weak' ? 'dashed' : key === 'Member' ? 'dotted' : 'solid',
                }}
              />
              {text}
            </small>
          ))}
        {!input.links.length && (
          <small>{mode === 'order' ? '本调度没有显式执行依赖' : '暂无连线'}</small>
        )}
        <span className="grow" />
        <small>
          {input.ids.length} 个节点 · {input.links.length} 条连线
        </small>
      </div>
    </div>
  )
})
