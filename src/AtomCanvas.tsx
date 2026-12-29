import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  Clock3,
  Crosshair,
  Flame,
  GitFork,
  Layers,
  Maximize,
  Minus,
  Play,
  Plus,
  RotateCcw,
  ScrollText,
  ShieldPlus,
  Swords,
  Target,
  Zap,
} from 'lucide-react'
import {
  cardWidth,
  fitCards,
  headerHeight,
  rowHeight,
  visibleParams,
  wirePath,
  zoomAt,
  type AtomCard,
  type AtomDrawing,
  type Point,
} from './atomGraph'
import type { AtomParam } from './atomScript'

const titles = new Map(
  Object.entries({
    'ability.entry': '技能入口',
    'buff.entry': 'Buff 入口',
    'buff.add': '添加 Buff',
    'buff.remove': '移除 Buff',
    'buff.notify': '发送通知',
    'buff.pulse': '周期效果',
    'acquire.circle': '圆形选区',
    'acquire.line': '直线选区',
    'acquire.caster': '选择施法者',
    'acquire.target': '选择目标',
    'apply.damage': '造成伤害',
    'apply.status': '施加状态',
    'apply.dash': '冲刺',
    'apply.stack': '叠层',
    'apply.teleport': '传送',
    'linear.hit': '直线命中',
    'hit.scan': '命中检测',
    'spawn.projectile': '发射投射物',
    'armor.change': '调整护甲',
    'burn.tick': '灼烧伤害',
    'burn.out': '灼烧结束',
    'burn.end': '灼烧结束',
    'burn.hold': '维持灼烧',
    'root.bind': '定身',
    timer: '计时器',
    seq: '顺序执行',
    log: '记录日志',
  }),
)
export const nodeTitle = (kind: string) => titles.get(kind) ?? kind

function styleFor(kind: string) {
  if (kind.endsWith('.entry')) return { Icon: Play, color: '#66e2ba' }
  const family = kind.split('.')[0]
  if (family === 'buff' || kind === 'apply.status') return { Icon: ShieldPlus, color: '#bea1ff' }
  if (family === 'acquire' || kind.endsWith('.hit') || kind === 'hit.scan')
    return { Icon: Target, color: '#74baff' }
  if (family === 'burn') return { Icon: Flame, color: '#ff966e' }
  if (family === 'apply') return { Icon: Swords, color: '#ff968f' }
  if (family === 'spawn') return { Icon: ArrowUpRight, color: '#ffb76d' }
  if (kind === 'timer') return { Icon: Clock3, color: '#fac677' }
  if (kind === 'seq') return { Icon: GitFork, color: '#fac677' }
  if (kind === 'log') return { Icon: ScrollText, color: '#79cbec' }
  return { Icon: Zap, color: '#89bdfe' }
}

export function resolved(param: AtomParam, values: AtomParam[]) {
  if (param.value.startsWith('$')) return values.find((v) => v.name === param.value.slice(1))?.value
}

type Props = {
  drawing: AtomDrawing
  selected?: string
  choose: (id?: string) => void
  move: (id: string, p: Point) => void
  reset: () => void
  moved: boolean
}
type Drag = Point & { id?: string; origin: Point; active: boolean }

function fitDrawing({ cards, wires }: AtomDrawing, el: HTMLElement) {
  const returning = wires.some((w) => cards.get(w.to)!.x <= cards.get(w.from)!.x + cardWidth)
  return fitCards(cards, el.clientWidth, el.clientHeight, returning ? 34 : 16)
}

const Diagram = memo(function Diagram({
  drawing,
  selected,
  choose,
}: Pick<Props, 'drawing' | 'selected' | 'choose'>) {
  const { cards, wires, values } = drawing
  const inputs = new Set(wires.filter((w) => w.kind === 'exec').map((w) => w.to))
  return (
    <>
      <svg className="atomWires" aria-hidden="true">
        {wires.map((w, i) => (
          <path
            key={i}
            d={wirePath(cards, w)}
            className={w.kind}
            opacity={!selected || w.from === selected || w.to === selected ? 1 : 0.22}
          >
            <title>
              {w.from}.{w.output} → {w.to}.{w.input}
            </title>
          </path>
        ))}
      </svg>
      {[...cards.values()].map((c) => (
        <Card
          key={c.node.id}
          card={c}
          input={inputs.has(c.node.id)}
          values={values}
          active={c.node.id === selected}
          choose={choose}
        />
      ))}
    </>
  )
})

function Card({
  card,
  input,
  active,
  values,
  choose,
}: {
  card: AtomCard
  input: boolean
  active: boolean
  values: AtomParam[]
  choose: Props['choose']
}) {
  const { node, params, outputs, sources, targets } = card
  const { Icon, color } = styleFor(node.kind)
  const style = {
    left: card.x,
    top: card.y,
    width: cardWidth,
    height: card.height,
    '--tone': color,
    '--pin-row': rowHeight + 'px',
  } as CSSProperties
  return (
    <button
      className="atomNode"
      style={style}
      aria-pressed={active}
      data-node={node.id}
      title={node.id + ' · ' + node.kind + ' · 第 ' + node.line + ' 行'}
      onClick={(e) => {
        if (!e.detail) choose(node.id)
      }}
    >
      <span className="atomNodeTitle" style={{ height: headerHeight }}>
        <Icon />
        <span className="grow">
          <b className="ellipsis">{nodeTitle(node.kind)}</b>
          <span className="ellipsis">{titles.has(node.kind) ? node.kind : node.id}</span>
        </span>
      </span>
      {Array.from({ length: Math.max(1, outputs.length) }, (_, i) => (
        <span className="atomPinRow" key={'e' + i}>
          {!i && input && <i className="atomIn" />}
          <b className="grow ellipsis">{!i && node.id}</b>
          {outputs[i] && (
            <>
              <span className="ellipsis" title={outputs[i]}>
                {outputs[i]}
              </span>
              <i className="atomOut" />
            </>
          )}
        </span>
      ))}
      {Array.from({ length: Math.max(targets.length, sources.length) }, (_, i) => (
        <span className="atomPinRow data" key={'d' + i}>
          {targets[i] && <i className="atomIn" />}
          <span className="ellipsis" title={targets[i]}>
            {targets[i]}
          </span>
          <span className="ellipsis" title={sources[i]}>
            {sources[i]}
          </span>
          {sources[i] && <i className="atomOut" />}
        </span>
      ))}
      {params.slice(0, visibleParams).map((param, i) => (
        <span className="atomParamRow" key={i} title={param.name + ' = ' + param.value}>
          <span className="ellipsis">{param.name}</span>
          <b className="ellipsis">{resolved(param, values) ?? param.value}</b>
        </span>
      ))}
      {params.length > visibleParams && (
        <span className="atomParamRow">另有 {params.length - visibleParams} 项参数</span>
      )}
    </button>
  )
}

export function AtomCanvas({ drawing, selected, choose, move, reset, moved }: Props) {
  const { cards, wires } = drawing
  const viewport = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const drag = useRef<Drag | null>(null)
  const current = useRef(drawing)
  current.current = drawing
  const counts = useMemo(() => wires.filter((w) => w.kind === 'data').length, [wires])
  function fit() {
    setView(fitDrawing(drawing, viewport.current!))
  }
  function focus(id: string) {
    const el = viewport.current!
    const card = cards.get(id)!
    setView({
      x: el.clientWidth / 2 - card.x - cardWidth / 2,
      y: el.clientHeight / 2 - card.y - card.height / 2,
      k: 1,
    })
  }
  function zoom(factor: number) {
    const el = viewport.current!
    setView((v) => zoomAt(v, factor, { x: el.clientWidth / 2, y: el.clientHeight / 2 }))
  }
  useLayoutEffect(() => {
    const el = viewport.current!
    let width = 0,
      height = 0
    function resize() {
      if (
        !el.clientWidth ||
        !el.clientHeight ||
        (el.clientWidth === width && el.clientHeight === height)
      )
        return
      width = el.clientWidth
      height = el.clientHeight
      setView(fitDrawing(current.current, el))
    }
    function scroll(event: WheelEvent) {
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top }
      setView((v) => zoomAt(v, Math.exp(-Math.sign(event.deltaY) * 0.15), point))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    el.addEventListener('wheel', scroll, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', scroll)
    }
  }, [])
  function centerSelected() {
    if (selected) focus(selected)
    else fit()
  }
  return (
    <div className="atomPlot">
      <div
        className="atomViewport"
        ref={viewport}
        tabIndex={0}
        aria-label="技能节点图，拖动空白处平移，滚轮缩放"
        style={{
          backgroundPosition: view.x + 'px ' + view.y + 'px',
          backgroundSize: 22 * Math.max(0.55, view.k) + 'px ' + 22 * Math.max(0.55, view.k) + 'px',
        }}
        onKeyDown={(e) => {
          if (e.key === '+' || e.key === '=') zoom(1.25)
          else if (e.key === '-') zoom(0.8)
          else if (e.key === '0') fit()
          else if (e.key === 'Home') centerSelected()
          else if (e.key.startsWith('Arrow')) {
            setView((v) => ({
              ...v,
              x: v.x + (e.key === 'ArrowLeft' ? 48 : e.key === 'ArrowRight' ? -48 : 0),
              y: v.y + (e.key === 'ArrowUp' ? 48 : e.key === 'ArrowDown' ? -48 : 0),
            }))
          } else return
          e.preventDefault()
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          const id = (e.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node
          const { x, y } = id ? cards.get(id)! : view
          drag.current = { id, x: e.clientX, y: e.clientY, origin: { x, y }, active: false }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          const dx = e.clientX - d.x,
            dy = e.clientY - d.y
          if (!d.active && Math.hypot(dx, dy) < 4) return
          d.active = true
          if (d.id) move(d.id, { x: d.origin.x + dx / view.k, y: d.origin.y + dy / view.k })
          else setView({ ...view, x: d.origin.x + dx, y: d.origin.y + dy })
        }}
        onPointerUp={(e) => {
          const d = drag.current
          if (d && !d.active && e.currentTarget.hasPointerCapture(e.pointerId)) choose(d.id)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <div
          className={'atomWorld' + (view.k < 0.72 ? ' compact' : '')}
          style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')' }}
        >
          <Diagram {...{ drawing, selected, choose }} />
        </div>
      </div>
      <div className="row atomGraphFooter">
        <div className="row atomLegend grow">
          <span title="节点数">
            <Layers />
            {cards.size}
          </span>
          <span title="执行连线">
            <i />
            执行 {wires.length - counts}
          </span>
          {!!counts && (
            <span title="数据连线">
              <i className="data" />
              数据 {counts}
            </span>
          )}
        </div>
        <button className="icon" title="缩小 (-)" onClick={() => zoom(0.8)}>
          <Minus />
        </button>
        <button className="atomScale" title="实际大小" onClick={() => zoom(1 / view.k)}>
          {Math.round(view.k * 100)}%
        </button>
        <button className="icon" title="放大 (+)" onClick={() => zoom(1.25)}>
          <Plus />
        </button>
        <button className="icon" title="适应画布 (0)" onClick={() => fit()}>
          <Maximize />
        </button>
        <button
          className="icon"
          title="定位选中节点 (Home)"
          disabled={!selected}
          onClick={centerSelected}
        >
          <Crosshair />
        </button>
        <button className="icon" title="还原节点布局" disabled={!moved} onClick={reset}>
          <RotateCcw />
        </button>
      </div>
    </div>
  )
}
